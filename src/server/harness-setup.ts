import { existsSync, lstatSync, readdirSync, statSync } from "node:fs"
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  buildMcpCommand,
  buildOpenCodeMcpEntry,
  buildStandardMcpServerEntry,
  DEFAULT_MCP_SERVER_NAME,
  OPENCODE_SCHEMA_URL,
  parseCodexMcpServer,
  upsertCodexMcpSection,
  VALID_HARNESS_IDS,
  type HarnessId,
  type McpCommandSpec,
} from "../shared/mcp-config.ts"
import { resolveConfigDir } from "./registry.ts"
import { readServerInfo } from "./security.ts"
import { installKanbanSkill } from "./skill-template.ts"

export type HarnessInstallStatus = "installed" | "outdated" | "not_installed" | "not_detected"

export type HarnessDetection = {
  id: HarnessId
  name: string
  detected: boolean
  configPath: string
  status: HarnessInstallStatus
  existingCommand?: string[]
  reason: string
  binaryPath?: string
  configExists: boolean
  detectDir: string
}

export type HarnessSetupAction =
  | "installed"
  | "updated"
  | "already_installed"
  | "skipped_not_detected"
  | "skipped_outdated"
  | "would_install"
  | "would_update"
  | "error"

export type HarnessSetupItem = {
  id: HarnessId
  name: string
  statusBefore: HarnessInstallStatus
  action: HarnessSetupAction
  configPath: string
  backupPath?: string
  command?: string[]
  reason: string
  error?: string
}

export type HarnessSetupResult = {
  dryRun: boolean
  force: boolean
  usePath: boolean
  command: McpCommandSpec
  results: HarnessSetupItem[]
  skill?: {
    installed: boolean
    files?: string[]
    skipped?: boolean
    reason?: string
  }
}

export type DoctorCheck = {
  name: string
  ok: boolean
  severity: "ok" | "warn" | "error"
  detail: string
}

export type DoctorResult = {
  ok: boolean
  nodeVersion: string
  platform: NodeJS.Platform
  cliPath: string
  cliExists: boolean
  pathBinary?: string
  server: {
    running: boolean
    url?: string
    port?: number
    error?: string
  }
  harnesses: HarnessDetection[]
  checks: DoctorCheck[]
}

export type HarnessDetectOptions = {
  homeDir?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  cliPath?: string
  nodeExecPath?: string
  serverName?: string
}

export type HarnessSetupOptions = HarnessDetectOptions & {
  dryRun?: boolean
  all?: boolean
  harnesses?: readonly HarnessId[]
  force?: boolean
  usePath?: boolean
  withSkill?: boolean
}

export type DoctorOptions = HarnessDetectOptions & {
  configDir?: string
  skipServerCheck?: boolean
  fetchImpl?: typeof fetch
}

type HarnessFormat = "opencode" | "mcpServers" | "codex-toml"

type HarnessSpec = {
  id: HarnessId
  name: string
  format: HarnessFormat
  binaryNames: readonly string[]
  detectDir: string
  configPath: string
}

export function resolveDefaultCliPath(): string {
  const selfDir = dirname(fileURLToPath(import.meta.url))
  const compiled = resolve(selfDir, "cli.js")
  if (existsSync(compiled)) return compiled
  const repoDist = resolve(selfDir, "..", "..", "dist", "server", "cli.js")
  if (existsSync(repoDist)) return repoDist
  return compiled
}

