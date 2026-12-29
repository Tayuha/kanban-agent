import {
  blockingTasks,
  categories,
  dueDateState,
  newID,
  normalizeBrandProfile,
  safeBrandLogoUrl,
  slugify,
  tagsOf,
  taskTags,
} from "./board.ts"
import { t } from "./i18n.ts"
import { matchesTags } from "./select.ts"
import type {
  ApprovalStatus,
  Board,
  BrandProfile,
  KanbanMode,
  Locale,
  MeetingSnapshot,
  Tag,
  Task,
  TodoItem,
} from "./types.ts"

export type ClientSummaryOptions = {
  projectName: string
  mode: KanbanMode
  locale: Locale
  includeArchived?: boolean
  includeEmptyStages?: boolean
  includeNotes?: boolean
  includeChecklistItems?: boolean
  /** Count each task only under its first client-visible tag to avoid double-counting. */
  uniquePrimaryTag?: boolean
  /** Optional brand profile override; defaults to board.brandProfile. */
  brandProfile?: BrandProfile
  tagIDs?: readonly string[]
  now?: Date
}

export type TaskSummaryRow = {
  id: string
  title: string
  stageID: string
  stageName: string
  revision?: string
  dueDate?: string
  dueState?: "overdue" | "soon" | "ok"
  assignee?: string
  approvalStatus?: ApprovalStatus
  blockedByCount: number
  directory?: string
  externalUrl?: string
  tags: Tag[]
  checklistItems: readonly TodoItem[]
  checklistDone: number
  checklistTotal: number
  notes?: string
  branch?: string
  harness?: string
  model?: string
}

export type StageSummary = {
  id: string
  name: string
  color: string
  isFinal: boolean
  tasks: TaskSummaryRow[]
  totalTasks: number
  checklistDone: number
  checklistTotal: number
  checklistPercent: number
}

export type DisciplineSummary = {
  tagID: string
  name: string
  color: string
  totalTasks: number
  completedStageTasks: number
  checklistDone: number
  checklistTotal: number
  checklistPercent: number
}

export type ClientSummaryReport = {
  projectName: string
  mode: KanbanMode
  locale: Locale
  generatedDate: string
  totalTasks: number
  completedStageTasks: number
  pendingTasks: number
  overdueCount: number
  soonCount: number
  blockedCount: number
  checklistDone: number
  checklistTotal: number
  checklistPercent: number
  stages: StageSummary[]
  disciplines: DisciplineSummary[]
  disciplineTotalTasksSum: number
  hasTagOverlap: boolean
  uniquePrimaryTag: boolean
  hiddenDisciplineCount: number
  brandProfile?: BrandProfile
  activeTagNames: string[]
}

export type MeetingSnapshotDiff = {
  snapshotID: string
  snapshotDate: string
  snapshotLabel?: string
  newlyCompletedTasks: string[]
  newlyBlockedTasks: string[]
  resolvedBlockers: string[]
  checklistPercentDelta: number
  totalTasksDelta: number
}

const UNTAGGED_ID = "__untagged__"
const UNTAGGED_COLOR = "#7a8699"

function percent(done: number, total: number): number {
  if (total <= 0) return 0
  return Math.round((done / total) * 100)
}

function formatIsoDate(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0")
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function isItemDone(item: TodoItem): boolean {
  return item.completed === true || item.status === "completed"
}

function escapeTableCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim()
}

function byPosition(a: Task, b: Task): number {
  return a.position - b.position || a.createdAt - b.createdAt
}

