import { describe, expect, it } from "vitest"
import { messages, t } from "./i18n.ts"

describe("i18n", () => {
  it("contains non-empty English copy for core surfaces", () => {
    for (const [key, value] of Object.entries(messages)) {
      expect(value.length, key).toBeGreaterThan(0)
    }
    for (const key of [
      "panel.title",
      "command.palette",
      "settings.title",
      "settings.section.agents",
      "project.title",
      "help.worktrees",
      "help.agents",
    ]) {
      expect(messages[key], key).toBeTruthy()
    }
  })

  it("interpolates placeholders and falls back to the key", () => {
    expect(t("pill.running", { count: 3 })).toBe("3 running")
    expect(t("missing.key")).toBe("missing.key")
  })
})
