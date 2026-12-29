import { createInterface } from "node:readline"
import type { Readable, Writable } from "node:stream"
import {
  addTag,
  archiveTask,
  categories,
  createTask,
  defaultBoard,
  deleteTag,
  effectiveKanbanMode,
  generateBranch,
  isBoardLike,
  moveTask,
  newID,
  normalizeApprovalStatus,
  normalizeBrandProfile,
  rejectTaskForFixes,
  restoreTask,
  setBrandProfile,
  tagsOf,
  updateTag,
  updateTask,
  VALID_APPROVAL_STATUSES,
} from "../shared/board.ts"
import { renderTaskBriefMarkdown } from "../shared/brief.ts"
import { resolveLocale } from "../shared/i18n.ts"
import { matchesQuery, matchesTags } from "../shared/select.ts"
import { buildClientSummary, renderClientSummaryMarkdown, summaryFileName } from "../shared/summary.ts"
import type {
  AgentEventInput,
  Board,
  Locale,
  RegisteredProject,
  TagRole,
  Task,
  TodoItem,
  WorktreeMode,
} from "../shared/types.ts"
import { readBoardFile, scopeProjectBoard, writeBoardFile } from "../server/board-file.ts"
import { createWorktree, getVcsChanges, isGitRepo } from "../server/git.ts"
import { ProjectRegistry, resolveConfigDir, resolveDataDir } from "../server/registry.ts"
import { readServerInfo, type ServerRuntimeInfo } from "../server/security.ts"

const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2024-11-05", "2025-03-26", "2025-06-18"])
const DEFAULT_PROTOCOL_VERSION = "2025-03-26"
const SERVER_VERSION = "0.1.0"

export const MCP_DEFAULT_INSTRUCTIONS = [
  "Default Multi-Agent Workflow (Plan -> Execute in Parallel -> QA):",
  "1. Column contract:",
  "   - backlog: planned cards with clear prompt, manualTodos checklist, target files, and blockedBy dependencies.",
  "   - in-progress: active work with a TTL claim (claim_next_task) running in an isolated git worktree.",
  "   - qa: verified work (tests/build passing) awaiting human review and merge; never skip straight to done on critical tasks.",
  "   - done: merged to main; moving a card to done automatically unblocks dependent cards.",
  "   - Rejecting QA: use reject_task when a reviewed card needs changes; it records feedback, appends a pending checklist, sets approvalStatus=changes_requested, and returns the card to backlog.",
  "2. Standard 5-step execution loop for any harness:",
  "   (a) Call claim_next_task to acquire the next unblocked card without colliding with other agents.",
  "   (b) Call move_task to in-progress and report_task_status(status: 'running', harness, model).",
  "   (c) Execute in an isolated git worktree (makeWorktree: true when running 2+ agents concurrently) and run quality gates (typecheck, tests, build).",
  "   (d) Update manualTodos via update_task, commit on the card branch, move_task to qa, and report_task_status(status: 'idle').",
  "   (e) Call release_task_claim.",
  "3. Concurrency & safety: never delete git branches or legacy task.directory folders, chain overlapping hot files via blockedBy, and keep kanban-board.json v1-compatible.",
].join("\n")

type JsonRpcRequest = {
  jsonrpc: "2.0"
  id?: string | number | null
  method: string
  params?: Record<string, unknown>
}

export type McpServerOptions = {
  input?: Readable
  output?: Writable
  configDir?: string
  dataDir?: string
  serverInfo?: ServerRuntimeInfo
}

