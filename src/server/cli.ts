#!/usr/bin/env node
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { emitKeypressEvents, type Key } from "node:readline"
import { runMcpStdio, KanbanMcpHandler } from "../mcp/server.ts"
import {
  defaultBoard,
  effectiveKanbanMode,
  normalizeBoardPreset,
  normalizeBrandProfile,
  normalizeKanbanMode,
  presetCategories,
  presetTags,
} from "../shared/board.ts"
import { resolveLocale } from "../shared/i18n.ts"
import {
  isHarnessId,
  isMcpConfigTarget,
  renderMcpConfigSnippet,
  VALID_HARNESS_IDS,
  VALID_MCP_CONFIG_TARGETS,
  type HarnessId,
} from "../shared/mcp-config.ts"
import { buildClientSummary, renderClientSummaryMarkdown } from "../shared/summary.ts"
import { BOARD_FILE, readBoardFile, scopeProjectBoard, writeBoardFile } from "./board-file.ts"
import { isGitRepo } from "./git.ts"
import {
  detectHarnesses,
  resolveDefaultCliPath,
  runDoctor,
  setupHarnesses,
  type HarnessDetection,
  type HarnessSetupResult,
} from "./harness-setup.ts"
import { startKanbanServer } from "./http.ts"
import { ProjectRegistry, resolveConfigDir } from "./registry.ts"
import { readServerInfo } from "./security.ts"
import { pullBoardFromSync, pushBoardToSync } from "./sync.ts"
import {
  installKanbanSkill,
  isSkillTarget,
  renderKanbanSkill,
  VALID_SKILL_TARGETS,
} from "./skill-template.ts"
import type { AgentEventInput, Board, BoardPreset, KanbanMode, Locale } from "../shared/types.ts"

function parseArgs(argv: string[]): { positionals: string[]; flags: Map<string, string | true> } {
  const positionals: string[] = []
  const flags = new Map<string, string | true>()
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (!arg.startsWith("--")) {
      positionals.push(arg)
      continue
    }
    const eq = arg.indexOf("=")
    if (eq > 0) {
      flags.set(arg.slice(2, eq), arg.slice(eq + 1))
      continue
    }
    const key = arg.slice(2)
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith("--")) {
      flags.set(key, next)
      i += 1
    } else {
      flags.set(key, true)
    }
  }
  return { positionals, flags }
}

function flagString(flags: Map<string, string | true>, name: string): string | undefined {
  const value = flags.get(name)
  return typeof value === "string" ? value : undefined
}

function openBrowser(url: string): void {
  const cmd =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open"
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url]
  const child = execFile(cmd, args, () => {
    // Ignore failures on headless machines.
  })
  child.unref()
}

function parseProjectOptions(flags: Map<string, string | true>): {
  kanbanMode?: KanbanMode
  preset?: BoardPreset
} {
  const modeRaw = flagString(flags, "mode")
  let kanbanMode: KanbanMode | undefined
  if (modeRaw !== undefined) {
    kanbanMode = normalizeKanbanMode(modeRaw)
    if (!kanbanMode) throw new Error("--mode must be 'full' or 'simple'.")
  }
  const presetRaw = flagString(flags, "preset")
  let preset: BoardPreset | undefined
  if (presetRaw !== undefined) {
    preset = normalizeBoardPreset(presetRaw)
    if (!preset) throw new Error("--preset must be 'default', 'architecture', 'engineering', or 'multidisciplinary'.")
  }
  return { kanbanMode, preset }
}

async function applyInitialPreset(
  registry: ProjectRegistry,
  project: { id: string; root: string; kanbanMode?: KanbanMode; hasBoardFile: boolean },
  preset: BoardPreset | undefined,
): Promise<void> {
  if (!preset || existsSync(join(project.root, BOARD_FILE))) return
  const locale = resolveLocale(registry.getPrefs().locale)
  const tags = presetTags(preset, locale)
  const initialBoard: Board = {
    ...defaultBoard(),
    mode: project.kanbanMode,
    categories: presetCategories(preset, locale),
    tags,
    ...(tags.length > 0 ? { tagsByProject: { [project.id]: tags } } : {}),
  }
  const written = await writeBoardFile(
    project.root,
    JSON.stringify(initialBoard, null, 2) + "\n",
    "board",
  )
  if (!written.ok) throw new Error(written.message)
  project.hasBoardFile = true
}

