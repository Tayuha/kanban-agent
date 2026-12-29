import { execFile, type ChildProcess } from "node:child_process"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { taskDirectory } from "../shared/board.ts"
import { renderTaskBriefMarkdown } from "../shared/brief.ts"
import { isHarnessId, VALID_HARNESS_IDS, type HarnessId } from "../shared/mcp-config.ts"
import type {
  Board,
  ExecutionProfile,
  KanbanMode,
  Locale,
  Task,
  TaskLastRun,
  TaskLogEvent,
  TaskLogLine,
  TaskLogsSnapshot,
  TaskLogStream,
  TaskRunState,
  TaskRunStateEvent,
} from "../shared/types.ts"
import {
  detectHarnesses,
  findBinaryInPath,
  type HarnessInstallStatus,
} from "./harness-setup.ts"

export type DispatchMode = "terminal" | "headless"

export type HarnessAgentOption = {
  id: string
  label: string
  kind: "profile" | "agent" | "model"
  source: "profile" | "local" | "preset"
  agent?: string
  model?: string
  profileId?: string
  description?: string
}

export type HarnessCapabilities = {
  terminal: boolean
  headless: boolean
  supportsAgent: boolean
  supportsModel: boolean
}

export type HarnessInfo = {
  id: HarnessId
  name: string
  detected: boolean
  status: HarnessInstallStatus
  binaryPath?: string
  configPath: string
  capabilities: HarnessCapabilities
  profiles: HarnessAgentOption[]
  agents: HarnessAgentOption[]
  models: HarnessAgentOption[]
}

export type DiscoverHarnessOptions = {
  homeDir?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  projectRoot?: string
  profiles?: readonly ExecutionProfile[]
  cliPath?: string
  nodeExecPath?: string
}

export type SpawnCommand = {
  file: string
  args: string[]
  cwd: string
  detached: boolean
  windowsHide: boolean
}

export type SpawnLike = (
  file: string,
  args: readonly string[],
  options: {
    cwd: string
    shell: false
    detached: boolean
    windowsHide: boolean
    stdio: "ignore" | ["ignore", "pipe", "pipe"]
    env: NodeJS.ProcessEnv
  },
) => ChildProcess

export type DispatchTaskOptions = {
  harnessId: string
  task: Task
  board?: Board
  projectRoot: string
  mode?: DispatchMode
  kanbanMode?: KanbanMode
  model?: string
  agent?: string
  profileId?: string
  prompt?: string
  profiles?: readonly ExecutionProfile[]
  locale?: Locale
  dryRun?: boolean
  homeDir?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  cliPath?: string
  nodeExecPath?: string
  spawnFn?: SpawnLike
  registry?: HeadlessProcessRegistry
  onLiveStatus?: (
    status: "running" | "idle",
    meta?: { harness: string; model?: string; pid?: number; code?: number | null },
  ) => void
}

export type DispatchResult = {
  harnessId: HarnessId
  harnessName: string
  mode: DispatchMode
  command: string
  args: string[]
  cwd: string
  dryRun: boolean
  pid?: number
  model?: string
  agent?: string
  profileId?: string
  warning?: string
}

export type DispatchErrorCode =
  | "invalid_harness"
  | "invalid_argument"
  | "unsupported_mode"
  | "invalid_cwd"
  | "not_installed"
  | "spawn_failed"

export class DispatchError extends Error {
  readonly code: DispatchErrorCode
  readonly status: number

  constructor(message: string, code: DispatchErrorCode, status = 400) {
    super(message)
    this.name = "DispatchError"
    this.code = code
    this.status = status
  }
}

export const HARNESS_DISPATCH_ALLOWLIST: readonly HarnessId[] = VALID_HARNESS_IDS

const HARNESS_CAPABILITIES: Record<HarnessId, HarnessCapabilities> = {
  opencode: { terminal: true, headless: true, supportsAgent: true, supportsModel: true },
  claude: { terminal: true, headless: true, supportsAgent: true, supportsModel: true },
  codex: { terminal: true, headless: true, supportsAgent: false, supportsModel: true },
  gemini: { terminal: true, headless: true, supportsAgent: false, supportsModel: true },
  cursor: { terminal: true, headless: false, supportsAgent: false, supportsModel: false },
  antigravity: { terminal: true, headless: false, supportsAgent: false, supportsModel: false },
}

const HARNESS_BINARIES: Record<HarnessId, readonly string[]> = {
  opencode: ["opencode"],
  claude: ["claude"],
  codex: ["codex"],
  gemini: ["gemini"],
  cursor: ["cursor"],
  antigravity: ["antigravity", "agy"],
}

const CLAUDE_MODEL_PRESETS: readonly { id: string; label: string }[] = [
  { id: "opus", label: "opus" },
  { id: "sonnet", label: "sonnet" },
  { id: "haiku", label: "haiku" },
]

const MAX_ARG_LENGTH = 160
const MAX_PROMPT_LENGTH = 32 * 1024

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function normalizeHarnessAlias(raw: string): HarnessId | undefined {
  const value = raw.trim().toLowerCase()
  if (!value) return undefined
  if (isHarnessId(value)) return value
  if (value === "claude-code" || value === "claudecode") return "claude"
  if (value === "codex-cli" || value === "openai-codex") return "codex"
  if (value === "gemini-cli" || value === "google-gemini") return "gemini"
  if (value === "agy" || value === "anti-gravity") return "antigravity"
  if (value === "open-code") return "opencode"
  return undefined
}