export function buildClientSummary(
  board: Board,
  projectID: string,
  options: ClientSummaryOptions,
): ClientSummaryReport {
  const now = options.now ?? new Date()
  const generatedDate = formatIsoDate(now)
  const includeArchived = options.includeArchived === true
  const includeEmptyStages = options.includeEmptyStages !== false
  const includeNotes = options.includeNotes !== false
  const includeChecklistItems = options.includeChecklistItems !== false
  const uniquePrimaryTag = options.uniquePrimaryTag === true
  const brandProfile = normalizeBrandProfile(options.brandProfile ?? board.brandProfile)
  const filterTagIDs = options.tagIDs ?? []

  const cols = categories(board, projectID)
  const projectTags = tagsOf(board, projectID)
  const tagByID = new Map(projectTags.map((tag) => [tag.id, tag]))
  const hiddenDisciplineCount = projectTags.filter((tag) => tag.clientVisible === false).length

  const activeTagNames: string[] = []
  const seenFilter = new Set<string>()
  for (const id of filterTagIDs) {
    if (seenFilter.has(id)) continue
    seenFilter.add(id)
    const found = tagByID.get(id)
    if (found) activeTagNames.push(found.name)
  }

  const matchingTasks = board.tasks.filter(
    (task) =>
      task.projectID === projectID &&
      (includeArchived || !task.archived) &&
      matchesTags(task, filterTagIDs),
  )

  const tasksByStage = new Map<string, Task[]>()
  for (const col of cols) tasksByStage.set(col.id, [])
  for (const task of matchingTasks) {
    const bucket = tasksByStage.get(task.categoryID)
    if (bucket) bucket.push(task)
  }

  const disciplineAccum = new Map<
    string,
    { tag: Tag; totalTasks: number; completedStageTasks: number; checklistDone: number; checklistTotal: number }
  >()
  let untaggedTotal = 0
  let untaggedCompleted = 0
  let untaggedDone = 0
  let untaggedChecklistTotal = 0

  let totalTasks = 0
  let completedStageTasks = 0
  let pendingTasks = 0
  let overdueCount = 0
  let soonCount = 0
  let blockedCount = 0
  let overallChecklistDone = 0
  let overallChecklistTotal = 0

  const stages: StageSummary[] = []

  for (let index = 0; index < cols.length; index += 1) {
    const col = cols[index]!
    const isFinal = cols.length > 1 && index === cols.length - 1
    const stageTasks = (tasksByStage.get(col.id) ?? []).sort(byPosition)

    let stageChecklistDone = 0
    let stageChecklistTotal = 0
    const rows: TaskSummaryRow[] = []

    for (const task of stageTasks) {
      const items = task.manualTodos ?? []
      const checklistTotal = items.length
      const checklistDone = items.filter(isItemDone).length
      const tags = taskTags(board, task)
      const clientVisibleTags = tags.filter((tag) => tag.clientVisible !== false)
      const countedTags =
        uniquePrimaryTag && clientVisibleTags.length > 0
          ? [clientVisibleTags.find((tag) => tag.role === "primary") ?? clientVisibleTags[0]!]
          : clientVisibleTags
      const dueState = dueDateState(task.dueDate, now)
      const blockedByCount = blockingTasks(board, task).length

      totalTasks += 1
      if (isFinal) completedStageTasks += 1
      else pendingTasks += 1

      if (!isFinal) {
        if (dueState === "overdue") overdueCount += 1
        else if (dueState === "soon") soonCount += 1
        if (blockedByCount > 0) blockedCount += 1
      }

      overallChecklistDone += checklistDone
      overallChecklistTotal += checklistTotal
      stageChecklistDone += checklistDone
      stageChecklistTotal += checklistTotal

      if (countedTags.length === 0) {
        untaggedTotal += 1
        if (isFinal) untaggedCompleted += 1
        untaggedDone += checklistDone
        untaggedChecklistTotal += checklistTotal
      } else {
        for (const tag of countedTags) {
          const existing = disciplineAccum.get(tag.id)
          if (existing) {
            existing.totalTasks += 1
            if (isFinal) existing.completedStageTasks += 1
            existing.checklistDone += checklistDone
            existing.checklistTotal += checklistTotal
          } else {
            disciplineAccum.set(tag.id, {
              tag,
              totalTasks: 1,
              completedStageTasks: isFinal ? 1 : 0,
              checklistDone,
              checklistTotal,
            })
          }
        }
      }

      rows.push({
        id: task.id,
        title: task.title,
        stageID: col.id,
        stageName: col.name,
        ...(task.revision ? { revision: task.revision } : {}),
        ...(task.dueDate ? { dueDate: task.dueDate } : {}),
        ...(dueState ? { dueState } : {}),
        ...(task.assignee ? { assignee: task.assignee } : {}),
        ...(task.approvalStatus ? { approvalStatus: task.approvalStatus } : {}),
        blockedByCount,
        ...(task.directory ? { directory: task.directory } : {}),
        ...(task.externalUrl ? { externalUrl: task.externalUrl } : {}),
        tags,
        checklistItems: includeChecklistItems ? items.map((item) => ({ ...item })) : [],
        checklistDone,
        checklistTotal,
        ...(includeNotes && task.notes ? { notes: task.notes } : {}),
        ...(task.branch ? { branch: task.branch } : {}),
        ...(task.harness ? { harness: task.harness } : {}),
        ...(task.model ? { model: task.model } : {}),
      })
    }

    if (includeEmptyStages || rows.length > 0) {
      stages.push({
        id: col.id,
        name: col.name,
        color: col.color,
        isFinal,
        tasks: rows,
        totalTasks: rows.length,
        checklistDone: stageChecklistDone,
        checklistTotal: stageChecklistTotal,
        checklistPercent: percent(stageChecklistDone, stageChecklistTotal),
      })
    }
  }

  const disciplines: DisciplineSummary[] = [...disciplineAccum.values()]
    .map((entry) => ({
      tagID: entry.tag.id,
      name: entry.tag.name,
      color: entry.tag.color,
      totalTasks: entry.totalTasks,
      completedStageTasks: entry.completedStageTasks,
      checklistDone: entry.checklistDone,
      checklistTotal: entry.checklistTotal,
      checklistPercent: percent(entry.checklistDone, entry.checklistTotal),
    }))
    .sort((a, b) => b.totalTasks - a.totalTasks || a.name.localeCompare(b.name, options.locale))

  if (untaggedTotal > 0) {
    disciplines.push({
      tagID: UNTAGGED_ID,
      name: t("summary.untagged", undefined, options.locale),
      color: UNTAGGED_COLOR,
      totalTasks: untaggedTotal,
      completedStageTasks: untaggedCompleted,
      checklistDone: untaggedDone,
      checklistTotal: untaggedChecklistTotal,
      checklistPercent: percent(untaggedDone, untaggedChecklistTotal),
    })
  }

  const disciplineTotalTasksSum = disciplines.reduce((sum, entry) => sum + entry.totalTasks, 0)
  const hasTagOverlap = !uniquePrimaryTag && disciplineTotalTasksSum > totalTasks

  return {
    projectName: options.projectName,
    mode: options.mode,
    locale: options.locale,
    generatedDate,
    totalTasks,
    completedStageTasks,
    pendingTasks,
    overdueCount,
    soonCount,
    blockedCount,
    checklistDone: overallChecklistDone,
    checklistTotal: overallChecklistTotal,
    checklistPercent: percent(overallChecklistDone, overallChecklistTotal),
    stages,
    disciplines,
    disciplineTotalTasksSum,
    hasTagOverlap,
    uniquePrimaryTag,
    hiddenDisciplineCount,
    ...(brandProfile ? { brandProfile } : {}),
    activeTagNames,
  }
}

function completedTaskIDsOf(report: ClientSummaryReport): string[] {
  const ids: string[] = []
  for (const stage of report.stages) {
    if (!stage.isFinal) continue
    for (const task of stage.tasks) ids.push(task.id)
  }
  return ids
}