function printHelp(): void {
  console.log(`kanban-agent — browser-based, agent-agnostic kanban board

Usage:
  kanban-agent open [--port 4310] [--host 127.0.0.1] [--project <dir>] [--mode <full|simple>] [--preset <default|architecture|engineering|multidisciplinary>] [--no-open]
  kanban-agent serve [--port 4310] [--host 127.0.0.1] [--project <dir>] [--mode <full|simple>] [--preset <default|architecture|engineering|multidisciplinary>] [--no-open]
  kanban-agent mcp
  kanban-agent setup [--all] [--harness <list>] [--dry-run] [--force] [--use-path] [--no-skill] [--json]
  kanban-agent doctor [--json]
  kanban-agent mcp-config --harness <name> [--use-node-path]
  kanban-agent report --status <running|idle|none> [--task <id>] [--cwd <dir>] [--project <id>]
                      [--harness <name>] [--model <name>] [--session <id>] [--title <str>] [--cost <num>] [--todos-json <json>]
  kanban-agent projects list
  kanban-agent projects add <dir> [--name <name>] [--mode <full|simple>] [--preset <default|architecture|engineering|multidisciplinary>]
  kanban-agent projects remove <id>
  kanban-agent tasks list --project <id> [--column <id>] [--query <text>]
  kanban-agent tasks create --project <id> --title <title> [--branch <name>] [--worktree] [--detached] [--prompt <text>] [--harness <name>] [--model <name>]
  kanban-agent tasks move --project <id> --task <id> --column <id>
  kanban-agent tasks brief --project <id> --task <id> [--locale <en|pt-BR>]
  kanban-agent tasks claim --project <id> [--column <id>] [--tag <id>] [--owner <name>] [--harness <h>] [--model <m>] [--ttl-ms <ms>]
  kanban-agent tasks release --project <id> --task <id> [--owner <name>]
  kanban-agent summary --project <id> [--locale <en|pt-BR>] [--unique-primary-tag]
  kanban-agent brand <get|set|clear> --project <id> [--name <text>] [--subtitle <text>] [--client <text>] [--logo <url|data-uri>] [--primary <#rrggbb>] [--secondary <#rrggbb>] [--footer <text>]
  kanban-agent sync push --project <id>
  kanban-agent sync pull --project <id> [--mode merge|replace]
  kanban-agent skill print
  kanban-agent skill install [--target <project|claude|agents|path>] [--dir <path>] [--force]
`)
}

async function cmdServe(flags: Map<string, string | true>): Promise<void> {
  const portRaw = flagString(flags, "port")
  const port = portRaw !== undefined ? Number(portRaw) : 4310
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${portRaw}`)
  }
  const host = flagString(flags, "host") ?? "127.0.0.1"
  const projectDir = flagString(flags, "project")
  const noOpen = flags.has("no-open")
  const { kanbanMode, preset } = parseProjectOptions(flags)

  const server = await startKanbanServer({ host, port })
  if (projectDir) {
    const added = await server.registry.addProject(resolve(projectDir), { kanbanMode, checkGit: isGitRepo })
    await applyInitialPreset(server.registry, added.project, preset)
    console.error(`Registered project: ${added.project.name} (${added.project.id}) -> ${added.project.root}`)
  }

  console.log(`kanban-agent listening on ${server.url}`)
  console.log(`Open in browser: ${server.authUrl}`)
  console.log(`MCP command:     kanban-agent mcp`)
  console.log(`Report example:  kanban-agent report --cwd "$PWD" --status running`)

  if (!noOpen) openBrowser(server.authUrl)

  const shutdown = async () => {
    await server.close()
    process.exit(0)
  }
  process.once("SIGINT", () => void shutdown())
  process.once("SIGTERM", () => void shutdown())
}

async function isServerReachable(url: string, token: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/api/health`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(1500),
    })
    if (!res.ok) return false
    const payload = (await res.json().catch(() => null)) as { ok?: unknown } | null
    return payload?.ok === true
  } catch {
    return false
  }
}

