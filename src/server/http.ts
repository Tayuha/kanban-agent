import { existsSync } from "node:fs"
import { readFile, stat } from "node:fs/promises"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { extname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { applyAutomations } from "../shared/automations.ts"
import {
  appendTaskRun,
  blockingTasks,
  categories,
  defaultBoard,
  dueDateState,
  effectiveKanbanMode,
  hasManagedWorktree,
  isBoardLike,
  normalizeBoard,
  normalizeBoardPreset,
  normalizeKanbanMode,
  presetCategories,
  presetTags,
  sameBoard,
} from "../shared/board.ts"
import { resolveLocale } from "../shared/i18n.ts"
import { matchesTags } from "../shared/select.ts"
import type {
  AgentEventInput,
  Board,
  BoardPreset,
  KanbanMode,
  OverviewAttentionTask,
  OverviewProjectRow,
  OverviewSnapshot,
  RegisteredProject,
  Task,
  WebhookEvent,
  WebhookTarget,
  WorktreeMode,
} from "../shared/types.ts"
import { BOARD_FILE, MAX_BOARD_BYTES, readBoardFile, scopeProjectBoard, writeBoardFile } from "./board-file.ts"
import { ClaimManager } from "./claims.ts"
import { createWorktree, getVcsChanges, getVcsDiff, GitError, isGitRepo, listBranches, removeWorktree } from "./git.ts"
import {
  checkGitHubAuth,
  GitHubError,
  importGitHubIssues,
  listGitHubIssues,
  normalizeIssueState,
  type GitHubIssue,
  type GitHubIssueState,
} from "./github.ts"
import {
  DispatchError,
  discoverHarnessAgents,
  discoverOpenCodeDynamic,
  dispatchTaskToHarness,
  HeadlessProcessRegistry,
  type DiscoverOpenCodeOptions,
  normalizeHarnessAlias,
  resolveDispatchMode,
  type DispatchMode,
  type OpenCodeDiscoveryResult,
} from "./harness-dispatch.ts"
import { LiveAggregator } from "./live.ts"
import { ProjectRegistry } from "./registry.ts"
import {
  generateToken,
  isAllowedHost,
  isAllowedOrigin,
  isAuthorized,
  removeServerInfo,
  safeEqual,
  TOKEN_COOKIE_NAME,
  writeServerInfo,
} from "./security.ts"
import { pullBoardFromSync, pushBoardToSync, SyncError } from "./sync.ts"
import { BoardWatcher, boardEtag } from "./watcher.ts"
import {
  dispatchWebhookEvent,
  normalizeWebhookTarget,
  sendWebhook,
  WEBHOOK_EVENTS,
  type WebhookMessage,
} from "./webhooks.ts"

const VERSION = "0.1.0"
const MAX_JSON_BODY = 256 * 1024
const MAX_PREFS_BODY = 2 * 1024 * 1024
const MAX_BOARD_BODY = MAX_BOARD_BYTES + 256 * 1024

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
}

export type OpenCodeDiscoverer = (
  options: DiscoverOpenCodeOptions,
) => Promise<OpenCodeDiscoveryResult>

export type ServerOptions = {
  host?: string
  port?: number
  configDir?: string
  dataDir?: string
  staticDir?: string
  token?: string
  writeRuntimeFile?: boolean
  ttlMs?: number
  isPidAlive?: (pid: number) => boolean
  pidPollIntervalMs?: number
  /** Optional discoverer override for tests (defaults to live `opencode` CLI discovery). */
  discoverOpenCode?: OpenCodeDiscoverer
}

export type KanbanServer = {
  readonly url: string
  readonly authUrl: string
  readonly host: string
  readonly port: number
  readonly token: string
  readonly registry: ProjectRegistry
  readonly live: LiveAggregator
  readonly claims: ClaimManager
  readonly taskProcesses: HeadlessProcessRegistry
  close(): Promise<void>
}

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": Buffer.byteLength(payload),
    ...extraHeaders,
  })
  res.end(payload)
}

function sendText(res: ServerResponse, status: number, body: string, contentType = "text/plain; charset=utf-8"): void {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": Buffer.byteLength(body),
  })
  res.end(body)
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buffer.length
    if (total > maxBytes) {
      throw Object.assign(new Error(`Request body exceeds ${maxBytes} bytes.`), { status: 413 })
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString("utf8")
}

async function readJsonBody<T = Record<string, unknown>>(req: IncomingMessage, maxBytes = MAX_JSON_BODY): Promise<T> {
  const raw = await readBody(req, maxBytes)
  if (!raw.trim()) return {} as T
  try {
    return JSON.parse(raw) as T
  } catch {
    throw Object.assign(new Error("Invalid JSON body."), { status: 400 })
  }
}

function defaultStaticDir(): string {
  const here = fileURLToPath(new URL(".", import.meta.url))
  return resolve(here, "../web")
}

