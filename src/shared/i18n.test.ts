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
      "preset.architecture",
      "preset.architecture.description",
      "preset.engineering",
      "preset.engineering.description",
      "preset.multidisciplinary",
      "preset.multidisciplinary.description",
      "columns.applyPreset",
      "columns.applyPreset.label",
      "columns.applyPreset.button",
      "columns.applyPreset.confirm.body.tags",
      "checklist.loadTemplate",
      "checklist.templateLoaded",
      "checklist.templateNoNew",
      "task.field.revision",
      "task.field.revision.placeholder",
      "task.field.dueDate",
      "task.field.directory.simple",
      "task.field.directory.placeholder.simple",
      "task.field.url.simple",
      "detail.revision",
      "detail.dueDate",
      "detail.folder.simple",
      "due.overdue",
      "due.soon",
      "due.onTrack",
      "action.server",
      "command.server",
      "server.title",
      "server.description",
      "server.tab.direct",
      "server.tab.agents",
      "server.status",
      "server.url",
      "server.port",
      "server.pid",
      "server.configDir",
      "server.reconnect",
      "server.reconnecting",
      "server.reconnected",
      "server.offline.banner",
      "server.offline.action",
      "server.direct.title",
      "server.direct.body",
      "server.direct.command",
      "server.direct.projectCommand",
      "server.direct.launchers",
      "server.direct.launchers.hint",
      "server.agents.claude.title",
      "server.agents.claude.body",
      "server.agents.claude.prompt",
      "server.agents.other.title",
      "server.agents.other.body",
      "server.agents.skill.title",
      "server.agents.skill.body",
      "server.agents.skill.claude",
      "server.agents.skill.universal",
      "server.agents.skill.preview",
      "toast.serverConnected",
      "toast.serverOffline",
      "action.tour",
      "command.tour",
      "tour.banner.title",
      "tour.banner.body",
      "tour.banner.start",
      "tour.banner.dismiss",
      "tour.stepCounter",
      "tour.prev",
      "tour.next",
      "tour.skip",
      "tour.finish",
      "tour.step.server.title",
      "tour.step.server.body",
      "tour.step.projects.title",
      "tour.step.projects.body",
      "tour.step.mode.title",
      "tour.step.mode.body",
      "tour.step.columns.title",
      "tour.step.columns.body",
      "tour.step.tasks.title",
      "tour.step.tasks.body",
      "tour.step.settings.title",
      "tour.step.settings.body",
      "help.tour.title",
      "help.tour.body",
      "help.tour.start",
      "task.field.model",
      "task.field.model.placeholder",
      "detail.model",
      "settings.defaultModel",
      "settings.defaultModel.description",
      "action.clientSummary",
      "command.clientSummary",
      "summary.title",
      "summary.description",
      "summary.tab.preview",
      "summary.tab.markdown",
      "summary.copyMarkdown",
      "summary.downloadMarkdown",
      "summary.print",
      "summary.toast.copied",
      "summary.toast.downloaded",
      "summary.kpi.total",
      "summary.kpi.completed",
      "summary.kpi.pending",
      "summary.kpi.checklist",
      "summary.kpi.overdue",
      "summary.kpi.soon",
      "summary.section.overview",
      "summary.section.disciplines",
      "summary.section.stages",
      "summary.stage.empty",
      "summary.options.includeChecklist",
      "summary.options.includeNotes",
      "summary.options.includeEmpty",
      "summary.activeFilter",
      "summary.generatedAt",
      "summary.noTasks",
      "summary.col.discipline",
      "summary.col.tasks",
      "summary.col.final",
      "summary.col.checklist",
      "summary.col.progress",
      "summary.untagged",
      "summary.md.title",
      "summary.kpi.blocked",
      "view.schedule",
      "command.scheduleView",
      "schedule.title",
      "schedule.empty",
      "schedule.sort.label",
      "schedule.sort.dueDate",
      "schedule.sort.stage",
      "schedule.sort.assignee",
      "schedule.sort.age",
      "schedule.filter.assignee",
      "schedule.filter.allAssignees",
      "schedule.filter.approval",
      "schedule.filter.allApprovals",
      "schedule.col.task",
      "schedule.col.stage",
      "schedule.col.assignee",
      "schedule.col.approval",
      "schedule.col.due",
      "schedule.col.age",
      "schedule.col.checklist",
      "schedule.noDueDate",
      "schedule.unassigned",
      "task.field.assignee",
      "task.field.assignee.placeholder",
      "task.field.approval",
      "detail.assignee",
      "detail.approval",
      "approval.none",
      "approval.internal",
      "approval.waiting_client",
      "approval.waiting_agency",
      "approval.changes_requested",
      "approval.approved",
      "qa.reject.section",
      "qa.reject.button",
      "qa.reject.title",
      "qa.reject.description",
      "qa.reject.feedback",
      "qa.reject.feedback.placeholder",
      "qa.reject.checklist",
      "qa.reject.checklist.placeholder",
      "qa.reject.checklist.hint",
      "qa.reject.destination",
      "qa.reject.destination.hint",
      "qa.reject.confirm",
      "qa.reject.feedbackRequired",
      "qa.reject.success",
      "task.field.blockedBy",
      "task.field.blockedBy.empty",
      "task.field.blockedBy.hint",
      "card.blocked",
      "detail.blockedBy",
      "detail.blocks",
      "columns.wipLimit",
      "columns.wipLimit.placeholder",
      "column.wipExceeded",
      "card.stageAge",
      "detail.stageAge",
      "detail.stageAge.today",
      "detail.stageAge.days",
      "settings.profiles.title",
      "settings.profiles.description",
      "settings.profiles.add",
      "settings.profiles.empty",
      "settings.profiles.name",
      "settings.profiles.name.placeholder",
      "settings.profiles.command",
      "action.copyWithProfile",
      "toast.profileCommandCopied",
      "action.copyBrief",
      "command.copyBrief",
      "toast.briefCopied",
      "card.claimed",
      "detail.claim",
      "detail.claim.expires",
      "action.releaseClaim",
      "toast.claimReleased",
      "detail.runs",
      "detail.runs.empty",
      "detail.runs.duration",
      "detail.runs.outcome.idle",
      "detail.runs.outcome.expired",
      "action.metrics",
      "command.metrics",
      "metrics.title",
      "metrics.description",
      "metrics.empty",
      "metrics.totalRuns",
      "metrics.totalCost",
      "metrics.avgDuration",
      "metrics.col.harness",
      "metrics.col.model",
      "metrics.col.runs",
      "metrics.col.avgDuration",
      "metrics.col.totalCost",
      "metrics.col.avgCost",
      "automations.title",
      "automations.description",
      "automations.empty",
      "automations.add",
      "automations.preset.agentQa",
      "automations.preset.checklistDone",
      "automations.trigger.agent_idle_all_todos_done",
      "automations.trigger.all_manual_todos_done",
      "automations.trigger.moved_to_category",
      "automations.fromColumn",
      "automations.toColumn",
      "automations.anyColumn",
      "automations.addTag",
      "automations.setApproval",
      "toast.automationApplied",
      "template.saveFromTask",
      "template.save.prompt",
      "template.saved",
      "template.deleted",
      "template.picker.label",
      "template.picker.none",
      "template.applied",
      "view.overview",
      "command.overview",
      "overview.title",
      "overview.description",
      "overview.empty",
      "overview.section.projects",
      "overview.section.attention",
      "overview.attention.empty",
      "overview.running",
      "overview.blocked",
      "overview.overdue",
      "action.runWave",
      "wave.title",
      "wave.description",
      "wave.harness",
      "wave.model",
      "wave.model.placeholder",
      "wave.model.unsupported",
      "wave.mode",
      "wave.limit",
      "wave.createWorktrees",
      "wave.createWorktrees.hint",
      "wave.preview.title",
      "wave.preview.count",
      "wave.preview.loading",
      "wave.preview.empty",
      "wave.preview.worktree",
      "wave.submit",
      "wave.toast.started",
      "wave.toast.partial",
      "wave.toast.failed",
      "wave.toast.none",
    ]) {
      expect(messages[key], key).toBeTruthy()
    }
    expect(messages["settings.commandTemplate.description"]).toContain("{{model}}")
    expect(messagesPtBR["settings.commandTemplate.description"]).toContain("{{model}}")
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
    expect(t("tour.stepCounter", { current: 2, total: 6 })).toBe("Step 2 of 6")
    expect(t("tour.stepCounter", { current: 2, total: 6 }, "pt-BR")).toBe("Passo 2 de 6")
    expect(t("checklist.templateLoaded", { count: 5 })).toBe("Added 5 template steps.")
    expect(t("checklist.templateLoaded", { count: 5 }, "pt-BR")).toBe("5 etapas modelo adicionadas.")
    expect(t("summary.md.title", { project: "Casa Jardim" })).toBe("Casa Jardim — Client Meeting Summary")
    expect(t("summary.md.title", { project: "Casa Jardim" }, "pt-BR")).toBe("Casa Jardim — Resumo para Reunião com Cliente")
    expect(t("summary.activeFilter", { tags: "Estrutural, Elétrico" }, "pt-BR")).toBe("Filtrado por: Estrutural, Elétrico")
    expect(t("summary.generatedAt", { date: "2026-05-15" })).toBe("Date: 2026-05-15")
    expect(t("card.blocked", { count: 2 })).toBe("Blocked (2)")
    expect(t("card.blocked", { count: 2 }, "pt-BR")).toBe("Bloqueado (2)")
    expect(t("column.wipExceeded", { count: 4, limit: 3 }, "pt-BR")).toBe("Limite WIP excedido (4/3)")
    expect(t("detail.stageAge.days", { days: 5 }, "pt-BR")).toBe("há 5d na etapa")
    expect(t("card.claimed", { owner: "claude-code" })).toBe("Claimed by claude-code")
    expect(t("card.claimed", { owner: "claude-code" }, "pt-BR")).toBe("Reivindicado por claude-code")
    expect(t("detail.claim.expires", { min: 12 }, "pt-BR")).toBe("expira em 12m")
    expect(t("toast.profileCommandCopied", { profile: "Helium" })).toBe("Copied command for Helium.")
    expect(t("template.saved", { name: "EP" }, "pt-BR")).toBe("Modelo “EP” salvo.")
    expect(t("template.applied", { name: "EP" })).toBe("Template “EP” applied.")
    expect(t("overview.running", { count: 2 }, "pt-BR")).toBe("2 rodando")
    expect(t("overview.blocked", { count: 1 }, "pt-BR")).toBe("1 bloqueada(s)")
    expect(t("overview.overdue", { count: 3 }, "pt-BR")).toBe("3 atrasada(s)")
    expect(t("missing.key")).toBe("missing.key")
    expect(t("missing.key", undefined, "pt-BR")).toBe("missing.key")
  })
})