async function cmdOpen(flags: Map<string, string | true>): Promise<void> {
  const projectDir = flagString(flags, "project")
  const noOpen = flags.has("no-open")
  const { kanbanMode, preset } = parseProjectOptions(flags)

  const info = await readServerInfo(resolveConfigDir())
  if (info && (await isServerReachable(info.url, info.token))) {
    if (projectDir) {
      const res = await fetch(`${info.url}/api/projects`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${info.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          path: resolve(projectDir),
          ...(kanbanMode ? { kanbanMode } : {}),
          ...(preset ? { preset } : {}),
        }),
      })
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string
        project?: { name: string; id: string; root: string }
      }
      if (!res.ok) {
        throw new Error(payload.error || `HTTP ${res.status}`)
      }
      if (payload.project) {
        console.error(
          `Registered project: ${payload.project.name} (${payload.project.id}) -> ${payload.project.root}`,
        )
      }
    }

    const authUrl = `${info.url}/?token=${encodeURIComponent(info.token)}`
    console.log(`kanban-agent is already running on ${info.url}`)
    console.log(`Open in browser: ${authUrl}`)
    if (!noOpen) openBrowser(authUrl)
    return
  }

  await cmdServe(flags)
}

async function cmdReport(flags: Map<string, string | true>): Promise<void> {
  const status = flagString(flags, "status")
  if (!status || !["running", "idle", "none"].includes(status)) {
    throw new Error("--status must be running, idle, or none")
  }
  const info = await readServerInfo(resolveConfigDir())
  if (!info) {
    throw new Error("kanban-agent serve is not running (missing server.json).")
  }
  let todos: unknown[] | undefined
  const todosRaw = flagString(flags, "todos-json")
  if (todosRaw) {
    const parsed: unknown = JSON.parse(todosRaw)
    if (!Array.isArray(parsed)) throw new Error("--todos-json must be a JSON array.")
    todos = parsed
  }
  const costRaw = flagString(flags, "cost")
  const cost = costRaw !== undefined ? Number(costRaw) : undefined
  if (cost !== undefined && !Number.isFinite(cost)) throw new Error("--cost must be a finite number.")

  const body: AgentEventInput = {
    status: status as AgentEventInput["status"],
    taskId: flagString(flags, "task"),
    projectId: flagString(flags, "project"),
    cwd: flagString(flags, "cwd"),
    harness: flagString(flags, "harness"),
    model: flagString(flags, "model"),
    sessionId: flagString(flags, "session"),
    sessionTitle: flagString(flags, "title"),
    cost,
    todos,
  }
  const res = await fetch(`${info.url}/api/agent/events`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${info.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  })
  const payload = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error((payload as { error?: string }).error || `HTTP ${res.status}`)
  }
  console.log(JSON.stringify(payload, null, 2))
}

async function cmdProjects(sub: string | undefined, rest: string[], flags: Map<string, string | true>): Promise<void> {
  const registry = new ProjectRegistry()
  await registry.load()
  if (sub === "list" || !sub) {
    console.log(JSON.stringify({ projects: registry.listProjects() }, null, 2))
    return
  }
  if (sub === "add") {
    const dir = rest[0]
    if (!dir) {
      throw new Error("Usage: kanban-agent projects add <dir> [--name <name>] [--mode <full|simple>] [--preset <default|architecture|engineering|multidisciplinary>]")
    }
    const { kanbanMode, preset } = parseProjectOptions(flags)
    const added = await registry.addProject(dir, {
      name: flagString(flags, "name"),
      kanbanMode,
      checkGit: isGitRepo,
    })
    await applyInitialPreset(registry, added.project, preset)
    console.log(JSON.stringify(added, null, 2))
    return
  }
  if (sub === "remove") {
    const id = rest[0]
    if (!id) throw new Error("Usage: kanban-agent projects remove <id>")
    const removed = await registry.removeProject(id)
    if (!removed) throw new Error(`Project not found: ${id}`)
    console.log(JSON.stringify({ ok: true, id }, null, 2))
    return
  }
  throw new Error(`Unknown projects command: ${sub}`)
}