function blockedTaskIDsOf(report: ClientSummaryReport): string[] {
  const ids: string[] = []
  for (const stage of report.stages) {
    if (stage.isFinal) continue
    for (const task of stage.tasks) {
      if (task.blockedByCount > 0) ids.push(task.id)
    }
  }
  return ids
}

/** Builds a lightweight meeting snapshot from a generated client summary report. */
export function buildMeetingSnapshot(
  report: ClientSummaryReport,
  options?: { id?: string; date?: string; label?: string },
): MeetingSnapshot {
  const label = options?.label?.trim().slice(0, 80)
  return {
    id: options?.id?.trim() || newID("mtg"),
    date: options?.date ?? report.generatedDate,
    ...(label ? { label } : {}),
    completedTaskIDs: completedTaskIDsOf(report),
    blockedTaskIDs: blockedTaskIDsOf(report),
    totalTasks: report.totalTasks,
    checklistDone: report.checklistDone,
    checklistTotal: report.checklistTotal,
  }
}

/** Computes what progressed between a previous meeting snapshot and the current report. */
export function diffMeetingSnapshot(
  report: ClientSummaryReport,
  previousSnapshot: MeetingSnapshot,
): MeetingSnapshotDiff {
  const currentCompleted = new Set(completedTaskIDsOf(report))
  const previousCompleted = new Set(previousSnapshot.completedTaskIDs)
  const currentBlocked = new Set(blockedTaskIDsOf(report))
  const previousBlocked = new Set(previousSnapshot.blockedTaskIDs)

  const newlyCompletedTasks = [...currentCompleted].filter((id) => !previousCompleted.has(id))
  const newlyBlockedTasks = [...currentBlocked].filter((id) => !previousBlocked.has(id))
  const resolvedBlockers = [...previousBlocked].filter((id) => !currentBlocked.has(id))
  const previousChecklistPercent = percent(previousSnapshot.checklistDone, previousSnapshot.checklistTotal)

  return {
    snapshotID: previousSnapshot.id,
    snapshotDate: previousSnapshot.date,
    ...(previousSnapshot.label ? { snapshotLabel: previousSnapshot.label } : {}),
    newlyCompletedTasks,
    newlyBlockedTasks,
    resolvedBlockers,
    checklistPercentDelta: report.checklistPercent - previousChecklistPercent,
    totalTasksDelta: report.totalTasks - previousSnapshot.totalTasks,
  }
}

function taskTitleLookup(report: ClientSummaryReport): Map<string, string> {
  const titles = new Map<string, string>()
  for (const stage of report.stages) {
    for (const task of stage.tasks) titles.set(task.id, task.title)
  }
  return titles
}

function formatSigned(value: number, suffix = ""): string {
  const sign = value > 0 ? "+" : ""
  return `${sign}${value}${suffix}`
}

function renderMeetingDiffMarkdownLines(
  report: ClientSummaryReport,
  snapshot: MeetingSnapshot,
  titles: Map<string, string>,
): string[] {
  const locale = report.locale
  const diff = diffMeetingSnapshot(report, snapshot)
  const label = (ids: string[], emptyLabel: string): string => {
    if (ids.length === 0) return emptyLabel
    return ids.map((id) => titles.get(id) ?? id).join(", ")
  }
  const lines: string[] = []
  const snapshotLabel = snapshot.label ? `${snapshot.label} · ${snapshot.date}` : snapshot.date
  lines.push(`## ${t("summary.section.meetingDiff", undefined, locale)}`)
  lines.push("")
  lines.push(`_${t("summary.snapshot.basedOn", { snapshot: snapshotLabel }, locale)}_`)
  lines.push("")
  lines.push(
    `- **${t("summary.diff.newlyCompleted", undefined, locale)}:** ${label(diff.newlyCompletedTasks, t("summary.diff.none", undefined, locale))}`,
  )
  lines.push(
    `- **${t("summary.diff.newlyBlocked", undefined, locale)}:** ${label(diff.newlyBlockedTasks, t("summary.diff.none", undefined, locale))}`,
  )
  lines.push(
    `- **${t("summary.diff.resolvedBlockers", undefined, locale)}:** ${label(diff.resolvedBlockers, t("summary.diff.none", undefined, locale))}`,
  )
  lines.push(
    `- **${t("summary.diff.checklistDelta", undefined, locale)}:** ${formatSigned(diff.checklistPercentDelta, "%")}`,
  )
  lines.push(
    `- **${t("summary.diff.totalTasksDelta", undefined, locale)}:** ${formatSigned(diff.totalTasksDelta)}`,
  )
  return lines
}