function getHarnessSpecs(
  homeDir: string,
  env: NodeJS.ProcessEnv,
): HarnessSpec[] {
  const xdgConfig = env.XDG_CONFIG_HOME?.trim() || join(homeDir, ".config")
  const codexHome = env.CODEX_HOME?.trim() || join(homeDir, ".codex")
  return [
    {
      id: "opencode",
      name: "OpenCode",
      format: "opencode",
      binaryNames: ["opencode"],
      detectDir: join(xdgConfig, "opencode"),
      configPath: join(xdgConfig, "opencode", "opencode.json"),
    },
    {
      id: "claude",
      name: "Claude Code",
      format: "mcpServers",
      binaryNames: ["claude"],
      detectDir: join(homeDir, ".claude"),
      configPath: join(homeDir, ".claude.json"),
    },
    {
      id: "cursor",
      name: "Cursor",
      format: "mcpServers",
      binaryNames: ["cursor"],
      detectDir: join(homeDir, ".cursor"),
      configPath: join(homeDir, ".cursor", "mcp.json"),
    },
    {
      id: "codex",
      name: "Codex CLI",
      format: "codex-toml",
      binaryNames: ["codex"],
      detectDir: codexHome,
      configPath: join(codexHome, "config.toml"),
    },
    {
      id: "gemini",
      name: "Gemini CLI",
      format: "mcpServers",
      binaryNames: ["gemini"],
      detectDir: join(homeDir, ".gemini"),
      configPath: join(homeDir, ".gemini", "settings.json"),
    },
    {
      id: "antigravity",
      name: "Antigravity",
      format: "mcpServers",
      binaryNames: ["antigravity", "agy"],
      detectDir: join(homeDir, ".gemini", "antigravity"),
      configPath: join(homeDir, ".gemini", "antigravity", "mcp_config.json"),
    },
  ]
}

function getEnvValue(
  env: NodeJS.ProcessEnv,
  name: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (env[name] !== undefined) return env[name]
  if (platform === "win32") {
    const lower = name.toLowerCase()
    for (const [k, v] of Object.entries(env)) {
      if (k.toLowerCase() === lower) return v
    }
  }
  return undefined
}

export function findBinaryInPath(
  binaryName: string,
  options: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {},
): string | undefined {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const pathValue = getEnvValue(env, "PATH", platform)
  if (!pathValue) return undefined

  const pathDelimiter = platform === "win32" ? ";" : ":"
  const dirs = pathValue.split(pathDelimiter).map((d) => d.trim()).filter(Boolean)
  const pathext =
    platform === "win32"
      ? (getEnvValue(env, "PATHEXT", platform) || ".COM;.EXE;.BAT;.CMD")
          .split(";")
          .map((ext) => ext.trim())
          .filter(Boolean)
      : [""]

  const winExts = /\.[a-z0-9]+$/i.test(binaryName) ? ["", ...pathext] : pathext

  for (const dir of dirs) {
    if (platform === "win32") {
      for (const ext of winExts) {
        const candidate = join(dir, `${binaryName}${ext}`)
        try {
          const info = statSync(candidate)
          if (info.isFile()) return candidate
        } catch {
          // Windows Store App Execution Aliases (e.g. WindowsApps\wt.exe) throw EACCES on statSync;
          // lstatSync succeeds on these reparse points.
          try {
            const linfo = lstatSync(candidate)
            if (linfo.isFile() || linfo.isSymbolicLink()) return candidate
          } catch {
            // continue searching
          }
        }
      }
    } else {
      const candidate = join(dir, binaryName)
      try {
        const info = statSync(candidate)
        if (info.isFile() && (info.mode & 0o111) !== 0) return candidate
      } catch {
        // continue searching
      }
    }
  }
  return undefined
}

function normalizeForCompare(p: string, platform: NodeJS.Platform): string {
  const resolved = resolve(p)
  return platform === "win32" ? resolved.replaceAll("/", "\\").toLowerCase() : resolved
}