async function cmdTasks(sub: string | undefined, flags: Map<string, string | true>): Promise<void> {
  const handler = new KanbanMcpHandler()
  const projectId = flagString(flags, "project")
  if (!projectId) throw new Error("--project <id> is required.")

  if (sub === "list" || !sub) {
    const result = await handler.callTool("list_tasks", {
      projectId,
      categoryId: flagString(flags, "column"),
      query: flagString(flags, "query"),
      includeArchived: flags.has("archived"),
    })
    console.log(JSON.stringify(result, null, 2))
    return
  }
  if (sub === "create") {
    const title = flagString(flags, "title")
    if (!title) throw new Error("--title <title> is required.")
    const result = await handler.callTool("create_task", {
      projectId,
      title,
      branch: flagString(flags, "branch"),
      baseBranch: flagString(flags, "base"),
      categoryId: flagString(flags, "column"),
      prompt: flagString(flags, "prompt"),
      notes: flagString(flags, "notes"),
      harness: flagString(flags, "harness"),
      model: flagString(flags, "model"),
      makeWorktree: flags.has("worktree"),
      worktreeMode: flags.has("detached") ? "detached" : "branch",
    })
    console.log(JSON.stringify(result, null, 2))
    return
  }
  if (sub === "move") {
    const taskId = flagString(flags, "task")
    const categoryId = flagString(flags, "column")
    if (!taskId || !categoryId) throw new Error("--task <id> and --column <id> are required.")
    const result = await handler.callTool("move_task", { projectId, taskId, categoryId })
    console.log(JSON.stringify(result, null, 2))
    return
  }
  if (sub === "brief") {
    const taskId = flagString(flags, "task")
    if (!taskId) throw new Error("--task <id> is required.")
    const localeRaw = flagString(flags, "locale")
    if (localeRaw !== undefined && localeRaw !== "en" && localeRaw !== "pt-BR") {
      throw new Error("--locale must be 'en' or 'pt-BR'.")
    }
    const result = (await handler.callTool("export_task_brief", {
      projectId,
      taskId,
      ...(localeRaw ? { locale: localeRaw } : {}),
    })) as { markdown: string }
    process.stdout.write(result.markdown)
    return
  }
  if (sub === "claim") {
    const tagRaw = flagString(flags, "tag")
    const tagIds = tagRaw
      ? tagRaw.split(",").map((item) => item.trim()).filter(Boolean)
      : undefined
    const ttlRaw = flagString(flags, "ttl-ms")
    let ttlMs: number | undefined
    if (ttlRaw !== undefined) {
      ttlMs = Number(ttlRaw)
      if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
        throw new Error("--ttl-ms must be a positive finite number.")
      }
    }
    const result = await handler.callTool("claim_next_task", {
      projectId,
      categoryId: flagString(flags, "column"),
      ...(tagIds && tagIds.length > 0 ? { tagIds } : {}),
      owner: flagString(flags, "owner"),
      harness: flagString(flags, "harness"),
      model: flagString(flags, "model"),
      ttlMs,
    })
    console.log(JSON.stringify(result, null, 2))
    return
  }
  if (sub === "release") {
    const taskId = flagString(flags, "task")
    if (!taskId) throw new Error("--task <id> is required.")
    const result = await handler.callTool("release_task_claim", {
      projectId,
      taskId,
      owner: flagString(flags, "owner"),
    })
    console.log(JSON.stringify(result, null, 2))
    return
  }
  throw new Error(`Unknown tasks command: ${sub}`)
}

async function cmdSummary(flags: Map<string, string | true>): Promise<void> {
  const projectId = flagString(flags, "project")
  if (!projectId) throw new Error("--project <id> is required.")

  const localeRaw = flagString(flags, "locale")
  if (localeRaw !== undefined && localeRaw !== "en" && localeRaw !== "pt-BR") {
    throw new Error("--locale must be 'en' or 'pt-BR'.")
  }

  const registry = new ProjectRegistry()
  await registry.load()
  const project = registry.getProject(projectId)
  if (!project) throw new Error(`Project not found: ${projectId}`)

  const file = await readBoardFile(project.root)
  let board: Board
  if (file.ok) {
    board = scopeProjectBoard(JSON.parse(file.json) as Partial<Board>, project)
  } else if (file.code === "not_found") {
    board = defaultBoard()
  } else {
    throw new Error(file.message)
  }

  const prefs = registry.getPrefs()
  const locale: Locale = localeRaw ?? resolveLocale(prefs.locale)
  const mode = effectiveKanbanMode(board, project, prefs)
  const report = buildClientSummary(board, project.id, {
    projectName: project.name,
    mode,
    locale,
    uniquePrimaryTag: flags.has("unique-primary-tag"),
  })
  process.stdout.write(renderClientSummaryMarkdown(report))
}

