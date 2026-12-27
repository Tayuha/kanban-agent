import type { HandoffEditor } from "./types.ts"

const SAFE_URI_SCHEMES = new Set([
  "vscode:",
  "vscode-insiders:",
  "cursor:",
  "zed:",
  "windsurf:",
  "jetbrains:",
  "idea:",
  "webstorm:",
  "pycharm:",
  "goland:",
  "clion:",
  "rider:",
  "sublime:",
  "nvim:",
  "http:",
  "https:",
])

/** POSIX single-quote escaping for copyable shell commands (never executed by kanban-agent). */
export function shellQuote(value: string): string {
  if (value === "") return "''"
  if (/^[a-zA-Z0-9_./:@%+=,-]+$/.test(value)) return value
  return `'${value.replace(/'/g, "'\\''")}'`
}

function encodePathSegments(directory: string): string {
  const normalized = directory.replace(/\\/g, "/")
  const withLeadingSlash = /^[a-zA-Z]:\//.test(normalized) ? `/${normalized}` : normalized
  return withLeadingSlash
    .split("/")
    .map((segment) => (segment === "" ? "" : encodeURIComponent(segment)))
    .join("/")
}

function hasAllowedScheme(uri: string): boolean {
  const colon = uri.indexOf(":")
  if (colon <= 0) return false
  const scheme = uri.slice(0, colon + 1).toLowerCase()
  return SAFE_URI_SCHEMES.has(scheme)
}

/** Builds an IDE URI link for opening a directory, rejecting unsafe schemes such as javascript:. */
export function editorUri(
  editor: HandoffEditor,
  directory: string,
  customTemplate?: string,
): string | undefined {
  const trimmed = directory.trim()
  if (!trimmed) return undefined
  const encoded = encodePathSegments(trimmed)
  if (editor === "vscode") return `vscode://file${encoded}`
  if (editor === "cursor") return `cursor://file${encoded}`
  if (editor === "zed") return `zed://file${encoded}`
  const template = customTemplate?.trim()
  if (!template) return undefined
  const rendered = template
    .replace(/\{\{dir\}\}/g, encoded)
    .replace(/\{\{rawDir\}\}/g, trimmed)
  return hasAllowedScheme(rendered) ? rendered : undefined
}

export type CommandTemplateVars = {
  dir: string
  branch?: string
  title?: string
  prompt?: string
  harness?: string
  model?: string
  taskId?: string
}

/**
 * Renders a user-configured handoff command template for copying to the clipboard.
 * Substitutions are POSIX single-quoted so values with spaces or punctuation stay safe to paste.
 */
export function renderCommandTemplate(template: string, vars: CommandTemplateVars): string {
  const base = template.trim() || "cd {{dir}}"
  const values: Record<string, string> = {
    dir: shellQuote(vars.dir),
    branch: shellQuote(vars.branch ?? ""),
    title: shellQuote(vars.title ?? ""),
    prompt: shellQuote(vars.prompt ?? ""),
    harness: vars.harness?.trim() ? shellQuote(vars.harness.trim()) : "",
    model: vars.model?.trim() ? shellQuote(vars.model.trim()) : "",
    taskId: shellQuote(vars.taskId ?? ""),
  }
  const rendered = base.replace(/\{\{(dir|branch|title|prompt|harness|model|taskId)\}\}/g, (_match, key: string) => {
    return values[key] ?? ""
  })
  // Tidy dangling `&&` when optional harness/model/prompt placeholders were empty.
  return rendered
    .replace(/\s+&&\s*(?=$|&&)/g, "")
    .replace(/^\s*&&\s*/g, "")
    .replace(/\s{2,}/g, " ")
    .trim()
}

/** Allows only http: and https: external links on cards and detail views. */
export function safeExternalUrl(url: string | undefined): string | undefined {
  const trimmed = url?.trim()
  if (!trimmed) return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined
    return parsed.toString()
  } catch {
    return undefined
  }
}
