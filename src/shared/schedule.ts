import type { Task } from "./types.ts"

/** Length of a calendar day in milliseconds. */
export const DAY_MS = 86_400_000

export type TimelineGranularity = "week" | "month"

export type ScheduleDueState = "overdue" | "soon" | "ok"

export type ScheduleTask = Pick<Task, "id" | "createdAt" | "stageEnteredAt" | "dueDate" | "blockedBy">

export type ScheduleTaskRange = {
  /** Inclusive start day, encoded as UTC midnight of the calendar date. */
  start: number
  /** Exclusive end day, encoded as UTC midnight of the calendar date. */
  end: number
  /** Parsed due date day, or `null` when the task has no valid due date. */
  dueAt: number | null
  hasDueDate: boolean
  overdue: boolean
  dueState: ScheduleDueState | undefined
}

export type TimelineColumn = {
  start: number
  end: number
  days: number
}

export type TimelineWindow = {
  start: number
  end: number
  days: number
  granularity: TimelineGranularity
  columns: TimelineColumn[]
}

export type TimelineBar = {
  taskID: string
  start: number
  end: number
  leftPercent: number
  widthPercent: number
  overdue: boolean
  hasDueDate: boolean
  dueState: ScheduleDueState | undefined
}

export type DependencyEdge = {
  fromTaskID: string
  toTaskID: string
}

export type ScheduleTimeline = {
  window: TimelineWindow
  bars: TimelineBar[]
  edges: DependencyEdge[]
}

/**
 * Converts an epoch timestamp to its local calendar date encoded as UTC midnight.
 * This keeps date-only `dueDate` values and task timestamps on the same day grid,
 * independent of the machine timezone.
 */
export function startOfScheduleDay(timestamp: number): number {
  if (!Number.isFinite(timestamp)) return 0
  const date = new Date(timestamp)
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
}

/** Parses a strict YYYY-MM-DD date into its UTC-midnight day coordinate. */
export function parseScheduleDate(value: string | undefined): number | null {
  if (typeof value !== "string") return null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const ms = Date.UTC(year, month - 1, day)
  const date = new Date(ms)
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null
  }
  return ms
}

/** Monday-first start for an already-normalized calendar-day coordinate. */
function floorScheduleWeek(day: number): number {
  const dayOfWeek = new Date(day).getUTCDay()
  const daysSinceMonday = (dayOfWeek + 6) % 7
  return day - daysSinceMonday * DAY_MS
}

/** First day of the month for an already-normalized calendar-day coordinate. */
function floorScheduleMonth(day: number): number {
  const date = new Date(day)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)
}

/** Monday-first start of the calendar week containing `timestamp`. */
export function startOfScheduleWeek(timestamp: number): number {
  return floorScheduleWeek(startOfScheduleDay(timestamp))
}

/** First day of the calendar month containing `timestamp`. */
export function startOfScheduleMonth(timestamp: number): number {
  return floorScheduleMonth(startOfScheduleDay(timestamp))
}

function addUtcMonths(timestamp: number, months: number): number {
  const date = new Date(timestamp)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, date.getUTCDate())
}

export function scheduleDueState(
  dueDate: string | undefined,
  now = Date.now(),
): ScheduleDueState | undefined {
  const dueAt = parseScheduleDate(dueDate)
  if (dueAt === null) return undefined
  const today = startOfScheduleDay(now)
  const diffDays = Math.round((dueAt - today) / DAY_MS)
  if (diffDays < 0) return "overdue"
  if (diffDays <= 3) return "soon"
  return "ok"
}

export function isTaskOverdue(
  task: Pick<Task, "dueDate">,
  now = Date.now(),
  completed = false,
): boolean {
  if (completed) return false
  return scheduleDueState(task.dueDate, now) === "overdue"
}

/** Resolves the bar start day, preferring the current stage entry over creation. */
export function scheduleTaskStart(
  task: Pick<Task, "createdAt" | "stageEnteredAt">,
  fallback = Date.now(),
): number {
  const stage = task.stageEnteredAt
  if (typeof stage === "number" && Number.isFinite(stage) && stage > 0) {
    return startOfScheduleDay(stage)
  }
  const created = task.createdAt
  if (typeof created === "number" && Number.isFinite(created) && created > 0) {
    return startOfScheduleDay(created)
  }
  return startOfScheduleDay(fallback)
}

export function taskScheduleRange(
  task: Pick<Task, "createdAt" | "stageEnteredAt" | "dueDate">,
  options: { now?: number; completed?: boolean } = {},
): ScheduleTaskRange {
  const now = options.now ?? Date.now()
  const completed = options.completed ?? false
  const start = scheduleTaskStart(task, now)
  const dueAt = parseScheduleDate(task.dueDate)
  const end = dueAt !== null ? Math.max(dueAt + DAY_MS, start + DAY_MS) : start + DAY_MS
  const dueState = completed ? undefined : scheduleDueState(task.dueDate, now)
  return {
    start,
    end,
    dueAt,
    hasDueDate: dueAt !== null,
    overdue: dueState === "overdue",
    dueState,
  }
}

