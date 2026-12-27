import { describe, expect, it } from "vitest"
import { messages, messagesPtBR, resolveLocale, t } from "./i18n.ts"

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]!).sort()
}

describe("i18n", () => {
  it("contains non-empty English copy for core surfaces", () => {
    for (const [key, value] of Object.entries(messages)) {
      expect(value.trim().length, key).toBeGreaterThan(0)
    }
    for (const key of [
      "panel.title",
      "command.palette",
      "settings.title",
      "settings.section.agents",
      "project.title",
      "help.worktrees",
      "help.agents",
      "mode.label",
      "mode.full",
      "mode.simple",
      "locale.label",
      "preset.engineering",
    ]) {
      expect(messages[key], key).toBeTruthy()
    }
  })

  it("maintains strict 100% key and placeholder parity between English and PT-BR", () => {
    const enKeys = Object.keys(messages).sort()
    const ptKeys = Object.keys(messagesPtBR).sort()
    expect(ptKeys).toEqual(enKeys)

    for (const key of enKeys) {
      const enVal = messages[key]!
      const ptVal = messagesPtBR[key]!
      expect(ptVal.trim().length, `pt-BR:${key}`).toBeGreaterThan(0)
      expect(placeholders(ptVal), `placeholders:${key}`).toEqual(placeholders(enVal))
    }
  })

  it("resolves locale preferences properly", () => {
    expect(resolveLocale("pt-BR", "en-US")).toBe("pt-BR")
    expect(resolveLocale("en", "pt-BR")).toBe("en")
    expect(resolveLocale("auto", "pt-BR")).toBe("pt-BR")
    expect(resolveLocale("auto", "pt")).toBe("pt-BR")
    expect(resolveLocale("auto", "PT-pt")).toBe("pt-BR")
    expect(resolveLocale("auto", "en-US")).toBe("en")
    expect(resolveLocale("auto", undefined)).toBe("en")
    expect(resolveLocale(undefined, "pt-BR")).toBe("pt-BR")
    expect(resolveLocale(undefined, "fr-FR")).toBe("en")
  })

  it("interpolates placeholders in EN and PT-BR and falls back to the key", () => {
    expect(t("pill.running", { count: 3 })).toBe("3 running")
    expect(t("pill.running", { count: 3 }, "pt-BR")).toBe("3 em execução")
    expect(t("mode.switched", { mode: "Simplificado" }, "pt-BR")).toBe("Modo alterado para Simplificado.")
    expect(t("missing.key")).toBe("missing.key")
    expect(t("missing.key", undefined, "pt-BR")).toBe("missing.key")
  })
})