export const MCP_TOOLS = [
  {
    name: "get_server_status",
    description:
      "Check whether the local kanban-agent web server is running and return its URL, port, project count, and start command.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_projects",
    description: "List local projects registered in kanban-agent.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_tasks",
    description: "List tasks in a registered project's kanban-board.json.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Registered project ID." },
        categoryId: { type: "string", description: "Optional column ID filter." },
        query: { type: "string", description: "Optional case-insensitive text search." },
        tagIds: { type: "array", items: { type: "string" }, description: "Optional AND tag ID filter." },
        includeArchived: { type: "boolean", description: "Include archived tasks when true." },
      },
      required: ["projectId"],
      additionalProperties: false,
    },
  },
  {
    name: "get_task",
    description: "Fetch full details for a single task including live state and git changes if available.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        taskId: { type: "string" },
      },
      required: ["projectId", "taskId"],
      additionalProperties: false,
    },
  },
  {
    name: "create_task",
    description: "Create a task card, optionally creating a real git branch worktree or detached worktree.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        title: { type: "string" },
        branch: { type: "string", description: "Optional branch name; auto-generated in full mode or left empty in simple mode." },
        baseBranch: { type: "string", description: "Optional base git ref." },
        categoryId: { type: "string", description: "Optional column ID; defaults to first column." },
        notes: { type: "string" },
        prompt: { type: "string" },
        harness: { type: "string" },
        model: { type: "string" },
        externalUrl: { type: "string" },
        revision: { type: "string", description: "Optional revision label (e.g. R00, R01, As Built)." },
        dueDate: { type: "string", description: "Optional due date in YYYY-MM-DD format." },
        assignee: { type: "string", description: "Optional person or team responsible for this task." },
        approvalStatus: { type: "string", enum: [...VALID_APPROVAL_STATUSES], description: "Optional approval status." },
        blockedBy: { type: "array", items: { type: "string" }, description: "Optional same-project task IDs that must reach the final stage first." },
        directory: { type: "string", description: "Optional existing project files folder (never deleted)." },
        tagIds: { type: "array", items: { type: "string" } },
        makeWorktree: { type: "boolean" },
        worktreeMode: { type: "string", enum: ["branch", "detached"] },
      },
      required: ["projectId", "title"],
      additionalProperties: false,
    },
  },
  {
    name: "update_task",
    description:
      "Update a task's title, notes, prompt, harness, model, link, revision, dueDate, assignee, approvalStatus, blockedBy, directory, column, tags, or manualTodos.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        taskId: { type: "string" },
        title: { type: "string" },
        notes: { type: "string" },
        prompt: { type: "string" },
        harness: { type: "string" },
        model: { type: "string" },
        externalUrl: { type: "string" },
        revision: { type: "string", description: "Optional revision label (e.g. R00, R01, As Built)." },
        dueDate: { type: "string", description: "Optional due date in YYYY-MM-DD format." },
        assignee: { type: "string", description: "Optional person or team responsible for this task." },
        approvalStatus: { type: "string", enum: ["", ...VALID_APPROVAL_STATUSES], description: "Optional approval status; pass empty string to clear." },
        blockedBy: { type: "array", items: { type: "string" }, description: "Optional same-project task IDs that must reach the final stage first." },
        directory: { type: "string", description: "Optional existing project files folder (never deleted)." },
        categoryId: { type: "string" },
        tagIds: { type: "array", items: { type: "string" } },
        manualTodos: {
          type: "array",
          items: {
            type: "object",
            properties: {
              content: { type: "string" },
              status: { type: "string", enum: ["pending", "in_progress", "completed"] },
              completed: { type: "boolean" },
            },
            required: ["content"],
          },
        },
      },
      required: ["projectId", "taskId"],
      additionalProperties: false,
    },
  },
  {
    name: "move_task",
    description: "Move a task to another column and/or position index.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        taskId: { type: "string" },
        categoryId: { type: "string" },
        index: { type: "number" },
      },
      required: ["projectId", "taskId", "categoryId"],
      additionalProperties: false,
    },
  },
  {
    name: "reject_task",
    description:
      "Reject a QA task and return it for fixes: sets approvalStatus to changes_requested, appends QA feedback and checklist items to notes and prompt, adds pending manualTodos, and moves the card to the target column (default first column).",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        taskId: { type: "string" },
        feedback: { type: "string", description: "QA feedback explaining what must be fixed." },
        checklistItems: {
          type: "array",
          items: { type: "string" },
          description: "Optional fix checklist items; each is appended as an unchecked manual todo.",
        },
        targetCategoryId: {
          type: "string",
          description: "Optional destination column ID (defaults to the first column).",
        },
      },
      required: ["projectId", "taskId", "feedback"],
      additionalProperties: false,
    },
  },
  {
    name: "archive_task",
    description: "Archive or restore a task card.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        taskId: { type: "string" },
        archived: { type: "boolean", description: "Defaults to true; pass false to restore." },
      },
      required: ["projectId", "taskId"],
      additionalProperties: false,
    },
  },
  {
    name: "report_task_status",
    description: "Report live agent status (running/idle/none), cost, subagents, and todos to the running browser UI.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["running", "idle", "none"] },
        taskId: { type: "string" },
        projectId: { type: "string" },
        cwd: { type: "string", description: "Working directory used to match a task if taskId is omitted." },
        harness: { type: "string" },
        model: { type: "string" },
        sessionId: { type: "string" },
        sessionTitle: { type: "string" },
        cost: { type: "number" },
        todos: { type: "array", items: { type: "object" } },
        subagents: { type: "array", items: { type: "object" } },
      },
      required: ["status"],
      additionalProperties: false,
    },
  },
  {
    name: "export_task_brief",
    description:
      "Export a self-contained Markdown brief for a task (metadata, blockers, notes, checklist, prompt, and git diff summary) ready to paste into any model or CLI.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        taskId: { type: "string" },
        locale: { type: "string", enum: ["en", "pt-BR"], description: "Optional locale override." },
      },
      required: ["projectId", "taskId"],
      additionalProperties: false,
    },
  },
  {
    name: "claim_next_task",
    description:
      "Atomically claim the next eligible, unblocked task with a TTL lock on the running kanban-agent server.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        categoryId: { type: "string", description: "Optional column ID filter." },
        tagIds: { type: "array", items: { type: "string" }, description: "Optional AND tag ID filter." },
        owner: { type: "string", description: "Agent or worker owner identifier." },
        harness: { type: "string" },
        model: { type: "string" },
        ttlMs: { type: "number", description: "Optional lock TTL in milliseconds (default 15m)." },
      },
      required: ["projectId"],
      additionalProperties: false,
    },
  },
  {
    name: "release_task_claim",
    description: "Release an active TTL claim lock on a task via the running kanban-agent server.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        taskId: { type: "string" },
        owner: { type: "string", description: "Optional owner check; only releases if matching." },
      },
      required: ["projectId", "taskId"],
      additionalProperties: false,
    },
  },
  {
    name: "set_brand_profile",
    description:
      "Configure or clear a project's brand identity (studio name, subtitle, logo URL, colors, client/project name, footer) used in client-facing PDF/print and Markdown summaries. Usable by any MCP harness (OpenCode, Claude Code, Codex, Gemini CLI, Cursor, Antigravity, custom).",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Registered project ID." },
        name: { type: "string", description: "Studio or company name." },
        subtitle: { type: "string", description: "Subtitle or tagline." },
        logoUrl: { type: "string", description: "Safe https://, http://, or base64 data:image/* URI." },
        primaryColor: { type: "string", description: "Hex primary color (e.g. #1e3a5f)." },
        secondaryColor: { type: "string", description: "Hex secondary color (e.g. #c9a227)." },
        clientName: { type: "string", description: "Client or project name shown on the report." },
        footerText: { type: "string", description: "Footer or contact text." },
        clear: { type: "boolean", description: "Set true to clear the project's brand profile." },
      },
      required: ["projectId"],
      additionalProperties: false,
    },
  },
  {
    name: "manage_tags",
    description:
      "List, add, update, or delete project tags, including primary/auxiliary role and clientVisible flag. Usable by any MCP harness (OpenCode, Claude Code, Codex, Gemini CLI, Cursor, Antigravity, custom).",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Registered project ID." },
        action: {
          type: "string",
          enum: ["list", "add", "update", "delete"],
          description: "Tag operation to perform.",
        },
        tagId: { type: "string", description: "Tag ID (required for update and delete)." },
        name: { type: "string", description: "Tag display name (required for add, optional for update)." },
        color: { type: "string", description: "Optional hex color (e.g. #5b8def)." },
        role: {
          type: "string",
          enum: ["primary", "auxiliary"],
          description: "Optional tag role (primary or auxiliary; omitted/auxiliary is v1 default).",
        },
        clientVisible: {
          type: "boolean",
          description: "Whether the tag is visible in client-facing summaries (defaults to true).",
        },
      },
      required: ["projectId", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "get_client_summary",
    description:
      "Generate a client-facing project summary with structured metrics (KPIs, stages, disciplines, checklist progress) and rendered Markdown. Usable by any MCP harness.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Registered project ID." },
        locale: { type: "string", enum: ["en", "pt-BR"], description: "Optional locale override." },
        includeArchived: { type: "boolean", description: "Include archived tasks when true." },
        includeEmptyStages: { type: "boolean", description: "Include stages with zero tasks (default true)." },
        includeNotes: { type: "boolean", description: "Include task notes in output (default true)." },
        includeChecklistItems: { type: "boolean", description: "Include checklist items in output (default true)." },
        uniquePrimaryTag: {
          type: "boolean",
          description: "Count each task only under its first client-visible primary tag (or first visible tag).",
        },
        tagIds: { type: "array", items: { type: "string" }, description: "Optional AND tag ID filter." },
      },
      required: ["projectId"],
      additionalProperties: false,
    },
  },
  {
    name: "list_task_templates",
    description: "List reusable task templates configured on a project's board. Usable by any MCP harness.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Registered project ID." },
      },
      required: ["projectId"],
      additionalProperties: false,
    },
  },
] as const