function validateSafeToken(value: string, label: string): string {
  const trimmed = value.trim()
  if (!trimmed) {
    throw new DispatchError(`${label} cannot be empty.`, "invalid_argument", 400)
  }
  if (trimmed.length > MAX_ARG_LENGTH) {
    throw new DispatchError(`${label} exceeds maximum length of ${MAX_ARG_LENGTH} characters.`, "invalid_argument", 400)
  }
  if (/[\0\r\n]/.test(trimmed)) {
    throw new DispatchError(`${label} contains invalid control characters.`, "invalid_argument", 400)
  }
  if (trimmed.startsWith("-")) {
    throw new DispatchError(`${label} cannot start with "-".`, "invalid_argument", 400)
  }
  return trimmed
}

function readJsonFileSafe(filePath: string): Record<string, unknown> | undefined {
  try {
    if (!existsSync(filePath)) return undefined
    const raw = readFileSync(filePath, "utf8")
    if (!raw.trim()) return undefined
    const parsed: unknown = JSON.parse(raw)
    return isPlainObject(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function readTextFileSafe(filePath: string): string | undefined {
  try {
    if (!existsSync(filePath)) return undefined
    return readFileSync(filePath, "utf8")
  } catch {
    return undefined
  }
}

function isDir(dirPath: string): boolean {
  try {
    return statSync(dirPath).isDirectory()
  } catch {
    return false
  }
}

function isFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

function stripTomlQuotes(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed.length < 2) return undefined
  if (trimmed.startsWith("\"") && trimmed.endsWith("\"")) {
    return trimmed
      .slice(1, -1)
      .replace(/\\"/g, "\"")
      .replace(/\\\\/g, "\\")
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1)
  }
  return undefined
}

function stripTomlComment(line: string): string {
  let inDouble = false
  let inSingle = false
  let escaped = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!
    if (inDouble) {
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === "\"") inDouble = false
    } else if (inSingle) {
      if (ch === "'") inSingle = false
    } else if (ch === "\"") {
      inDouble = true
    } else if (ch === "'") {
      inSingle = true
    } else if (ch === "#") {
      return line.slice(0, i)
    }
  }
  return line
}