export function renderClientSummaryMarkdown(
  report: ClientSummaryReport,
  options?: {
    includeEmptyStages?: boolean
    includeNotes?: boolean
    includeChecklistItems?: boolean
    previousSnapshot?: MeetingSnapshot
  },
): string {
  const locale = report.locale
  const includeEmptyStages = options?.includeEmptyStages ?? true
  const includeNotes = options?.includeNotes ?? true
  const includeChecklistItems = options?.includeChecklistItems ?? true
  const previousSnapshot = options?.previousSnapshot

  const lines: string[] = []
  const brand = report.brandProfile
  if (brand?.name) {
    lines.push(`# ${brand.name} — ${t("summary.md.title", { project: report.projectName }, locale)}`)
    if (brand.subtitle) lines.push(`*${brand.subtitle}*`)
  } else {
    lines.push(`# ${t("summary.md.title", { project: report.projectName }, locale)}`)
  }
  lines.push("")

  const metaParts: string[] = []
  if (brand?.clientName) {
    metaParts.push(`${t("summary.brand.client", undefined, locale)}: ${brand.clientName}`)
  }
  metaParts.push(t("summary.generatedAt", { date: report.generatedDate }, locale))
  if (report.activeTagNames.length > 0) {
    metaParts.push(t("summary.activeFilter", { tags: report.activeTagNames.join(", ") }, locale))
  }
  lines.push(metaParts.join(" · "))
  lines.push("")

  lines.push(`## ${t("summary.section.overview", undefined, locale)}`)
  lines.push("")
  lines.push(`- **${t("summary.kpi.total", undefined, locale)}:** ${report.totalTasks}`)
  lines.push(`- **${t("summary.kpi.completed", undefined, locale)}:** ${report.completedStageTasks}`)
  lines.push(`- **${t("summary.kpi.pending", undefined, locale)}:** ${report.pendingTasks}`)
  lines.push(
    `- **${t("summary.kpi.checklist", undefined, locale)}:** ${report.checklistDone}/${report.checklistTotal} (${report.checklistPercent}%)`,
  )
  if (report.overdueCount > 0) {
    lines.push(`- **${t("summary.kpi.overdue", undefined, locale)}:** ${report.overdueCount}`)
  }
  if (report.soonCount > 0) {
    lines.push(`- **${t("summary.kpi.soon", undefined, locale)}:** ${report.soonCount}`)
  }
  if (report.blockedCount > 0) {
    lines.push(`- **${t("summary.kpi.blocked", undefined, locale)}:** ${report.blockedCount}`)
  }

  if (previousSnapshot) {
    lines.push("")
    lines.push(...renderMeetingDiffMarkdownLines(report, previousSnapshot, taskTitleLookup(report)))
  }

  if (report.disciplines.length > 0) {
    lines.push("")
    lines.push(`## ${t("summary.section.disciplines", undefined, locale)}`)
    lines.push("")
    const colDiscipline = t("summary.col.discipline", undefined, locale)
    const colTasks = t("summary.col.tasks", undefined, locale)
    const colFinal = t("summary.col.final", undefined, locale)
    const colChecklist = t("summary.col.checklist", undefined, locale)
    const colProgress = t("summary.col.progress", undefined, locale)
    lines.push(`| ${colDiscipline} | ${colTasks} | ${colFinal} | ${colChecklist} | ${colProgress} |`)
    lines.push("| --- | ---: | ---: | ---: | ---: |")
    for (const discipline of report.disciplines) {
      lines.push(
        `| ${escapeTableCell(discipline.name)} | ${discipline.totalTasks} | ${discipline.completedStageTasks} | ${discipline.checklistDone}/${discipline.checklistTotal} | ${discipline.checklistPercent}% |`,
      )
    }
    lines.push(
      `| **${t("summary.col.uniqueTotal", undefined, locale)}** | **${report.totalTasks}** | **${report.completedStageTasks}** | **${report.checklistDone}/${report.checklistTotal}** | **${report.checklistPercent}%** |`,
    )
    if (report.hasTagOverlap) {
      lines.push("")
      lines.push(
        `_${t("summary.overlapWarning", { sum: report.disciplineTotalTasksSum, unique: report.totalTasks }, locale)}_`,
      )
    }
  }

  const visibleStages = includeEmptyStages
    ? report.stages
    : report.stages.filter((stage) => stage.totalTasks > 0)

  if (visibleStages.length === 0) {
    lines.push("")
    lines.push(`## ${t("summary.section.stages", undefined, locale)}`)
    lines.push("")
    lines.push(`_${t("summary.noTasks", undefined, locale)}_`)
    if (brand?.footerText) {
    lines.push("")
    lines.push("---")
    lines.push(`*${brand.footerText}*`)
  }

  return `${lines.join("\n")}\n`
  }

  for (const stage of visibleStages) {
    lines.push("")
    lines.push(`## ${stage.name} (${stage.totalTasks})`)
    lines.push("")
    if (stage.tasks.length === 0) {
      lines.push(`_${t("summary.stage.empty", undefined, locale)}_`)
      continue
    }

    for (const task of stage.tasks) {
      const heading = task.revision ? `**${task.title}** \`${task.revision}\`` : `**${task.title}**`
      const badges: string[] = []
      if (task.dueDate) {
        if (!stage.isFinal && task.dueState === "overdue") {
          badges.push(`${task.dueDate} (${t("due.overdue", undefined, locale)})`)
        } else if (!stage.isFinal && task.dueState === "soon") {
          badges.push(`${task.dueDate} (${t("due.soon", undefined, locale)})`)
        } else {
          badges.push(task.dueDate)
        }
      }
      if (task.assignee) {
        badges.push(task.assignee)
      }
      if (task.approvalStatus) {
        badges.push(t(`approval.${task.approvalStatus}`, undefined, locale))
      }
      if (!stage.isFinal && task.blockedByCount > 0) {
        badges.push(t("card.blocked", { count: task.blockedByCount }, locale))
      }
      if (task.tags.length > 0) {
        badges.push(task.tags.map((tag) => tag.name).join(", "))
      }
      if (task.checklistTotal > 0) {
        badges.push(`${task.checklistDone}/${task.checklistTotal}`)
      }
      if (report.mode === "full") {
        if (task.branch) badges.push(`\`${task.branch}\``)
        if (task.harness) badges.push(task.harness)
        if (task.model) badges.push(task.model)
      }

      lines.push(badges.length > 0 ? `- ${heading} — ${badges.join(" · ")}` : `- ${heading}`)

      if (includeChecklistItems && task.checklistItems.length > 0) {
        for (const item of task.checklistItems) {
          lines.push(`  - [${isItemDone(item) ? "x" : " "}] ${item.content}`)
        }
      }

      if (includeNotes && task.notes && task.notes.trim()) {
        for (const noteLine of task.notes.trim().split(/\r?\n/)) {
          lines.push(`  > ${noteLine}`)
        }
      }
    }
  }

  if (brand?.footerText) {
    lines.push("")
    lines.push("---")
    lines.push(`*${brand.footerText}*`)
  }

  return `${lines.join("\n")}\n`
}

