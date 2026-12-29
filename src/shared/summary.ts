import {
  blockingTasks,
  categories,
  dueDateState,
  newID,
  normalizeBrandProfile,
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

export function summaryFileName(
  projectName: string,
  generatedDate: string,
  locale: Locale,
): string {
  const slug = slugify(projectName) || "projeto"
  const suffix = locale === "pt-BR" ? "resumo" : "summary"
  return `${slug}-${suffix}-${generatedDate}.md`
}