function parseMarkdownFrontmatter(content: string): { name?: string; description?: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content)
  if (!match) return {}
  let name: string | undefined
  let description: string | undefined
  for (const line of match[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim())
    if (!kv) continue
    const key = kv[1]!.toLowerCase()
    const rawVal = kv[2]!.trim().replace(/^["']|["']$/g, "")
    if (!rawVal) continue
    if (key === "name") name = rawVal
    else if (key === "description") description = rawVal
  }
  return { name, description }
}

function scanMarkdownAgents(dir: string): HarnessAgentOption[] {
  if (!isDir(dir)) return []
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  const results: HarnessAgentOption[] = []
  for (const entry of entries.sort()) {
    if (!entry.toLowerCase().endsWith(".md")) continue
    const filePath = join(dir, entry)
    if (!isFile(filePath)) continue
    const stem = entry.slice(0, -3).trim()
    if (!stem || stem.startsWith("-")) continue
    const content = readTextFileSafe(filePath)
    const meta = content ? parseMarkdownFrontmatter(content) : {}
    results.push({
      id: stem,
      label: meta.name || stem,
      kind: "agent",
      source: "local",
      agent: stem,
      ...(meta.description ? { description: meta.description } : {}),
    })
  }
  return results
}

function dedupeOptions(options: readonly HarnessAgentOption[]): HarnessAgentOption[] {
  const seen = new Set<string>()
  const result: HarnessAgentOption[] = []
  for (const item of options) {
    const key = `${item.kind}:${item.id}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(item)
  }
  return result
}

function discoverOpenCode(
  configPath: string,
  projectRoot?: string,
): { agents: HarnessAgentOption[]; models: HarnessAgentOption[] } {
  const agents: HarnessAgentOption[] = []
  const models: HarnessAgentOption[] = []

  const configs: Record<string, unknown>[] = []
  const globalCfg = readJsonFileSafe(configPath)
  if (globalCfg) configs.push(globalCfg)
  if (projectRoot) {
    const projectCfg = readJsonFileSafe(join(projectRoot, "opencode.json"))
    if (projectCfg) configs.push(projectCfg)
  }

  for (const cfg of configs) {
    if (typeof cfg.model === "string" && cfg.model.trim()) {
      const modelId = cfg.model.trim()
      models.push({
        id: modelId,
        label: modelId,
        kind: "model",
        source: "local",
        model: modelId,
        description: "default",
      })
    }

    if (isPlainObject(cfg.provider)) {
      for (const [providerID, providerVal] of Object.entries(cfg.provider)) {
        if (!isPlainObject(providerVal) || !isPlainObject(providerVal.models)) continue
        for (const [modelKey, modelVal] of Object.entries(providerVal.models)) {
          const fullId = modelKey.includes("/") ? modelKey : `${providerID}/${modelKey}`
          const displayName =
            isPlainObject(modelVal) && typeof modelVal.name === "string" && modelVal.name.trim()
              ? modelVal.name.trim()
              : fullId
          models.push({
            id: fullId,
            label: displayName === fullId ? fullId : `${displayName} (${fullId})`,
            kind: "model",
            source: "local",
            model: fullId,
          })
        }
      }
    }

    if (isPlainObject(cfg.agent)) {
      for (const [agentName, agentVal] of Object.entries(cfg.agent)) {
        if (!agentName.trim() || agentName.startsWith("-")) continue
        const description =
          isPlainObject(agentVal) && typeof agentVal.description === "string" && agentVal.description.trim()
            ? agentVal.description.trim()
            : undefined
        const agentModel =
          isPlainObject(agentVal) && typeof agentVal.model === "string" && agentVal.model.trim()
            ? agentVal.model.trim()
            : undefined
        agents.push({
          id: agentName,
          label: agentName,
          kind: "agent",
          source: "local",
          agent: agentName,
          ...(agentModel ? { model: agentModel } : {}),
          ...(description ? { description } : {}),
        })
      }
    }
  }

  // Also scan optional markdown agent directories
  agents.push(...scanMarkdownAgents(join(dirname(configPath), "agent")))
  agents.push(...scanMarkdownAgents(join(dirname(configPath), "agents")))
  if (projectRoot) {
    agents.push(...scanMarkdownAgents(join(projectRoot, ".opencode", "agent")))
    agents.push(...scanMarkdownAgents(join(projectRoot, ".opencode", "agents")))
  }

  return {
    agents: dedupeOptions(agents),
    models: dedupeOptions(models),
  }
}

function discoverClaude(
  homeDir: string,
  projectRoot?: string,
): { agents: HarnessAgentOption[]; models: HarnessAgentOption[] } {
  const agents: HarnessAgentOption[] = []
  const models: HarnessAgentOption[] = []

  const settingsPaths = [
    join(homeDir, ".claude", "settings.json"),
    ...(projectRoot ? [join(projectRoot, ".claude", "settings.json")] : []),
  ]
  for (const settingsPath of settingsPaths) {
    const cfg = readJsonFileSafe(settingsPath)
    if (!cfg) continue
    if (typeof cfg.model === "string" && cfg.model.trim()) {
      const modelId = cfg.model.trim()
      models.push({
        id: modelId,
        label: modelId,
        kind: "model",
        source: "local",
        model: modelId,
        description: "default",
      })
    }
  }

  agents.push(...scanMarkdownAgents(join(homeDir, ".claude", "agents")))
  if (projectRoot) {
    agents.push(...scanMarkdownAgents(join(projectRoot, ".claude", "agents")))
  }

  for (const preset of CLAUDE_MODEL_PRESETS) {
    models.push({
      id: preset.id,
      label: preset.label,
      kind: "model",
      source: "preset",
      model: preset.id,
    })
  }

  return {
    agents: dedupeOptions(agents),
    models: dedupeOptions(models),
  }
}

function discoverCodex(
  configPath: string,
): { agents: HarnessAgentOption[]; models: HarnessAgentOption[] } {
  const models: HarnessAgentOption[] = []
  const agents: HarnessAgentOption[] = []

  const raw = readTextFileSafe(configPath)
  if (!raw) return { agents, models }

  let currentSection = ""
  const profileModels = new Map<string, string>()

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim()
    if (!line) continue
    if (line.startsWith("[") && line.endsWith("]") && !line.startsWith("[[")) {
      currentSection = line.slice(1, -1).trim()
      const profileMatch = /^profiles\.(.+)$/.exec(currentSection)
      if (profileMatch) {
        const rawName = profileMatch[1]!.trim()
        const name = stripTomlQuotes(rawName) ?? rawName
        if (name && !profileModels.has(name)) {
          profileModels.set(name, "")
        }
      }
      continue
    }

    const eq = line.indexOf("=")
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    const val = stripTomlQuotes(line.slice(eq + 1))
    if (!val) continue

    if (currentSection === "" && key === "model") {
      models.push({
        id: val,
        label: val,
        kind: "model",
        source: "local",
        model: val,
        description: "default",
      })
    } else if (currentSection.startsWith("profiles.") && key === "model") {
      const rawName = currentSection.slice("profiles.".length).trim()
      const name = stripTomlQuotes(rawName) ?? rawName
      if (name) profileModels.set(name, val)
    }
  }

  for (const [profileName, modelVal] of profileModels.entries()) {
    agents.push({
      id: profileName,
      label: profileName,
      kind: "agent",
      source: "local",
      agent: profileName,
      ...(modelVal ? { model: modelVal, description: modelVal } : {}),
    })
    if (modelVal) {
      models.push({
        id: modelVal,
        label: modelVal,
        kind: "model",
        source: "local",
        model: modelVal,
      })
    }
  }

  return {
    agents: dedupeOptions(agents),
    models: dedupeOptions(models),
  }
}

function discoverGemini(
  configPath: string,
  projectRoot?: string,
): { agents: HarnessAgentOption[]; models: HarnessAgentOption[] } {
  const models: HarnessAgentOption[] = []
  const settingsPaths = [
    configPath,
    ...(projectRoot ? [join(projectRoot, ".gemini", "settings.json")] : []),
  ]
  for (const settingsPath of settingsPaths) {
    const cfg = readJsonFileSafe(settingsPath)
    if (!cfg) continue
    if (typeof cfg.model === "string" && cfg.model.trim()) {
      const modelId = cfg.model.trim()
      models.push({
        id: modelId,
        label: modelId,
        kind: "model",
        source: "local",
        model: modelId,
        description: "default",
      })
    } else if (isPlainObject(cfg.model) && typeof cfg.model.name === "string" && cfg.model.name.trim()) {
      const modelId = cfg.model.name.trim()
      models.push({
        id: modelId,
        label: modelId,
        kind: "model",
        source: "local",
        model: modelId,
        description: "default",
      })
    }
  }
  return { agents: [], models: dedupeOptions(models) }
}

/**
 * Discovers installed harnesses via `detectHarnesses` and enriches each one with:
 * 1. Saved `ExecutionProfile[]` presets (top of each harness)
 * 2. Read-only local config discovery (opencode.json, ~/.claude/settings.json & agents, ~/.codex/config.toml, ~/.gemini/settings.json)
 * (Layer 3 custom model prompt is handled in the UI and validated on dispatch.)
 */
export async function discoverHarnessAgents(
  options: DiscoverHarnessOptions = {},
): Promise<HarnessInfo[]> {
  const homeDir = resolve(options.homeDir ?? homedir())
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const projectRoot = options.projectRoot ? resolve(options.projectRoot) : undefined
  const savedProfiles = options.profiles ?? []

  const detections = await detectHarnesses({
    homeDir,
    env,
    platform,
    cliPath: options.cliPath,
    nodeExecPath: options.nodeExecPath,
  })

  const results: HarnessInfo[] = []
  for (const detection of detections) {
    const id = detection.id
    const capabilities = HARNESS_CAPABILITIES[id]

    const profiles: HarnessAgentOption[] = []
    for (const profile of savedProfiles) {
      if (normalizeHarnessAlias(profile.harness) !== id) continue
      profiles.push({
        id: profile.id,
        label: profile.name,
        kind: "profile",
        source: "profile",
        profileId: profile.id,
        ...(profile.model ? { model: profile.model, description: profile.model } : {}),
      })
    }

    let discovered: { agents: HarnessAgentOption[]; models: HarnessAgentOption[] } = {
      agents: [],
      models: [],
    }
    if (id === "opencode") {
      discovered = discoverOpenCode(detection.configPath, projectRoot)
    } else if (id === "claude") {
      discovered = discoverClaude(homeDir, projectRoot)
    } else if (id === "codex") {
      discovered = discoverCodex(detection.configPath)
    } else if (id === "gemini") {
      discovered = discoverGemini(detection.configPath, projectRoot)
    }

    results.push({
      id,
      name: detection.name,
      detected: detection.detected,
      status: detection.status,
      ...(detection.binaryPath ? { binaryPath: detection.binaryPath } : {}),
      configPath: detection.configPath,
      capabilities,
      profiles,
      agents: discovered.agents,
      models: discovered.models,
    })
  }

  return results
}

function buildPrompt(options: DispatchTaskOptions): string {
  // Explicit prompt override from caller is preserved verbatim.
  if (options.prompt !== undefined && options.prompt.trim()) {
    return options.prompt.trim().slice(0, MAX_PROMPT_LENGTH)
  }

  let base = ""
  if (options.task.prompt?.trim()) {
    base = options.task.prompt.trim()
  } else if (options.board) {
    base = renderTaskBriefMarkdown(options.board, options.task, {
      locale: options.locale ?? "en",
      mode: options.kanbanMode ?? "full",
    }).trim()
  } else {
    const parts = [options.task.title]
    if (options.task.notes?.trim()) parts.push(options.task.notes.trim())
    base = parts.join("\n\n")
  }

  const branchNote = options.task.branch ? `, branch=${options.task.branch}` : ""
  const lifecycle = [
    "",
    `[Kanban Agent MCP Lifecycle: projectId=${options.task.projectID}, taskId=${options.task.id}${branchNote}]`,
    "1. At start: call move_task -> in-progress and report_task_status(status: 'running').",
    "2. After verifying typecheck/tests/build: update manualTodos via update_task, commit on the task branch, call move_task -> qa, report_task_status(status: 'idle'), and release_task_claim.",
  ].join("\n")

  return `${base}${lifecycle}`.slice(0, MAX_PROMPT_LENGTH)
}

function buildHarnessArgs(
  harnessId: HarnessId,
  mode: DispatchMode,
  opts: {
    cwd: string
    model?: string
    agent?: string
    prompt: string
  },
): string[] {
  const { cwd, model, agent, prompt } = opts
  switch (harnessId) {
    case "opencode": {
      if (mode === "headless") {
        const args = ["run", "--thinking"]
        if (model) args.push("--model", model)
        if (agent) args.push("--agent", agent)
        args.push("--", prompt)
        return args
      }
      // Interactive terminal mode: open the full OpenCode TUI in cwd (already set by terminal/execFile)
      const args: string[] = []
      if (prompt) args.push("--prompt", prompt)
      return args
    }
    case "claude": {
      if (mode === "headless") {
        const args = ["-p"]
        if (model) args.push("--model", model)
        if (agent) args.push("--agent", agent)
        args.push("--", prompt)
        return args
      }
      const args: string[] = []
      if (model) args.push("--model", model)
      if (agent) args.push("--agent", agent)
      if (prompt) args.push("--", prompt)
      return args
    }
    case "codex": {
      if (mode === "headless") {
        const args = ["exec"]
        if (model) args.push("--model", model)
        args.push("--", prompt)
        return args
      }
      const args: string[] = []
      if (model) args.push("--model", model)
      if (prompt) args.push("--", prompt)
      return args
    }
    case "gemini": {
      if (mode === "headless") {
        const args = ["-p", prompt]
        if (model) args.push("--model", model)
        return args
      }
      const args: string[] = []
      if (model) args.push("--model", model)
      return args
    }
    case "cursor":
    case "antigravity":
      return ["--", cwd]
  }
}

/**
 * Resolves a Windows npm `.cmd`/`.bat` shim to `[process.execPath, scriptPath]`
 * without invoking cmd.exe or any shell. Returns undefined if not safely resolvable.
 */
function resolveWindowsShimWithoutShell(
  binaryPath: string,
  nodeExecPath: string,
): { file: string; prefixArgs: string[] } | undefined {
  if (!/\.(cmd|bat)$/i.test(binaryPath)) return undefined
  const content = readTextFileSafe(binaryPath)
  if (!content) return undefined
  const shimDir = dirname(binaryPath)

  // Match standard npm shim target: "%_prog%" "%dp0%\node_modules\...\bin.js" %*
  // or "%~dp0\node_modules\...\bin.js" %* or "%dp0%\something.exe" %*
  const patterns = [
    /"%(?:~dp0|dp0%)[\\/]([^"\r\n]+?\.(?:[cm]?js))"/i,
    /"%(?:~dp0|dp0%)[\\/]([^"\r\n]+?\.exe)"/i,
  ]
  for (let i = 0; i < patterns.length; i += 1) {
    const match = patterns[i]!.exec(content)
    if (!match) continue
    const relTarget = match[1]!.replaceAll("\\", "/")
    const candidate = resolve(shimDir, relTarget)
    if (!isAbsolute(candidate) || !isFile(candidate)) continue
    if (i === 0) {
      return { file: nodeExecPath, prefixArgs: [candidate] }
    }
    return { file: candidate, prefixArgs: [] }
  }
  return undefined
}

function sanitizeWtArg(arg: string): string {
  // Windows Terminal (wt.exe) re-parses command lines after `--`, splitting on newlines,
  // unescaped semicolons (wt subcommand separator), and embedded double quotes.
  return arg
    .replace(/\r?\n+/g, " | ")
    .replaceAll('"', "'")
    .replaceAll(";", "\\;")
}

function wrapTerminalCommand(
  binary: string,
  harnessArgs: string[],
  cwd: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  tabTitle?: string,
): { file: string; args: string[]; warning?: string } {
  if (platform === "win32") {
    const wt = findBinaryInPath("wt.exe", { env, platform }) ?? findBinaryInPath("wt", { env, platform })
    if (wt) {
      const cleanTitle = (tabTitle ?? "Kanban Agent").replace(/[\r\n\t";]+/g, " ").trim().slice(0, 64)
      return {
        file: wt,
        args: ["--title", `Kanban · ${cleanTitle}`, "-d", cwd, "--", binary, ...harnessArgs.map(sanitizeWtArg)],
      }
    }
    const conhost =
      findBinaryInPath("conhost.exe", { env, platform }) ?? findBinaryInPath("conhost", { env, platform })
    if (conhost) {
      return {
        file: conhost,
        args: [binary, ...harnessArgs],
        warning: "Windows Terminal (wt.exe) not found; opened via conhost.exe.",
      }
    }
    return {
      file: binary,
      args: harnessArgs,
      warning: "Windows Terminal (wt.exe) not found; launching executable directly without shell.",
    }
  }

  if (platform === "darwin") {
    return {
      file: "open",
      args: ["-a", "Terminal", cwd],
      warning: "Opened Terminal at task directory; pass command manually if needed.",
    }
  }

  // Linux: probe common terminal emulators (no shell used)
  const terminals: readonly { bin: string; build: (cwd: string, cmd: string, args: string[]) => string[] }[] = [
    { bin: "gnome-terminal", build: (d, c, a) => ["--working-directory", d, "--", c, ...a] },
    { bin: "konsole", build: (d, c, a) => ["--workdir", d, "-e", c, ...a] },
    { bin: "kitty", build: (d, c, a) => ["--directory", d, c, ...a] },
    { bin: "alacritty", build: (d, c, a) => ["--working-directory", d, "-e", c, ...a] },
    { bin: "wezterm", build: (d, c, a) => ["start", "--cwd", d, "--", c, ...a] },
    { bin: "x-terminal-emulator", build: (_d, c, a) => ["-e", c, ...a] },
    { bin: "xterm", build: (_d, c, a) => ["-e", c, ...a] },
  ]
  for (const term of terminals) {
    const found = findBinaryInPath(term.bin, { env, platform })
    if (found) {
      return {
        file: found,
        args: term.build(cwd, binary, harnessArgs),
      }
    }
  }
  return {
    file: binary,
    args: harnessArgs,
    warning: "No supported terminal emulator found; launching executable directly.",
  }
}

const defaultSpawnFn: SpawnLike = (file, args, options) => {
  return execFile(file, [...args], {
    cwd: options.cwd,
    shell: false,
    windowsHide: options.windowsHide,
    env: options.env,
  })
}

/** Maximum number of stdout/stderr lines kept per task in memory. */
export const MAX_LOG_LINES = 500

/** Grace period before escalating a cancelled headless process to SIGKILL. */
export const DEFAULT_STOP_GRACE_MS = 1_500

export type HeadlessProcessRegistryOptions = {
  stopGraceMs?: number
  onLog?: (event: TaskLogEvent) => void
  onState?: (event: TaskRunStateEvent) => void
}

export type TrackHeadlessProcessInput = {
  taskId: string
  projectId: string
  child: ChildProcess
  harnessId: string
  model?: string
  agent?: string
  startedAt?: number
}

type ActiveHeadlessProcess = {
  taskId: string
  projectId: string
  child: ChildProcess
  pid?: number
  harnessId: string
  model?: string
  agent?: string
  startedAt: number
  exitCode: number | null
  cancelled: boolean
  finished: boolean
  stopTimer?: ReturnType<typeof setTimeout>
  buffers: Record<TaskLogStream, { text: string }>
}

/**
 * In-memory registry of headless harness processes keyed by `taskId`.
 * Keeps a 500-line ring buffer per task, emits live log/run-state callbacks,
 * and supports safe cancellation with SIGTERM -> SIGKILL escalation.
 */
export class HeadlessProcessRegistry {
  private readonly active = new Map<string, ActiveHeadlessProcess>()
  private readonly logs = new Map<string, TaskLogLine[]>()
  private readonly lastRuns = new Map<string, TaskLastRun>()
  private readonly stopGraceMs: number
  private readonly onLog?: (event: TaskLogEvent) => void
  private readonly onState?: (event: TaskRunStateEvent) => void

  constructor(options: HeadlessProcessRegistryOptions = {}) {
    const grace = options.stopGraceMs
    this.stopGraceMs =
      typeof grace === "number" && Number.isFinite(grace) && grace >= 0 ? grace : DEFAULT_STOP_GRACE_MS
    this.onLog = options.onLog
    this.onState = options.onState
  }

  track(input: TrackHeadlessProcessInput): void {
    const startedAt = input.startedAt ?? Date.now()
    const record: ActiveHeadlessProcess = {
      taskId: input.taskId,
      projectId: input.projectId,
      child: input.child,
      ...(typeof input.child.pid === "number" ? { pid: input.child.pid } : {}),
      harnessId: input.harnessId,
      ...(input.model ? { model: input.model } : {}),
      ...(input.agent ? { agent: input.agent } : {}),
      startedAt,
      exitCode: null,
      cancelled: false,
      finished: false,
      buffers: { stdout: { text: "" }, stderr: { text: "" } },
    }

    this.active.set(record.taskId, record)
    this.logs.set(record.taskId, [])
    this.lastRuns.set(record.taskId, {
      harnessId: record.harnessId,
      ...(record.model ? { model: record.model } : {}),
      ...(record.agent ? { agent: record.agent } : {}),
      state: "running",
      exitCode: null,
      startedAt,
    })
    this.emitState({ projectId: record.projectId, taskId: record.taskId, state: "running" })

    this.attachStream(record, "stdout", record.child.stdout)
    this.attachStream(record, "stderr", record.child.stderr)
    record.child.once("exit", (code) => {
      this.finish(record, typeof code === "number" ? code : null)
    })
    record.child.once("error", () => {
      this.finish(record, null)
    })
    record.child.once("close", (code) => {
      if (!record.finished) this.finish(record, typeof code === "number" ? code : null)
    })
  }

  /** Requests safe termination (SIGTERM, then SIGKILL after the grace period). */
  stop(taskId: string): boolean {
    const record = this.active.get(taskId)
    if (!record || record.finished) return false
    record.cancelled = true
    try {
      record.child.kill("SIGTERM")
    } catch {
      // The fallback timer below still attempts SIGKILL.
    }

    if (record.stopTimer) {
      clearTimeout(record.stopTimer)
      record.stopTimer = undefined
    }
    if (this.stopGraceMs <= 0) {
      this.killForcefully(record)
    } else {
      record.stopTimer = setTimeout(() => {
        record.stopTimer = undefined
        this.killForcefully(record)
      }, this.stopGraceMs)
      record.stopTimer.unref?.()
    }
    return true
  }

  getLogs(taskId: string): TaskLogsSnapshot {
    const lines = this.logs.get(taskId) ?? []
    const lastRun = this.lastRuns.get(taskId)
    return {
      lines: lines.map((line) => ({ ...line })),
      lastRun: lastRun ? { ...lastRun } : null,
    }
  }

  hasActive(taskId: string): boolean {
    const record = this.active.get(taskId)
    return Boolean(record && !record.finished)
  }

  dispose(): void {
    for (const record of this.active.values()) {
      if (record.stopTimer) {
        clearTimeout(record.stopTimer)
        record.stopTimer = undefined
      }
    }
  }

  private killForcefully(record: ActiveHeadlessProcess): void {
    if (record.finished) return
    try {
      record.child.kill("SIGKILL")
    } catch {
      // Process may already have exited.
    }
  }

  private attachStream(
    record: ActiveHeadlessProcess,
    stream: TaskLogStream,
    readable: NodeJS.ReadableStream | null | undefined,
  ): void {
    if (!readable || typeof readable.on !== "function") return
    readable.on("data", (chunk: Buffer | string) => {
      if (record.finished) return
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8")
      const buffer = record.buffers[stream]
      buffer.text += text
      const parts = buffer.text.split(/\r\n|\n|\r/)
      buffer.text = parts.pop() ?? ""
      for (const line of parts) this.pushLine(record, stream, line)
    })
  }

  private pushLine(record: ActiveHeadlessProcess, stream: TaskLogStream, line: string): void {
    if (this.active.get(record.taskId) !== record) return
    const entry: TaskLogLine = { stream, line, ts: Date.now() }
    const buffer = this.logs.get(record.taskId) ?? []
    buffer.push(entry)
    if (buffer.length > MAX_LOG_LINES) buffer.splice(0, buffer.length - MAX_LOG_LINES)
    this.logs.set(record.taskId, buffer)
    this.emitLog({
      projectId: record.projectId,
      taskId: record.taskId,
      stream,
      line,
      ts: entry.ts,
    })
  }

  private finish(record: ActiveHeadlessProcess, code: number | null): void {
    if (record.finished) return
    record.finished = true
    if (record.stopTimer) {
      clearTimeout(record.stopTimer)
      record.stopTimer = undefined
    }

    for (const stream of ["stdout", "stderr"] as const) {
      const buffer = record.buffers[stream]
      if (buffer.text.length > 0) {
        const line = buffer.text
        buffer.text = ""
        this.pushLine(record, stream, line)
      }
    }

    const isCurrent = this.active.get(record.taskId) === record
    if (isCurrent) this.active.delete(record.taskId)
    const exitCode = typeof code === "number" ? code : null
    record.exitCode = exitCode
    const state: TaskRunState = record.cancelled ? "cancelled" : exitCode === 0 ? "succeeded" : "failed"

    if (isCurrent) {
      this.lastRuns.set(record.taskId, {
        harnessId: record.harnessId,
        ...(record.model ? { model: record.model } : {}),
        ...(record.agent ? { agent: record.agent } : {}),
        state,
        exitCode,
        startedAt: record.startedAt,
        finishedAt: Date.now(),
      })
      this.emitState({
        projectId: record.projectId,
        taskId: record.taskId,
        state,
        ...(typeof exitCode === "number" ? { exitCode } : {}),
      })
    }
  }

  private emitLog(event: TaskLogEvent): void {
    try {
      this.onLog?.(event)
    } catch {
      // Listener failures must never break process tracking.
    }
  }

  private emitState(event: TaskRunStateEvent): void {
    try {
      this.onState?.(event)
    } catch {
      // Listener failures must never break process tracking.
    }
  }
}

/**
 * Safely dispatches a task to an allowlisted coding harness using `execFile`
 * with `shell: false` (never invokes a shell).
 */
export async function dispatchTaskToHarness(
  options: DispatchTaskOptions,
): Promise<DispatchResult> {
  const rawHarness = typeof options.harnessId === "string" ? options.harnessId.trim().toLowerCase() : ""
  if (!isHarnessId(rawHarness)) {
    throw new DispatchError(
      `Invalid harness "${String(options.harnessId)}". Allowed harnesses: ${HARNESS_DISPATCH_ALLOWLIST.join(", ")}.`,
      "invalid_harness",
      400,
    )
  }
  const harnessId: HarnessId = rawHarness
  const capabilities = HARNESS_CAPABILITIES[harnessId]

  const mode: DispatchMode = options.mode === "headless" ? "headless" : options.mode === "terminal" ? "terminal" : capabilities.headless ? "headless" : "terminal"
  if (mode === "headless" && !capabilities.headless) {
    throw new DispatchError(
      `Harness "${harnessId}" does not support headless mode. Use mode "terminal".`,
      "unsupported_mode",
      400,
    )
  }

  let model = options.model !== undefined && options.model.trim() ? validateSafeToken(options.model, "model") : undefined
  let agent = options.agent !== undefined && options.agent.trim() ? validateSafeToken(options.agent, "agent") : undefined
  let profileId: string | undefined

  if (options.profileId !== undefined && options.profileId.trim()) {
    const requestedProfileId = validateSafeToken(options.profileId, "profileId")
    const profile = (options.profiles ?? []).find((item) => item.id === requestedProfileId)
    if (!profile) {
      throw new DispatchError(`Execution profile "${requestedProfileId}" was not found.`, "invalid_argument", 400)
    }
    if (normalizeHarnessAlias(profile.harness) !== harnessId) {
      throw new DispatchError(
        `Execution profile "${profile.name}" belongs to harness "${profile.harness}", not "${harnessId}".`,
        "invalid_argument",
        400,
      )
    }
    profileId = profile.id
    if (!model && profile.model?.trim()) {
      model = validateSafeToken(profile.model, "model")
    }
  }

  const rawCwd = taskDirectory(options.task) || options.projectRoot
  if (!rawCwd || /[\0\r\n]/.test(rawCwd)) {
    throw new DispatchError("Task working directory is invalid.", "invalid_cwd", 400)
  }
  const cwd = resolve(rawCwd)
  if (!options.dryRun && !isDir(cwd)) {
    throw new DispatchError(`Working directory does not exist: ${cwd}`, "invalid_cwd", 400)
  }

  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const nodeExecPath = options.nodeExecPath ?? process.execPath
  const prompt = buildPrompt(options)

  // Locate binary
  let binaryPath: string | undefined
  for (const binName of HARNESS_BINARIES[harnessId]) {
    binaryPath = findBinaryInPath(binName, { env, platform })
    if (binaryPath) break
  }

  if (!binaryPath && !options.dryRun) {
    throw new DispatchError(
      `Harness "${harnessId}" binary was not found on PATH.`,
      "not_installed",
      400,
    )
  }

  const effectiveBinary = binaryPath ?? HARNESS_BINARIES[harnessId][0]!
  const harnessName =
    harnessId === "opencode"
      ? "OpenCode"
      : harnessId === "claude"
        ? "Claude Code"
        : harnessId === "codex"
          ? "Codex CLI"
          : harnessId === "gemini"
            ? "Gemini CLI"
            : harnessId === "cursor"
              ? "Cursor"
              : "Antigravity"

  let resolvedFile = effectiveBinary
  let resolvedPrefixArgs: string[] = []
  if (platform === "win32" && binaryPath && /\.(cmd|bat)$/i.test(binaryPath)) {
    const shim = resolveWindowsShimWithoutShell(binaryPath, nodeExecPath)
    if (shim) {
      resolvedFile = shim.file
      resolvedPrefixArgs = shim.prefixArgs
    } else if (!options.dryRun) {
      throw new DispatchError(
        `Cannot safely execute Windows shim "${binaryPath}" without a shell.`,
        "spawn_failed",
        500,
      )
    }
  }

  const harnessArgs = buildHarnessArgs(harnessId, mode, {
    cwd,
    model: capabilities.supportsModel ? model : undefined,
    agent: capabilities.supportsAgent ? agent : undefined,
    prompt,
  })

  let spawnFile = resolvedFile
  let spawnArgs = [...resolvedPrefixArgs, ...harnessArgs]
  let warning: string | undefined

  const isGuiHarness = harnessId === "cursor" || harnessId === "antigravity"
  if (mode === "terminal" && !isGuiHarness) {
    const wrapped = wrapTerminalCommand(resolvedFile, spawnArgs, cwd, platform, env, options.task.title)
    spawnFile = wrapped.file
    spawnArgs = wrapped.args
    warning = wrapped.warning
  }

  if (options.dryRun) {
    return {
      harnessId,
      harnessName,
      mode,
      command: spawnFile,
      args: spawnArgs,
      cwd,
      dryRun: true,
      ...(model ? { model } : {}),
      ...(agent ? { agent } : {}),
      ...(profileId ? { profileId } : {}),
      ...(warning ? { warning } : {}),
    }
  }

  const spawnFn = options.spawnFn ?? defaultSpawnFn

  let child: ChildProcess
  try {
    child = spawnFn(spawnFile, spawnArgs, {
      cwd,
      shell: false,
      detached: mode === "terminal",
      windowsHide: mode === "headless",
      stdio: mode === "terminal" ? "ignore" : ["ignore", "pipe", "pipe"],
      env: {
        ...env,
        KANBAN_AGENT_TASK_ID: options.task.id,
        KANBAN_AGENT_PROJECT_ID: options.task.projectID,
      },
    })
  } catch (error) {
    throw new DispatchError(
      `Failed to launch ${harnessName}: ${error instanceof Error ? error.message : String(error)}`,
      "spawn_failed",
      500,
    )
  }

  // Terminal dispatches may launch through a short-lived wrapper (wt.exe/conhost on
  // Windows); persisting its PID would make pollPidWatch() flip the task to idle.
  const trackedPid = mode === "headless" ? child.pid : undefined
  const meta = {
    harness: harnessId,
    ...(model ? { model } : {}),
    ...(typeof trackedPid === "number" ? { pid: trackedPid } : {}),
  }

  if (mode === "headless") {
    if (options.registry) {
      options.registry.track({
        taskId: options.task.id,
        projectId: options.task.projectID,
        child,
        harnessId,
        ...(model ? { model } : {}),
        ...(agent ? { agent } : {}),
        startedAt: Date.now(),
      })
    } else {
      // Drain stdio so long-running headless agents never stall on a full pipe.
      child.stdout?.resume()
      child.stderr?.resume()
    }
    options.onLiveStatus?.("running", meta)
    let settled = false
    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      options.onLiveStatus?.("idle", { ...meta, code })
    }
    child.once("exit", (code) => finish(code))
    child.once("error", () => finish(null))
  } else {
    options.onLiveStatus?.("running", meta)
    child.unref?.()
  }

  return {
    harnessId,
    harnessName,
    mode,
    command: spawnFile,
    args: spawnArgs,
    cwd,
    dryRun: false,
    ...(typeof trackedPid === "number" ? { pid: trackedPid } : {}),
    ...(model ? { model } : {}),
    ...(agent ? { agent } : {}),
    ...(profileId ? { profileId } : {}),
    ...(warning ? { warning } : {}),
  }
}