async function loadProjectBoard(project: RegisteredProject): Promise<{
  board: Board
  etag: string
  exists: boolean
  error?: string
  code?: "invalid" | "unreadable"
}> {
  const result = await readBoardFile(project.root)
  if (!result.ok) {
    if (result.code === "not_found") {
      const board = defaultBoard()
      return { board, etag: boardEtag(board), exists: false }
    }
    return {
      board: defaultBoard(),
      etag: boardEtag(defaultBoard()),
      exists: true,
      error: result.message,
      code: result.code,
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(result.json)
  } catch {
    return {
      board: defaultBoard(),
      etag: boardEtag(defaultBoard()),
      exists: true,
      error: "kanban-board.json contains invalid JSON.",
      code: "invalid",
    }
  }
  if (!isBoardLike(parsed)) {
    return {
      board: defaultBoard(),
      etag: boardEtag(defaultBoard()),
      exists: true,
      error: "kanban-board.json does not have a valid board shape.",
      code: "invalid",
    }
  }
  const normalized = scopeProjectBoard(parsed, project)
  return { board: normalized, etag: boardEtag(normalized), exists: true }
}

function normalizeEtagHeader(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  return raw.trim().replace(/^W\//i, "").replace(/^"|"$/g, "") || undefined
}

export async function startKanbanServer(options: ServerOptions = {}): Promise<KanbanServer> {
  const host = options.host ?? "127.0.0.1"
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
    throw new Error(`Refusing to bind kanban-agent to non-loopback host "${host}".`)
  }
  const token = options.token ?? generateToken()
  const staticDir = resolve(options.staticDir ?? defaultStaticDir())
  const registry = new ProjectRegistry({ configDir: options.configDir, dataDir: options.dataDir })
  await registry.load()

  const notifyWebhooks = (event: WebhookEvent, message: WebhookMessage): void => {
    const targets = registry.getPrefs().webhooks ?? []
    if (targets.length === 0) return
    void dispatchWebhookEvent(targets, event, message).catch((error) => {
      console.error("[kanban-agent] webhook dispatch failed:", error)
    })
  }

  const notifyBoardTransitions = (
    project: RegisteredProject,
    previous: Board | undefined,
    next: Board,
  ): void => {
    if (!previous) return
    const previousTasks = new Map(previous.tasks.map((task) => [task.id, task]))
    const sorted = [...next.categories].sort((a, b) => a.position - b.position)
    const finalCategoryID = sorted.length > 1 ? sorted[sorted.length - 1]!.id : undefined
    const categoryByID = new Map(sorted.map((category) => [category.id, category]))
    for (const task of next.tasks) {
      if (task.archived) continue
      const before = previousTasks.get(task.id)
      if (!before || before.archived || before.categoryID === task.categoryID) continue
      const toCategory = categoryByID.get(task.categoryID)
      const base: Omit<WebhookMessage, "title" | "message"> = {
        projectID: project.id,
        projectName: project.name,
        taskID: task.id,
        taskTitle: task.title,
        fromCategoryID: before.categoryID,
        toCategoryID: task.categoryID,
      }
      const isQA =
        task.categoryID.trim().toLowerCase() === "qa" ||
        Boolean(toCategory && /\bqa\b/i.test(toCategory.name))
      if (isQA) {
        notifyWebhooks("moved_to_qa", {
          ...base,
          title: "Card moved to QA",
          message: `${project.name}: "${task.title}" moved to QA${toCategory ? ` (${toCategory.name})` : ""}.`,
        })
      }
      if (finalCategoryID && task.categoryID === finalCategoryID) {
        notifyWebhooks("task_completed", {
          ...base,
          title: "Task completed",
          message: `${project.name}: "${task.title}" reached the final stage${toCategory ? ` (${toCategory.name})` : ""}.`,
        })
      }
    }
  }

  let boundPort = 0
  let boundUrl = `http://${host}`

  const sseClients = new Set<ServerResponse>()
  const broadcast = (event: string, data: unknown) => {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const res of sseClients) {
      if (res.writableEnded) {
        sseClients.delete(res)
        continue
      }
      res.write(chunk)
    }
  }

  const taskProcesses = new HeadlessProcessRegistry({
    onLog: (event) => broadcast("task.log", event),
    onState: (event) => broadcast("task.run_state", event),
  })

  const watcher = new BoardWatcher((change) => {
    broadcast("board.changed", {
      projectID: change.projectID,
      etag: change.etag,
      board: change.board,
      source: "disk",
    })
  })
  watcher.sync(registry.listProjects())

  const projectWriteChains = new Map<string, Promise<void>>()
  const enqueueProjectWrite = <T>(projectID: string, work: () => Promise<T>): Promise<T> => {
    const prev = projectWriteChains.get(projectID) ?? Promise.resolve()
    const result = prev.then(work, work)
    const queued = result.then(
      () => undefined,
      () => undefined,
    )
    projectWriteChains.set(projectID, queued)
    void queued.finally(() => {
      if (projectWriteChains.get(projectID) === queued) {
        projectWriteChains.delete(projectID)
      }
    })
    return result
  }

  const live = new LiveAggregator({
    defaultTtlMs: options.ttlMs,
    dataDir: registry.dataDir,
    isPidAlive: options.isPidAlive,
    pidPollIntervalMs: options.pidPollIntervalMs,
    onUpdate: (projectID, taskID) => {
      broadcast("live.updated", { projectID, taskID, updatedAt: Date.now() })
    },
    onCompleted: (event) => {
      broadcast("task.completed", event)
      if (!event.projectID) return
      notifyWebhooks("agent_idle", {
        title: "Agent idle",
        message: `${event.projectName || event.projectID}: "${event.taskTitle}" is now idle.`,
        projectID: event.projectID,
        projectName: event.projectName,
        taskID: event.taskID,
        taskTitle: event.taskTitle,
        taskStatus: "idle",
      })
      void enqueueProjectWrite(event.projectID, async () => {
        const project = registry.getProject(event.projectID)
        if (!project) return
        const loaded = await loadProjectBoard(project)
        if (loaded.error) return
        const withRun = appendTaskRun(loaded.board, event.taskID, event.run, event.updatedAt)
        const autoResult = applyAutomations(
          withRun,
          {
            kind: "agent_idle_all_todos_done",
            taskID: event.taskID,
            allTodosDone: event.allTodosDone,
          },
          event.updatedAt,
        )
        const nextBoard = autoResult.board
        if (sameBoard(loaded.board, nextBoard)) return
        const json = JSON.stringify(nextBoard, null, 2) + "\n"
        const written = await writeBoardFile(project.root, json, "board")
        if (!written.ok) return
        notifyBoardTransitions(project, loaded.board, nextBoard)
        const etag = boardEtag(nextBoard)
        watcher.markWritten(project.id, json, etag)
        broadcast("board.changed", {
          projectID: project.id,
          etag,
          board: nextBoard,
          source: "automation",
          ...(autoResult.appliedRuleIDs.length > 0 ? { appliedRuleIDs: autoResult.appliedRuleIDs } : {}),
        })
      }).catch((error) => {
        console.error(`[kanban-agent] background board update failed for ${event.projectID}:`, error)
      })
    },
  })

  await live.rehydrate()

  const claims = new ClaimManager({
    onChange: (projectID) => {
      broadcast("claims.updated", { projectID, claims: claims.list(projectID) })
    },
  })

  const heartbeat = setInterval(() => {
    for (const res of sseClients) {
      if (res.writableEnded) sseClients.delete(res)
      else res.write(": keepalive\n\n")
    }
  }, 25_000)
  heartbeat.unref?.()

  const serveStatic = async (res: ServerResponse, pathname: string) => {
    const safePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "")
    let filePath = resolve(staticDir, safePath)
    if (filePath !== staticDir && !filePath.startsWith(staticDir + sep)) {
      sendText(res, 403, "Forbidden")
      return
    }
    let info = await stat(filePath).catch(() => undefined)
    if (!info || !info.isFile()) {
      // SPA fallback for extension-less navigation routes
      if (!extname(safePath)) {
        filePath = join(staticDir, "index.html")
        info = await stat(filePath).catch(() => undefined)
      }
    }
    if (!info || !info.isFile()) {
      sendText(res, 404, "Not found. Run `npm run build:web` to build the browser UI.")
      return
    }
    const content = await readFile(filePath)
    const ext = extname(filePath).toLowerCase()
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream"
    const cache = ext === ".html" ? "no-store" : "public, max-age=3600"
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": cache,
      "X-Content-Type-Options": "nosniff",
      "Content-Length": content.length,
    })
    res.end(content)
  }

  const handleApi = async (req: IncomingMessage, res: ServerResponse, url: URL) => {
    if (!isAuthorized(req, token)) {
      sendJson(res, 401, { error: "Unauthorized. Provide a valid session cookie or Bearer token." })
      return
    }

    const method = req.method ?? "GET"
    const path = url.pathname

    if (method === "GET" && path === "/api/health") {
      sendJson(res, 200, {
        ok: true,
        version: VERSION,
        url: boundUrl,
        port: boundPort,
        pid: process.pid,
        configDir: registry.configDir,
        dataDir: registry.dataDir,
      })
      return
    }

    if (method === "GET" && path === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      })
      res.flushHeaders()
      res.write(`event: connected\ndata: ${JSON.stringify({ version: VERSION, at: Date.now() })}\n\n`)
      sseClients.add(res)
      req.on("close", () => {
        sseClients.delete(res)
      })
      return
    }

    if (method === "GET" && path === "/api/prefs") {
      sendJson(res, 200, registry.getPrefs())
      return
    }

    if (method === "PUT" && path === "/api/prefs") {
      const patch = await readJsonBody(req, MAX_PREFS_BODY)
      const prefs = await registry.updatePrefs(patch)
      broadcast("prefs.changed", prefs)
      sendJson(res, 200, prefs)
      return
    }

    if (method === "POST" && path === "/api/webhooks/test") {
      const body = await readJsonBody<Record<string, unknown>>(req)
      let target: WebhookTarget | undefined
      if (typeof body.id === "string" && body.id.trim()) {
        const id = body.id.trim()
        target = (registry.getPrefs().webhooks ?? []).find((item) => item.id === id)
        if (!target) {
          sendJson(res, 404, { error: "Webhook target not found." })
          return
        }
      } else {
        const raw = body.target ?? body.webhook ?? body
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          sendJson(res, 400, { error: "A webhook target or id is required." })
          return
        }
        const rec = raw as Record<string, unknown>
        const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : "webhook_test"
        const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : "Webhook test"
        target = normalizeWebhookTarget({
          id,
          name,
          url: rec.url,
          kind: rec.kind ?? "generic",
          events: Array.isArray(rec.events) && rec.events.length > 0 ? rec.events : [...WEBHOOK_EVENTS],
          enabled: true,
        })
        if (!target) {
          sendJson(res, 400, {
            error: "Invalid webhook URL or target. Use https:// or http://127.0.0.1 for local tests.",
          })
          return
        }
      }
      const result = await sendWebhook(target, {
        event: "test",
        title: "Webhook test",
        message: `Test notification from kanban-agent for "${target.name}".`,
        timestamp: Date.now(),
      })
      if (!result.ok) {
        sendJson(res, 502, {
          ok: false,
          error: result.error ?? "Webhook delivery failed.",
          ...(result.status !== undefined ? { status: result.status } : {}),
        })
        return
      }
      sendJson(res, 200, { ok: true, ...(result.status !== undefined ? { status: result.status } : {}) })
      return
    }

    if (method === "GET" && path === "/api/harnesses") {
      const projectIdParam = url.searchParams.get("projectId")
      let projectRoot: string | undefined
      if (projectIdParam) {
        const project = registry.getProject(projectIdParam)
        if (!project) {
          sendJson(res, 404, { error: "Project is not registered." })
          return
        }
        projectRoot = project.root
      }
      const prefs = registry.getPrefs()
      const harnesses = await discoverHarnessAgents({
        profiles: prefs.executionProfiles,
        discoveredOpenCode: prefs.discoveredOpenCode,
        projectRoot,
      })
      sendJson(res, 200, { harnesses })
      return
    }

    if (method === "POST" && path === "/api/harnesses/opencode/discover") {
      const body = await readJsonBody<{ projectId?: unknown }>(req)
      let projectRoot: string | undefined
      if (typeof body.projectId === "string" && body.projectId.trim()) {
        const project = registry.getProject(body.projectId.trim())
        if (!project) {
          sendJson(res, 404, { error: "Project is not registered." })
          return
        }
        projectRoot = project.root
      }
      const discoverOpenCode = options.discoverOpenCode ?? discoverOpenCodeDynamic
      const discovery = await discoverOpenCode(projectRoot ? { projectRoot } : {})
      const prefs = await registry.updatePrefs({ discoveredOpenCode: discovery })
      broadcast("prefs.changed", prefs)
      sendJson(res, 200, {
        models: discovery.models,
        agents: discovery.agents,
        updatedAt: discovery.updatedAt,
      })
      return
    }

    if (method === "GET" && path === "/api/projects") {
      sendJson(res, 200, { projects: registry.listProjects() })
      return
    }

    if (method === "GET" && path === "/api/overview") {
      const now = new Date()
      const prefs = registry.getPrefs()
      const projectRows: OverviewProjectRow[] = []
      const attentionTasks: OverviewAttentionTask[] = []

      for (const project of registry.listProjects()) {
        const loaded = await loadProjectBoard(project)
        const board = loaded.board
        const mode = effectiveKanbanMode(board, project, prefs)
        const snapshot = live.snapshot(board)
        const cols = categories(board, project.id)
        const finalCategoryID = cols.length > 1 ? cols[cols.length - 1]!.id : undefined
        const stageNameByID = new Map(cols.map((col) => [col.id, col.name]))

        const activeTasks = board.tasks.filter((task) => task.projectID === project.id && !task.archived)
        let completedStageTasks = 0
        let overdueCount = 0
        let soonCount = 0
        let blockedCount = 0
        let runningAgents = 0
        let checklistDone = 0
        let checklistTotal = 0

        for (const task of activeTasks) {
          const isFinal = Boolean(finalCategoryID && task.categoryID === finalCategoryID)
          if (isFinal) completedStageTasks += 1

          const dueState = dueDateState(task.dueDate, now)
          const taskBlockedCount = blockingTasks(board, task).length
          const running = snapshot.tasks[task.id]?.status === "running"

          if (!isFinal) {
            if (dueState === "overdue") overdueCount += 1
            else if (dueState === "soon") soonCount += 1
            if (taskBlockedCount > 0) blockedCount += 1
          }
          if (running) runningAgents += 1

          const todos = task.manualTodos ?? []
          checklistTotal += todos.length
          checklistDone += todos.filter((item) => item.completed || item.status === "completed").length

          const needsAttention =
            running || (!isFinal && (dueState === "overdue" || dueState === "soon" || taskBlockedCount > 0))
          if (needsAttention) {
            attentionTasks.push({
              projectID: project.id,
              projectName: project.name,
              mode,
              taskID: task.id,
              title: task.title,
              stageName: stageNameByID.get(task.categoryID) ?? task.categoryID,
              ...(task.revision ? { revision: task.revision } : {}),
              ...(task.assignee ? { assignee: task.assignee } : {}),
              ...(task.dueDate ? { dueDate: task.dueDate } : {}),
              ...(dueState ? { dueState } : {}),
              blockedCount: taskBlockedCount,
              running,
            })
          }
        }

        const totalTasks = activeTasks.length
        const pendingTasks = totalTasks - completedStageTasks
        const checklistPercent = checklistTotal > 0 ? Math.round((checklistDone / checklistTotal) * 100) : 0

        projectRows.push({
          project,
          mode,
          totalTasks,
          completedStageTasks,
          pendingTasks,
          overdueCount,
          soonCount,
          blockedCount,
          runningAgents,
          checklistDone,
          checklistTotal,
          checklistPercent,
        })
      }

      const rank = (item: OverviewAttentionTask): number => {
        if (item.running) return 0
        if (item.dueState === "overdue") return 1
        if (item.dueState === "soon") return 2
        return 3
      }
      attentionTasks.sort((a, b) => {
        const rankDiff = rank(a) - rank(b)
        if (rankDiff !== 0) return rankDiff
        const dueA = a.dueDate ?? "9999-99-99"
        const dueB = b.dueDate ?? "9999-99-99"
        if (dueA !== dueB) return dueA.localeCompare(dueB)
        if (a.blockedCount !== b.blockedCount) return b.blockedCount - a.blockedCount
        const projDiff = a.projectName.localeCompare(b.projectName)
        if (projDiff !== 0) return projDiff
        return a.title.localeCompare(b.title)
      })

      const payload: OverviewSnapshot = {
        projects: projectRows,
        attentionTasks: attentionTasks.slice(0, 100),
        updatedAt: now.getTime(),
      }
      sendJson(res, 200, payload)
      return
    }

    if (method === "POST" && path === "/api/projects") {
      const body = await readJsonBody<{ path?: string; name?: string; kanbanMode?: unknown; preset?: unknown }>(req)
      if (!body.path || typeof body.path !== "string") {
        sendJson(res, 400, { error: "Project directory path is required." })
        return
      }
      let kanbanMode: KanbanMode | undefined
      if (body.kanbanMode !== undefined && body.kanbanMode !== null && body.kanbanMode !== "") {
        kanbanMode = normalizeKanbanMode(body.kanbanMode)
        if (!kanbanMode) {
          sendJson(res, 400, { error: "kanbanMode must be 'full' or 'simple'." })
          return
        }
      }
      let preset: BoardPreset | undefined
      if (body.preset !== undefined && body.preset !== null && body.preset !== "") {
        preset = normalizeBoardPreset(body.preset)
        if (!preset) {
          sendJson(res, 400, {
            error: "preset must be 'default', 'architecture', 'engineering', or 'multidisciplinary'.",
          })
          return
        }
      }
      const added = await registry.addProject(body.path, {
        name: typeof body.name === "string" ? body.name : undefined,
        kanbanMode,
        checkGit: isGitRepo,
      })
      if (preset && !existsSync(join(added.project.root, BOARD_FILE))) {
        const locale = resolveLocale(registry.getPrefs().locale)
        const tags = presetTags(preset, locale)
        const initialBoard: Board = {
          ...defaultBoard(),
          mode: added.project.kanbanMode,
          categories: presetCategories(preset, locale),
          tags,
          ...(tags.length > 0 ? { tagsByProject: { [added.project.id]: tags } } : {}),
        }
        const json = JSON.stringify(initialBoard, null, 2) + "\n"
        const written = await writeBoardFile(added.project.root, json, "board")
        if (!written.ok) {
          sendJson(res, 500, { error: written.message, code: written.code })
          return
        }
        watcher.markWritten(added.project.id, json, boardEtag(initialBoard))
        added.project.hasBoardFile = true
      }
      watcher.sync(registry.listProjects())
      broadcast("projects.changed", { projects: registry.listProjects() })
      sendJson(res, added.created ? 201 : 200, added)
      return
    }

    const projectMatch = /^\/api\/projects\/([^/]+)(.*)$/.exec(path)
    if (projectMatch) {
      const projectID = decodeURIComponent(projectMatch[1]!)
      const sub = projectMatch[2] || ""

      if (method === "DELETE" && sub === "") {
        const removed = await registry.removeProject(projectID)
        if (!removed) {
          sendJson(res, 404, { error: "Project not found." })
          return
        }
        watcher.sync(registry.listProjects())
        broadcast("projects.changed", { projects: registry.listProjects() })
        sendJson(res, 200, { ok: true })
        return
      }

      const project = registry.getProject(projectID)
      if (!project) {
        sendJson(res, 404, { error: "Project is not registered." })
        return
      }

      if (method === "POST" && sub === "/sync/push") {
        const body = await readJsonBody<{ syncDir?: unknown }>(req)
        const prefs = registry.getPrefs()
        const syncDir =
          typeof body.syncDir === "string" && body.syncDir.trim()
            ? body.syncDir.trim()
            : prefs.syncDir
        const result = await pushBoardToSync(project, syncDir)
        sendJson(res, 200, result)
        return
      }

      if (method === "POST" && sub === "/sync/pull") {
        const body = await readJsonBody<{ mode?: unknown; syncDir?: unknown }>(req)
        if (body.mode !== undefined && body.mode !== "merge" && body.mode !== "replace") {
          sendJson(res, 400, { error: "mode must be 'merge' or 'replace'.", code: "invalid_mode" })
          return
        }
        const mode = body.mode === "replace" ? "replace" : "merge"
        const prefs = registry.getPrefs()
        const syncDir =
          typeof body.syncDir === "string" && body.syncDir.trim()
            ? body.syncDir.trim()
            : prefs.syncDir
        const result = await enqueueProjectWrite(project.id, async () => {
          const pulled = await pullBoardFromSync(project, syncDir, mode)
          const json = JSON.stringify(pulled.board, null, 2) + "\n"
          const etag = boardEtag(pulled.board)
          watcher.markWritten(project.id, json, etag)
          broadcast("board.changed", {
            projectID: project.id,
            etag,
            board: pulled.board,
            source: "sync",
          })
          return { ...pulled, etag }
        })
        sendJson(res, 200, result, { ETag: `"${result.etag}"` })
        return
      }

      if (method === "PATCH" && sub === "") {
        const body = await readJsonBody<{ name?: unknown; kanbanMode?: unknown }>(req)
        const patch: { name?: string; kanbanMode?: KanbanMode } = {}
        if (body.name !== undefined) {
          if (typeof body.name !== "string") {
            sendJson(res, 400, { error: "name must be a string." })
            return
          }
          patch.name = body.name
        }
        if (body.kanbanMode !== undefined) {
          const mode = normalizeKanbanMode(body.kanbanMode)
          if (!mode) {
            sendJson(res, 400, { error: "kanbanMode must be 'full' or 'simple'." })
            return
          }
          patch.kanbanMode = mode
        }
        const updated = await registry.updateProject(projectID, patch)
        if (!updated) {
          sendJson(res, 404, { error: "Project not found." })
          return
        }
        broadcast("projects.changed", { projects: registry.listProjects() })
        sendJson(res, 200, { project: updated })
        return
      }

      if (method === "GET" && sub === "/board") {
        const loaded = await loadProjectBoard(project)
        if (loaded.error) {
          sendJson(res, 422, { error: loaded.error, code: loaded.code })
          return
        }
        sendJson(
          res,
          200,
          { projectID: project.id, board: loaded.board, etag: loaded.etag, exists: loaded.exists },
          { ETag: `"${loaded.etag}"` },
        )
        return
      }

      if (method === "PUT" && sub === "/board") {
        const body = await readJsonBody<{ board?: unknown; ifMatch?: string; force?: boolean }>(req, MAX_BOARD_BODY)
        const candidate = body.board ?? body
        if (!isBoardLike(candidate)) {
          sendJson(res, 400, { error: "Invalid board payload." })
          return
        }

        const previous = await loadProjectBoard(project)
        const expected = normalizeEtagHeader(req.headers["if-match"] ?? body.ifMatch)
        if (expected && !body.force) {
          if (!previous.error && previous.exists && previous.etag !== expected) {
            sendJson(res, 409, {
              error: "kanban-board.json was modified externally.",
              code: "conflict",
              etag: previous.etag,
              board: previous.board,
            })
            return
          }
        }

        const normalized = scopeProjectBoard(candidate, project)
        const json = JSON.stringify(normalized, null, 2) + "\n"
        const written = await writeBoardFile(project.root, json, "board")
        if (!written.ok) {
          sendJson(res, written.code === "invalid" ? 400 : 500, { error: written.message, code: written.code })
          return
        }
        notifyBoardTransitions(project, previous.error ? undefined : previous.board, normalized)
        const etag = boardEtag(normalized)
        watcher.markWritten(project.id, json, etag)
        broadcast("board.changed", { projectID: project.id, etag, board: normalized, source: "api" })
        sendJson(
          res,
          200,
          { projectID: project.id, board: normalized, etag, path: written.path, backupPath: written.backupPath },
          { ETag: `"${etag}"` },
        )
        return
      }

      if (method === "POST" && sub === "/board/backup") {
        const loaded = await loadProjectBoard(project)
        const body = await readJsonBody<{ board?: unknown }>(req, MAX_BOARD_BODY)
        const source = body.board && isBoardLike(body.board) ? normalizeBoard(body.board) : loaded.board
        const json = JSON.stringify(source, null, 2) + "\n"
        const written = await writeBoardFile(project.root, json, "backup")
        if (!written.ok) {
          sendJson(res, 500, { error: written.message, code: written.code })
          return
        }
        sendJson(res, 200, { path: written.path })
        return
      }

      if (method === "POST" && sub === "/board/reload") {
        const body = await readJsonBody<{ backup?: boolean; currentBoard?: unknown }>(req, MAX_BOARD_BODY)
        if (body.backup && body.currentBoard && isBoardLike(body.currentBoard)) {
          const current = normalizeBoard(body.currentBoard)
          if (current.tasks.length > 0) {
            const backup = await writeBoardFile(project.root, JSON.stringify(current, null, 2) + "\n", "backup")
            if (!backup.ok) {
              sendJson(res, 500, { error: `Backup failed: ${backup.message}`, code: "backup_failed" })
              return
            }
          }
        }
        const loaded = await loadProjectBoard(project)
        if (loaded.error) {
          sendJson(res, 422, { error: loaded.error, code: loaded.code })
          return
        }
        const raw = await readBoardFile(project.root)
        if (raw.ok) watcher.markWritten(project.id, raw.json, loaded.etag)
        broadcast("board.changed", { projectID: project.id, etag: loaded.etag, board: loaded.board, source: "reload" })
        sendJson(
          res,
          200,
          { projectID: project.id, board: loaded.board, etag: loaded.etag, exists: loaded.exists },
          { ETag: `"${loaded.etag}"` },
        )
        return
      }

      if (method === "GET" && sub === "/github/issues") {
        const status = await checkGitHubAuth(project.root)
        if (!status.available || !status.authenticated) {
          sendJson(res, 200, {
            available: status.available,
            authenticated: status.authenticated,
            issues: [],
            ...(status.message ? { message: status.message } : {}),
          })
          return
        }
        const limitParam = url.searchParams.get("limit")
        let limit: number | undefined
        if (limitParam !== null && limitParam !== "") {
          const parsed = Number(limitParam)
          if (!Number.isFinite(parsed) || parsed <= 0) {
            sendJson(res, 400, { error: "limit must be a positive number." })
            return
          }
          limit = parsed
        }
        const stateParam = url.searchParams.get("state")
        let state: GitHubIssueState | undefined
        if (stateParam !== null && stateParam !== "") {
          state = normalizeIssueState(stateParam)
          if (!state) {
            sendJson(res, 400, { error: "state must be 'open', 'closed', or 'all'." })
            return
          }
        }
        try {
          const issues = await listGitHubIssues(project.root, { limit, state })
          sendJson(res, 200, { available: true, authenticated: true, issues })
        } catch (error) {
          if (error instanceof GitHubError) {
            sendJson(res, 200, {
              available: error.code !== "gh_not_installed",
              authenticated: error.code !== "gh_not_installed" && error.code !== "gh_unauthenticated",
              issues: [],
              message: error.message,
            })
            return
          }
          throw error
        }
        return
      }

      if (method === "POST" && sub === "/github/import") {
        const body = await readJsonBody<{ numbers?: unknown; state?: unknown; limit?: unknown }>(req)
        let numbers: number[] | undefined
        if (body.numbers !== undefined) {
          if (
            !Array.isArray(body.numbers) ||
            body.numbers.some((value) => typeof value !== "number" || !Number.isInteger(value) || value <= 0)
          ) {
            sendJson(res, 400, { error: "numbers must be an array of positive issue numbers." })
            return
          }
          numbers = [...new Set(body.numbers as number[])]
        }
        let state: GitHubIssueState | undefined
        if (body.state !== undefined && body.state !== null && body.state !== "") {
          state = normalizeIssueState(body.state)
          if (!state) {
            sendJson(res, 400, { error: "state must be 'open', 'closed', or 'all'." })
            return
          }
        }
        let limit: number | undefined
        if (body.limit !== undefined && body.limit !== null) {
          if (typeof body.limit !== "number" || !Number.isFinite(body.limit) || body.limit <= 0) {
            sendJson(res, 400, { error: "limit must be a positive number." })
            return
          }
          limit = body.limit
        }

        const status = await checkGitHubAuth(project.root)
        if (!status.available || !status.authenticated) {
          sendJson(res, 200, {
            available: status.available,
            authenticated: status.authenticated,
            imported: 0,
            skipped: 0,
            tasks: [],
            ...(status.message ? { message: status.message } : {}),
          })
          return
        }

        let issues: GitHubIssue[]
        try {
          issues = await listGitHubIssues(project.root, { limit, state })
        } catch (error) {
          if (error instanceof GitHubError) {
            sendJson(res, 200, {
              available: error.code !== "gh_not_installed",
              authenticated: error.code !== "gh_not_installed" && error.code !== "gh_unauthenticated",
              imported: 0,
              skipped: 0,
              tasks: [],
              message: error.message,
            })
            return
          }
          throw error
        }

        let outcome: { status: number; body: unknown; headers?: Record<string, string> } | undefined
        await enqueueProjectWrite(project.id, async () => {
          const loaded = await loadProjectBoard(project)
          if (loaded.error) {
            outcome = { status: 422, body: { error: loaded.error, code: loaded.code } }
            return
          }

          const wanted = numbers ? new Set(numbers) : undefined
          const selected = wanted ? issues.filter((issue) => wanted.has(issue.number)) : issues
          const result = importGitHubIssues(loaded.board, selected, {
            id: project.id,
            root: project.root,
            name: project.name,
          })

          if (result.imported.length === 0) {
            outcome = {
              status: 200,
              body: {
                available: true,
                authenticated: true,
                imported: 0,
                skipped: result.skipped,
                tasks: [],
                board: loaded.board,
                etag: loaded.etag,
              },
            }
            return
          }

          const json = JSON.stringify(result.board, null, 2) + "\n"
          const written = await writeBoardFile(project.root, json, "board")
          if (!written.ok) {
            outcome = {
              status: written.code === "invalid" ? 400 : 500,
              body: { error: written.message, code: written.code },
            }
            return
          }
          const etag = boardEtag(result.board)
          watcher.markWritten(project.id, json, etag)
          broadcast("board.changed", {
            projectID: project.id,
            etag,
            board: result.board,
            source: "github",
          })
          outcome = {
            status: 200,
            body: {
              available: true,
              authenticated: true,
              imported: result.imported.length,
              skipped: result.skipped,
              tasks: result.imported,
              board: result.board,
              etag,
            },
            headers: { ETag: `"${etag}"` },
          }
        })

        if (!outcome) {
          sendJson(res, 500, { error: "Could not import GitHub issues." })
          return
        }
        const response = outcome
        sendJson(res, response.status, response.body, response.headers)
        return
      }

      if (method === "GET" && sub === "/vcs/branches") {
        const branches = await listBranches(project.root)
        sendJson(res, 200, branches)
        return
      }

      if (method === "GET" && sub === "/vcs/changes") {
        const taskId = url.searchParams.get("taskId")
        let targetDir = project.root
        let branch: string | undefined
        let baseBranch: string | undefined
        if (taskId) {
          const loaded = await loadProjectBoard(project)
          const task = loaded.board.tasks.find((item) => item.id === taskId)
          if (task) {
            targetDir = task.directory ?? task.worktreePath ?? project.root
            branch = task.branch || undefined
            baseBranch = task.baseBranch || undefined
          }
        }
        const summary = await getVcsChanges(targetDir, { branch, baseBranch })
        if (!summary) {
          sendJson(res, 200, { summary: null })
          return
        }
        sendJson(res, 200, { summary })
        return
      }

      if (method === "POST" && sub === "/worktrees") {
        const body = await readJsonBody<{
          branch?: string
          baseBranch?: string
          mode?: WorktreeMode
          attachExisting?: boolean
        }>(req)
        if (!body.branch || typeof body.branch !== "string") {
          sendJson(res, 400, { error: "Branch name is required." })
          return
        }
        const prefs = registry.getPrefs()
        const mode: WorktreeMode =
          body.mode === "detached" || body.mode === "branch" ? body.mode : prefs.defaultWorktreeMode
        const created = await createWorktree(project.root, {
          branch: body.branch,
          baseBranch: typeof body.baseBranch === "string" ? body.baseBranch : undefined,
          mode,
          dataDir: registry.dataDir,
          worktreeBaseDir: project.worktreeBaseDir ?? prefs.worktreeBaseDir,
          attachExisting: Boolean(body.attachExisting),
        })
        sendJson(res, 201, created)
        return
      }

      if (method === "DELETE" && sub === "/worktrees") {
        const body = await readJsonBody<{ worktreePath?: string; taskId?: string; force?: boolean }>(req)
        let worktreePath = typeof body.worktreePath === "string" ? body.worktreePath : undefined
        if (body.taskId) {
          const loaded = await loadProjectBoard(project)
          const task = loaded.board.tasks.find((item) => item.id === body.taskId)
          if (task) {
            if (!hasManagedWorktree(task)) {
              sendJson(res, 400, { error: "Task does not have a managed git worktree." })
              return
            }
            worktreePath = task.worktreePath
          }
        }
        if (!worktreePath) {
          sendJson(res, 400, { error: "worktreePath is required." })
          return
        }
        await removeWorktree(project.root, worktreePath, Boolean(body.force))
        sendJson(res, 200, { ok: true })
        return
      }

      if (method === "GET" && sub === "/claims") {
        sendJson(res, 200, { claims: claims.list(project.id) })
        return
      }

      if (method === "POST" && sub === "/claims/next") {
        const body = await readJsonBody<{
          categoryId?: unknown
          tagIds?: unknown
          owner?: unknown
          harness?: unknown
          model?: unknown
          ttlMs?: unknown
        }>(req)
        const loaded = await loadProjectBoard(project)
        if (loaded.error) {
          sendJson(res, 422, { error: loaded.error, code: loaded.code })
          return
        }
        const harness = typeof body.harness === "string" && body.harness.trim() ? body.harness.trim() : undefined
        const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : undefined
        const owner =
          typeof body.owner === "string" && body.owner.trim()
            ? body.owner.trim()
            : harness ?? "agent"
        const categoryID =
          typeof body.categoryId === "string" && body.categoryId.trim()
            ? body.categoryId.trim()
            : undefined
        const tagIDs = Array.isArray(body.tagIds)
          ? body.tagIds.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          : undefined
        const ttlMs =
          typeof body.ttlMs === "number" && Number.isFinite(body.ttlMs) && body.ttlMs > 0
            ? body.ttlMs
            : undefined
        const result = claims.claimNext(loaded.board, project.id, {
          categoryID,
          tagIDs,
          owner,
          harness,
          model,
          ttlMs,
        })
        if (!result) {
          sendJson(res, 200, { claimed: false, task: null, claim: null })
          return
        }
        sendJson(res, 200, { claimed: true, task: result.task, claim: result.claim })
        return
      }

      if (method === "POST" && sub === "/dispatch-wave") {
        const loaded = await loadProjectBoard(project)
        if (loaded.error) {
          sendJson(res, 422, { error: loaded.error, code: loaded.code })
          return
        }
        const body = await readJsonBody<{
          harnessId?: unknown
          model?: unknown
          agent?: unknown
          mode?: unknown
          limit?: unknown
          categoryId?: unknown
          tagIds?: unknown
          createWorktrees?: unknown
          dryRun?: unknown
        }>(req)
        if (typeof body.harnessId !== "string" || !body.harnessId.trim()) {
          sendJson(res, 400, { error: "harnessId is required." })
          return
        }
        const harnessId = normalizeHarnessAlias(body.harnessId)
        if (!harnessId) {
          sendJson(res, 400, {
            error: `Invalid harness "${body.harnessId}". Allowed harnesses: opencode, claude, cursor, codex, gemini, antigravity.`,
            code: "invalid_harness",
          })
          return
        }
        const rawLimit = body.limit === undefined ? 1 : body.limit
        if (
          typeof rawLimit !== "number" ||
          !Number.isFinite(rawLimit) ||
          !Number.isInteger(rawLimit) ||
          rawLimit < 1 ||
          rawLimit > 5
        ) {
          sendJson(res, 400, { error: "limit must be an integer between 1 and 5." })
          return
        }
        const limit = rawLimit
        let mode: DispatchMode | undefined
        if (body.mode !== undefined) {
          if (body.mode !== "terminal" && body.mode !== "headless") {
            sendJson(res, 400, { error: "mode must be 'terminal' or 'headless'." })
            return
          }
          mode = body.mode
        }
        resolveDispatchMode(harnessId, mode)
        if (body.model !== undefined && typeof body.model !== "string") {
          sendJson(res, 400, { error: "model must be a string." })
          return
        }
        if (body.agent !== undefined && typeof body.agent !== "string") {
          sendJson(res, 400, { error: "agent must be a string." })
          return
        }
        const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : undefined
        const agent = typeof body.agent === "string" && body.agent.trim() ? body.agent.trim() : undefined
        for (const [label, value] of [
          ["model", model],
          ["agent", agent],
        ] as const) {
          if (value && (value.length > 160 || /[\0\r\n]/.test(value) || value.startsWith("-"))) {
            sendJson(res, 400, { error: `${label} contains invalid characters.`, code: "invalid_argument" })
            return
          }
        }
        const categoryID =
          typeof body.categoryId === "string" && body.categoryId.trim() ? body.categoryId.trim() : undefined
        const tagIDs = Array.isArray(body.tagIds)
          ? body.tagIds.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          : []
        const createWorktrees = body.createWorktrees === true
        const dryRun = body.dryRun === true
        const prefs = registry.getPrefs()
        const locale = resolveLocale(prefs.locale)
        const kanbanMode = effectiveKanbanMode(loaded.board, project, prefs)
        const cols = categories(loaded.board, project.id)
        const finalCategoryID = cols.length > 1 ? cols[cols.length - 1]!.id : undefined
        const colByID = new Map(cols.map((category, index) => [category.id, { category, index }]))
        const colOrder = (categoryID: string): number =>
          colByID.get(categoryID)?.index ?? Number.MAX_SAFE_INTEGER

        const activeClaims = new Set(claims.list(project.id).map((claim) => claim.taskID))
        const liveSnapshot = live.snapshot(loaded.board)
        const activeIDs = new Set<string>()
        for (const task of loaded.board.tasks) {
          if (task.projectID !== project.id || task.archived) continue
          if (
            activeClaims.has(task.id) ||
            taskProcesses.hasActive(task.id) ||
            liveSnapshot.tasks[task.id]?.status === "running"
          ) {
            activeIDs.add(task.id)
          }
        }

        const eligible = loaded.board.tasks
          .filter((task) => {
            if (task.projectID !== project.id || task.archived) return false
            if (finalCategoryID && task.categoryID === finalCategoryID) return false
            if (categoryID && task.categoryID !== categoryID) return false
            if (!matchesTags(task, tagIDs)) return false
            if (activeIDs.has(task.id)) return false
            if (blockingTasks(loaded.board, task).length > 0) return false
            return true
          })
          .sort(
            (a, b) =>
              colOrder(a.categoryID) - colOrder(b.categoryID) ||
              a.position - b.position ||
              a.createdAt - b.createdAt,
          )

        const selected: Task[] = []
        const selectedPerColumn = new Map<string, number>()
        const activePerColumn = new Map<string, number>()
        for (const task of loaded.board.tasks) {
          if (task.projectID !== project.id || task.archived || !activeIDs.has(task.id)) continue
          activePerColumn.set(task.categoryID, (activePerColumn.get(task.categoryID) ?? 0) + 1)
        }
        for (const task of eligible) {
          if (selected.length >= limit) break
          const category = colByID.get(task.categoryID)?.category
          if (category?.wipLimit !== undefined && category.wipLimit > 0) {
            const inFlight = (activePerColumn.get(category.id) ?? 0) + (selectedPerColumn.get(category.id) ?? 0)
            if (inFlight >= category.wipLimit) continue
          }
          selected.push(task)
          selectedPerColumn.set(task.categoryID, (selectedPerColumn.get(task.categoryID) ?? 0) + 1)
        }

        type WaveResult = {
          taskId: string
          title: string
          started: boolean
          worktreePath?: string
          error?: string
        }

        if (dryRun) {
          const results: WaveResult[] = selected.map((task) => ({
            taskId: task.id,
            title: task.title,
            started: false,
            ...(task.worktreePath ? { worktreePath: task.worktreePath } : {}),
          }))
          sendJson(res, 200, { ok: true, dryRun: true, limit, results })
          return
        }

        const resultByID = new Map<string, WaveResult>()
        const prepared: Task[] = []
        let nextBoard = loaded.board
        const worktreeAttachments = new Map<
          string,
          { worktreePath: string; worktreeMode: WorktreeMode; baseBranch?: string; updatedAt: number }
        >()
        const isGit = createWorktrees ? await isGitRepo(project.root) : false

        if (createWorktrees && isGit) {
          for (const candidate of selected) {
            let task = candidate
            if (!task.worktreePath) {
              if (!task.branch.trim()) {
                resultByID.set(task.id, {
                  taskId: task.id,
                  title: task.title,
                  started: false,
                  error: "Task has no branch for a git worktree.",
                })
                continue
              }
              try {
                const created = await createWorktree(project.root, {
                  branch: task.branch,
                  baseBranch: task.baseBranch,
                  mode: task.worktreeMode ?? prefs.defaultWorktreeMode,
                  dataDir: registry.dataDir,
                  worktreeBaseDir: project.worktreeBaseDir ?? prefs.worktreeBaseDir,
                  attachExisting: true,
                })
                const updatedAt = Date.now()
                task = {
                  ...task,
                  worktreePath: created.worktreePath,
                  worktreeMode: created.mode,
                  ...(created.baseBranch ? { baseBranch: created.baseBranch } : {}),
                  updatedAt,
                }
                worktreeAttachments.set(task.id, {
                  worktreePath: created.worktreePath,
                  worktreeMode: created.mode,
                  ...(created.baseBranch ? { baseBranch: created.baseBranch } : {}),
                  updatedAt,
                })
              } catch (error) {
                resultByID.set(task.id, {
                  taskId: task.id,
                  title: task.title,
                  started: false,
                  error: error instanceof Error ? error.message : String(error),
                })
                continue
              }
            }
            prepared.push(task)
          }
        } else {
          prepared.push(...selected)
        }

        if (worktreeAttachments.size > 0) {
          let persistError: { status: number; error: string; code?: string } | undefined
          await enqueueProjectWrite(project.id, async () => {
            try {
              const latest = await loadProjectBoard(project)
              if (latest.error) {
                persistError = { status: 422, error: latest.error, code: latest.code }
                return
              }
              let changed = false
              const tasks = latest.board.tasks.map((item) => {
                const attachment = worktreeAttachments.get(item.id)
                if (!attachment) return item
                changed = true
                return { ...item, ...attachment }
              })
              if (!changed) return
              const persisted: Board = { ...latest.board, tasks }
              const json = JSON.stringify(persisted, null, 2) + "\n"
              const written = await writeBoardFile(project.root, json, "board")
              if (!written.ok) {
                persistError = { status: 500, error: written.message, code: written.code }
                return
              }
              const etag = boardEtag(persisted)
              watcher.markWritten(project.id, json, etag)
              broadcast("board.changed", { projectID: project.id, etag, board: persisted, source: "api" })
              nextBoard = persisted
            } catch (error) {
              persistError = { status: 500, error: error instanceof Error ? error.message : String(error) }
            }
          })
          if (persistError) {
            sendJson(
              res,
              persistError.status,
              persistError.code
                ? { error: persistError.error, code: persistError.code }
                : { error: persistError.error },
            )
            return
          }
        }

        for (const task of prepared) {
          try {
            await dispatchTaskToHarness({
              harnessId,
              task,
              board: nextBoard,
              projectRoot: project.root,
              mode,
              kanbanMode,
              model,
              agent,
              profiles: prefs.executionProfiles,
              locale,
              dryRun: false,
              registry: taskProcesses,
              onLiveStatus: (status, meta) => {
                live.ingest(
                  {
                    status,
                    taskId: task.id,
                    projectId: project.id,
                    harness: meta?.harness ?? harnessId,
                    model: meta?.model,
                  },
                  registry.listProjects(),
                  new Map([[project.id, nextBoard]]),
                )
              },
            })
            resultByID.set(task.id, {
              taskId: task.id,
              title: task.title,
              started: true,
              ...(task.worktreePath ? { worktreePath: task.worktreePath } : {}),
            })
          } catch (error) {
            resultByID.set(task.id, {
              taskId: task.id,
              title: task.title,
              started: false,
              ...(task.worktreePath ? { worktreePath: task.worktreePath } : {}),
              error: error instanceof Error ? error.message : String(error),
            })
          }
        }

        const results = selected
          .map((task) => resultByID.get(task.id))
          .filter((result): result is WaveResult => Boolean(result))
        sendJson(res, 200, { ok: true, dryRun: false, limit, results })
        return
      }

      const dispatchMatch = /^\/tasks\/([^/]+)\/dispatch$/.exec(sub)
      if (method === "POST" && dispatchMatch) {
        const taskId = decodeURIComponent(dispatchMatch[1]!)
        const loaded = await loadProjectBoard(project)
        if (loaded.error) {
          sendJson(res, 422, { error: loaded.error, code: loaded.code })
          return
        }
        const task = loaded.board.tasks.find((item) => item.id === taskId)
        if (!task) {
          sendJson(res, 404, { error: "Task not found." })
          return
        }
        const body = await readJsonBody<{
          harnessId?: unknown
          mode?: unknown
          model?: unknown
          effort?: unknown
          agent?: unknown
          profileId?: unknown
          prompt?: unknown
          dryRun?: unknown
          allowBlocked?: unknown
        }>(req)
        if (typeof body.harnessId !== "string" || !body.harnessId.trim()) {
          sendJson(res, 400, { error: "harnessId is required." })
          return
        }
        const dryRun = body.dryRun === true
        if (!dryRun) {
          const lastRun = taskProcesses.getLogs(taskId).lastRun
          const liveStatus = live.snapshot(loaded.board).tasks[taskId]?.status
          if (
            taskProcesses.hasActive(taskId) ||
            lastRun?.state === "running" ||
            liveStatus === "running"
          ) {
            sendJson(res, 409, {
              error: "Task is already running.",
              code: "task_running",
            })
            return
          }
        }
        const blockers = blockingTasks(loaded.board, task)
        if (blockers.length > 0 && body.allowBlocked !== true && !body.dryRun) {
          sendJson(res, 409, {
            error: `Task is blocked by ${blockers.map((item) => item.title).join(", ")}. Pass allowBlocked: true to override.`,
            code: "task_blocked",
            blockers: blockers.map((item) => ({ id: item.id, title: item.title })),
          })
          return
        }
        const harnessId = body.harnessId
        let mode: DispatchMode | undefined
        if (body.mode !== undefined) {
          if (body.mode !== "terminal" && body.mode !== "headless") {
            sendJson(res, 400, { error: "mode must be 'terminal' or 'headless'." })
            return
          }
          mode = body.mode
        }
        if (body.model !== undefined && typeof body.model !== "string") {
          sendJson(res, 400, { error: "model must be a string." })
          return
        }
        if (body.effort !== undefined && typeof body.effort !== "string") {
          sendJson(res, 400, { error: "effort must be a string." })
          return
        }
        if (body.agent !== undefined && typeof body.agent !== "string") {
          sendJson(res, 400, { error: "agent must be a string." })
          return
        }
        if (body.profileId !== undefined && typeof body.profileId !== "string") {
          sendJson(res, 400, { error: "profileId must be a string." })
          return
        }
        if (body.prompt !== undefined && typeof body.prompt !== "string") {
          sendJson(res, 400, { error: "prompt must be a string." })
          return
        }
        const prefs = registry.getPrefs()
        const locale = resolveLocale(prefs.locale)
        const kanbanMode = effectiveKanbanMode(loaded.board, project, prefs)
        const result = await dispatchTaskToHarness({
          harnessId,
          task,
          board: loaded.board,
          projectRoot: project.root,
          mode,
          kanbanMode,
          model: typeof body.model === "string" ? body.model : undefined,
          effort: typeof body.effort === "string" ? body.effort : undefined,
          agent: typeof body.agent === "string" ? body.agent : undefined,
          profileId: typeof body.profileId === "string" ? body.profileId : undefined,
          prompt: typeof body.prompt === "string" ? body.prompt : undefined,
          profiles: prefs.executionProfiles,
          discoveredOpenCode: prefs.discoveredOpenCode,
          locale,
          dryRun,
          registry: taskProcesses,
          onLiveStatus: (status, meta) => {
            live.ingest(
              {
                status,
                taskId: task.id,
                projectId: project.id,
                harness: meta?.harness ?? harnessId,
                model: meta?.model,
                ...(typeof meta?.pid === "number" ? { pid: meta.pid } : {}),
              },
              registry.listProjects(),
              new Map([[project.id, loaded.board]]),
            )
          },
        })
        await live.flush()
        sendJson(res, 200, { ok: true, ...result })
        return
      }

      const claimReleaseMatch = /^\/claims\/([^/]+)\/release$/.exec(sub)
      if (method === "POST" && claimReleaseMatch) {
        const taskId = decodeURIComponent(claimReleaseMatch[1]!)
        const body = await readJsonBody<{ owner?: unknown }>(req)
        const existing = claims.get(taskId)
        if (!existing || existing.projectID !== project.id) {
          sendJson(res, 200, { released: false })
          return
        }
        const owner = typeof body.owner === "string" && body.owner.trim() ? body.owner.trim() : undefined
        const released = claims.release(taskId, owner)
        sendJson(res, 200, { released })
        return
      }

      const taskDiffMatch = /^\/tasks\/([^/]+)\/diff$/.exec(sub)
      if (method === "GET" && taskDiffMatch) {
        const taskId = decodeURIComponent(taskDiffMatch[1]!)
        const loaded = await loadProjectBoard(project)
        if (loaded.error) {
          sendJson(res, 422, { error: loaded.error, code: loaded.code })
          return
        }
        const task = loaded.board.tasks.find((item) => item.id === taskId)
        if (!task) {
          sendJson(res, 404, { error: "Task not found." })
          return
        }
        const fileParam = url.searchParams.get("file")
        const file = fileParam !== null && fileParam.trim() !== "" ? fileParam : undefined
        if (file !== undefined && file.length > 2048) {
          sendJson(res, 400, { error: "Invalid file path.", code: "invalid_path" })
          return
        }
        const targetDir = task.directory ?? task.worktreePath ?? project.root
        const diff = await getVcsDiff(targetDir, { file })
        sendJson(res, 200, { projectId: project.id, taskId, ...diff })
        return
      }

      const taskLogsMatch = /^\/tasks\/([^/]+)\/logs$/.exec(sub)
      if (method === "GET" && taskLogsMatch) {
        const taskId = decodeURIComponent(taskLogsMatch[1]!)
        const loaded = await loadProjectBoard(project)
        if (loaded.error) {
          sendJson(res, 422, { error: loaded.error, code: loaded.code })
          return
        }
        const task = loaded.board.tasks.find((item) => item.id === taskId)
        if (!task) {
          sendJson(res, 404, { error: "Task not found." })
          return
        }
        const snapshot = taskProcesses.getLogs(taskId)
        sendJson(res, 200, {
          projectId: project.id,
          taskId,
          lines: snapshot.lines,
          lastRun: snapshot.lastRun,
          active: taskProcesses.hasActive(taskId),
        })
        return
      }

      const taskStopMatch = /^\/tasks\/([^/]+)\/stop$/.exec(sub)
      if (method === "POST" && taskStopMatch) {
        const taskId = decodeURIComponent(taskStopMatch[1]!)
        const loaded = await loadProjectBoard(project)
        if (loaded.error) {
          sendJson(res, 422, { error: loaded.error, code: loaded.code })
          return
        }
        const task = loaded.board.tasks.find((item) => item.id === taskId)
        if (!task) {
          sendJson(res, 404, { error: "Task not found." })
          return
        }
        const rawBody = await readJsonBody<{ clearLiveStatus?: unknown } | null>(req)
        const clearLiveStatus = !rawBody || typeof rawBody !== "object" || rawBody.clearLiveStatus !== false
        const stopped = taskProcesses.stop(taskId)
        if (stopped) {
          sendJson(res, 200, { ok: true, taskId, stopped: true, kind: "process" })
          return
        }
        if (clearLiveStatus && live.snapshot(loaded.board).tasks[taskId]?.status === "running") {
          live.ingest(
            {
              status: "idle",
              taskId,
              projectId: project.id,
            },
            registry.listProjects(),
            new Map([[project.id, loaded.board]]),
          )
          await live.flush()
          sendJson(res, 200, { ok: true, taskId, stopped: true, kind: "live", clearedLive: true })
          return
        }
        sendJson(res, 200, { ok: true, taskId, stopped: false, kind: "none" })
        return
      }
    }

    if (method === "GET" && path === "/api/live") {
      const projectId = url.searchParams.get("projectId")
      if (projectId) {
        const project = registry.getProject(projectId)
        if (!project) {
          sendJson(res, 404, { error: "Project not found." })
          return
        }
        const loaded = await loadProjectBoard(project)
        sendJson(res, 200, live.snapshot(loaded.board))
        return
      }
      const projects = registry.listProjects()
      const byProject: Record<string, ReturnType<LiveAggregator["snapshot"]>> = {}
      for (const project of projects) {
        const loaded = await loadProjectBoard(project)
        byProject[project.id] = live.snapshot(loaded.board)
      }
      sendJson(res, 200, { projects: byProject })
      return
    }

    if (method === "POST" && path === "/api/agent/events") {
      const body = await readJsonBody<AgentEventInput>(req)
      if (!body || typeof body.status !== "string" || !["running", "idle", "none"].includes(body.status)) {
        sendJson(res, 400, { error: "status must be 'running', 'idle', or 'none'." })
        return
      }
      const projects = registry.listProjects()
      const boards = new Map<string, Board>()
      for (const project of projects) {
        const loaded = await loadProjectBoard(project)
        boards.set(project.id, loaded.board)
      }
      const result = live.ingest(body, projects, boards)
      if (!result.matched) {
        sendJson(res, 404, { matched: false, error: "No matching task found for event." })
        return
      }
      await live.flush()
      if (result.projectID) {
        const pending = projectWriteChains.get(result.projectID)
        if (pending) await pending
      }
      sendJson(res, 200, result)
      return
    }

    sendJson(res, 404, { error: `Unknown endpoint: ${method} ${path}` })
  }

  const server: Server = createServer((req, res) => {
    void (async () => {
      if (!isAllowedHost(req.headers.host)) {
        sendJson(res, 403, { error: "Forbidden host." })
        return
      }
      if (!isAllowedOrigin(req.headers.origin, req.headers.host)) {
        sendJson(res, 403, { error: "Forbidden cross-origin request." })
        return
      }

      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? host}`)

      if (url.pathname === "/" && url.searchParams.has("token")) {
        const provided = url.searchParams.get("token") ?? ""
        if (!safeEqual(provided, token)) {
          sendText(res, 401, "Invalid session token.")
          return
        }
        res.writeHead(302, {
          Location: "/",
          "Set-Cookie": `${TOKEN_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`,
          "Cache-Control": "no-store",
        })
        res.end()
        return
      }

      if (url.pathname.startsWith("/api/")) {
        await handleApi(req, res, url)
        return
      }

      // Require cookie auth before serving index.html so unauthenticated browsers don't bootstrap.
      if (url.pathname === "/" && !isAuthorized(req, token)) {
        sendText(
          res,
          401,
          "<!doctype html><html><body style='font-family:system-ui;padding:2rem'><h1>Authentication required</h1><p>Open the authenticated URL printed by <code>kanban-agent serve</code>.</p></body></html>",
          "text/html; charset=utf-8",
        )
        return
      }

      await serveStatic(res, url.pathname)
    })().catch((error: unknown) => {
      if (error instanceof DispatchError) {
        sendJson(res, error.status, { error: error.message, code: error.code })
        return
      }
      if (error instanceof GitError) {
        const status =
          error.code === "dirty" || error.code === "branch_exists"
            ? 409
            : error.code === "invalid_branch" || error.code === "invalid_base" || error.code === "invalid_path" || error.code === "not_git" || error.code === "not_worktree"
              ? 400
              : 500
        sendJson(res, status, { error: error.message, code: error.code })
        return
      }
      if (error instanceof SyncError) {
        sendJson(res, error.status, { error: error.message, code: error.code })
        return
      }
      const status = (error as { status?: number }).status ?? 500
      const message = error instanceof Error ? error.message : String(error)
      sendJson(res, status, { error: message })
    })
  })

  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise)
    server.listen(options.port ?? 4310, host, () => {
      server.off("error", rejectPromise)
      resolvePromise()
    })
  })

  const address = server.address()
  if (!address || typeof address === "string") {
    throw new Error("Could not determine bound server port.")
  }
  boundPort = address.port
  boundUrl = `http://${host}:${boundPort}`
  const url = boundUrl
  const authUrl = `${boundUrl}/?token=${encodeURIComponent(token)}`

  if (options.writeRuntimeFile !== false) {
    await writeServerInfo(registry.configDir, {
      url,
      host,
      port: boundPort,
      pid: process.pid,
      token,
      startedAt: Date.now(),
    })
  }

  // Quietly verify staticDir existence check isn't needed until requested
  void existsSync(staticDir)

  return {
    url,
    authUrl,
    host,
    port: boundPort,
    token,
    registry,
    live,
    claims,
    taskProcesses,
    async close() {
      clearInterval(heartbeat)
      for (const client of sseClients) client.end()
      sseClients.clear()
      watcher.close()
      await live.flush()
      live.dispose()
      claims.dispose()
      taskProcesses.dispose()
      await Promise.allSettled([...projectWriteChains.values()])
      if (options.writeRuntimeFile !== false) {
        await removeServerInfo(registry.configDir)
      }
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    },
  }
}
