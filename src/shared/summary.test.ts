import { describe, expect, it } from "vitest"
import {
  addMeetingSnapshot,
  addTag,
  archiveTask,
  createTask,
  defaultBoard,
  deleteMeetingSnapshot,
  normalizeBoard,
  normalizeMeetingSnapshots,
  presetCategories,
  setBrandProfile,
  updateTag,
} from "./board.ts"
import {
  buildClientSummary,
  buildMeetingSnapshot,
  diffMeetingSnapshot,
  renderClientSummaryMarkdown,
  summaryFileName,
} from "./summary.ts"
import type { Board, MeetingSnapshot } from "./types.ts"

const PROJECT_ID = "proj_alpha"
const PROJECT_ROOT = "/workspace/casa-jardim"
const PROJECT_NAME = "Casa Jardim"
const FIXED_NOW = new Date(2026, 4, 15, 10, 30, 0) // 2026-05-15

function makeArchitectureBoard(): {
  board: Board
  tagIds: { arq: string; est: string; hid: string }
} {
  let board: Board = {
    ...defaultBoard(),
    mode: "simple",
    categories: presetCategories("architecture", "pt-BR"),
  }
  board = addTag(board, PROJECT_ID, "Arquitetura", "#5b8def")
  board = addTag(board, PROJECT_ID, "Estrutural", "#c47f2c")
  board = addTag(board, PROJECT_ID, "Hidrossanitário", "#3f9aa8")

  const tags = board.tagsByProject?.[PROJECT_ID] ?? []
  const tagIds = {
    arq: tags[0]!.id,
    est: tags[1]!.id,
    hid: tags[2]!.id,
  }

  // Briefing: overdue, 1/2 checklist items, tagged arq + est
  board = createTask(board, {
    id: "t1",
    title: "Levantamento topográfico",
    branch: "feat/topo",
    projectID: PROJECT_ID,
    projectRoot: PROJECT_ROOT,
    projectName: PROJECT_NAME,
    categoryID: "briefing",
    revision: "R00",
    dueDate: "2026-05-10",
    tagIDs: [tagIds.arq, tagIds.est],
    harness: "claude-code",
    model: "claude-opus-5-6",
    manualTodos: [
      { content: "Receber matrícula", status: "completed", completed: true },
      { content: "Validar curvas de nível", status: "pending", completed: false },
    ],
    notes: "Confirmar recuo frontal\nAguardar assinatura do proprietário",
    now: 1000,
  })

  // Estudo preliminar: due soon (2 days), 2/3 checklist items, tagged est
  board = createTask(board, {
    id: "t2",
    title: "Pré-dimensionamento de vigas",
    branch: "feat/vigas",
    projectID: PROJECT_ID,
    projectRoot: PROJECT_ROOT,
    projectName: PROJECT_NAME,
    categoryID: "estudo-preliminar",
    revision: "R01",
    dueDate: "2026-05-17",
    assignee: "Ana Silva",
    approvalStatus: "waiting_client",
    blockedBy: ["t1"],
    tagIDs: [tagIds.est],
    manualTodos: [
      { content: "Lançar eixos", status: "completed", completed: true },
      { content: "Calcular vãos", status: "completed", completed: true },
      { content: "Revisar pé-direito", status: "in_progress", completed: false },
    ],
    now: 2000,
  })

  // Projeto executivo: on track, untagged, no checklist
  board = createTask(board, {
    id: "t3",
    title: "Compatibilização geral",
    branch: "",
    allowEmptyBranch: true,
    projectID: PROJECT_ID,
    projectRoot: PROJECT_ROOT,
    projectName: PROJECT_NAME,
    categoryID: "projeto-executivo",
    dueDate: "2026-05-30",
    notes: "Reunião semanal agendada",
    now: 3000,
  })

  // Final stage (entrega): old dueDate should NOT count as overdue in KPIs; 2/2 checklist items, tagged arq
  board = createTask(board, {
    id: "t4",
    title: "As Built aprovado",
    branch: "feat/as-built",
    projectID: PROJECT_ID,
    projectRoot: PROJECT_ROOT,
    projectName: PROJECT_NAME,
    categoryID: "entrega",
    revision: "R02",
    dueDate: "2026-05-01",
    tagIDs: [tagIds.arq],
    manualTodos: [
      { content: "Exportar PDF", status: "completed", completed: true },
      { content: "Emitir RRT", status: "completed", completed: true },
    ],
    now: 4000,
  })

  // Archived task: excluded by default
  board = createTask(board, {
    id: "t5",
    title: "Estudo descartado",
    branch: "feat/old",
    projectID: PROJECT_ID,
    projectRoot: PROJECT_ROOT,
    projectName: PROJECT_NAME,
    categoryID: "briefing",
    dueDate: "2026-04-01",
    tagIDs: [tagIds.hid],
    manualTodos: [{ content: "Rascunho antigo", status: "pending", completed: false }],
    now: 5000,
  })
  board = archiveTask(board, "t5", 6000)

  // Task belonging to another project: must be ignored
  board = createTask(board, {
    id: "t_other",
    title: "Outro projeto",
    branch: "feat/other",
    projectID: "proj_other",
    projectRoot: "/workspace/other",
    projectName: "Other",
    categoryID: "briefing",
    now: 7000,
  })

  return { board, tagIds }
}