/**
 * Builds a padded timeline window aligned to week (Monday) or month boundaries.
 * The window end is exclusive and always contains at least one column.
 */
export function buildTimelineWindow(
  tasks: readonly ScheduleTask[],
  options: { now?: number; granularity?: TimelineGranularity } = {},
): TimelineWindow {
  const now = options.now ?? Date.now()
  const granularity = options.granularity ?? "week"
  let minStart = Number.POSITIVE_INFINITY
  let maxEnd = Number.NEGATIVE_INFINITY

  for (const task of tasks) {
    const range = taskScheduleRange(task, { now })
    if (range.start < minStart) minStart = range.start
    if (range.end > maxEnd) maxEnd = range.end
  }

  if (!Number.isFinite(minStart) || !Number.isFinite(maxEnd)) {
    const day = startOfScheduleDay(now)
    minStart = day
    maxEnd = day + DAY_MS
  }

  const lastDay = Math.max(maxEnd - DAY_MS, minStart)
  const columns: TimelineColumn[] = []
  let start: number
  let end: number

  if (granularity === "month") {
    start = floorScheduleMonth(minStart)
    end = addUtcMonths(floorScheduleMonth(lastDay), 1)
    for (let cursor = start; cursor < end; ) {
      const next = addUtcMonths(cursor, 1)
      columns.push({ start: cursor, end: next, days: Math.round((next - cursor) / DAY_MS) })
      cursor = next
    }
  } else {
    start = floorScheduleWeek(minStart)
    const lastWeek = floorScheduleWeek(lastDay)
    end = lastWeek + 7 * DAY_MS
    for (let cursor = start; cursor < end; cursor += 7 * DAY_MS) {
      columns.push({ start: cursor, end: cursor + 7 * DAY_MS, days: 7 })
    }
  }

  return {
    start,
    end,
    days: Math.round((end - start) / DAY_MS),
    granularity,
    columns,
  }
}

/** Maps a date range to clamped percentages of the timeline window. */
export function timelinePercent(
  range: { start: number; end: number },
  window: Pick<TimelineWindow, "start" | "end">,
): { leftPercent: number; widthPercent: number } {
  const span = window.end - window.start
  if (!Number.isFinite(span) || span <= 0) return { leftPercent: 0, widthPercent: 0 }
  const left = clampPercent(((range.start - window.start) / span) * 100)
  const right = clampPercent(((range.end - window.start) / span) * 100)
  return { leftPercent: left, widthPercent: Math.max(0, right - left) }
}

/** Maps a single day/timestamp to a window percentage, or `null` when outside. */
export function timelinePointPercent(
  timestamp: number,
  window: Pick<TimelineWindow, "start" | "end">,
): number | null {
  if (!Number.isFinite(timestamp)) return null
  if (timestamp < window.start || timestamp >= window.end) return null
  const span = window.end - window.start
  if (!Number.isFinite(span) || span <= 0) return null
  return clampPercent(((timestamp - window.start) / span) * 100)
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, value))
}

/** Lists blocker -> blocked task pairs for dependencies visible in the timeline. */
export function buildDependencyEdges(
  tasks: readonly Pick<Task, "id" | "blockedBy">[],
): DependencyEdge[] {
  const visible = new Set(tasks.map((task) => task.id))
  const seen = new Set<string>()
  const edges: DependencyEdge[] = []
  for (const task of tasks) {
    for (const blockerID of task.blockedBy ?? []) {
      if (blockerID === task.id || !visible.has(blockerID)) continue
      const key = `${blockerID}->${task.id}`
      if (seen.has(key)) continue
      seen.add(key)
      edges.push({ fromTaskID: blockerID, toTaskID: task.id })
    }
  }
  return edges
}

/** Builds the complete pure timeline model used by the Gantt view. */
export function buildScheduleTimeline(
  tasks: readonly ScheduleTask[],
  options: {
    now?: number
    granularity?: TimelineGranularity
    completedTaskIDs?: ReadonlySet<string>
  } = {},
): ScheduleTimeline {
  const now = options.now ?? Date.now()
  const window = buildTimelineWindow(tasks, { now, granularity: options.granularity })
  const completed = options.completedTaskIDs
  const bars = tasks.map((task) => {
    const range = taskScheduleRange(task, {
      now,
      completed: completed?.has(task.id) ?? false,
    })
    const percent = timelinePercent(range, window)
    return {
      taskID: task.id,
      start: range.start,
      end: range.end,
      leftPercent: percent.leftPercent,
      widthPercent: percent.widthPercent,
      overdue: range.overdue,
      hasDueDate: range.hasDueDate,
      dueState: range.dueState,
    }
  })
  return {
    window,
    bars,
    edges: buildDependencyEdges(tasks),
  }
}
