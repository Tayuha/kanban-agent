import { describe, expect, it } from "vitest"
import { addTag, archiveTask, bindSession, createTask, defaultBoard, tagsOf } from "./board.ts"
import {
  UNASSIGNED_FILTER,
  boardAssignees,
  firstVisibleTask,
  hasQuickFilters,
  matchesFilters,
  matchesQuery,
  matchesTags,
  neighbours,
  statusLabelKey,
  visibleArchive,
  visibleBoard,
  visibleTasks,
} from "./select.ts"
import type { Board, LiveSnapshot } from "./types.ts"

const P = "proj"

function board(): Board {
  let next = defaultBoard()
  for (const [title, branch, categoryID] of [
    ["Fix parser", "feature/parser", "todo"],
    ["Ship board", "feature/board", "in-progress"],
    ["Write docs", "feature/docs", "done"],
  ] as const) {
    next = createTask(next, {
      title,
      branch,
      projectID: P,
      projectRoot: "/repo",
      projectName: "repo",
      categoryID,
      now: 1,
    })
  }
  return next
}

describe("search", () => {
  it("matches title, branch, project, revision, harness, model, and notes case-insensitively", () => {
    const task = board().tasks[0]!
    expect(matchesQuery(task, "")).toBe(true)
    expect(matchesQuery(task, "PARSER")).toBe(true)
    expect(matchesQuery(task, "repo")).toBe(true)
    expect(matchesQuery(task, "missing")).toBe(false)
    expect(matchesQuery({ ...task, revision: "R02" }, "r02")).toBe(true)
    expect(matchesQuery({ ...task, assignee: "Ana Silva" }, "silva")).toBe(true)
    expect(matchesQuery({ ...task, notes: "urgent" }, "urgen")).toBe(true)
    expect(matchesQuery({ ...task, harness: "antigravity" }, "ANTIGRAV")).toBe(true)
    expect(matchesQuery({ ...task, model: "gemini-helium-high" }, "HELIUM")).toBe(true)
  })

  it("scopes visible tasks by server and keeps legacy tasks", () => {
    const make = (branch: string, serverID?: string) => ({
      title: branch,
      branch,
      projectID: P,
      projectRoot: "/repo",
      projectName: "repo",
      serverID,
      categoryID: "todo",
      now: 1,
    })
    let board = createTask(defaultBoard(), make("a", "s1"))
    board = createTask(board, make("b", "s2"))
    board = createTask(board, make("legacy"))
    expect(visibleTasks(board, P, "todo", "", [], "s1").map((task) => task.branch)).toEqual(["a", "legacy"])
    expect(visibleTasks(board, P, "todo", "", [], "s2").map((task) => task.branch)).toEqual(["b", "legacy"])
  })

  it("filters by tags with AND semantics", () => {
    let board = addTag(defaultBoard(), P, "Docs")
    board = addTag(board, P, "UI")
    const docs = tagsOf(board, P)[0]!
    const ui = tagsOf(board, P)[1]!
    board = createTask(board, {
      title: "Docs task",
      branch: "docs/task",
      projectID: P,
      projectRoot: "/repo",
      projectName: "repo",
      categoryID: "todo",
      tagIDs: [docs.id],
      now: 1,
    })
    board = createTask(board, {
      title: "Both",
      branch: "docs/ui",
      projectID: P,
      projectRoot: "/repo",
      projectName: "repo",
      categoryID: "todo",
      tagIDs: [docs.id, ui.id],
      now: 2,
    })
    expect(visibleTasks(board, P, "todo", "", [docs.id]).map((task) => task.title)).toEqual([
      "Docs task",
      "Both",
    ])
    expect(visibleTasks(board, P, "todo", "", [docs.id, ui.id]).map((task) => task.title)).toEqual(["Both"])
    expect(matchesTags(board.tasks[0]!, [])).toBe(true)
    expect(matchesTags(board.tasks[0]!, [ui.id])).toBe(false)
  })

  it("filters each column and the archive", () => {
    let next = board()
    next = archiveTask(next, next.tasks[0]!.id)
    expect(visibleTasks(next, P, "todo", "")).toHaveLength(0)
    expect(visibleArchive(next, P, "parser")).toHaveLength(1)
    const columns = visibleBoard(next, P, "")
    expect(columns.map((column) => column.tasks.length)).toEqual([0, 1, 1])
  })
})

describe("selection", () => {
  it("finds the first visible task in a column or board", () => {
    const next = board()
    expect(firstVisibleTask(next, P, "in-progress", "")?.branch).toBe("feature/board")
    expect(firstVisibleTask(next, P, "todo", "nope")).toBeUndefined()
    expect(firstVisibleTask(next, P, undefined, "")?.branch).toBe("feature/parser")
  })

  it("finds neighbours in the same column", () => {
    let next = board()
    next = createTask(next, {
      title: "Second",
      branch: "feature/second",
      projectID: P,
      projectRoot: "/repo",
      projectName: "repo",
      categoryID: "todo",
      now: 2,
    })
    const [first, second] = visibleTasks(next, P, "todo", "")
    expect(neighbours(next, first!, "").next?.id).toBe(second!.id)
    expect(neighbours(next, second!, "").previous?.id).toBe(first!.id)
  })

  it("names the status keys the panel translates", () => {
    expect(statusLabelKey("running")).toBe("status.running")
    expect(statusLabelKey("idle")).toBe("status.idle")
    expect(statusLabelKey("none")).toBe("status.noSession")
  })
})

