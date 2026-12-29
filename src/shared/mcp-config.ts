export type HarnessId =
  | "opencode"
  | "claude"
  | "cursor"
  | "codex"
  | "gemini"
  | "antigravity"

export type McpConfigTarget = HarnessId | "generic"

export const VALID_HARNESS_IDS: readonly HarnessId[] = [
  "opencode",
  "claude",
  "cursor",
  "codex",
  "gemini",
  "antigravity",
]

export const VALID_MCP_CONFIG_TARGETS: readonly McpConfigTarget[] = [
  ...VALID_HARNESS_IDS,
  "generic",
]

export const DEFAULT_MCP_SERVER_NAME = "kanban-agent"
export const OPENCODE_SCHEMA_URL = "https://opencode.ai/config.json"

export type McpCommandSpec = {
  command: string
  args: string[]
  fullCommand: string[]
}

export type McpCommandOptions = {
  useNodePath?: boolean
  nodeExecPath?: string
  cliPath?: string
  binaryName?: string
  serverName?: string
}

export type OpenCodeMcpEntry = {
  type: "local"
  command: string[]
  enabled: true
}

export type StandardMcpServerEntry = {
  command: string
  args: string[]
}

export function isHarnessId(value: string): value is HarnessId {
  return (VALID_HARNESS_IDS as readonly string[]).includes(value)
}

export function isMcpConfigTarget(value: string): value is McpConfigTarget {
  return (VALID_MCP_CONFIG_TARGETS as readonly string[]).includes(value)
}

export function buildMcpCommand(options: McpCommandOptions = {}): McpCommandSpec {
  const binaryName = options.binaryName?.trim() || DEFAULT_MCP_SERVER_NAME
  const nodeExecPath = options.nodeExecPath?.trim()
  const cliPath = options.cliPath?.trim()

  if (options.useNodePath && nodeExecPath && cliPath) {
    const args = [cliPath, "mcp"]
    return {
      command: nodeExecPath,
      args,
      fullCommand: [nodeExecPath, ...args],
    }
  }

  return {
    command: binaryName,
    args: ["mcp"],
    fullCommand: [binaryName, "mcp"],
  }
}

export function buildOpenCodeMcpEntry(spec: McpCommandSpec): OpenCodeMcpEntry {
  return {
    type: "local",
    command: [...spec.fullCommand],
    enabled: true,
  }
}

export function buildStandardMcpServerEntry(spec: McpCommandSpec): StandardMcpServerEntry {
  return {
    command: spec.command,
    args: [...spec.args],
  }
}

export function buildMcpConfigObject(
  target: Exclude<McpConfigTarget, "codex">,
  options: McpCommandOptions = {},
): Record<string, unknown> {
  const serverName = options.serverName?.trim() || DEFAULT_MCP_SERVER_NAME
  const spec = buildMcpCommand(options)
  if (target === "opencode") {
    return {
      $schema: OPENCODE_SCHEMA_URL,
      mcp: {
        [serverName]: buildOpenCodeMcpEntry(spec),
      },
    }
  }
  return {
    mcpServers: {
      [serverName]: buildStandardMcpServerEntry(spec),
    },
  }
}

export function escapeTomlString(value: string): string {
  let out = ""
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    switch (ch) {
      case "\\":
        out += "\\\\"
        break
      case "\"":
        out += "\\\""
        break
      case "\n":
        out += "\\n"
        break
      case "\r":
        out += "\\r"
        break
      case "\t":
        out += "\\t"
        break
      default:
        out += ch
        break
    }
  }
  return out
}

function formatTomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : `"${escapeTomlString(key)}"`
}

export function renderCodexMcpSection(
  spec: McpCommandSpec,
  serverName = DEFAULT_MCP_SERVER_NAME,
): string {
  const key = formatTomlKey(serverName)
  const command = `"${escapeTomlString(spec.command)}"`
  const args = spec.args.map((arg) => `"${escapeTomlString(arg)}"`).join(", ")
  return `[mcp_servers.${key}]\ncommand = ${command}\nargs = [${args}]`
}

export function renderMcpConfigSnippet(
  target: McpConfigTarget,
  options: McpCommandOptions = {},
): string {
  if (!isMcpConfigTarget(target)) {
    throw new Error(
      `Invalid MCP config target "${String(target)}". Must be one of: ${VALID_MCP_CONFIG_TARGETS.join(", ")}.`,
    )
  }
  if (target === "codex") {
    const serverName = options.serverName?.trim() || DEFAULT_MCP_SERVER_NAME
    const spec = buildMcpCommand(options)
    return renderCodexMcpSection(spec, serverName) + "\n"
  }
  return JSON.stringify(buildMcpConfigObject(target, options), null, 2) + "\n"
}

function stripTomlComment(line: string): string {
  let inDouble = false
  let inSingle = false
  let escaped = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!
    if (inDouble) {
      if (escaped) {
        escaped = false
      } else if (ch === "\\") {
        escaped = true
      } else if (ch === "\"") {
        inDouble = false
      }
    } else if (inSingle) {
      if (ch === "'") {
        inSingle = false
      }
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

function unquoteTomlString(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed.length < 2) return undefined
  if (trimmed.startsWith("\"") && trimmed.endsWith("\"")) {
    let out = ""
    for (let i = 1; i < trimmed.length - 1; i += 1) {
      const ch = trimmed[i]!
      if (ch === "\\") {
        const next = trimmed[i + 1]
        if (next === undefined) return undefined
        i += 1
        switch (next) {
          case "\\":
            out += "\\"
            break
          case "\"":
            out += "\""
            break
          case "n":
            out += "\n"
            break
          case "r":
            out += "\r"
            break
          case "t":
            out += "\t"
            break
          default:
            out += next
            break
        }
      } else {
        out += ch
      }
    }
    return out
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1)
  }
  return undefined
}

