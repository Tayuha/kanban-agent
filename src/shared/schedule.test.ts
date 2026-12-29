import { describe, expect, it } from "vitest"
import {
  DAY_MS,
  buildDependencyEdges,
  buildScheduleTimeline,
  buildTimelineWindow,
  isTaskOverdue,
  parseScheduleDate,
  scheduleDueState,
  scheduleTaskStart,
  startOfScheduleDay,
  startOfScheduleMonth,
  startOfScheduleWeek,
  taskScheduleRange,
  timelinePercent,
  timelinePointPercent,
} from "./schedule.ts"

const localNoon = (year: number, month: number, day: number): number =>
  new Date(year, month - 1, day, 12, 0, 0, 0).getTime()

const baseTask = (overrides: Record<string, unknown> = {}) => ({
  id: "task-a",
  createdAt: localNoon(2026, 1, 1),
  stageEnteredAt: localNoon(2026, 1, 5),
  dueDate: "2026-01-10",
  blockedBy: [],
  ...overrides,
})

describe("schedule date parsing and boundaries", () => {
  it("parses strict YYYY-MM-DD dates and rejects invalid calendar days", () => {
    expect(parseScheduleDate("2026-01-10")).toBe(Date.UTC(2026, 0, 10))
    expect(parseScheduleDate(" 2024-02-29 ")).toBe(Date.UTC(2024, 1, 29))
    expect(parseScheduleDate("2023-02-29")).toBeNull()
    expect(parseScheduleDate("2026-13-01")).toBeNull()
    expect(parseScheduleDate("2026-1-1")).toBeNull()
    expect(parseScheduleDate("")).toBeNull()
    expect(parseScheduleDate(undefined)).toBeNull()
  })

  it("encodes local calendar days consistently and aligns weeks on Monday", () => {
    expect(startOfScheduleDay(localNoon(2026, 1, 15))).toBe(Date.UTC(2026, 0, 15))
    // 2026-01-01 is a Thursday; its Monday is 2025-12-29.
    expect(startOfScheduleWeek(localNoon(2026, 1, 1))).toBe(Date.UTC(2025, 11, 29))
    expect(startOfScheduleWeek(localNoon(2025, 12, 29))).toBe(Date.UTC(2025, 11, 29))
    expect(startOfScheduleWeek(localNoon(2026, 1, 4))).toBe(Date.UTC(2025, 11, 29))
    expect(startOfScheduleWeek(localNoon(2026, 1, 5))).toBe(Date.UTC(2026, 0, 5))
    expect(startOfScheduleMonth(localNoon(2026, 1, 31))).toBe(Date.UTC(2026, 0, 1))
  })
})

describe("schedule task ranges and overdue detection", () => {
  it("prefers stageEnteredAt over createdAt and falls back to createdAt or now", () => {
    expect(scheduleTaskStart(baseTask())).toBe(Date.UTC(2026, 0, 5))
    expect(scheduleTaskStart(baseTask({ stageEnteredAt: undefined }))).toBe(Date.UTC(2026, 0, 1))
    const fallback = localNoon(2026, 3, 2)
    expect(
      scheduleTaskStart({ createdAt: Number.NaN, stageEnteredAt: undefined }, fallback),
    ).toBe(Date.UTC(2026, 2, 2))
  })

  it("builds an inclusive due-date end and a one-day bar when no due date exists", () => {
    const withDue = taskScheduleRange(baseTask(), { now: localNoon(2026, 1, 5) })
    expect(withDue.start).toBe(Date.UTC(2026, 0, 5))
    expect(withDue.end).toBe(Date.UTC(2026, 0, 11))
    expect(withDue.hasDueDate).toBe(true)
    expect(withDue.overdue).toBe(false)
    expect(withDue.dueState).toBe("ok")

    const withoutDue = taskScheduleRange(baseTask({ dueDate: undefined }), {
      now: localNoon(2026, 1, 8),
    })
    expect(withoutDue.end).toBe(withoutDue.start + DAY_MS)
    expect(withoutDue.hasDueDate).toBe(false)
    expect(withoutDue.overdue).toBe(false)

    const dueBeforeStart = taskScheduleRange(
      baseTask({ dueDate: "2025-12-20" }),
      { now: localNoon(2026, 1, 8) },
    )
    expect(dueBeforeStart.end).toBe(dueBeforeStart.start + DAY_MS)
    expect(dueBeforeStart.overdue).toBe(true)
  })

  it("identifies overdue and soon tasks and lets completed tasks suppress overdue", () => {
    const now = localNoon(2026, 1, 15)
    expect(scheduleDueState("2026-01-14", now)).toBe("overdue")
    expect(scheduleDueState("2026-01-15", now)).toBe("soon")
    expect(scheduleDueState("2026-01-18", now)).toBe("soon")
    expect(scheduleDueState("2026-01-19", now)).toBe("ok")
    expect(scheduleDueState(undefined, now)).toBeUndefined()

    expect(isTaskOverdue({ dueDate: "2026-01-10" }, now)).toBe(true)
    expect(isTaskOverdue({ dueDate: "2026-01-10" }, now, true)).toBe(false)
    expect(isTaskOverdue({ dueDate: "2026-02-10" }, now)).toBe(false)

    const range = taskScheduleRange(baseTask(), { now, completed: true })
    expect(range.overdue).toBe(false)
    expect(range.dueState).toBeUndefined()
  })
})