function stripWinExt(name: string, platform: NodeJS.Platform): string {
  if (platform !== "win32") return name
  return name.replace(/\.(exe|cmd|bat|com)$/i, "")
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isFilePathLike(value: string, platform: NodeJS.Platform): boolean {
  if (isAbsolute(value)) return true
  if (value.includes("/") || (platform === "win32" && value.includes("\\"))) return true
  if (/^[A-Za-z]:[\\/]/.test(value)) return true
  return false
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function isGeminiDirMeaningful(detectDir: string): boolean {
  if (!isDirectory(detectDir)) return false
  try {
    const entries = readdirSync(detectDir)
    if (entries.length === 0) return true
    return entries.some((entry) => entry.toLowerCase() !== "antigravity")
  } catch {
    return false
  }
}

type ExistingEntryInspection = {
  found: boolean
  command?: string[]
  validShape: boolean
  shapeIssue?: string
  parseError?: string
}

async function inspectExistingEntry(
  spec: HarnessSpec,
  serverName: string,
): Promise<ExistingEntryInspection> {
  if (!existsSync(spec.configPath)) {
    return { found: false, validShape: true }
  }

  let raw: string
  try {
    raw = await readFile(spec.configPath, "utf8")
  } catch (error) {
    return {
      found: false,
      validShape: false,
      parseError: `Could not read ${spec.configPath}: ${error instanceof Error ? error.message : String(error)}`,
    }
  }

  if (spec.format === "codex-toml") {
    const parsed = parseCodexMcpServer(raw, serverName)
    if (!parsed) return { found: false, validShape: true }
    if (!parsed.command || !Array.isArray(parsed.args)) {
      return {
        found: true,
        validShape: false,
        command: parsed.command ? [parsed.command, ...(parsed.args ?? [])] : undefined,
        shapeIssue: `Section [mcp_servers.${serverName}] is missing command or args`,
      }
    }
    return {
      found: true,
      validShape: true,
      command: [parsed.command, ...parsed.args],
    }
  }

  if (!raw.trim()) {
    return { found: false, validShape: true }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return {
      found: false,
      validShape: false,
      parseError: `Invalid JSON in ${spec.configPath}: ${error instanceof Error ? error.message : String(error)}`,
    }
  }

  if (!isPlainObject(parsed)) {
    return {
      found: false,
      validShape: false,
      parseError: `Expected top-level JSON object in ${spec.configPath}`,
    }
  }

  if (spec.format === "opencode") {
    const mcp = parsed.mcp
    if (!isPlainObject(mcp) || !(serverName in mcp)) {
      return { found: false, validShape: true }
    }
    const entry = mcp[serverName]
    if (!isPlainObject(entry)) {
      return {
        found: true,
        validShape: false,
        shapeIssue: `OpenCode mcp["${serverName}"] must be an object`,
      }
    }
    const command = Array.isArray(entry.command)
      ? entry.command.filter((item): item is string => typeof item === "string")
      : undefined
    if (entry.type !== "local") {
      return {
        found: true,
        command,
        validShape: false,
        shapeIssue: `OpenCode mcp["${serverName}"].type must be "local"`,
      }
    }
    if (entry.enabled === false) {
      return {
        found: true,
        command,
        validShape: false,
        shapeIssue: `OpenCode mcp["${serverName}"] is disabled (enabled: false)`,
      }
    }
    if (!Array.isArray(entry.command) || entry.command.length === 0 || !entry.command.every((c) => typeof c === "string")) {
      return {
        found: true,
        command,
        validShape: false,
        shapeIssue: `OpenCode mcp["${serverName}"].command must be a non-empty string array`,
      }
    }
    return {
      found: true,
      command: entry.command,
      validShape: true,
    }
  }

  const servers = parsed.mcpServers
  if (!isPlainObject(servers) || !(serverName in servers)) {
    return { found: false, validShape: true }
  }
  const entry = servers[serverName]
  if (!isPlainObject(entry)) {
    return {
      found: true,
      validShape: false,
      shapeIssue: `mcpServers["${serverName}"] must be an object`,
    }
  }
  const cmd = typeof entry.command === "string" ? entry.command : undefined
  const args = Array.isArray(entry.args)
    ? entry.args.filter((item): item is string => typeof item === "string")
    : undefined
  if (!cmd || !Array.isArray(entry.args) || !entry.args.every((item) => typeof item === "string")) {
    return {
      found: true,
      command: cmd ? [cmd, ...(args ?? [])] : undefined,
      validShape: false,
      shapeIssue: `mcpServers["${serverName}"] must have string command and string[] args`,
    }
  }
  return {
    found: true,
    command: [cmd, ...entry.args],
    validShape: true,
  }
}

function classifyExistingCommand(
  command: string[],
  options: {
    cliPath: string
    env: NodeJS.ProcessEnv
    platform: NodeJS.Platform
  },
): { status: "installed" | "outdated"; reason: string } {
  if (command.length < 2 || command[command.length - 1] !== "mcp") {
    return {
      status: "outdated",
      reason: `Existing command does not end with "mcp": ${command.join(" ")}`,
    }
  }

  const first = command[0]!
  const { cliPath, env, platform } = options
  const expectedCliNorm = normalizeForCompare(cliPath, platform)

  // Form A: [kanban-agent, "mcp"] or [/abs/path/to/kanban-agent, "mcp"]
  if (command.length === 2) {
    const base = stripWinExt(basename(first), platform).toLowerCase()
    if (isFilePathLike(first, platform)) {
      if (!isFile(first)) {
        return {
          status: "outdated",
          reason: `Configured binary path does not exist: ${first}`,
        }
      }
      return {
        status: "installed",
        reason: `Configured using existing binary ${first}`,
      }
    }
    if (base === DEFAULT_MCP_SERVER_NAME) {
      const found = findBinaryInPath(first, { env, platform })
      if (!found) {
        return {
          status: "outdated",
          reason: `Configured command "${first}" was not found on PATH`,
        }
      }
      return {
        status: "installed",
        reason: `Configured via PATH command "${first}" (${found})`,
      }
    }
    return {
      status: "outdated",
      reason: `Unexpected command "${first}" for ${DEFAULT_MCP_SERVER_NAME} MCP server`,
    }
  }

  // Form B: [nodeExecPath, absCliPath, "mcp"]
  if (command.length === 3) {
    const script = command[1]!
    if (isFilePathLike(first, platform)) {
      if (!isFile(first)) {
        return {
          status: "outdated",
          reason: `Configured runtime executable does not exist: ${first}`,
        }
      }
    } else if (!findBinaryInPath(first, { env, platform })) {
      return {
        status: "outdated",
        reason: `Configured runtime "${first}" was not found on PATH`,
      }
    }

    if (!isFilePathLike(script, platform)) {
      return {
        status: "outdated",
        reason: `Configured CLI script is not a valid path: ${script}`,
      }
    }
    if (!isFile(script)) {
      return {
        status: "outdated",
        reason: `Configured CLI script does not exist: ${script}`,
      }
    }
    if (normalizeForCompare(script, platform) !== expectedCliNorm) {
      return {
        status: "outdated",
        reason: `Configured CLI path (${script}) differs from current CLI path (${cliPath})`,
      }
    }
    return {
      status: "installed",
      reason: `Configured and up to date (${script})`,
    }
  }

  return {
    status: "outdated",
    reason: `Existing command has unexpected arguments: ${command.join(" ")}`,
  }
}

export async function detectHarnesses(
  options: HarnessDetectOptions = {},
): Promise<HarnessDetection[]> {
  const homeDir = resolve(options.homeDir ?? homedir())
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const cliPath = resolve(options.cliPath ?? resolveDefaultCliPath())
  const serverName = options.serverName?.trim() || DEFAULT_MCP_SERVER_NAME
  const specs = getHarnessSpecs(homeDir, env)

  const detections: HarnessDetection[] = []
  for (const spec of specs) {
    let binaryPath: string | undefined
    for (const bin of spec.binaryNames) {
      binaryPath = findBinaryInPath(bin, { env, platform })
      if (binaryPath) break
    }
    const configExists = isFile(spec.configPath)
    const dirDetected =
      spec.id === "gemini" ? isGeminiDirMeaningful(spec.detectDir) : isDirectory(spec.detectDir)

    const existing = await inspectExistingEntry(spec, serverName)
    const detected = Boolean(binaryPath || configExists || dirDetected || existing.found)

    let status: HarnessInstallStatus
    let reason: string

    if (existing.parseError) {
      status = "outdated"
      reason = existing.parseError
    } else if (existing.found) {
      if (!existing.validShape || !existing.command) {
        status = "outdated"
        reason = existing.shapeIssue || `Existing ${serverName} MCP entry is invalid`
      } else {
        const classified = classifyExistingCommand(existing.command, { cliPath, env, platform })
        status = classified.status
        reason = classified.reason
      }
    } else if (detected) {
      status = "not_installed"
      reason = binaryPath
        ? `Detected via ${binaryPath}; ${serverName} MCP entry is not configured`
        : configExists
          ? `Detected via ${spec.configPath}; ${serverName} MCP entry is not configured`
          : `Detected via ${spec.detectDir}; ${serverName} MCP entry is not configured`
    } else {
      status = "not_detected"
      reason = `${spec.name} was not detected on this machine`
    }

    detections.push({
      id: spec.id,
      name: spec.name,
      detected,
      configPath: spec.configPath,
      status,
      ...(existing.command ? { existingCommand: existing.command } : {}),
      reason,
      ...(binaryPath ? { binaryPath } : {}),
      configExists,
      detectDir: spec.detectDir,
    })
  }

  return detections
}

async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const temporary = `${filePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`
  try {
    await writeFile(temporary, content, "utf8")
    await rename(temporary, filePath)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

async function writeConfigWithBackup(
  spec: HarnessSpec,
  commandSpec: McpCommandSpec,
  serverName: string,
): Promise<{ backupPath?: string }> {
  const exists = existsSync(spec.configPath)
  let raw = ""
  if (exists) {
    raw = await readFile(spec.configPath, "utf8")
  }

  let nextContent: string
  if (spec.format === "codex-toml") {
    nextContent = upsertCodexMcpSection(raw, commandSpec, serverName)
  } else {
    let root: Record<string, unknown> = {}
    if (raw.trim()) {
      const parsed: unknown = JSON.parse(raw)
      if (!isPlainObject(parsed)) {
        throw new Error(`Expected top-level JSON object in ${spec.configPath}`)
      }
      root = { ...parsed }
    }

    if (spec.format === "opencode") {
      if (root.$schema === undefined) {
        root.$schema = OPENCODE_SCHEMA_URL
      }
      const existingMcp = root.mcp
      if (existingMcp !== undefined && !isPlainObject(existingMcp)) {
        throw new Error(`Expected "mcp" to be a JSON object in ${spec.configPath}`)
      }
      root.mcp = {
        ...(isPlainObject(existingMcp) ? existingMcp : {}),
        [serverName]: buildOpenCodeMcpEntry(commandSpec),
      }
    } else {
      const existingServers = root.mcpServers
      if (existingServers !== undefined && !isPlainObject(existingServers)) {
        throw new Error(`Expected "mcpServers" to be a JSON object in ${spec.configPath}`)
      }
      root.mcpServers = {
        ...(isPlainObject(existingServers) ? existingServers : {}),
        [serverName]: buildStandardMcpServerEntry(commandSpec),
      }
    }
    nextContent = JSON.stringify(root, null, 2) + "\n"
  }

  let backupPath: string | undefined
  if (exists) {
    backupPath = `${spec.configPath}.bak`
    await copyFile(spec.configPath, backupPath)
  }

  await atomicWriteFile(spec.configPath, nextContent)
  return { backupPath }
}

export async function setupHarnesses(
  options: HarnessSetupOptions = {},
): Promise<HarnessSetupResult> {
  const homeDir = resolve(options.homeDir ?? homedir())
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const cliPath = resolve(options.cliPath ?? resolveDefaultCliPath())
  const nodeExecPath = options.nodeExecPath ?? process.execPath
  const serverName = options.serverName?.trim() || DEFAULT_MCP_SERVER_NAME
  const dryRun = Boolean(options.dryRun)
  const force = Boolean(options.force)
  const usePath = Boolean(options.usePath)

  const commandSpec = buildMcpCommand({
    useNodePath: !usePath,
    nodeExecPath,
    cliPath,
    serverName,
  })

  const specs = getHarnessSpecs(homeDir, env)
  const specById = new Map<HarnessId, HarnessSpec>(specs.map((s) => [s.id, s]))

  const detections = await detectHarnesses({
    homeDir,
    env,
    platform,
    cliPath,
    nodeExecPath,
    serverName,
  })

  const explicitTargets =
    options.harnesses && options.harnesses.length > 0 ? new Set(options.harnesses) : undefined
  if (explicitTargets) {
    for (const id of explicitTargets) {
      if (!(VALID_HARNESS_IDS as readonly string[]).includes(id)) {
        throw new Error(
          `Invalid harness "${String(id)}". Must be one of: ${VALID_HARNESS_IDS.join(", ")}.`,
        )
      }
    }
  }

  const results: HarnessSetupItem[] = []
  for (const detection of detections) {
    const isSelected = explicitTargets ? explicitTargets.has(detection.id) : true
    if (!isSelected) continue

    const spec = specById.get(detection.id)!

    if (detection.status === "not_detected" && !explicitTargets) {
      results.push({
        id: detection.id,
        name: detection.name,
        statusBefore: detection.status,
        action: "skipped_not_detected",
        configPath: detection.configPath,
        reason: detection.reason,
      })
      continue
    }

    if (detection.status === "installed" && !force) {
      results.push({
        id: detection.id,
        name: detection.name,
        statusBefore: detection.status,
        action: "already_installed",
        configPath: detection.configPath,
        command: detection.existingCommand,
        reason: `${detection.reason} (skipped; pass --force to overwrite)`,
      })
      continue
    }

    if (detection.status === "outdated" && !force) {
      results.push({
        id: detection.id,
        name: detection.name,
        statusBefore: detection.status,
        action: "skipped_outdated",
        configPath: detection.configPath,
        command: detection.existingCommand,
        reason: `${detection.reason} (pass --force to update)`,
      })
      continue
    }

    const isUpdate = detection.status === "installed" || detection.status === "outdated"
    if (dryRun) {
      results.push({
        id: detection.id,
        name: detection.name,
        statusBefore: detection.status,
        action: isUpdate ? "would_update" : "would_install",
        configPath: detection.configPath,
        command: commandSpec.fullCommand,
        reason: isUpdate
          ? `Would update ${detection.name} config at ${detection.configPath}`
          : `Would add ${serverName} MCP server to ${detection.configPath}`,
      })
      continue
    }

    try {
      const { backupPath } = await writeConfigWithBackup(spec, commandSpec, serverName)
      results.push({
        id: detection.id,
        name: detection.name,
        statusBefore: detection.status,
        action: isUpdate ? "updated" : "installed",
        configPath: detection.configPath,
        ...(backupPath ? { backupPath } : {}),
        command: commandSpec.fullCommand,
        reason: isUpdate
          ? `Updated ${serverName} MCP entry${backupPath ? ` (backup: ${backupPath})` : ""}`
          : `Installed ${serverName} MCP entry${backupPath ? ` (backup: ${backupPath})` : ""}`,
      })
    } catch (error) {
      results.push({
        id: detection.id,
        name: detection.name,
        statusBefore: detection.status,
        action: "error",
        configPath: detection.configPath,
        reason: error instanceof Error ? error.message : String(error),
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  let skillResult: HarnessSetupResult["skill"]
  if (options.withSkill) {
    const skillPath = join(homeDir, ".agents", "skills", "kanban-agent", "SKILL.md")
    if (dryRun) {
      const exists = existsSync(skillPath)
      if (exists && !force) {
        skillResult = {
          installed: false,
          skipped: true,
          files: [skillPath],
          reason: "Skill already installed (pass --force to overwrite)",
        }
      } else {
        skillResult = {
          installed: false,
          skipped: true,
          files: [skillPath],
          reason: exists
            ? `Would overwrite skill at ${skillPath}`
            : `Would install skill at ${skillPath}`,
        }
      }
    } else {
      try {
        const installed = await installKanbanSkill({
          target: "agents",
          homeDir,
          force,
        })
        skillResult = {
          installed: true,
          files: installed.files,
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (!force && message.includes("Refusing to overwrite")) {
          skillResult = {
            installed: false,
            skipped: true,
            files: [skillPath],
            reason: "Skill already installed (pass --force to overwrite)",
          }
        } else {
          skillResult = {
            installed: false,
            reason: message,
          }
        }
      }
    }
  }

  return {
    dryRun,
    force,
    usePath,
    command: commandSpec,
    results,
    ...(skillResult ? { skill: skillResult } : {}),
  }
}

export async function runDoctor(options: DoctorOptions = {}): Promise<DoctorResult> {
  const homeDir = resolve(options.homeDir ?? homedir())
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const cliPath = resolve(options.cliPath ?? resolveDefaultCliPath())
  const nodeVersion = process.version
  const majorVersion = Number(nodeVersion.replace(/^v/, "").split(".")[0])
  const nodeOk = Number.isFinite(majorVersion) && majorVersion >= 22
  const cliExists = isFile(cliPath)
  const pathBinary = findBinaryInPath(DEFAULT_MCP_SERVER_NAME, { env, platform })

  const checks: DoctorCheck[] = [
    {
      name: "node",
      ok: nodeOk,
      severity: nodeOk ? "ok" : "error",
      detail: nodeOk
        ? `Node.js ${nodeVersion} (>= 22 required)`
        : `Node.js ${nodeVersion} is unsupported (>= 22 required)`,
    },
    {
      name: "cli",
      ok: cliExists,
      severity: cliExists ? "ok" : "error",
      detail: cliExists
        ? `CLI entrypoint found at ${cliPath}`
        : `CLI entrypoint missing at ${cliPath} (run npm run build)`,
    },
    {
      name: "path",
      ok: Boolean(pathBinary),
      severity: pathBinary ? "ok" : "warn",
      detail: pathBinary
        ? `kanban-agent binary found on PATH: ${pathBinary}`
        : "kanban-agent is not on PATH (setup uses absolute node + cli.js path by default)",
    },
  ]

  let server: DoctorResult["server"] = { running: false }
  if (!options.skipServerCheck) {
    const configDir = resolveConfigDir(options.configDir)
    const info = await readServerInfo(configDir)
    if (!info) {
      server = { running: false }
      checks.push({
        name: "server",
        ok: true,
        severity: "warn",
        detail: "Local server is not running (missing server.json)",
      })
    } else {
      const fetchFn = options.fetchImpl ?? fetch
      try {
        const res = await fetchFn(`${info.url}/api/health`, {
          headers: { Authorization: `Bearer ${info.token}` },
          signal: AbortSignal.timeout(1500),
        })
        const payload = (await res.json().catch(() => null)) as { ok?: unknown } | null
        if (res.ok && payload?.ok === true) {
          server = { running: true, url: info.url, port: info.port }
          checks.push({
            name: "server",
            ok: true,
            severity: "ok",
            detail: `Local server is running at ${info.url}`,
          })
        } else {
          server = { running: false, url: info.url, port: info.port, error: `HTTP ${res.status}` }
          checks.push({
            name: "server",
            ok: true,
            severity: "warn",
            detail: `server.json exists (${info.url}) but health check returned HTTP ${res.status}`,
          })
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        server = { running: false, url: info.url, port: info.port, error: message }
        checks.push({
          name: "server",
          ok: true,
          severity: "warn",
          detail: `server.json exists (${info.url}) but server is unreachable: ${message}`,
        })
      }
    }
  }

  const harnesses = await detectHarnesses({
    homeDir,
    env,
    platform,
    cliPath,
    nodeExecPath: options.nodeExecPath,
    serverName: options.serverName,
  })

  for (const h of harnesses) {
    if (h.status === "not_detected") continue
    if (h.status === "installed") {
      checks.push({
        name: `harness:${h.id}`,
        ok: true,
        severity: "ok",
        detail: `${h.name}: installed — ${h.reason}`,
      })
    } else if (h.status === "outdated") {
      checks.push({
        name: `harness:${h.id}`,
        ok: false,
        severity: "warn",
        detail: `${h.name}: outdated — ${h.reason}`,
      })
    } else {
      checks.push({
        name: `harness:${h.id}`,
        ok: true,
        severity: "warn",
        detail: `${h.name}: not_installed — run "kanban-agent setup --harness ${h.id}"`,
      })
    }
  }

  const ok = checks.every((check) => check.severity !== "error")
  return {
    ok,
    nodeVersion,
    platform,
    cliPath,
    cliExists,
    ...(pathBinary ? { pathBinary } : {}),
    server,
    harnesses,
    checks,
  }
}