async function callServer<T>(
  info: ServerRuntimeInfo | undefined,
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
  timeoutMs = 8000,
): Promise<{ ok: true; data: T } | { ok: false; offline: boolean; error: string }> {
  if (!info) return { ok: false, offline: true, error: "Server is not running." }
  try {
    const res = await fetch(`${info.url}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${info.token}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...extraHeaders,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    })
    const payload = (await res.json().catch(() => ({}))) as { error?: string }
    if (!res.ok) {
      return { ok: false, offline: false, error: payload.error || `HTTP ${res.status}` }
    }
    return { ok: true, data: payload as T }
  } catch (error) {
    return {
      ok: false,
      offline: true,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export class KanbanMcpHandler {
  private readonly configDir: string
  private readonly dataDir: string
  private readonly explicitServerInfo?: ServerRuntimeInfo

  constructor(options?: Pick<McpServerOptions, "configDir" | "dataDir" | "serverInfo">) {
    this.configDir = resolveConfigDir(options?.configDir)
    this.dataDir = resolveDataDir(options?.dataDir)
    this.explicitServerInfo = options?.serverInfo
  }

  private async runtimeInfo(): Promise<ServerRuntimeInfo | undefined> {
    if (this.explicitServerInfo) return this.explicitServerInfo
    return readServerInfo(this.configDir)
  }

  private async loadRegistry(): Promise<ProjectRegistry> {
    const registry = new ProjectRegistry({ configDir: this.configDir, dataDir: this.dataDir })
    await registry.load()
    return registry
  }

  private async getProjects(): Promise<RegisteredProject[]> {
    const info = await this.runtimeInfo()
    const remote = await callServer<{ projects: RegisteredProject[] }>(info, "GET", "/api/projects")
    if (remote.ok) return remote.data.projects
    const registry = await this.loadRegistry()
    return registry.listProjects()
  }

  private async getBoard(project: RegisteredProject): Promise<{ board: Board; etag?: string }> {
    const info = await this.runtimeInfo()
    const remote = await callServer<{ board: Board; etag: string }>(
      info,
      "GET",
      `/api/projects/${encodeURIComponent(project.id)}/board`,
    )
    if (remote.ok) return { board: remote.data.board, etag: remote.data.etag }

    const file = await readBoardFile(project.root)
    if (!file.ok) return { board: defaultBoard() }
    const parsed: unknown = JSON.parse(file.json)
    if (!isBoardLike(parsed)) return { board: defaultBoard() }
    return { board: scopeProjectBoard(parsed, project) }
  }

  private async saveBoard(project: RegisteredProject, board: Board, etag?: string): Promise<Board> {
    const info = await this.runtimeInfo()
    const remote = await callServer<{ board: Board }>(
      info,
      "PUT",
      `/api/projects/${encodeURIComponent(project.id)}/board`,
      { board },
      etag ? { "If-Match": etag } : undefined,
    )
    if (remote.ok) return remote.data.board
    if (!remote.offline) throw new Error(remote.error)

    const normalized = scopeProjectBoard(board, project)
    const written = await writeBoardFile(project.root, JSON.stringify(normalized, null, 2) + "\n", "board")
    if (!written.ok) throw new Error(written.message)
    return normalized
  }

  private async requireProject(projectId: string): Promise<RegisteredProject> {
    const projects = await this.getProjects()
    const found = projects.find((project) => project.id === projectId)
    if (!found) throw new Error(`Project not registered: ${projectId}`)
    return found
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    switch (name) {
      case "get_server_status": {
        const info = await this.runtimeInfo()
        let running = false
        let url: string | null = null
        let port: number | null = null
        if (info) {
          const health = await callServer<{ ok?: boolean; url?: string; port?: number }>(
            info,
            "GET",
            "/api/health",
            undefined,
            undefined,
            1500,
          )
          if (health.ok && health.data.ok === true) {
            running = true
            url = typeof health.data.url === "string" ? health.data.url : info.url
            port = typeof health.data.port === "number" ? health.data.port : info.port
          }
        }
        let projectCount: number
        if (running) {
          const remote = await callServer<{ projects: RegisteredProject[] }>(info, "GET", "/api/projects")
          projectCount = remote.ok ? remote.data.projects.length : (await this.loadRegistry()).listProjects().length
        } else {
          projectCount = (await this.loadRegistry()).listProjects().length
        }
        return {
          running,
          url,
          port,
          projectCount,
          startCommand: "kanban-agent open",
        }
      }

      case "list_projects": {
        const projects = await this.getProjects()
        return { projects }
      }

      case "list_tasks": {
        const project = await this.requireProject(String(args.projectId ?? ""))
        const { board } = await this.getBoard(project)
        const includeArchived = Boolean(args.includeArchived)
        const categoryId = typeof args.categoryId === "string" ? args.categoryId : undefined
        const query = typeof args.query === "string" ? args.query : ""
        const tagIds = Array.isArray(args.tagIds) ? args.tagIds.filter((id): id is string => typeof id === "string") : []
        const tasks = board.tasks.filter((task) => {
          if (!includeArchived && task.archived) return false
          if (categoryId && task.categoryID !== categoryId) return false
          if (!matchesQuery(task, query)) return false
          if (!matchesTags(task, tagIds)) return false
          return true
        })
        return {
          project,
          categories: categories(board, project.id),
          tags: board.tags ?? [],
          tasks,
        }
      }

      case "get_task": {
        const project = await this.requireProject(String(args.projectId ?? ""))
        const taskId = String(args.taskId ?? "")
        const { board } = await this.getBoard(project)
        const task = board.tasks.find((item) => item.id === taskId)
        if (!task) throw new Error(`Task not found: ${taskId}`)
        const info = await this.runtimeInfo()
        const liveRes = await callServer<{ tasks: Record<string, unknown> }>(
          info,
          "GET",
          `/api/live?projectId=${encodeURIComponent(project.id)}`,
        )
        const changes =
          effectiveKanbanMode(board, project) === "simple"
            ? undefined
            : await getVcsChanges(task.directory ?? task.worktreePath ?? project.root).catch(() => undefined)
        return {
          task,
          live: liveRes.ok ? (liveRes.data.tasks[task.id] ?? null) : null,
          changes: changes ?? null,
        }
      }

      case "create_task": {
        const project = await this.requireProject(String(args.projectId ?? ""))
        const title = typeof args.title === "string" ? args.title.trim() : ""
        if (!title) throw new Error("title is required.")
        const { board, etag } = await this.getBoard(project)
        const mode = effectiveKanbanMode(board, project)
        const makeWorktree = Boolean(args.makeWorktree)
        const rawBranch = typeof args.branch === "string" ? args.branch.trim() : ""
        const isSimpleNoBranch = mode === "simple" && !rawBranch && !makeWorktree
        const branch = isSimpleNoBranch ? "" : rawBranch || generateBranch()
        const baseBranch = typeof args.baseBranch === "string" ? args.baseBranch.trim() || undefined : undefined
        const worktreeMode: WorktreeMode = args.worktreeMode === "detached" ? "detached" : "branch"

        let worktreePath: string | undefined
        if (makeWorktree) {
          const info = await this.runtimeInfo()
          const remoteWt = await callServer<{ worktreePath: string }>(
            info,
            "POST",
            `/api/projects/${encodeURIComponent(project.id)}/worktrees`,
            { branch, baseBranch, mode: worktreeMode },
          )
          if (remoteWt.ok) {
            worktreePath = remoteWt.data.worktreePath
          } else if (!remoteWt.offline) {
            throw new Error(remoteWt.error)
          } else {
            if (!(await isGitRepo(project.root))) {
              throw new Error("Project is not a git repository.")
            }
            const created = await createWorktree(project.root, {
              branch,
              baseBranch,
              mode: worktreeMode,
              dataDir: this.dataDir,
            })
            worktreePath = created.worktreePath
          }
        }

        const cols = categories(board, project.id)
        const categoryID =
          typeof args.categoryId === "string" && cols.some((c) => c.id === args.categoryId)
            ? args.categoryId
            : (cols[0]?.id ?? "todo")
        const id = newID("task")
        const nextBoard = createTask(board, {
          id,
          title,
          branch,
          allowEmptyBranch: isSimpleNoBranch,
          baseBranch,
          projectID: project.id,
          projectRoot: project.root,
          projectName: project.name,
          categoryID,
          worktreePath,
          worktreeMode: worktreePath ? worktreeMode : undefined,
          notes: typeof args.notes === "string" ? args.notes : undefined,
          prompt: typeof args.prompt === "string" ? args.prompt : undefined,
          harness: typeof args.harness === "string" ? args.harness : undefined,
          model: typeof args.model === "string" ? args.model : undefined,
          externalUrl: typeof args.externalUrl === "string" ? args.externalUrl : undefined,
          revision: typeof args.revision === "string" ? args.revision : undefined,
          dueDate: typeof args.dueDate === "string" ? args.dueDate : undefined,
          assignee: typeof args.assignee === "string" ? args.assignee : undefined,
          approvalStatus: normalizeApprovalStatus(args.approvalStatus),
          blockedBy: Array.isArray(args.blockedBy) ? args.blockedBy.filter((item): item is string => typeof item === "string") : undefined,
          directory: typeof args.directory === "string" ? args.directory : undefined,
          tagIDs: Array.isArray(args.tagIds) ? args.tagIds.filter((t): t is string => typeof t === "string") : undefined,
        })
        const saved = await this.saveBoard(project, nextBoard, etag)
        return { task: saved.tasks.find((item) => item.id === id) }
      }

      case "update_task": {
        const project = await this.requireProject(String(args.projectId ?? ""))
        const taskId = String(args.taskId ?? "")
        const { board, etag } = await this.getBoard(project)
        if (!board.tasks.some((item) => item.id === taskId)) throw new Error(`Task not found: ${taskId}`)
        const manualTodos = Array.isArray(args.manualTodos)
          ? (args.manualTodos as TodoItem[])
          : undefined
        const nextBoard = updateTask(board, taskId, {
          title: typeof args.title === "string" ? args.title : undefined,
          notes: typeof args.notes === "string" ? args.notes : undefined,
          prompt: typeof args.prompt === "string" ? args.prompt : undefined,
          harness: typeof args.harness === "string" ? args.harness : undefined,
          model: typeof args.model === "string" ? args.model : undefined,
          externalUrl: typeof args.externalUrl === "string" ? args.externalUrl : undefined,
          revision: typeof args.revision === "string" ? args.revision : undefined,
          dueDate: typeof args.dueDate === "string" ? args.dueDate : undefined,
          assignee: typeof args.assignee === "string" ? args.assignee : undefined,
          approvalStatus:
            args.approvalStatus === ""
              ? ""
              : normalizeApprovalStatus(args.approvalStatus),
          blockedBy: Array.isArray(args.blockedBy) ? args.blockedBy.filter((item): item is string => typeof item === "string") : undefined,
          directory: typeof args.directory === "string" ? args.directory : undefined,
          categoryID: typeof args.categoryId === "string" ? args.categoryId : undefined,
          tagIDs: Array.isArray(args.tagIds) ? args.tagIds.filter((t): t is string => typeof t === "string") : undefined,
          manualTodos,
        })
        const saved = await this.saveBoard(project, nextBoard, etag)
        return { task: saved.tasks.find((item) => item.id === taskId) }
      }

      case "move_task": {
        const project = await this.requireProject(String(args.projectId ?? ""))
        const taskId = String(args.taskId ?? "")
        const categoryId = String(args.categoryId ?? "")
        const { board, etag } = await this.getBoard(project)
        const task: Task | undefined = board.tasks.find((item) => item.id === taskId)
        if (!task) throw new Error(`Task not found: ${taskId}`)
        const index = typeof args.index === "number" && Number.isFinite(args.index) ? args.index : Number.MAX_SAFE_INTEGER
        const nextBoard = moveTask(board, taskId, categoryId, index)
        const saved = await this.saveBoard(project, nextBoard, etag)
        return { task: saved.tasks.find((item) => item.id === taskId) }
      }

      case "reject_task": {
        const project = await this.requireProject(String(args.projectId ?? ""))
        const taskId = String(args.taskId ?? "")
        const feedback = typeof args.feedback === "string" ? args.feedback.trim() : ""
        if (!feedback) throw new Error("feedback is required.")
        const { board, etag } = await this.getBoard(project)
        if (!board.tasks.some((item) => item.id === taskId)) throw new Error(`Task not found: ${taskId}`)
        const checklistItems = Array.isArray(args.checklistItems)
          ? args.checklistItems.filter((item): item is string => typeof item === "string")
          : undefined
        const targetCategoryID =
          typeof args.targetCategoryId === "string" && args.targetCategoryId.trim()
            ? args.targetCategoryId.trim()
            : undefined
        const nextBoard = rejectTaskForFixes(board, taskId, {
          feedback,
          checklistItems,
          targetCategoryID,
        })
        const saved = await this.saveBoard(project, nextBoard, etag)
        return { task: saved.tasks.find((item) => item.id === taskId) }
      }

      case "archive_task": {
        const project = await this.requireProject(String(args.projectId ?? ""))
        const taskId = String(args.taskId ?? "")
        const shouldArchive = args.archived !== false
        const { board, etag } = await this.getBoard(project)
        if (!board.tasks.some((item) => item.id === taskId)) throw new Error(`Task not found: ${taskId}`)
        const nextBoard = shouldArchive ? archiveTask(board, taskId) : restoreTask(board, taskId)
        const saved = await this.saveBoard(project, nextBoard, etag)
        return { task: saved.tasks.find((item) => item.id === taskId) }
      }

      case "report_task_status": {
        const info = await this.runtimeInfo()
        const body: AgentEventInput = {
          status: args.status as AgentEventInput["status"],
          taskId: typeof args.taskId === "string" ? args.taskId : undefined,
          projectId: typeof args.projectId === "string" ? args.projectId : undefined,
          cwd: typeof args.cwd === "string" ? args.cwd : undefined,
          harness: typeof args.harness === "string" ? args.harness : undefined,
          model: typeof args.model === "string" ? args.model : undefined,
          sessionId: typeof args.sessionId === "string" ? args.sessionId : undefined,
          sessionTitle: typeof args.sessionTitle === "string" ? args.sessionTitle : undefined,
          cost: typeof args.cost === "number" ? args.cost : undefined,
          todos: Array.isArray(args.todos) ? args.todos : undefined,
          subagents: Array.isArray(args.subagents) ? (args.subagents as AgentEventInput["subagents"]) : undefined,
        }
        const remote = await callServer(info, "POST", "/api/agent/events", body)
        if (remote.ok) return remote.data
        if (remote.offline) {
          return { matched: false, offline: true, note: "kanban-agent serve is not running; live status was not delivered." }
        }
        throw new Error(remote.error)
      }

      case "export_task_brief": {
        const project = await this.requireProject(String(args.projectId ?? ""))
        const taskId = String(args.taskId ?? "")
        const { board } = await this.getBoard(project)
        const task = board.tasks.find((item) => item.id === taskId)
        if (!task) throw new Error(`Task not found: ${taskId}`)
        const mode = effectiveKanbanMode(board, project)
        let locale: Locale
        if (args.locale === "en" || args.locale === "pt-BR") {
          locale = args.locale
        } else {
          const registry = await this.loadRegistry()
          locale = resolveLocale(registry.getPrefs().locale)
        }
        const vcsSummary =
          mode === "full"
            ? await getVcsChanges(task.directory ?? task.worktreePath ?? project.root).catch(() => null)
            : null
        const markdown = renderTaskBriefMarkdown(board, task, { locale, mode, vcsSummary })
        return { taskId: task.id, markdown }
      }

      case "claim_next_task": {
        const projectId = String(args.projectId ?? "")
        if (!projectId) throw new Error("projectId is required.")
        const info = await this.runtimeInfo()
        const body = {
          ...(typeof args.categoryId === "string" ? { categoryId: args.categoryId } : {}),
          ...(Array.isArray(args.tagIds) ? { tagIds: args.tagIds } : {}),
          ...(typeof args.owner === "string" ? { owner: args.owner } : {}),
          ...(typeof args.harness === "string" ? { harness: args.harness } : {}),
          ...(typeof args.model === "string" ? { model: args.model } : {}),
          ...(typeof args.ttlMs === "number" ? { ttlMs: args.ttlMs } : {}),
        }
        const remote = await callServer(
          info,
          "POST",
          `/api/projects/${encodeURIComponent(projectId)}/claims/next`,
          body,
        )
        if (remote.ok) return remote.data
        if (remote.offline) {
          return {
            claimed: false,
            task: null,
            claim: null,
            offline: true,
            note: "kanban-agent serve is not running; task claim queue requires the live server.",
          }
        }
        throw new Error(remote.error)
      }

      case "release_task_claim": {
        const projectId = String(args.projectId ?? "")
        const taskId = String(args.taskId ?? "")
        if (!projectId || !taskId) throw new Error("projectId and taskId are required.")
        const info = await this.runtimeInfo()
        const body = {
          ...(typeof args.owner === "string" ? { owner: args.owner } : {}),
        }
        const remote = await callServer(
          info,
          "POST",
          `/api/projects/${encodeURIComponent(projectId)}/claims/${encodeURIComponent(taskId)}/release`,
          body,
        )
        if (remote.ok) return remote.data
        if (remote.offline) {
          return {
            released: false,
            offline: true,
            note: "kanban-agent serve is not running; task claim queue requires the live server.",
          }
        }
        throw new Error(remote.error)
      }

      case "set_brand_profile": {
        const project = await this.requireProject(String(args.projectId ?? ""))
        const { board, etag } = await this.getBoard(project)
        const nextBoard =
          args.clear === true
            ? setBrandProfile(board, null)
            : setBrandProfile(
                board,
                normalizeBrandProfile({
                  ...(board.brandProfile ?? {}),
                  ...(typeof args.name === "string" ? { name: args.name } : {}),
                  ...(typeof args.subtitle === "string" ? { subtitle: args.subtitle } : {}),
                  ...(typeof args.logoUrl === "string" ? { logoUrl: args.logoUrl } : {}),
                  ...(typeof args.primaryColor === "string" ? { primaryColor: args.primaryColor } : {}),
                  ...(typeof args.secondaryColor === "string" ? { secondaryColor: args.secondaryColor } : {}),
                  ...(typeof args.clientName === "string" ? { clientName: args.clientName } : {}),
                  ...(typeof args.footerText === "string" ? { footerText: args.footerText } : {}),
                }),
              )
        const saved = await this.saveBoard(project, nextBoard, etag)
        return { projectId: project.id, brandProfile: saved.brandProfile ?? null }
      }

      case "manage_tags": {
        const project = await this.requireProject(String(args.projectId ?? ""))
        const action = typeof args.action === "string" ? args.action : ""
        const parseRole = (value: unknown): TagRole | undefined => {
          if (value === undefined) return undefined
          if (value === "primary" || value === "auxiliary") return value
          throw new Error(`Invalid tag role: ${String(value)}. Expected primary or auxiliary.`)
        }
        const { board, etag } = await this.getBoard(project)

        if (action === "list") {
          return { projectId: project.id, tags: tagsOf(board, project.id) }
        }

        if (action === "add") {
          const name = typeof args.name === "string" ? args.name.trim() : ""
          if (!name) throw new Error("name is required.")
          const color = typeof args.color === "string" ? args.color : undefined
          const role = parseRole(args.role)
          const existingIds = new Set(tagsOf(board, project.id).map((tag) => tag.id))
          let nextBoard = addTag(board, project.id, name, color, role)
          const created = tagsOf(nextBoard, project.id).find((tag) => !existingIds.has(tag.id))
          if (created && args.clientVisible === false) {
            nextBoard = updateTag(nextBoard, project.id, created.id, { clientVisible: false })
          }
          const saved = await this.saveBoard(project, nextBoard, etag)
          const savedTags = tagsOf(saved, project.id)
          const savedTag = created ? savedTags.find((tag) => tag.id === created.id) : savedTags.at(-1)
          return { projectId: project.id, tag: savedTag ?? null, tags: savedTags }
        }

        if (action === "update") {
          const tagId = typeof args.tagId === "string" ? args.tagId.trim() : ""
          if (!tagId) throw new Error("tagId is required.")
          if (!tagsOf(board, project.id).some((tag) => tag.id === tagId)) {
            throw new Error(`Tag not found: ${tagId}`)
          }
          const role = parseRole(args.role)
          const nextBoard = updateTag(board, project.id, tagId, {
            name: typeof args.name === "string" ? args.name : undefined,
            color: typeof args.color === "string" ? args.color : undefined,
            role,
            clientVisible: typeof args.clientVisible === "boolean" ? args.clientVisible : undefined,
          })
          const saved = await this.saveBoard(project, nextBoard, etag)
          const savedTags = tagsOf(saved, project.id)
          return {
            projectId: project.id,
            tag: savedTags.find((tag) => tag.id === tagId) ?? null,
            tags: savedTags,
          }
        }

        if (action === "delete") {
          const tagId = typeof args.tagId === "string" ? args.tagId.trim() : ""
          if (!tagId) throw new Error("tagId is required.")
          if (!tagsOf(board, project.id).some((tag) => tag.id === tagId)) {
            throw new Error(`Tag not found: ${tagId}`)
          }
          const nextBoard = deleteTag(board, project.id, tagId)
          const saved = await this.saveBoard(project, nextBoard, etag)
          return { projectId: project.id, deletedTagId: tagId, tags: tagsOf(saved, project.id) }
        }

        throw new Error(`Invalid action: ${action}. Expected list, add, update, or delete.`)
      }

      case "get_client_summary": {
        const project = await this.requireProject(String(args.projectId ?? ""))
        const { board } = await this.getBoard(project)
        const mode = effectiveKanbanMode(board, project)
        let locale: Locale
        if (args.locale === "en" || args.locale === "pt-BR") {
          locale = args.locale
        } else {
          const registry = await this.loadRegistry()
          locale = resolveLocale(registry.getPrefs().locale)
        }
        const includeArchived = args.includeArchived === true
        const includeEmptyStages = args.includeEmptyStages !== false
        const includeNotes = args.includeNotes !== false
        const includeChecklistItems = args.includeChecklistItems !== false
        const uniquePrimaryTag = args.uniquePrimaryTag === true
        const tagIDs = Array.isArray(args.tagIds)
          ? args.tagIds.filter((id): id is string => typeof id === "string")
          : undefined
        const report = buildClientSummary(board, project.id, {
          projectName: project.name,
          mode,
          locale,
          includeArchived,
          includeEmptyStages,
          includeNotes,
          includeChecklistItems,
          uniquePrimaryTag,
          tagIDs,
        })
        const markdown = renderClientSummaryMarkdown(report, {
          includeEmptyStages,
          includeNotes,
          includeChecklistItems,
        })
        return {
          projectId: project.id,
          fileName: summaryFileName(project.name, report.generatedDate, locale),
          report,
          markdown,
        }
      }

      case "list_task_templates": {
        const project = await this.requireProject(String(args.projectId ?? ""))
        const { board } = await this.getBoard(project)
        return { projectId: project.id, templates: board.taskTemplates ?? [] }
      }

      default:
        throw new Error(`Unknown tool: ${name}`)
    }
  }

  async handleMessage(msg: JsonRpcRequest): Promise<Record<string, unknown> | undefined> {
    if (!msg || typeof msg.method !== "string") return undefined
    const isNotification = msg.id === undefined

    if (msg.method === "notifications/initialized" || msg.method === "notifications/cancelled") {
      return undefined
    }

    if (msg.method === "initialize") {
      const requested = typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : DEFAULT_PROTOCOL_VERSION
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : DEFAULT_PROTOCOL_VERSION
      return {
        jsonrpc: "2.0",
        id: msg.id ?? null,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "kanban-agent", version: SERVER_VERSION },
          instructions: MCP_DEFAULT_INSTRUCTIONS,
        },
      }
    }

    if (msg.method === "ping") {
      return { jsonrpc: "2.0", id: msg.id ?? null, result: {} }
    }

    if (msg.method === "tools/list") {
      return { jsonrpc: "2.0", id: msg.id ?? null, result: { tools: MCP_TOOLS } }
    }

    if (msg.method === "tools/call") {
      const params = msg.params ?? {}
      const name = typeof params.name === "string" ? params.name : ""
      const args =
        params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {}
      try {
        const result = await this.callTool(name, args)
        if (isNotification) return undefined
        return {
          jsonrpc: "2.0",
          id: msg.id ?? null,
          result: {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          },
        }
      } catch (error) {
        if (isNotification) return undefined
        return {
          jsonrpc: "2.0",
          id: msg.id ?? null,
          result: {
            isError: true,
            content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
          },
        }
      }
    }

    if (isNotification) return undefined
    return {
      jsonrpc: "2.0",
      id: msg.id ?? null,
      error: { code: -32601, message: `Method not found: ${msg.method}` },
    }
  }
}

export async function runMcpStdio(options: McpServerOptions = {}): Promise<void> {
  const input = options.input ?? process.stdin
  const output = options.output ?? process.stdout
  const handler = new KanbanMcpHandler(options)
  const rl = createInterface({ input, crlfDelay: Infinity })

  for await (const line of rl) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let parsed: JsonRpcRequest
    try {
      parsed = JSON.parse(trimmed) as JsonRpcRequest
    } catch {
      output.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n")
      continue
    }
    const response = await handler.handleMessage(parsed)
    if (response) {
      output.write(JSON.stringify(response) + "\n")
    }
  }
}
