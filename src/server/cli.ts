#!/usr/bin/env node
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { runMcpStdio, KanbanMcpHandler } from "../mcp/server.ts"
import { defaultBoard, normalizeBoardPreset, normalizeKanbanMode, presetCategories } from "../shared/board.ts"
import { resolveLocale } from "../shared/i18n.ts"
import { BOARD_FILE, writeBoardFile } from "./board-file.ts"
import { isGitRepo } from "./git.ts"
import { startKanbanServer } from "./http.ts"
import { ProjectRegistry, resolveConfigDir } from "./registry.ts"
import { readServerInfo } from "./security.ts"
import type { AgentEventInput, Board, BoardPreset, KanbanMode } from "../shared/types.ts"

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
  execFile(cmd, args, () => {
    // Ignore failures on headless machines.
  })
}

function printHelp(): void {
  console.log(`kanban-agent — browser-based, agent-agnostic kanban board

Usage:
  kanban-agent serve [--port 4310] [--host 127.0.0.1] [--project <dir>] [--no-open]
  kanban-agent mcp
  kanban-agent report --status <running|idle|none> [--task <id>] [--cwd <dir>] [--project <id>]
                      [--harness <name>] [--session <id>] [--title <str>] [--cost <num>] [--todos-json <json>]
  kanban-agent projects list
  kanban-agent projects add <dir> [--name <name>] [--mode <full|simple>] [--preset <default|engineering>]
  kanban-agent projects remove <id>
  kanban-agent tasks list --project <id> [--column <id>] [--query <text>]
  kanban-agent tasks create --project <id> --title <title> [--branch <name>] [--worktree] [--detached] [--prompt <text>] [--harness <name>]
  kanban-agent tasks move --project <id> --task <id> --column <id>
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

  const server = await startKanbanServer({ host, port })
  if (projectDir) {
    const added = await server.registry.addProject(resolve(projectDir), { checkGit: isGitRepo })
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
      throw new Error("Usage: kanban-agent projects add <dir> [--name <name>] [--mode <full|simple>] [--preset <default|engineering>]")
    }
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
      if (!preset) throw new Error("--preset must be 'default' or 'engineering'.")
    }
    const added = await registry.addProject(dir, {
      name: flagString(flags, "name"),
      kanbanMode,
      checkGit: isGitRepo,
    })
    if (preset && !existsSync(join(added.project.root, BOARD_FILE))) {
      const locale = resolveLocale(registry.getPrefs().locale)
      const initialBoard: Board = {
        ...defaultBoard(),
        mode: added.project.kanbanMode,
        categories: presetCategories(preset, locale),
      }
      const written = await writeBoardFile(
        added.project.root,
        JSON.stringify(initialBoard, null, 2) + "\n",
        "board",
      )
      if (!written.ok) throw new Error(written.message)
      added.project.hasBoardFile = true
    }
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
  throw new Error(`Unknown tasks command: ${sub}`)
}

async function main(): Promise<void> {
  const { positionals, flags } = parseArgs(process.argv.slice(2))
  const [command, sub, ...rest] = positionals
  if (!command || command === "help" || flags.has("help")) {
    printHelp()
    return
  }
  switch (command) {
    case "serve":
      await cmdServe(flags)
      return
    case "mcp":
      await runMcpStdio()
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
    default:
      throw new Error(`Unknown command: ${command}`)
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