export type ClientSummaryRenderOptions = {
  includeEmptyStages?: boolean
  includeNotes?: boolean
  includeChecklistItems?: boolean
  previousSnapshot?: MeetingSnapshot
}

const HTML_ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char]!)
}

function htmlText(value: unknown): string {
  return escapeHtml(value === undefined || value === null ? "" : String(value))
}

function safeCssColor(value: string | undefined, fallback: string): string {
  const trimmed = typeof value === "string" ? value.trim() : ""
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed)
    ? trimmed
    : fallback
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, Math.round(value)))
}

function renderProgressBar(percentValue: number, color: string, strong = false): string {
  const pct = clampPercent(percentValue)
  const pctMarkup = strong ? `<strong>${pct}%</strong>` : `${pct}%`
  return `<div class="bar-cell"><div class="bar" aria-hidden="true"><span style="width:${pct}%;background:${color}"></span></div><span class="pct">${pctMarkup}</span></div>`
}

const SUMMARY_HTML_CSS = (primary: string, secondary: string): string => `
:root{--primary:${primary};--secondary:${secondary};--ink:#0f172a;--muted:#64748b;--line:#e2e8f0;--bg:#f1f5f9;--card:#ffffff;--ok:#15803d;--warn:#b45309;--danger:#b91c1c}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.45}
.report{max-width:980px;margin:0 auto;padding:24px 16px 40px}
.header{display:flex;align-items:center;gap:18px;background:var(--secondary);color:#fff;border-top:6px solid var(--primary);border-radius:14px;padding:22px 24px}
.logo{max-width:104px;max-height:76px;object-fit:contain;background:#fff;border-radius:8px;padding:6px}
.header-main{min-width:0}
.eyebrow{margin:0 0 4px;font-size:13px;opacity:.86}
.eyebrow strong{color:#fff}
h1{margin:0;font-size:24px;line-height:1.2;overflow-wrap:anywhere}
.meta{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:8px;font-size:13px;opacity:.92}
.chip{border:1px solid rgba(255,255,255,.35);border-radius:999px;padding:1px 8px}
.section{margin-top:20px;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px}
.section-title{margin:0 0 12px;font-size:16px;color:var(--secondary)}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.kpi{border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:#fff}
.kpi-label{display:block;font-size:12px;color:var(--muted)}
.kpi-value{display:block;margin-top:2px;font-size:20px;overflow-wrap:anywhere}
.kpi[data-tone="success"] .kpi-value{color:var(--ok)}
.kpi[data-tone="warning"] .kpi-value{color:var(--warn)}
.kpi[data-tone="danger"] .kpi-value{color:var(--danger)}
.diff-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px}
.diff-item{border:1px solid var(--line);border-radius:10px;padding:10px 12px;overflow-wrap:anywhere}
.diff-item strong{display:block;margin-top:2px}
.note{margin:8px 0 0;font-size:13px;color:var(--muted)}
.table-wrap{width:100%;overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{padding:8px 6px;border-bottom:1px solid var(--line);text-align:left;vertical-align:middle}
th{font-size:12px;text-transform:uppercase;letter-spacing:.02em;color:var(--muted)}
.num{text-align:right;white-space:nowrap}
.total-row td{border-top:2px solid var(--line);border-bottom:0}
.dot{display:inline-block;width:10px;height:10px;border-radius:999px;margin-right:7px;flex:0 0 auto}
.bar-cell{display:flex;align-items:center;gap:8px;min-width:120px}
.bar{flex:1;height:8px;border-radius:999px;background:#e2e8f0;overflow:hidden}
.bar>span{display:block;height:100%;border-radius:999px}
.pct{font-size:12px;color:var(--muted);white-space:nowrap}
.stages{display:grid;gap:14px}
.stage{border:1px solid var(--line);border-radius:10px;padding:12px}
.stage-head{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px}
.stage-title{margin:0;font-size:15px;overflow-wrap:anywhere}
.count{font-size:12px;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:1px 8px}
.stage-progress{font-size:12px;color:var(--muted);margin-left:auto}
.tasks{display:grid;gap:9px}
.task{border:1px solid var(--line);border-left:3px solid var(--primary);border-radius:8px;padding:10px 12px;background:#fff}
.task-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.task-title{font-weight:600;overflow-wrap:anywhere}
.badges{display:flex;flex-wrap:wrap;gap:5px;margin-left:auto}
.badge{display:inline-block;font-size:11px;line-height:1.4;border-radius:999px;padding:1px 7px;border:1px solid var(--line);color:var(--muted);white-space:nowrap}
.badge-rev{background:#eef2ff;color:#3730a3;border-color:#c7d2fe}
.badge-blocked{background:#fef2f2;color:var(--danger);border-color:#fecaca}
.badge-approval{background:#f8fafc}
.badge-due[data-due="overdue"]{background:#fef2f2;color:var(--danger);border-color:#fecaca}
.badge-due[data-due="soon"]{background:#fffbeb;color:var(--warn);border-color:#fde68a}
.task-meta,.task-tags{display:flex;flex-wrap:wrap;gap:5px;margin-top:6px}
.tag{display:inline-block;font-size:11px;line-height:1.4;border-radius:999px;padding:1px 7px;background:color-mix(in srgb,var(--tag) 14%,#fff);color:var(--ink);border:1px solid var(--tag)}
.tech{font-size:11px;color:var(--muted);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.checklist{margin:8px 0 0;padding:0;list-style:none;display:grid;gap:3px;font-size:13px}
.checklist li{display:flex;gap:6px;overflow-wrap:anywhere}
.checklist li[data-done="true"]{color:var(--ok)}
.checklist li[data-done="true"] .check-mark{text-decoration:line-through}
.notes{margin:8px 0 0;padding:8px 10px;border-radius:8px;background:#f8fafc;font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere}
.empty{margin:0;color:var(--muted);font-size:13px}
.footer{margin-top:18px;padding-top:12px;border-top:1px solid var(--line);font-size:12px;color:var(--muted);text-align:center;overflow-wrap:anywhere}
@media (max-width:640px){
  .report{padding:12px 10px 28px}
  .header{padding:16px;gap:12px;border-radius:10px}
  h1{font-size:20px}
  .section{padding:12px;margin-top:14px}
  .kpis{grid-template-columns:repeat(2,minmax(0,1fr))}
  .kpi-value{font-size:17px}
  .stage-progress{margin-left:0;width:100%}
  .badges{margin-left:0;width:100%}
  th,td{padding:6px 4px}
  table{font-size:12px}
  .bar-cell{min-width:88px}
}
@media print{
  body{background:#fff}
  .report{max-width:none;padding:0}
  .section,.stage,.task{break-inside:avoid}
}
`