async function cmdBrand(sub: string | undefined, flags: Map<string, string | true>): Promise<void> {
  const projectId = flagString(flags, "project")
  if (!projectId) throw new Error("--project <id> is required.")
  const handler = new KanbanMcpHandler()
  if (sub === "get" || !sub) {
    const registry = new ProjectRegistry()
    await registry.load()
    const project = registry.getProject(projectId)
    if (!project) throw new Error(`Project not found: ${projectId}`)
    const file = await readBoardFile(project.root)
    const board = file.ok ? scopeProjectBoard(JSON.parse(file.json) as Partial<Board>, project) : defaultBoard()
    console.log(JSON.stringify({ projectId: project.id, brandProfile: board.brandProfile ?? null }, null, 2))
    return
  }
  if (sub === "clear") {
    const result = await handler.callTool("set_brand_profile", { projectId, clear: true })
    console.log(JSON.stringify(result, null, 2))
    return
  }
  if (sub === "set") {
    const patch = normalizeBrandProfile({
      name: flagString(flags, "name"),
      subtitle: flagString(flags, "subtitle"),
      clientName: flagString(flags, "client"),
      logoUrl: flagString(flags, "logo"),
      primaryColor: flagString(flags, "primary"),
      secondaryColor: flagString(flags, "secondary"),
      footerText: flagString(flags, "footer"),
    })
    const result = await handler.callTool("set_brand_profile", {
      projectId,
      ...(patch ?? {}),
    })
    console.log(JSON.stringify(result, null, 2))
    return
  }
  throw new Error(
    "Usage: kanban-agent brand <get|set|clear> --project <id> [--name <text>] [--subtitle <text>] [--client <text>] [--logo <url>] [--primary <#rrggbb>] [--secondary <#rrggbb>] [--footer <text>]",
  )
}

async function cmdSync(sub: string | undefined, flags: Map<string, string | true>): Promise<void> {
  const projectId = flagString(flags, "project")
  if (!projectId) throw new Error("--project <id> is required.")
  const registry = new ProjectRegistry()
  await registry.load()
  const project = registry.getProject(projectId)
  if (!project) throw new Error(`Project not found: ${projectId}`)
  const syncDir = registry.getPrefs().syncDir

  if (sub === "push") {
    const result = await pushBoardToSync(project, syncDir)
    console.log(JSON.stringify(result, null, 2))
    return
  }
  if (sub === "pull") {
    const modeRaw = flagString(flags, "mode") ?? "merge"
    if (modeRaw !== "merge" && modeRaw !== "replace") {
      throw new Error("--mode must be 'merge' or 'replace'.")
    }
    const result = await pullBoardFromSync(project, syncDir, modeRaw)
    console.log(JSON.stringify(result, null, 2))
    return
  }
  throw new Error(
    "Usage: kanban-agent sync <push|pull> --project <id> [--mode merge|replace]",
  )
}

async function cmdSkill(sub: string | undefined, flags: Map<string, string | true>): Promise<void> {
  if (sub === "print") {
    process.stdout.write(renderKanbanSkill())
    return
  }
  if (sub === "install") {
    const rawTarget = flagString(flags, "target") ?? "project"
    if (!isSkillTarget(rawTarget)) {
      throw new Error(`--target must be one of: ${VALID_SKILL_TARGETS.join(", ")}.`)
    }
    const result = await installKanbanSkill({
      target: rawTarget,
      dir: flagString(flags, "dir"),
      force: flags.has("force"),
    })
    console.log(JSON.stringify(result, null, 2))
    return
  }
  throw new Error(
    "Usage: kanban-agent skill <print|install> [--target <project|claude|agents|path>] [--dir <path>] [--force]",
  )
}

function formatSetupResult(result: HarnessSetupResult): string {
  const lines: string[] = []
  const modeLabel = result.dryRun ? " (dry run)" : ""
  lines.push(`kanban-agent setup${modeLabel}`)
  lines.push(`MCP command: ${result.command.fullCommand.join(" ")}`)
  lines.push("")
  for (const item of result.results) {
    lines.push(
      `- ${item.name} (${item.id}): [${item.statusBefore}] -> ${item.action} — ${item.reason}`,
    )
    if (item.backupPath) {
      lines.push(`  backup: ${item.backupPath}`)
    }
  }
  if (result.skill) {
    const status = result.skill.installed
      ? "installed"
      : result.skill.skipped
        ? "skipped"
        : "error"
    const detail = result.skill.reason ?? result.skill.files?.join(", ") ?? ""
    lines.push("")
    lines.push(`Skill: ${status}${detail ? ` — ${detail}` : ""}`)
  }
  return lines.join("\n") + "\n"
}

