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

/** Infers OpenCode reasoning variants for well-known provider/model families. */
export function inferOpenCodeSupportedEfforts(model: string): ReasoningEffort[] | undefined {
  const value = model.trim().toLowerCase()
  if (!value) return undefined
  const base = value.split("#")[0] ?? value

  if (/deepseek[\/\-].*chat$|deepseek-chat/.test(base)) return undefined
  if (/claude|anthropic/.test(base)) {
    return /haiku/.test(base) ? ["low", "medium", "high"] : ["low", "medium", "high", "max"]
  }
  if (/deepseek.*reasoner|deepseek-r1|reasoner|deepseek-v/.test(base)) return ["low", "medium", "high"]
  if (/deepseek/.test(base)) return undefined
  if (/gpt-5|gpt5|o3|o4|codex|openai\//.test(base)) return ["low", "medium", "high", "xhigh"]
  if (/gemini|google\//.test(base)) return ["low", "medium", "high"]
  return undefined
}

export type SupportedEffortOptions = {
  discoveredOpenCode?: OpenCodeDiscovery
}

/**
 * Returns the exact effort levels a model supports when known.
 * Undefined means the model/provider exposes no configurable effort (or is unknown).
 */
export function supportedEffortsForModel(
  harnessId: string,
  model: string | undefined,
  options: SupportedEffortOptions = {},
): ReasoningEffort[] | undefined {
  const harness = normalizeHarnessId(harnessId)
  const modelId = model?.trim() ?? ""

  if (harness === "codex") return [...CODEX_SUPPORTED_EFFORTS]
  if (harness === "antigravity") return antigravitySupportedEfforts(modelId)
  if (harness === "opencode") {
    if (!modelId) return undefined
    const cached = options.discoveredOpenCode?.models?.find((item) => item.id === modelId)
    if (cached?.supportedEfforts) {
      const normalized = normalizeReasoningEfforts(cached.supportedEfforts)
      if (normalized) return normalized
    }
    return inferOpenCodeSupportedEfforts(modelId)
  }
  return undefined
}