/**
 * Renders a standalone, responsive HTML5 client summary document.
 * All dynamic values are strictly HTML-escaped, colors are validated, logos use safe schemes,
 * and no scripts or external assets are emitted.
 */
export function renderClientSummaryHtml(
  report: ClientSummaryReport,
  options?: ClientSummaryRenderOptions,
): string {
  const locale = report.locale
  const lang = locale === "pt-BR" ? "pt-BR" : "en"
  const includeEmptyStages = options?.includeEmptyStages ?? true
  const includeNotes = options?.includeNotes ?? true
  const includeChecklistItems = options?.includeChecklistItems ?? true
  const previousSnapshot = options?.previousSnapshot
  const brand = report.brandProfile
  const primary = safeCssColor(brand?.primaryColor, "#2563eb")
  const secondary = safeCssColor(brand?.secondaryColor, "#0f172a")
  const logoUrl = brand ? safeBrandLogoUrl(brand.logoUrl) : undefined

  const pageTitle = brand?.name
    ? `${brand.name} — ${report.projectName}`
    : t("summary.md.title", { project: report.projectName }, locale)

  const lines: string[] = []
  lines.push("<!doctype html>")
  lines.push(`<html lang="${escapeHtml(lang)}">`)
  lines.push("<head>")
  lines.push('<meta charset="utf-8">')
  lines.push('<meta name="viewport" content="width=device-width, initial-scale=1">')
  lines.push(`<title>${escapeHtml(pageTitle)}</title>`)
  lines.push(`<style>${SUMMARY_HTML_CSS(primary, secondary)}</style>`)
  lines.push("</head>")
  lines.push("<body>")
  lines.push('<main class="report">')

  lines.push('<header class="header">')
  if (logoUrl) {
    lines.push(
      `<img class="logo" src="${escapeHtml(logoUrl)}" alt="${htmlText(brand?.name ?? report.projectName)}">`,
    )
  }
  lines.push('<div class="header-main">')
  if (brand?.name || brand?.subtitle) {
    const brandLine: string[] = []
    if (brand?.name) brandLine.push(`<strong>${htmlText(brand.name)}</strong>`)
    if (brand?.subtitle) brandLine.push(`<span> · ${htmlText(brand.subtitle)}</span>`)
    lines.push(`<p class="eyebrow">${brandLine.join("")}</p>`)
  }
  lines.push(`<h1>${htmlText(report.projectName)}</h1>`)
  lines.push('<div class="meta">')
  if (brand?.clientName) {
    lines.push(
      `<span>${htmlText(t("summary.brand.client", undefined, locale))}: <strong>${htmlText(brand.clientName)}</strong></span>`,
    )
  }
  lines.push(`<span>${htmlText(t("summary.generatedAt", { date: report.generatedDate }, locale))}</span>`)
  if (report.activeTagNames.length > 0) {
    lines.push(
      `<span class="chip">${htmlText(t("summary.activeFilter", { tags: report.activeTagNames.join(", ") }, locale))}</span>`,
    )
  }
  lines.push("</div>")
  lines.push("</div>")
  lines.push("</header>")

  lines.push(`<section class="section" aria-label="${htmlText(t("summary.section.overview", undefined, locale))}">`)
  lines.push(`<h2 class="section-title">${htmlText(t("summary.section.overview", undefined, locale))}</h2>`)
  lines.push('<div class="kpis">')
  const kpi = (label: string, value: string, tone?: string): void => {
    lines.push(
      `<div class="kpi"${tone ? ` data-tone="${tone}"` : ""}><span class="kpi-label">${htmlText(label)}</span><strong class="kpi-value">${htmlText(value)}</strong></div>`,
    )
  }
  kpi(t("summary.kpi.total", undefined, locale), String(report.totalTasks))
  kpi(t("summary.kpi.completed", undefined, locale), String(report.completedStageTasks), "success")
  kpi(t("summary.kpi.pending", undefined, locale), String(report.pendingTasks))
  kpi(
    t("summary.kpi.checklist", undefined, locale),
    `${report.checklistDone}/${report.checklistTotal} · ${report.checklistPercent}%`,
  )
  if (report.overdueCount > 0) {
    kpi(t("summary.kpi.overdue", undefined, locale), String(report.overdueCount), "danger")
  }
  if (report.soonCount > 0) {
    kpi(t("summary.kpi.soon", undefined, locale), String(report.soonCount), "warning")
  }
  if (report.blockedCount > 0) {
    kpi(t("summary.kpi.blocked", undefined, locale), String(report.blockedCount), "danger")
  }
  lines.push("</div>")
  lines.push("</section>")

  if (previousSnapshot) {
    const diff = diffMeetingSnapshot(report, previousSnapshot)
    const titles = taskTitleLookup(report)
    const names = (ids: readonly string[]): string => {
      if (ids.length === 0) return t("summary.diff.none", undefined, locale)
      return ids.map((id) => titles.get(id) ?? id).join(", ")
    }
    const snapshotLabel = previousSnapshot.label
      ? `${previousSnapshot.label} · ${previousSnapshot.date}`
      : previousSnapshot.date
    lines.push('<section class="section" data-summary-meeting-diff="true">')
    lines.push(`<h2 class="section-title">${htmlText(t("summary.section.meetingDiff", undefined, locale))}</h2>`)
    lines.push(
      `<p class="note">${htmlText(t("summary.snapshot.basedOn", { snapshot: snapshotLabel }, locale))}</p>`,
    )
    lines.push('<div class="diff-grid">')
    const diffItem = (label: string, value: string): void => {
      lines.push(
        `<div class="diff-item"><span class="kpi-label">${htmlText(label)}</span><strong>${htmlText(value)}</strong></div>`,
      )
    }
    diffItem(t("summary.diff.newlyCompleted", undefined, locale), names(diff.newlyCompletedTasks))
    diffItem(t("summary.diff.newlyBlocked", undefined, locale), names(diff.newlyBlockedTasks))
    diffItem(t("summary.diff.resolvedBlockers", undefined, locale), names(diff.resolvedBlockers))
    diffItem(
      t("summary.diff.checklistDelta", undefined, locale),
      formatSigned(diff.checklistPercentDelta, "%"),
    )
    diffItem(t("summary.diff.totalTasksDelta", undefined, locale), formatSigned(diff.totalTasksDelta))
    lines.push("</div>")
    lines.push("</section>")
  }

  if (report.disciplines.length > 0) {
    lines.push('<section class="section" data-summary-disciplines="true">')
    lines.push(`<h2 class="section-title">${htmlText(t("summary.section.disciplines", undefined, locale))}</h2>`)
    lines.push('<div class="table-wrap"><table>')
    lines.push("<thead><tr>")
    lines.push(`<th>${htmlText(t("summary.col.discipline", undefined, locale))}</th>`)
    lines.push(`<th class="num">${htmlText(t("summary.col.tasks", undefined, locale))}</th>`)
    lines.push(`<th class="num">${htmlText(t("summary.col.final", undefined, locale))}</th>`)
    lines.push(`<th class="num">${htmlText(t("summary.col.checklist", undefined, locale))}</th>`)
    lines.push(`<th>${htmlText(t("summary.col.progress", undefined, locale))}</th>`)
    lines.push("</tr></thead>")
    lines.push("<tbody>")
    for (const discipline of report.disciplines) {
      const color = safeCssColor(discipline.color, "#7a8699")
      lines.push("<tr>")
      lines.push(
        `<td><span class="dot" style="background:${color}" aria-hidden="true"></span>${htmlText(discipline.name)}</td>`,
      )
      lines.push(`<td class="num">${htmlText(discipline.totalTasks)}</td>`)
      lines.push(`<td class="num">${htmlText(discipline.completedStageTasks)}</td>`)
      lines.push(
        `<td class="num">${htmlText(discipline.checklistDone)}/${htmlText(discipline.checklistTotal)}</td>`,
      )
      lines.push(`<td>${renderProgressBar(discipline.checklistPercent, color)}</td>`)
      lines.push("</tr>")
    }
    lines.push("</tbody>")
    lines.push('<tfoot><tr class="total-row" data-summary-unique-total="true">')
    lines.push(`<td><strong>${htmlText(t("summary.col.uniqueTotal", undefined, locale))}</strong></td>`)
    lines.push(`<td class="num"><strong>${htmlText(report.totalTasks)}</strong></td>`)
    lines.push(`<td class="num"><strong>${htmlText(report.completedStageTasks)}</strong></td>`)
    lines.push(
      `<td class="num"><strong>${htmlText(report.checklistDone)}/${htmlText(report.checklistTotal)}</strong></td>`,
    )
    lines.push(`<td>${renderProgressBar(report.checklistPercent, primary, true)}</td>`)
    lines.push("</tr></tfoot>")
    lines.push("</table></div>")
    if (report.hasTagOverlap) {
      lines.push(
        `<p class="note">${htmlText(t("summary.overlapWarning", { sum: report.disciplineTotalTasksSum, unique: report.totalTasks }, locale))}</p>`,
      )
    }
    if (report.hiddenDisciplineCount > 0) {
      lines.push(
        `<p class="note">${htmlText(t("summary.tags.hiddenHint", { count: report.hiddenDisciplineCount }, locale))}</p>`,
      )
    }
    lines.push("</section>")
  }

  const visibleStages = includeEmptyStages
    ? report.stages
    : report.stages.filter((stage) => stage.totalTasks > 0)

  lines.push('<section class="section" data-summary-stages="true">')
  lines.push(`<h2 class="section-title">${htmlText(t("summary.section.stages", undefined, locale))}</h2>`)
  if (visibleStages.length === 0) {
    lines.push(`<p class="empty">${htmlText(t("summary.noTasks", undefined, locale))}</p>`)
  } else {
    lines.push('<div class="stages">')
    for (const stage of visibleStages) {
      lines.push('<article class="stage">')
      lines.push('<header class="stage-head">')
      lines.push(
        `<span class="dot" style="background:${safeCssColor(stage.color, "#7a8699")}" aria-hidden="true"></span>`,
      )
      lines.push(`<h3 class="stage-title">${htmlText(stage.name)}</h3>`)
      lines.push(`<span class="count">${htmlText(stage.totalTasks)}</span>`)
      if (stage.checklistTotal > 0) {
        lines.push(
          `<span class="stage-progress">${htmlText(stage.checklistDone)}/${htmlText(stage.checklistTotal)} · ${htmlText(stage.checklistPercent)}%</span>`,
        )
      }
      lines.push("</header>")
      if (stage.tasks.length === 0) {
        lines.push(`<p class="empty">${htmlText(t("summary.stage.empty", undefined, locale))}</p>`)
      } else {
        lines.push('<div class="tasks">')
        for (const task of stage.tasks) {
          lines.push('<article class="task">')
          lines.push('<div class="task-head">')
          lines.push(`<span class="task-title">${htmlText(task.title)}</span>`)
          lines.push('<span class="badges">')
          if (task.revision) {
            lines.push(`<span class="badge badge-rev">${htmlText(task.revision)}</span>`)
          }
          if (!stage.isFinal && task.blockedByCount > 0) {
            lines.push(
              `<span class="badge badge-blocked">${htmlText(t("card.blocked", { count: task.blockedByCount }, locale))}</span>`,
            )
          }
          if (task.approvalStatus) {
            lines.push(
              `<span class="badge badge-approval">${htmlText(t(`approval.${task.approvalStatus}`, undefined, locale))}</span>`,
            )
          }
          if (task.assignee) {
            lines.push(`<span class="badge badge-assignee">${htmlText(task.assignee)}</span>`)
          }
          if (task.dueDate) {
            const dueState = stage.isFinal ? "ok" : (task.dueState ?? "ok")
            const stateLabel =
              dueState === "overdue"
                ? t("due.overdue", undefined, locale)
                : dueState === "soon"
                  ? t("due.soon", undefined, locale)
                  : undefined
            const dueLabel = stateLabel ? `${task.dueDate} (${stateLabel})` : task.dueDate
            lines.push(
              `<span class="badge badge-due" data-due="${escapeHtml(dueState)}">${htmlText(dueLabel)}</span>`,
            )
          }
          if (task.checklistTotal > 0) {
            lines.push(
              `<span class="badge">${htmlText(task.checklistDone)}/${htmlText(task.checklistTotal)}</span>`,
            )
          }
          lines.push("</span>")
          lines.push("</div>")

          const hasMeta = task.tags.length > 0 || (report.mode === "full" && (task.branch || task.harness || task.model))
          if (hasMeta) {
            lines.push('<div class="task-meta">')
            if (task.tags.length > 0) {
              lines.push('<span class="task-tags">')
              for (const tag of task.tags) {
                lines.push(
                  `<span class="tag" style="--tag:${safeCssColor(tag.color, "#7a8699")}">${htmlText(tag.name)}</span>`,
                )
              }
              lines.push("</span>")
            }
            if (report.mode === "full" && task.branch) {
              lines.push(`<span class="tech">${htmlText(task.branch)}</span>`)
            }
            if (report.mode === "full" && task.harness) {
              lines.push(`<span class="badge">${htmlText(task.harness)}</span>`)
            }
            if (report.mode === "full" && task.model) {
              lines.push(`<span class="badge">${htmlText(task.model)}</span>`)
            }
            lines.push("</div>")
          }

          if (includeChecklistItems && task.checklistItems.length > 0) {
            lines.push('<ul class="checklist">')
            for (const item of task.checklistItems) {
              const done = isItemDone(item)
              lines.push(
                `<li data-done="${done ? "true" : "false"}"><span class="check-mark" aria-hidden="true">${done ? "✓" : "○"}</span><span>${htmlText(item.content)}</span></li>`,
              )
            }
            lines.push("</ul>")
          }

          if (includeNotes && task.notes && task.notes.trim()) {
            lines.push(`<p class="notes">${htmlText(task.notes.trim())}</p>`)
          }
          lines.push("</article>")
        }
        lines.push("</div>")
      }
      lines.push("</article>")
    }
    lines.push("</div>")
  }
  lines.push("</section>")

  if (brand?.footerText) {
    lines.push(`<footer class="footer">${htmlText(brand.footerText)}</footer>`)
  }

  lines.push("</main>")
  lines.push("</body>")
  lines.push("</html>")
  return `${lines.join("\n")}\n`
}