function promptSelectHarnesses(detections: HarnessDetection[]): Promise<HarnessId[] | null> {
  const detected = detections.filter((item) => item.detected)
  const notDetected = detections.filter((item) => !item.detected)
  if (detected.length === 0) return Promise.resolve([])

  const selected = new Set<HarnessId>(
    detected
      .filter((item) => item.status === "not_installed" || item.status === "outdated")
      .map((item) => item.id),
  )
  let cursor = 0
  let renderedLines = 0

  const render = () => {
    if (renderedLines > 0) {
      process.stdout.write(`\x1b[${renderedLines}A\x1b[J`)
    }
    const lines: string[] = [
      "kanban-agent setup — selecione os harnesses para instalar:",
      "  (↑/↓ mover · Espaço selecionar · A todos/nenhum · Enter confirmar · Esc/Q cancelar)",
      "",
    ]
    for (let i = 0; i < detected.length; i += 1) {
      const item = detected[i]!
      const pointer = i === cursor ? ">" : " "
      const check = selected.has(item.id) ? "[x]" : "[ ]"
      const badge =
        item.status === "installed"
          ? "já instalado"
          : item.status === "outdated"
            ? "desatualizado"
            : "não instalado"
      lines.push(`${pointer} ${check} ${item.name} (${item.id}) — [${badge}]`)
    }
    if (notDetected.length > 0) {
      lines.push("")
      lines.push(`  Não detectados: ${notDetected.map((h) => h.name).join(", ")}`)
    }
    const output = lines.join("\n") + "\n"
    renderedLines = lines.length
    process.stdout.write(output)
  }

  return new Promise<HarnessId[] | null>((resolvePromise) => {
    const stdin = process.stdin
    emitKeypressEvents(stdin)
    const wasRaw = Boolean(stdin.isRaw)
    stdin.setRawMode(true)
    stdin.resume()

    const cleanup = () => {
      stdin.off("keypress", onKeypress)
      stdin.setRawMode(wasRaw)
      stdin.pause()
    }

    const onKeypress = (_str: string, key: Key) => {
      if (!key) return
      if (key.ctrl && key.name === "c") {
        cleanup()
        process.stdout.write("\n")
        resolvePromise(null)
        return
      }
      if (key.name === "escape" || key.name === "q") {
        cleanup()
        process.stdout.write("\n")
        resolvePromise(null)
        return
      }
      if (key.name === "up" || key.name === "k") {
        cursor = (cursor - 1 + detected.length) % detected.length
        render()
        return
      }
      if (key.name === "down" || key.name === "j") {
        cursor = (cursor + 1) % detected.length
        render()
        return
      }
      if (key.name === "space") {
        const current = detected[cursor]
        if (current) {
          if (selected.has(current.id)) selected.delete(current.id)
          else selected.add(current.id)
          render()
        }
        return
      }
      if (key.name === "a") {
        if (selected.size === detected.length) selected.clear()
        else {
          for (const item of detected) selected.add(item.id)
        }
        render()
        return
      }
      if (key.name === "return" || key.name === "enter") {
        cleanup()
        process.stdout.write("\n")
        resolvePromise(detected.filter((item) => selected.has(item.id)).map((item) => item.id))
      }
    }

    stdin.on("keypress", onKeypress)
    render()
  })
}