describe("quick filters", () => {
  const now = new Date(2026, 5, 10)

  function filterBoard(): Board {
    let next = defaultBoard()
    next = createTask(next, {
      id: "t_run",
      title: "Running task",
      branch: "feature/run",
      projectID: P,
      projectRoot: "/repo",
      projectName: "repo",
      categoryID: "in-progress",
      assignee: "Ana Silva",
      dueDate: "2026-06-20",
      now: 1,
    })
    next = createTask(next, {
      id: "t_overdue",
      title: "Overdue task",
      branch: "feature/overdue",
      projectID: P,
      projectRoot: "/repo",
      projectName: "repo",
      categoryID: "todo",
      assignee: "Bruno",
      dueDate: "2026-06-01",
      now: 2,
    })
    next = createTask(next, {
      id: "t_blocked",
      title: "Blocked task",
      branch: "feature/blocked",
      projectID: P,
      projectRoot: "/repo",
      projectName: "repo",
      categoryID: "todo",
      blockedBy: ["t_run"],
      dueDate: "2026-06-05",
      now: 3,
    })
    next = createTask(next, {
      id: "t_plain",
      title: "Plain unassigned",
      branch: "feature/plain",
      projectID: P,
      projectRoot: "/repo",
      projectName: "repo",
      categoryID: "done",
      now: 4,
    })
    return next
  }

  const live: LiveSnapshot = {
    updatedAt: 10,
    tasks: {
      t_run: {
        taskID: "t_run",
        status: "running",
        cost: 0,
        subagents: [],
        runningSubagents: 0,
        updatedAt: 10,
      },
      t_overdue: {
        taskID: "t_overdue",
        status: "idle",
        cost: 0,
        subagents: [],
        runningSubagents: 0,
        updatedAt: 10,
      },
    },
  }

  it("detects active quick filters with hasQuickFilters", () => {
    expect(hasQuickFilters()).toBe(false)
    expect(hasQuickFilters({})).toBe(false)
    expect(hasQuickFilters({ assignee: "   " })).toBe(false)
    expect(hasQuickFilters({ runningOnly: true })).toBe(true)
    expect(hasQuickFilters({ overdueOnly: true })).toBe(true)
    expect(hasQuickFilters({ blockedOnly: true })).toBe(true)
    expect(hasQuickFilters({ assignee: "Ana" })).toBe(true)
  })

  it("filters by runningOnly, overdueOnly, blockedOnly, and assignee", () => {
    const b = filterBoard()
    expect(
      visibleBoard(b, P, "", [], undefined, { runningOnly: true, live, now })
        .flatMap((col) => col.tasks.map((t) => t.id)),
    ).toEqual(["t_run"])

    expect(
      visibleTasks(b, P, "todo", "", [], undefined, { overdueOnly: true, now }).map((t) => t.id),
    ).toEqual(["t_overdue", "t_blocked"])

    expect(
      visibleTasks(b, P, "todo", "", [], undefined, { blockedOnly: true, now }).map((t) => t.id),
    ).toEqual(["t_blocked"])

    expect(
      visibleBoard(b, P, "", [], undefined, { assignee: "ana silva", now })
        .flatMap((col) => col.tasks.map((t) => t.id)),
    ).toEqual(["t_run"])

    expect(
      visibleBoard(b, P, "", [], undefined, { assignee: UNASSIGNED_FILTER, now })
        .flatMap((col) => col.tasks.map((t) => t.id)),
    ).toEqual(["t_blocked", "t_plain"])

    // Combined AND filters
    const blockedTask = b.tasks.find((t) => t.id === "t_blocked")!
    expect(matchesFilters(blockedTask, b, { overdueOnly: true, blockedOnly: true, assignee: UNASSIGNED_FILTER, now })).toBe(true)
    expect(matchesFilters(blockedTask, b, { overdueOnly: true, runningOnly: true, live, now })).toBe(false)
  })

  it("lists unique sorted assignees ignoring archived tasks", () => {
    let b = filterBoard()
    b = createTask(b, {
      id: "t_dup",
      title: "Dup assignee",
      branch: "feature/dup",
      projectID: P,
      projectRoot: "/repo",
      projectName: "repo",
      categoryID: "todo",
      assignee: "ana silva",
      now: 5,
    })
    b = archiveTask(b, "t_overdue")
    expect(boardAssignees(b, P)).toEqual(["Ana Silva"])
  })
})