function parseTomlStringArray(raw: string): string[] | undefined {
  const trimmed = raw.trim()
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return undefined
  const inner = trimmed.slice(1, -1).trim()
  if (!inner) return []

  const items: string[] = []
  let i = 0
  while (i < inner.length) {
    while (i < inner.length && /\s|,/.test(inner[i]!)) i += 1
    if (i >= inner.length) break
    const quote = inner[i]
    if (quote !== "\"" && quote !== "'") return undefined
    const start = i
    i += 1
    let closed = false
    while (i < inner.length) {
      const ch = inner[i]!
      if (quote === "\"" && ch === "\\") {
        i += 2
        continue
      }
      if (ch === quote) {
        i += 1
        closed = true
        break
      }
      i += 1
    }
    if (!closed) return undefined
    const parsed = unquoteTomlString(inner.slice(start, i))
    if (parsed === undefined) return undefined
    items.push(parsed)
    while (i < inner.length && /\s/.test(inner[i]!)) i += 1
    if (i < inner.length && inner[i] === ",") {
      i += 1
    } else if (i < inner.length) {
      return undefined
    }
  }
  return items
}

function isMatchingCodexSectionHeader(line: string, serverName: string): boolean {
  const cleaned = stripTomlComment(line).trim()
  if (!cleaned.startsWith("[") || !cleaned.endsWith("]") || cleaned.startsWith("[[")) return false
  const body = cleaned.slice(1, -1).trim()
  const prefix = "mcp_servers."
  if (!body.startsWith(prefix)) return false
  const rest = body.slice(prefix.length).trim()
  if (rest === serverName) return true
  const unquoted = unquoteTomlString(rest)
  return unquoted === serverName
}

function isTomlTableHeader(line: string): boolean {
  const cleaned = stripTomlComment(line).trim()
  return cleaned.startsWith("[") && cleaned.endsWith("]")
}

function parseKeyValue(line: string): { key: string; value: string } | undefined {
  const cleaned = stripTomlComment(line)
  const eq = cleaned.indexOf("=")
  if (eq <= 0) return undefined
  const key = cleaned.slice(0, eq).trim()
  const value = cleaned.slice(eq + 1).trim()
  if (!key) return undefined
  return { key, value }
}

export type ParsedCodexMcpServer = {
  command?: string
  args?: string[]
  startLine: number
  endLine: number
  headerLine: string
}

export function parseCodexMcpServer(
  toml: string,
  serverName = DEFAULT_MCP_SERVER_NAME,
): ParsedCodexMcpServer | undefined {
  const lines = toml.split(/\r?\n/)
  let startLine = -1
  let endLine = lines.length

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    if (startLine === -1) {
      if (isMatchingCodexSectionHeader(line, serverName)) {
        startLine = i
      }
    } else if (isTomlTableHeader(line)) {
      endLine = i
      break
    }
  }

  if (startLine === -1) return undefined

  let command: string | undefined
  let args: string[] | undefined
  for (let i = startLine + 1; i < endLine; i += 1) {
    const kv = parseKeyValue(lines[i]!)
    if (!kv) continue
    if (kv.key === "command") {
      command = unquoteTomlString(kv.value)
    } else if (kv.key === "args") {
      args = parseTomlStringArray(kv.value)
    }
  }

  return {
    command,
    args,
    startLine,
    endLine,
    headerLine: lines[startLine]!,
  }
}

export function upsertCodexMcpSection(
  toml: string,
  spec: McpCommandSpec,
  serverName = DEFAULT_MCP_SERVER_NAME,
): string {
  const eol = toml.includes("\r\n") ? "\r\n" : "\n"
  const existing = parseCodexMcpServer(toml, serverName)
  const commandLine = `command = "${escapeTomlString(spec.command)}"`
  const argsLine = `args = [${spec.args.map((arg) => `"${escapeTomlString(arg)}"`).join(", ")}]`

  if (!existing) {
    const section = renderCodexMcpSection(spec, serverName).replaceAll("\n", eol)
    const trimmedEnd = toml.trimEnd()
    if (!trimmedEnd) {
      return `${section}${eol}`
    }
    return `${trimmedEnd}${eol}${eol}${section}${eol}`
  }

  const lines = toml.split(/\r?\n/)
  const keptBody: string[] = []
  let replacedCommand = false
  let replacedArgs = false

  for (let i = existing.startLine + 1; i < existing.endLine; i += 1) {
    const line = lines[i]!
    const kv = parseKeyValue(line)
    if (kv?.key === "command") {
      if (!replacedCommand) {
        keptBody.push(commandLine)
        replacedCommand = true
      }
      continue
    }
    if (kv?.key === "args") {
      if (!replacedArgs) {
        keptBody.push(argsLine)
        replacedArgs = true
      }
      continue
    }
    keptBody.push(line)
  }

  if (!replacedCommand) keptBody.unshift(commandLine)
  if (!replacedArgs) {
    const cmdIdx = keptBody.indexOf(commandLine)
    if (cmdIdx >= 0) {
      keptBody.splice(cmdIdx + 1, 0, argsLine)
    } else {
      keptBody.unshift(argsLine)
    }
  }

  const updated = [
    ...lines.slice(0, existing.startLine),
    existing.headerLine,
    ...keptBody,
    ...lines.slice(existing.endLine),
  ]
  const joined = updated.join(eol)
  return joined.endsWith(eol) ? joined : `${joined}${eol}`
}