function csvField(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`
  }
  return value
}

const CSV_HEADERS = [
  "Etapa",
  "Título",
  "Revisão",
  "Responsável",
  "Aprovação",
  "Prazo",
  "Tags",
  "Checklist Feito",
  "Checklist Total",
  "Bloqueios",
] as const

/**
 * Renders a task-level RFC-4180 CSV with a UTF-8 BOM for Excel PT-BR compatibility.
 */
export function renderClientSummaryCsv(report: ClientSummaryReport): string {
  const locale = report.locale
  const rows: string[][] = [[...CSV_HEADERS]]
  for (const stage of report.stages) {
    for (const task of stage.tasks) {
      rows.push([
        stage.name,
        task.title,
        task.revision ?? "",
        task.assignee ?? "",
        task.approvalStatus ? t(`approval.${task.approvalStatus}`, undefined, locale) : "",
        task.dueDate ?? "",
        task.tags.map((tag) => tag.name).join(", "),
        String(task.checklistDone),
        String(task.checklistTotal),
        String(task.blockedByCount),
      ])
    }
  }
  const body = rows.map((row) => row.map(csvField).join(",")).join("\r\n")
  return `\uFEFF${body}\r\n`
}

export function summaryFileName(
  projectName: string,
  generatedDate: string,
  locale: Locale,
  extension: "md" | "html" | "csv" = "md",
): string {
  const slug = slugify(projectName) || "projeto"
  const suffix = locale === "pt-BR" ? "resumo" : "summary"
  return `${slug}-${suffix}-${generatedDate}.${extension}`
}
