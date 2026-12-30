import { describe, expect, it } from "vitest"
import {
  CODEX_SUPPORTED_EFFORTS,
  inferSupportedEffortsForModel,
  normalizeReasoningEfforts,
  stripProviderPrefixes,
  supportedEffortsForModel,
} from "./effort.ts"

const FULL = ["low", "medium", "high", "xhigh"]
const STANDARD = ["low", "medium", "high"]
const CLAUDE = ["low", "medium", "high", "max"]

describe("effort resolution", () => {
  it("strips single and nested provider prefixes before family inference", () => {
    expect(stripProviderPrefixes("openrouter/anthropic/claude-sonnet-4")).toBe("claude-sonnet-4")
    expect(stripProviderPrefixes("openrouter/deepseek/deepseek-r1#high")).toBe("deepseek-r1")
    expect(stripProviderPrefixes("opencode-go/deepseek-v4.1-flash")).toBe("deepseek-v4.1-flash")
    expect(stripProviderPrefixes("  deepseek/deepseek-chat  ")).toBe("deepseek-chat")
  })

  it("infers supported efforts across providers and model families", () => {
    expect(inferSupportedEffortsForModel("openrouter/deepseek/deepseek-v4.1-flash")).toEqual(FULL)
    expect(inferSupportedEffortsForModel("opencode-go/deepseek-v4.1-flash")).toEqual(FULL)
    expect(inferSupportedEffortsForModel("deepseek/deepseek-r1")).toEqual(FULL)
    expect(inferSupportedEffortsForModel("deepseek/deepseek-reasoner")).toEqual(FULL)
    expect(inferSupportedEffortsForModel("deepseek/deepseek-chat")).toBeUndefined()
    expect(inferSupportedEffortsForModel("openrouter/anthropic/claude-sonnet-4.5")).toEqual(CLAUDE)
    expect(inferSupportedEffortsForModel("anthropic/claude-opus-4")).toEqual(CLAUDE)
    expect(inferSupportedEffortsForModel("openrouter/openai/gpt-5")).toEqual(FULL)
    expect(inferSupportedEffortsForModel("openai/gpt-6-mini")).toEqual(FULL)
    expect(inferSupportedEffortsForModel("openai/o3-mini")).toEqual(FULL)
    expect(inferSupportedEffortsForModel("google/gemini-2.5-pro")).toEqual(FULL)
    expect(inferSupportedEffortsForModel("openrouter/qwen/qwq-32b")).toEqual(STANDARD)
    expect(inferSupportedEffortsForModel("custom/thinking-model")).toEqual(STANDARD)
    expect(inferSupportedEffortsForModel("custom/no-variants")).toBeUndefined()
  })

  it("resolves efforts for every harness without requiring an OpenCode-specific path", () => {
    expect(supportedEffortsForModel("opencode", "opencode-go/deepseek-v4.1-flash")).toEqual(FULL)
    expect(supportedEffortsForModel("claude", "claude-sonnet-4")).toEqual(CLAUDE)
    expect(supportedEffortsForModel("claude", "opus")).toEqual(CLAUDE)
    expect(supportedEffortsForModel("gemini", "gemini-2.5-pro")).toEqual(FULL)
    expect(supportedEffortsForModel("codex", "custom-codex-model")).toEqual([...CODEX_SUPPORTED_EFFORTS])
    expect(supportedEffortsForModel("antigravity", "gemini-helium-high")).toEqual(FULL)
    expect(supportedEffortsForModel("antigravity", "gemini-carbon-high")).toEqual(STANDARD)
    expect(supportedEffortsForModel("antigravity", "Claude Opus 5.5")).toEqual(STANDARD)
    expect(supportedEffortsForModel("custom-harness", "openrouter/anthropic/claude-opus-4")).toEqual(CLAUDE)
  })

  it("applies priority: discovered metadata -> profile override -> family inference", () => {
    const discovered = { updatedAt: 123, models: [{ id: "opencode-go/deepseek-v4.1-flash", supportedEfforts: ["high", "max"] as const }], agents: [] }
    expect(
      supportedEffortsForModel("opencode", "opencode-go/deepseek-v4.1-flash", {
        discoveredOpenCode: discovered,
        profileSupportedEfforts: ["low"],
      }),
    ).toEqual(["high", "max"])
    expect(
      supportedEffortsForModel("opencode", "openrouter/anthropic/claude-sonnet-4", {
        discoveredEfforts: ["low", "high"],
        profileSupportedEfforts: ["medium"],
      }),
    ).toEqual(["low", "high"])
    expect(
      supportedEffortsForModel("opencode", "custom/future-model", {
        profileSupportedEfforts: ["max", "low", "max"],
      }),
    ).toEqual(["low", "max"])
    expect(
      supportedEffortsForModel("cursor", "openrouter/custom/unknown-model", {
        profileSupportedEfforts: ["low", "max"],
      }),
    ).toEqual(["low", "max"])
    expect(
      supportedEffortsForModel("codex", "gpt-6-luna", {
        profileSupportedEfforts: ["low", "high"],
      }),
    ).toEqual(["low", "high"])
    expect(
      supportedEffortsForModel("antigravity", "gemini-helium-high", {
        profileSupportedEfforts: ["medium"],
      }),
    ).toEqual(["medium"])
    // OpenCode discovery cache must not leak to unrelated harnesses.
    expect(
      supportedEffortsForModel("cursor", "opencode-go/deepseek-v4.1-flash", {
        discoveredOpenCode: discovered,
      }),
    ).toEqual(FULL)
    expect(supportedEffortsForModel("cursor", "openrouter/custom/unknown-model")).toBeUndefined()
  })

  it("normalizes effort lists in canonical order and drops invalid values", () => {
    expect(normalizeReasoningEfforts(["max", "low", "max", "bogus"])).toEqual(["low", "max"])
    expect(normalizeReasoningEfforts(["bogus"])).toBeUndefined()
  })
})