describe("timeline windows", () => {
  const tasks = [
    baseTask({ id: "a", stageEnteredAt: localNoon(2026, 1, 1), dueDate: "2026-01-10" }),
    baseTask({ id: "b", stageEnteredAt: localNoon(2026, 1, 15), dueDate: "2026-01-20" }),
  ]
  const now = localNoon(2026, 1, 12)

  it("aligns weekly windows to Monday and emits one column per week", () => {
    const window = buildTimelineWindow(tasks, { now, granularity: "week" })
    expect(window.start).toBe(Date.UTC(2025, 11, 29))
    expect(window.end).toBe(Date.UTC(2026, 0, 26))
    expect(window.days).toBe(28)
    expect(window.columns).toHaveLength(4)
    expect(window.columns[0]).toEqual({
      start: Date.UTC(2025, 11, 29),
      end: Date.UTC(2026, 0, 5),
      days: 7,
    })
    expect(window.columns[3]?.start).toBe(Date.UTC(2026, 0, 19))
  })

  it("aligns monthly windows to calendar months with variable lengths", () => {
    const spanning = [
      baseTask({ id: "a", stageEnteredAt: localNoon(2025, 12, 20), dueDate: "2026-01-05" }),
    ]
    const window = buildTimelineWindow(spanning, { now, granularity: "month" })
    expect(window.start).toBe(Date.UTC(2025, 11, 1))
    expect(window.end).toBe(Date.UTC(2026, 1, 1))
    expect(window.columns).toEqual([
      { start: Date.UTC(2025, 11, 1), end: Date.UTC(2026, 0, 1), days: 31 },
      { start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 1, 1), days: 31 },
    ])
  })

  it("falls back to a one-column window around now when there are no tasks", () => {
    const weekly = buildTimelineWindow([], { now, granularity: "week" })
    expect(weekly.start).toBe(Date.UTC(2026, 0, 12))
    expect(weekly.end).toBe(Date.UTC(2026, 0, 19))
    expect(weekly.columns).toHaveLength(1)

    const monthly = buildTimelineWindow([], { now, granularity: "month" })
    expect(monthly.start).toBe(Date.UTC(2026, 0, 1))
    expect(monthly.end).toBe(Date.UTC(2026, 1, 1))
    expect(monthly.days).toBe(31)
  })
})

describe("timeline percentages", () => {
  const window = { start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 0, 11) }

  it("maps and clamps ranges to window percentages", () => {
    expect(timelinePercent({ start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 0, 6) }, window)).toEqual({
      leftPercent: 0,
      widthPercent: 50,
    })
    expect(timelinePercent({ start: Date.UTC(2026, 0, 6), end: Date.UTC(2026, 0, 11) }, window)).toEqual({
      leftPercent: 50,
      widthPercent: 50,
    })
    const clamped = timelinePercent(
      { start: Date.UTC(2025, 11, 25), end: Date.UTC(2026, 0, 20) },
      window,
    )
    expect(clamped.leftPercent).toBe(0)
    expect(clamped.widthPercent).toBe(100)
    const outside = timelinePercent(
      { start: Date.UTC(2026, 1, 1), end: Date.UTC(2026, 1, 2) },
      window,
    )
    expect(outside).toEqual({ leftPercent: 100, widthPercent: 0 })
  })

  it("maps single points and returns null outside the window", () => {
    expect(timelinePointPercent(Date.UTC(2026, 0, 6), window)).toBe(50)
    expect(timelinePointPercent(Date.UTC(2025, 11, 31), window)).toBeNull()
    expect(timelinePointPercent(Date.UTC(2026, 0, 11), window)).toBeNull()
  })
})

describe("dependencies and complete timeline model", () => {
  it("builds deduplicated blocker -> blocked edges only between visible tasks", () => {
    const edges = buildDependencyEdges([
      { id: "a", blockedBy: [] },
      { id: "b", blockedBy: ["a", "a", "b", "missing"] },
      { id: "c", blockedBy: ["a", "b"] },
    ])
    expect(edges).toEqual([
      { fromTaskID: "a", toTaskID: "b" },
      { fromTaskID: "a", toTaskID: "c" },
      { fromTaskID: "b", toTaskID: "c" },
    ])
  })

  it("builds bars, overdue flags, dependency edges, and completed overrides", () => {
    const now = localNoon(2026, 1, 15)
    const tasks = [
      baseTask({ id: "late", stageEnteredAt: localNoon(2026, 1, 1), dueDate: "2026-01-10" }),
      baseTask({
        id: "next",
        stageEnteredAt: localNoon(2026, 1, 12),
        dueDate: "2026-01-20",
        blockedBy: ["late"],
      }),
    ]
    const model = buildScheduleTimeline(tasks, { now, granularity: "week" })
    expect(model.window.start).toBe(Date.UTC(2025, 11, 29))
    expect(model.window.end).toBe(Date.UTC(2026, 0, 26))
    expect(model.bars).toHaveLength(2)
    const late = model.bars.find((bar) => bar.taskID === "late")!
    const next = model.bars.find((bar) => bar.taskID === "next")!
    expect(late.overdue).toBe(true)
    expect(next.overdue).toBe(false)
    expect(late.leftPercent).toBeGreaterThanOrEqual(0)
    expect(late.leftPercent + late.widthPercent).toBeLessThanOrEqual(100)
    expect(next.leftPercent).toBeGreaterThan(late.leftPercent)
    expect(model.edges).toEqual([{ fromTaskID: "late", toTaskID: "next" }])

    const completedModel = buildScheduleTimeline(tasks, {
      now,
      granularity: "week",
      completedTaskIDs: new Set(["late"]),
    })
    expect(completedModel.bars.find((bar) => bar.taskID === "late")?.overdue).toBe(false)
  })
})