async function cmdSetup(flags: Map<string, string | true>): Promise<void> {
  const harnessRaw = flagString(flags, "harness")
  let harnesses: HarnessId[] | undefined
  if (harnessRaw !== undefined) {
    const parts = harnessRaw
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
    if (parts.length === 0) {
      throw new Error(`--harness must specify one or more of: ${VALID_HARNESS_IDS.join(", ")}.`)
    }
    const validated: HarnessId[] = []
    for (const part of parts) {
      if (!isHarnessId(part)) {
        throw new Error(
          `Unknown harness "${part}". Must be one of: ${VALID_HARNESS_IDS.join(", ")}.`,
        )
      }
      if (!validated.includes(part)) validated.push(part)
    }
    harnesses = validated
  }

  let force = flags.has("force")
  const isInteractive =
    !flags.has("all") &&
    harnesses === undefined &&
    !flags.has("dry-run") &&
    !flags.has("json") &&
    Boolean(process.stdin.isTTY && process.stdout.isTTY)

  if (isInteractive) {
    const detections = await detectHarnesses()
    const detected = detections.filter((item) => item.detected)
    if (detected.length === 0) {
      process.stdout.write("Nenhum harness detectado nesta máquina.\n")
      return
    }
    const chosen = await promptSelectHarnesses(detections)
    if (chosen === null) {
      process.stdout.write("Instalação cancelada.\n")
      return
    }
    if (chosen.length === 0) {
      process.stdout.write("Nenhum harness selecionado.\n")
      return
    }
    harnesses = chosen
    // If the user explicitly checked an already-installed harness, allow updating it cleanly.
    if (
      chosen.some((id) => detections.find((d) => d.id === id)?.status === "installed")
    ) {
      force = true
    }
  }

  const result = await setupHarnesses({
    all: flags.has("all"),
    harnesses,
    dryRun: flags.has("dry-run"),
    force,
    usePath: flags.has("use-path"),
    withSkill: !flags.has("no-skill"),
  })

  if (flags.has("json")) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    process.stdout.write(formatSetupResult(result))
  }

  if (result.results.some((item) => item.action === "error")) {
    process.exitCode = 1
  }
}

async function cmdDoctor(flags: Map<string, string | true>): Promise<void> {
  const result = await runDoctor()
  if (flags.has("json")) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    const lines: string[] = ["kanban-agent doctor", ""]
    for (const check of result.checks) {
      const icon = check.severity === "ok" ? "OK" : check.severity === "warn" ? "WARN" : "ERR"
      lines.push(`[${icon}] ${check.name}: ${check.detail}`)
    }
    const notDetected = result.harnesses.filter((h) => h.status === "not_detected")
    if (notDetected.length > 0) {
      lines.push("")
      lines.push(
        `Not detected: ${notDetected.map((h) => h.name).join(", ")}`,
      )
    }
    process.stdout.write(lines.join("\n") + "\n")
  }
  if (!result.ok) {
    process.exitCode = 1
  }
}

function cmdMcpConfig(flags: Map<string, string | true>): void {
  const targetRaw = flagString(flags, "harness")
  if (!targetRaw) {
    throw new Error(
      `--harness <name> is required. Must be one of: ${VALID_MCP_CONFIG_TARGETS.join(", ")}.`,
    )
  }
  if (!isMcpConfigTarget(targetRaw)) {
    throw new Error(
      `Unknown harness "${targetRaw}". Must be one of: ${VALID_MCP_CONFIG_TARGETS.join(", ")}.`,
    )
  }
  const useNodePath = flags.has("use-node-path")
  const snippet = renderMcpConfigSnippet(targetRaw, {
    useNodePath,
    nodeExecPath: process.execPath,
    cliPath: resolveDefaultCliPath(),
  })
  process.stdout.write(snippet)
}

async function main(): Promise<void> {
  const { positionals, flags } = parseArgs(process.argv.slice(2))
  const [command, sub, ...rest] = positionals
  if (!command || command === "help" || flags.has("help")) {
    printHelp()
    return
  }
  switch (command) {
    case "open":
      await cmdOpen(flags)
      return
    case "serve":
      await cmdServe(flags)
      return
    case "mcp":
      await runMcpStdio()
      return
    case "setup":
      await cmdSetup(flags)
      return
    case "doctor":
      await cmdDoctor(flags)
      return
    case "mcp-config":
      cmdMcpConfig(flags)
      return
    case "report":
      await cmdReport(flags)
      return
    case "projects":
      await cmdProjects(sub, rest, flags)
      return
    case "tasks":
      await cmdTasks(sub, flags)
      return
    case "summary":
      await cmdSummary(flags)
      return
    case "brand":
      await cmdBrand(sub, flags)
      return
    case "sync":
      await cmdSync(sub, flags)
      return
    case "skill":
      await cmdSkill(sub, flags)
      return
    default:
      throw new Error(`Unknown command: ${command}`)
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
