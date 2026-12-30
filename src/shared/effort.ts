import type { OpenCodeDiscovery, ReasoningEffort } from "./types.ts"

export const VALID_REASONING_EFFORTS: readonly ReasoningEffort[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]

export function normalizeReasoningEffort(value: unknown): ReasoningEffort | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim().toLowerCase()
  return (VALID_REASONING_EFFORTS as readonly string[]).includes(trimmed)
    ? (trimmed as ReasoningEffort)
    : undefined
}

export function normalizeReasoningEfforts(value: unknown): ReasoningEffort[] | undefined {
  if (!Array.isArray(value)) return undefined
  const seen = new Set<ReasoningEffort>()
  for (const raw of value) {
    const effort = normalizeReasoningEffort(raw)
    if (effort) seen.add(effort)
  }
  const result = VALID_REASONING_EFFORTS.filter((effort) => seen.has(effort))
  return result.length > 0 ? result : undefined
}

export function normalizeHarnessId(raw: string): string {
  const value = raw.trim().toLowerCase()
  if (!value) return ""
  if (value === "claude-code" || value === "claudecode") return "claude"
  if (value === "codex-cli" || value === "openai-codex") return "codex"
  if (value === "gemini-cli" || value === "google-gemini") return "gemini"
  if (value === "agy" || value === "anti-gravity") return "antigravity"
  if (value === "open-code") return "opencode"
  return value
}

export const CODEX_SUPPORTED_EFFORTS: readonly ReasoningEffort[] = ["low", "medium", "high", "xhigh"]

const FULL_EFFORTS: readonly ReasoningEffort[] = ["low", "medium", "high", "xhigh"]
const STANDARD_EFFORTS: readonly ReasoningEffort[] = ["low", "medium", "high"]
const CLAUDE_EFFORTS: readonly ReasoningEffort[] = ["low", "medium", "high", "max"]

const ANTIGRAVITY_FULL_EFFORTS: readonly ReasoningEffort[] = ["low", "medium", "high", "xhigh"]
const ANTIGRAVITY_STANDARD_EFFORTS: readonly ReasoningEffort[] = ["low", "medium", "high"]

/** Maps Antigravity model families to the real reasoning levels each family accepts. */
export function antigravitySupportedEfforts(model: string): ReasoningEffort[] | undefined {
  const value = model.trim().toLowerCase()
  if (!value) return undefined
  if (/helium|neon|hydrogen/.test(value)) return [...ANTIGRAVITY_FULL_EFFORTS]
  if (/carbon/.test(value)) return [...ANTIGRAVITY_STANDARD_EFFORTS]
  if (/(?:claude|opus|sonnet)/.test(value)) {
    if (/5[.\-]?5|5[.\-]?6/.test(value) || /(?:opus|sonnet)/.test(value)) {
      return [...ANTIGRAVITY_STANDARD_EFFORTS]
    }
  }
  if (/gemini/.test(value)) return [...ANTIGRAVITY_FULL_EFFORTS]
  return undefined
}

/**
 * Removes provider prefixes (e.g. `openrouter/anthropic/`, `opencode-go/`,
 * `deepseek/`, `openai/`) and optional `#variant` suffixes so model family
 * inference works consistently across providers and custom gateways.
 */
export function stripProviderPrefixes(model: string): string {
  const value = model.trim().toLowerCase().split("#")[0] ?? ""
  if (!value) return ""
  const slash = value.lastIndexOf("/")
  return (slash >= 0 ? value.slice(slash + 1) : value).trim()
}

/**
 * Provider-agnostic inference of reasoning effort levels from the model family.
 * Applied only after real discovered metadata and optional profile overrides.
 */
export function inferSupportedEffortsForModel(model: string): ReasoningEffort[] | undefined {
  const base = stripProviderPrefixes(model)
  if (!base) return undefined

  // DeepSeek: standard chat models do not expose configurable reasoning effort.
  if (/deepseek.*chat|chat.*deepseek/.test(base)) return undefined
  if (/deepseek-v4|deepseek-r1|reasoner/.test(base)) return [...FULL_EFFORTS]
  if (/deepseek-v[0-3](?:$|[-._])/.test(base)) return [...STANDARD_EFFORTS]
  if (/deepseek/.test(base)) return undefined

  // Anthropic / Claude (including Claude Code local aliases).
  if (/claude|anthropic/.test(base)) return [...CLAUDE_EFFORTS]
  if (/^(?:opus|sonnet|haiku)(?:$|[-._\d])/.test(base)) return [...CLAUDE_EFFORTS]

  // OpenAI / Codex reasoning families.
  if (/gpt-?[56]/.test(base)) return [...FULL_EFFORTS]
  if (/(?:^|[-._])o[134](?:$|[-._])/.test(base)) return [...FULL_EFFORTS]
  if (/codex/.test(base)) return [...FULL_EFFORTS]

  // Google Gemini and Antigravity full-effort families.
  if (/gemini|helium|neon|hydrogen/.test(base)) return [...FULL_EFFORTS]
  if (/carbon/.test(base)) return [...STANDARD_EFFORTS]

  // Reasoning-oriented Qwen and thinking variants.
  if (/qwq|thinking/.test(base)) return [...STANDARD_EFFORTS]

  return undefined
}

/** Backwards-compatible alias for the original OpenCode-only helper. */
export function inferOpenCodeSupportedEfforts(model: string): ReasoningEffort[] | undefined {
  return inferSupportedEffortsForModel(model)
}

export type SupportedEffortOptions = {
  discoveredOpenCode?: OpenCodeDiscovery
  /** Real provider metadata discovered for this exact model (config variants, CLI metadata). */
  discoveredEfforts?: readonly ReasoningEffort[]
  /** Optional user-defined override from ExecutionProfile.supportedEfforts. */
  profileSupportedEfforts?: readonly ReasoningEffort[]
}

/**
 * Returns the exact effort levels a model supports when known.
 * Undefined means the model/provider exposes no configurable effort (or is unknown).
 *
 * Priority: discovered harness/provider metadata -> profile override ->
 * provider-agnostic model family inference.
 */
export function supportedEffortsForModel(
  harnessId: string,
  model: string | undefined,
  options: SupportedEffortOptions = {},
): ReasoningEffort[] | undefined {
  const harness = normalizeHarnessId(harnessId)
  const modelId = model?.trim() ?? ""

  // 1. Real discovered metadata from the provider/harness.
  const supplied = normalizeReasoningEfforts(options.discoveredEfforts)
  if (supplied) return supplied
  if (harness === "opencode" && modelId) {
    const lowered = modelId.toLowerCase()
    const cached = options.discoveredOpenCode?.models?.find(
      (item) => item.id === modelId || item.id.toLowerCase() === lowered,
    )
    const cachedEfforts = normalizeReasoningEfforts(cached?.supportedEfforts)
    if (cachedEfforts) return cachedEfforts
  }

  // 2. Optional user-defined ExecutionProfile.supportedEfforts override (authoritative over defaults).
  const profileOverride = normalizeReasoningEfforts(options.profileSupportedEfforts)
  if (profileOverride) return profileOverride

  // 3. Harness-level default capabilities (Codex CLI, Antigravity families).
  if (harness === "codex") return [...CODEX_SUPPORTED_EFFORTS]
  if (harness === "antigravity") {
    const antigravity = antigravitySupportedEfforts(modelId)
    if (antigravity) return antigravity
  }

  if (!modelId) return undefined

  // 4. Provider-prefix-stripped family inference.
  return inferSupportedEffortsForModel(modelId)
}