describe("client summary", () => {
  it("computes stage, KPI, overdue/soon, and checklist totals excluding archived tasks", () => {
    const { board } = makeArchitectureBoard()
    const report = buildClientSummary(board, PROJECT_ID, {
      projectName: PROJECT_NAME,
      mode: "simple",
      locale: "pt-BR",
      now: FIXED_NOW,
    })

    expect(report.generatedDate).toBe("2026-05-15")
    expect(report.totalTasks).toBe(4)
    expect(report.completedStageTasks).toBe(1)
    expect(report.pendingTasks).toBe(3)
    expect(report.overdueCount).toBe(1)
    expect(report.soonCount).toBe(1)
    expect(report.blockedCount).toBe(1)
    expect(report.checklistDone).toBe(5)
    expect(report.checklistTotal).toBe(7)
    expect(report.checklistPercent).toBe(71)
    expect(report.stages[1]?.tasks[0]).toMatchObject({
      assignee: "Ana Silva",
      approvalStatus: "waiting_client",
      blockedByCount: 1,
    })

    expect(report.stages).toHaveLength(6)
    expect(report.stages[0]?.isFinal).toBe(false)
    expect(report.stages[0]?.checklistPercent).toBe(50)
    expect(report.stages[5]?.isFinal).toBe(true)
    expect(report.stages[5]?.totalTasks).toBe(1)
    expect(report.stages[5]?.checklistPercent).toBe(100)
    expect(report.stages[2]?.totalTasks).toBe(0)
    expect(report.stages[2]?.checklistPercent).toBe(0)
  })

  it("includes archived tasks when includeArchived is true", () => {
    const { board } = makeArchitectureBoard()
    const report = buildClientSummary(board, PROJECT_ID, {
      projectName: PROJECT_NAME,
      mode: "simple",
      locale: "en",
      includeArchived: true,
      now: FIXED_NOW,
    })

    expect(report.totalTasks).toBe(5)
    expect(report.overdueCount).toBe(2)
    expect(report.checklistTotal).toBe(8)
    expect(report.disciplines.some((d) => d.name === "Hidrossanitário")).toBe(true)
  })

  it("builds sorted discipline/tag breakdown with untagged bucket and excludes zero-match tags", () => {
    const { board, tagIds } = makeArchitectureBoard()
    const report = buildClientSummary(board, PROJECT_ID, {
      projectName: PROJECT_NAME,
      mode: "simple",
      locale: "pt-BR",
      now: FIXED_NOW,
    })

    // Arquitetura (2) and Estrutural (2) tied -> alphabetical asc; Hidrossanitário (0) omitted; untagged (1) appended
    expect(report.disciplines.map((d) => d.tagID)).toEqual([
      tagIds.arq,
      tagIds.est,
      "__untagged__",
    ])

    const arq = report.disciplines[0]!
    expect(arq.totalTasks).toBe(2)
    expect(arq.completedStageTasks).toBe(1)
    expect(arq.checklistDone).toBe(3)
    expect(arq.checklistTotal).toBe(4)
    expect(arq.checklistPercent).toBe(75)

    const est = report.disciplines[1]!
    expect(est.totalTasks).toBe(2)
    expect(est.completedStageTasks).toBe(0)
    expect(est.checklistDone).toBe(3)
    expect(est.checklistTotal).toBe(5)
    expect(est.checklistPercent).toBe(60)

    const untagged = report.disciplines[2]!
    expect(untagged.name).toBe("Geral (sem tag)")
    expect(untagged.color).toBe("#7a8699")
    expect(untagged.totalTasks).toBe(1)
    expect(untagged.checklistTotal).toBe(0)
    expect(untagged.checklistPercent).toBe(0)
  })

  it("treats single-column boards as non-final", () => {
    let board: Board = {
      ...defaultBoard(),
      categories: [{ id: "only", name: "Only", color: "#5b8def", position: 0 }],
    }
    board = createTask(board, {
      id: "solo",
      title: "Solo card",
      branch: "feat/solo",
      projectID: PROJECT_ID,
      projectRoot: PROJECT_ROOT,
      projectName: PROJECT_NAME,
      categoryID: "only",
      dueDate: "2026-05-10",
    })

    const report = buildClientSummary(board, PROJECT_ID, {
      projectName: PROJECT_NAME,
      mode: "simple",
      locale: "en",
      now: FIXED_NOW,
    })

    expect(report.stages[0]?.isFinal).toBe(false)
    expect(report.completedStageTasks).toBe(0)
    expect(report.pendingTasks).toBe(1)
    expect(report.overdueCount).toBe(1)
  })

  it("filters by tagIDs using AND semantics and records activeTagNames", () => {
    const { board, tagIds } = makeArchitectureBoard()
    const report = buildClientSummary(board, PROJECT_ID, {
      projectName: PROJECT_NAME,
      mode: "simple",
      locale: "en",
      tagIDs: [tagIds.arq, tagIds.est],
      now: FIXED_NOW,
    })

    expect(report.activeTagNames).toEqual(["Arquitetura", "Estrutural"])
    expect(report.totalTasks).toBe(1)
    expect(report.pendingTasks).toBe(1)
    expect(report.completedStageTasks).toBe(0)
    expect(report.checklistDone).toBe(1)
    expect(report.checklistTotal).toBe(2)
    expect(report.checklistPercent).toBe(50)
    expect(report.disciplines.some((d) => d.tagID === "__untagged__")).toBe(false)

    const md = renderClientSummaryMarkdown(report)
    expect(md).toContain("Filtered by: Arquitetura, Estrutural")
  })

  it("renders localized PT-BR and EN Markdown respecting simple vs full mode and toggles", () => {
    const { board } = makeArchitectureBoard()

    const simplePt = buildClientSummary(board, PROJECT_ID, {
      projectName: PROJECT_NAME,
      mode: "simple",
      locale: "pt-BR",
      now: FIXED_NOW,
    })
    const mdPt = renderClientSummaryMarkdown(simplePt)

    expect(mdPt).toContain("# Casa Jardim — Resumo para Reunião com Cliente")
    expect(mdPt).toContain("Data: 2026-05-15")
    expect(mdPt).toContain("## Visão geral")
    expect(mdPt).toContain("- **Total de tarefas:** 4")
    expect(mdPt).toContain("- **Etapa final:** 1")
    expect(mdPt).toContain("- **Pendentes:** 3")
    expect(mdPt).toContain("- **Checklists:** 5/7 (71%)")
    expect(mdPt).toContain("- **Atrasadas:** 1")
    expect(mdPt).toContain("- **Prazo próximo:** 1")
    expect(mdPt).toContain("- **Bloqueadas:** 1")
    expect(mdPt).toContain("Ana Silva")
    expect(mdPt).toContain("Aguardando cliente")
    expect(mdPt).toContain("Bloqueado (1)")
    expect(mdPt).toContain("| Disciplina / Tag | Tarefas | Etapa final | Checklist | Progresso |")
    expect(mdPt).toContain("## Briefing / Levantamento (1)")
    expect(mdPt).toContain("`R00`")
    expect(mdPt).toContain("2026-05-10 (Atrasado)")
    expect(mdPt).toContain("2026-05-17 (Prazo próximo)")
    expect(mdPt).toContain("  - [x] Receber matrícula")
    expect(mdPt).toContain("  - [ ] Validar curvas de nível")
    expect(mdPt).toContain("  > Confirmar recuo frontal")
    expect(mdPt).toContain("  > Aguardar assinatura do proprietário")
    expect(mdPt).toContain("_Nenhuma tarefa nesta etapa._")
    // Simple mode must omit branch, harness, and model
    expect(mdPt).not.toContain("feat/topo")
    expect(mdPt).not.toContain("claude-code")
    expect(mdPt).not.toContain("claude-opus-5-6")

    // Full mode EN includes branch, harness, and model
    const fullEn = buildClientSummary(board, PROJECT_ID, {
      projectName: PROJECT_NAME,
      mode: "full",
      locale: "en",
      now: FIXED_NOW,
    })
    const mdEn = renderClientSummaryMarkdown(fullEn, {
      includeEmptyStages: false,
      includeNotes: false,
      includeChecklistItems: false,
    })

    expect(mdEn).toContain("# Casa Jardim — Client Meeting Summary")
    expect(mdEn).toContain("Date: 2026-05-15")
    expect(mdEn).toContain("## Overview")
    expect(mdEn).toContain("`feat/topo`")
    expect(mdEn).toContain("claude-code")
    expect(mdEn).toContain("claude-opus-5-6")
    expect(mdEn).toContain("2026-05-10 (Overdue)")
    expect(mdEn).toContain("2026-05-17 (Due soon)")
    expect(mdEn).toContain("- **Blocked:** 1")
    expect(mdEn).toContain("Waiting client")
    expect(mdEn).toContain("Blocked (1)")
    expect(mdEn).not.toContain("No tasks in this stage.")
    expect(mdEn).not.toContain("## Anteprojeto (AP)")
    expect(mdEn).not.toContain("  - [x] Receber matrícula")
    expect(mdEn).not.toContain("  > Confirmar recuo frontal")
  })

  it("handles empty projects cleanly in Markdown", () => {
    const board = defaultBoard()
    const report = buildClientSummary(board, PROJECT_ID, {
      projectName: "Empty Project",
      mode: "simple",
      locale: "en",
      now: FIXED_NOW,
    })

    expect(report.totalTasks).toBe(0)
    expect(report.disciplines).toEqual([])
    expect(report.checklistPercent).toBe(0)

    const md = renderClientSummaryMarkdown(report, { includeEmptyStages: false })
    expect(md).toContain("## Project stages")
    expect(md).toContain("_No active tasks to summarize._")
    expect(md).not.toContain("Overdue")
    expect(md).not.toContain("Due soon")
  })

  it("formats safe localized summary filenames", () => {
    expect(summaryFileName("Casa Jardim 2026", "2026-05-15", "pt-BR")).toBe(
      "casa-jardim-2026-resumo-2026-05-15.md",
    )
    expect(summaryFileName("Casa Jardim 2026", "2026-05-15", "en")).toBe(
      "casa-jardim-2026-summary-2026-05-15.md",
    )
    expect(summaryFileName("!!!", "2026-05-15", "pt-BR")).toBe("projeto-resumo-2026-05-15.md")
    expect(summaryFileName("   ", "2026-05-15", "en")).toBe("projeto-summary-2026-05-15.md")
  })

  it("supports clientVisible tags, overlap detection, uniquePrimaryTag, and brandProfile", () => {
    let { board, tagIds } = makeArchitectureBoard()
    board = updateTag(board, PROJECT_ID, tagIds.est, { clientVisible: false })
    board = setBrandProfile(board, {
      name: "Studio Horizonte",
      subtitle: "Arquitetura & Engenharia",
      clientName: "Família Souza",
      primaryColor: "#1e3a5f",
      footerText: "studiohorizonte.example",
    })

    const hiddenReport = buildClientSummary(board, PROJECT_ID, {
      projectName: PROJECT_NAME,
      mode: "simple",
      locale: "pt-BR",
      now: FIXED_NOW,
    })
    expect(hiddenReport.hiddenDisciplineCount).toBe(1)
    expect(hiddenReport.disciplines.some((d) => d.tagID === tagIds.est)).toBe(false)
    expect(hiddenReport.brandProfile?.name).toBe("Studio Horizonte")

    const md = renderClientSummaryMarkdown(hiddenReport)
    expect(md).toContain("# Studio Horizonte — Casa Jardim")
    expect(md).toContain("*Arquitetura & Engenharia*")
    expect(md).toContain("Cliente / Obra: Família Souza")
    expect(md).toContain("| **Total único** | **4** |")
    expect(md).toContain("*studiohorizonte.example*")

    board = updateTag(board, PROJECT_ID, tagIds.est, { clientVisible: true })
    const overlapReport = buildClientSummary(board, PROJECT_ID, {
      projectName: PROJECT_NAME,
      mode: "simple",
      locale: "en",
      now: FIXED_NOW,
    })
    expect(overlapReport.hasTagOverlap).toBe(true)
    expect(overlapReport.disciplineTotalTasksSum).toBeGreaterThan(overlapReport.totalTasks)

    const uniqueReport = buildClientSummary(board, PROJECT_ID, {
      projectName: PROJECT_NAME,
      mode: "simple",
      locale: "en",
      uniquePrimaryTag: true,
      now: FIXED_NOW,
    })
    expect(uniqueReport.hasTagOverlap).toBe(false)
    expect(uniqueReport.disciplineTotalTasksSum).toBe(uniqueReport.totalTasks)
  })

  it("prioritizes first client-visible primary tag when uniquePrimaryTag is true", () => {
    let { board, tagIds } = makeArchitectureBoard()
    // t1 has [arq, est] — mark est as primary so t1 counts under Estrutural instead of Arquitetura
    board = updateTag(board, PROJECT_ID, tagIds.est, { role: "primary" })

    const report = buildClientSummary(board, PROJECT_ID, {
      projectName: PROJECT_NAME,
      mode: "simple",
      locale: "en",
      uniquePrimaryTag: true,
      now: FIXED_NOW,
    })
    expect(report.hasTagOverlap).toBe(false)
    expect(report.disciplineTotalTasksSum).toBe(report.totalTasks)

    const est = report.disciplines.find((d) => d.tagID === tagIds.est)!
    const arq = report.disciplines.find((d) => d.tagID === tagIds.arq)!
    // t1 (arq+est -> est) + t2 (est) = 2 under est; only t4 remains under arq
    expect(est.totalTasks).toBe(2)
    expect(arq.totalTasks).toBe(1)

    // If the primary tag is hidden from client summary, falls back to the first client-visible tag (arq)
    board = updateTag(board, PROJECT_ID, tagIds.est, { clientVisible: false })
    const fallbackReport = buildClientSummary(board, PROJECT_ID, {
      projectName: PROJECT_NAME,
      mode: "simple",
      locale: "en",
      uniquePrimaryTag: true,
      now: FIXED_NOW,
    })
    const arqAfterHide = fallbackReport.disciplines.find((d) => d.tagID === tagIds.arq)!
    // t1 falls back to arq, plus t4 = 2 under arq
    expect(arqAfterHide.totalTasks).toBe(2)
    expect(fallbackReport.disciplines.some((d) => d.tagID === tagIds.est)).toBe(false)
  })

  it("builds meeting snapshots and diffs progress against a previous snapshot", () => {
    const { board } = makeArchitectureBoard()
    const report = buildClientSummary(board, PROJECT_ID, {
      projectName: PROJECT_NAME,
      mode: "simple",
      locale: "pt-BR",
      now: FIXED_NOW,
    })

    const current = buildMeetingSnapshot(report, { id: "mtg_current", label: "Reunião 15/05" })
    expect(current).toEqual({
      id: "mtg_current",
      date: "2026-05-15",
      label: "Reunião 15/05",
      completedTaskIDs: ["t4"],
      blockedTaskIDs: ["t2"],
      totalTasks: 4,
      checklistDone: 5,
      checklistTotal: 7,
    })

    const previous: MeetingSnapshot = {
      id: "mtg_prev",
      date: "2026-05-01",
      label: "Reunião 01/05",
      completedTaskIDs: ["t3"],
      blockedTaskIDs: ["t1", "t2"],
      totalTasks: 3,
      checklistDone: 2,
      checklistTotal: 6,
    }
    const diff = diffMeetingSnapshot(report, previous)
    expect(diff.newlyCompletedTasks).toEqual(["t4"])
    expect(diff.newlyBlockedTasks).toEqual([])
    expect(diff.resolvedBlockers).toEqual(["t1"])
    expect(diff.checklistPercentDelta).toBe(38)
    expect(diff.totalTasksDelta).toBe(1)

    const withNewBlocker = diffMeetingSnapshot(report, { ...previous, blockedTaskIDs: [] })
    expect(withNewBlocker.newlyBlockedTasks).toEqual(["t2"])
    expect(withNewBlocker.resolvedBlockers).toEqual([])

    const md = renderClientSummaryMarkdown(report, { previousSnapshot: previous })
    expect(md).toContain("## Evolução desde a última reunião")
    expect(md).toContain("Comparado com o marco: Reunião 01/05 · 2026-05-01")
    expect(md).toContain("- **Concluídas desde a última reunião:** As Built aprovado")
    expect(md).toContain("- **Novos bloqueios:** Nenhum")
    expect(md).toContain("- **Bloqueios resolvidos:** Levantamento topográfico")
    expect(md).toContain("- **Evolução do checklist:** +38%")
    expect(md).toContain("- **Variação no total de tarefas:** +1")

    const mdEn = renderClientSummaryMarkdown(
      buildClientSummary(board, PROJECT_ID, {
        projectName: PROJECT_NAME,
        mode: "simple",
        locale: "en",
        now: FIXED_NOW,
      }),
      { previousSnapshot: previous },
    )
    expect(mdEn).toContain("## Progress since last meeting")
    expect(mdEn).toContain("- **Completed since last meeting:** As Built aprovado")
    expect(mdEn).toContain("- **Resolved blockers:** Levantamento topográfico")
  })

  it("normalizes, caps at 20, and deletes meeting snapshots on the board", () => {
    let board: Board = { ...defaultBoard(), mode: "simple" }
    expect("meetingSnapshots" in normalizeBoard(board)).toBe(false)

    const makeSnapshot = (index: number) => ({
      id: `mtg_${index}`,
      date: `2026-05-${String((index % 28) + 1).padStart(2, "0")}`,
      label: `Meeting ${index}`,
      completedTaskIDs: ["t1", "t1", " t2 "],
      blockedTaskIDs: ["t3"],
      totalTasks: index,
      checklistDone: 2,
      checklistTotal: 4,
    })

    board = addMeetingSnapshot(board, makeSnapshot(0))
    expect(board.meetingSnapshots).toHaveLength(1)
    expect(board.meetingSnapshots?.[0]?.completedTaskIDs).toEqual(["t1", "t2"])
    expect(normalizeBoard(board).meetingSnapshots).toEqual(board.meetingSnapshots)

    for (let index = 1; index < 20; index += 1) {
      board = addMeetingSnapshot(board, makeSnapshot(index))
    }
    expect(board.meetingSnapshots).toHaveLength(20)
    // Adding beyond the cap is a no-op
    expect(addMeetingSnapshot(board, makeSnapshot(20))).toBe(board)
    expect(normalizeMeetingSnapshots([...Array.from({ length: 25 }, (_, i) => makeSnapshot(i))])).toHaveLength(20)

    // Invalid entries are dropped; no snapshots omits the field entirely
    expect(normalizeMeetingSnapshots([{ id: "", date: "2026-05-01" }, { id: "x", date: "bad-date" }])).toBeUndefined()

    const removed = deleteMeetingSnapshot(board, "mtg_0")
    expect(removed.meetingSnapshots).toHaveLength(19)
    let cleared: Board = board
    for (const snapshot of [...(board.meetingSnapshots ?? [])]) {
      cleared = deleteMeetingSnapshot(cleared, snapshot.id)
    }
    expect("meetingSnapshots" in cleared).toBe(false)
  })
})
