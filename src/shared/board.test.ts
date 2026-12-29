import { describe, expect, it } from "vitest"
import {
  addAutomation,
  addCategory,
  adoptProject,
  addSavedFilter,
  addTag,
  addTaskTemplate,
  appendTaskActivity,
  appendTaskRun,
  applyBoardPreset,
  archiveTask,
  archivedTasks,
  bindSession,
  blockingTasks,
  boardKey,
  bulkAddTag,
  bulkArchiveTasks,
  bulkMoveTasks,
  bulkRemoveTag,
  claimTask,
  categories,
  createTask,
  createTemplateFromTask,
  defaultBoard,
  DEFAULT_PREFS,
  deleteAutomation,
  deleteCategory,
  deleteSavedFilter,
  deleteTag,
  deleteTask,
  deleteTaskTemplate,
  dependentTasks,
  dueDateState,
  effectiveKanbanMode,
  generateBranch,
  hasBranch,
  hasManagedWorktree,
  isBoardLike,
  MAX_BOARD_AUTOMATIONS,
  MAX_SAVED_FILTERS,
  MAX_TASK_ACTIVITY,
  MAX_TASK_LINKS,
  MAX_TASK_RUNS,
  MAX_TASK_TEMPLATES,
  mergeChecklistItems,
  mergeSessionBindings,
  moveCategory,
  moveTask,
  taskTags,
  moveTaskBy,
  moveTaskToCategory,
  normalizeApprovalStatus,
  normalizeBoard,
  normalizeBoardGroupBy,
  normalizeBoardPreset,
  normalizeDueDate,
  normalizeKanbanMode,
  normalizeRevision,
  normalizeTagRole,
  normalizeTaskActivity,
  normalizeTaskLinks,
  normalizeWipLimit,
  presetCategories,
  presetTags,
  projectTaskCounts,
  promoteTodoToTask,
  rejectTaskForFixes,
  restoreTask,
  restoreDeletedTask,
  sameBoard,
  safeColor,
  setBoardMode,
  sortTagsByRole,
  stageChecklistTemplate,
  tagRole,
  tagsOf,
  taskDirectory,
  taskLinks,
  tasksFor,
  toggleAutomation,
  updateCategory,
  updateTag,
  updateTask,
  VALID_APPROVAL_STATUSES,
  validateBranch,
  wouldCreateCycle,
} from "./board.ts"
import type { CreateTaskInput } from "./board.ts"
import type { Board } from "./types.ts"

const PROJECT = "proj_a"
const ROOT = "/repo"

function input(overrides: Partial<CreateTaskInput> = {}): CreateTaskInput {
  return {
    title: "Ship the board",
    branch: "feature/ship",
    projectID: PROJECT,
    projectRoot: ROOT,
    projectName: "repo",
    categoryID: "todo",
    now: 1000,
    ...overrides,
  }
}

function boardWith(tasks: CreateTaskInput[]): Board {
  return tasks.reduce((board, item) => createTask(board, item), defaultBoard())
}

describe("defaultBoard", () => {
  it("seeds the three documented columns", () => {
    const board = defaultBoard()
    expect(categories(board).map((category) => category.name)).toEqual(["Todo", "In progress", "Done"])
    expect(board.tasks).toEqual([])
  })
})

describe("boardKey", () => {
  it("ignores object key order", () => {
    const board = defaultBoard()
    const reordered = {
      tasks: board.tasks,
      categories: board.categories,
      version: board.version,
      tags: board.tags,
    } as Board
    expect(boardKey(board)).toBe(boardKey(reordered))
    expect(sameBoard(board, reordered)).toBe(true)
  })

  it("treats a normalized duplicate task as the same board", () => {
    const board = createTask(defaultBoard(), input())
    const duplicated = {
      ...board,
      tasks: [...board.tasks, { ...board.tasks[0]!, title: "Copy", position: 1 }],
    }
    expect(sameBoard(normalizeBoard(duplicated), board)).toBe(true)
  })
})

describe("DEFAULT_PREFS", () => {
  it("starts with comfortable columns and a fixed scroll width", () => {
    expect(DEFAULT_PREFS.density).toBe("comfortable")
    expect(DEFAULT_PREFS.columnWidth).toBe(280)
    expect(DEFAULT_PREFS.alignment).toBe("fit")
    expect(DEFAULT_PREFS.theme).toBe("system")
    expect(DEFAULT_PREFS.defaultWorktreeMode).toBe("branch")
    expect(DEFAULT_PREFS.handoffEditor).toBe("vscode")
    expect(DEFAULT_PREFS.defaultKanbanMode).toBe("full")
    expect(DEFAULT_PREFS.locale).toBe("auto")
    expect(DEFAULT_PREFS.defaultHarness).toBe("")
    expect(DEFAULT_PREFS.defaultModel).toBe("")
  })
})

describe("task locations", () => {
  it("prefers an existing folder, then a worktree, then the project root", () => {
    const root = { projectRoot: "/repo" }
    expect(taskDirectory({ ...root, worktreePath: "/worktrees/a", directory: "/existing" })).toBe("/existing")
    expect(taskDirectory({ ...root, worktreePath: "/worktrees/a" })).toBe("/worktrees/a")
    expect(taskDirectory(root)).toBe("/repo")
    expect(hasManagedWorktree({ worktreePath: "/worktrees/a" })).toBe(true)
    expect(hasManagedWorktree({ worktreePath: "/worktrees/a", directory: "/existing" })).toBe(false)
    expect(hasManagedWorktree({})).toBe(false)
  })

  it("stores and normalizes an existing folder", () => {
    const board = createTask(defaultBoard(), input({ directory: "/existing/folder" }))
    expect(board.tasks[0]!.directory).toBe("/existing/folder")
    expect(board.tasks[0]!.worktreePath).toBeUndefined()
    expect(normalizeBoard(board)).toEqual(board)
  })
})

describe("adoptProject", () => {
  it("rewrites the project id and root without changing the card", () => {
    const board = createTask(
      defaultBoard(),
      input({ id: "task_a", projectID: "old_project", projectRoot: "/old/root" }),
    )
    const next = adoptProject(board, "current_project", "/current/root")
    expect(next.tasks[0]).toMatchObject({
      id: "task_a",
      title: "Ship the board",
      projectID: "current_project",
      projectRoot: "/current/root",
    })
    expect(board.tasks[0]!.projectID).toBe("old_project")
  })

  it("returns the same board when it already uses the current project", () => {
    const board = createTask(defaultBoard(), input({ id: "task_a" }))
    expect(adoptProject(board, PROJECT, ROOT)).toBe(board)
  })
})

describe("createTask", () => {
  it("stores positions per project and column", () => {
    const board = boardWith([input(), input({ branch: "feature/two", categoryID: "todo" })])
    expect(tasksFor(board, PROJECT, "todo").map((task) => task.position)).toEqual([0, 1])
  })

  it("falls back to the branch when the title is blank", () => {
    const board = createTask(defaultBoard(), input({ title: "   " }))
    expect(board.tasks[0]!.title).toBe("feature/ship")
  })

  it("rejects a blank branch and an unknown category", () => {
    expect(() => createTask(defaultBoard(), input({ branch: "  " }))).toThrow("branch-required")
    const board = createTask(defaultBoard(), input({ categoryID: "missing" }))
    expect(board.tasks[0]!.categoryID).toBe("todo")
  })

  it("keeps two projects in separate position spaces", () => {
    const board = boardWith([
      input(),
      input({ projectID: "proj_b", projectRoot: "/other", projectName: "other", branch: "feature/b" }),
    ])
    expect(tasksFor(board, PROJECT, "todo")[0]!.position).toBe(0)
    expect(tasksFor(board, "proj_b", "todo")[0]!.position).toBe(0)
  })

  it("uses each project's own column set", () => {
    let board = addCategory(defaultBoard(), PROJECT, "Review")
    const review = categories(board, PROJECT).find((category) => category.name === "Review")!
    board = createTask(board, input({ categoryID: review.id }))
    expect(board.tasks[0]!.categoryID).toBe(review.id)

    board = createTask(
      board,
      input({
        projectID: "proj_b",
        projectRoot: "/other",
        projectName: "other",
        branch: "feature/b",
        categoryID: review.id,
      }),
    )
    expect(board.tasks.find((task) => task.projectID === "proj_b")!.categoryID).toBe("todo")
  })

  it("records the server id and scopes positions per server", () => {
    let board = createTask(defaultBoard(), input({ serverID: "s1" }))
    board = createTask(board, input({ branch: "feature/b", serverID: "s2" }))
    expect(board.tasks.map((task) => task.serverID)).toEqual(["s1", "s2"])
    expect(tasksFor(board, PROJECT, "todo", false, "s1").map((task) => task.position)).toEqual([0])
    expect(tasksFor(board, PROJECT, "todo", false, "s2").map((task) => task.position)).toEqual([0])
  })
})

describe("moveTask", () => {
  it("moves between columns at an index and renumbers both", () => {
    let board = boardWith([
      input({ branch: "a", title: "A" }),
      input({ branch: "b", title: "B" }),
      input({ branch: "c", title: "C", categoryID: "in-progress" }),
    ])
    const moving = board.tasks.find((task) => task.branch === "b")!
    board = moveTask(board, moving.id, "in-progress", 0, 2000)
    expect(tasksFor(board, PROJECT, "todo").map((task) => task.branch)).toEqual(["a"])
    expect(tasksFor(board, PROJECT, "in-progress").map((task) => task.branch)).toEqual(["b", "c"])
    expect(tasksFor(board, PROJECT, "in-progress").map((task) => task.position)).toEqual([0, 1])
    expect(board.tasks.find((task) => task.id === moving.id)!.updatedAt).toBe(2000)
  })

  it("reorders inside one column", () => {
    let board = boardWith([
      input({ branch: "a" }),
      input({ branch: "b" }),
      input({ branch: "c" }),
    ])
    const c = board.tasks.find((task) => task.branch === "c")!
    board = moveTask(board, c.id, "todo", 0)
    expect(tasksFor(board, PROJECT, "todo").map((task) => task.branch)).toEqual(["c", "a", "b"])
  })

  it("ignores unknown tasks and columns", () => {
    const board = defaultBoard()
    expect(moveTask(board, "nope", "done", 0)).toBe(board)
    expect(moveTask(board, "nope", "missing", 0)).toBe(board)
  })

  it("moves across only the task project's columns", () => {
    let board = addCategory(defaultBoard(), PROJECT, "Review")
    board = createTask(board, input({ categoryID: "done" }))
    const task = board.tasks[0]!
    const review = categories(board, PROJECT).find((category) => category.name === "Review")!
    board = moveTaskToCategory(board, task.id, 1)
    expect(board.tasks[0]!.categoryID).toBe(review.id)
  })

  it("rejects a column owned by another project", () => {
    let board = addCategory(defaultBoard(), "proj_b", "Backlog")
    const backlog = categories(board, "proj_b").find((category) => category.name === "Backlog")!
    board = createTask(board, input())
    const task = board.tasks[0]!
    expect(moveTask(board, task.id, backlog.id, 0)).toBe(board)
  })

  it("moves by a delta and clamps at the ends", () => {
    let board = boardWith([input({ branch: "a" }), input({ branch: "b" })])
    const a = board.tasks.find((task) => task.branch === "a")!
    board = moveTaskBy(board, a.id, 1)
    expect(tasksFor(board, PROJECT, "todo").map((task) => task.branch)).toEqual(["b", "a"])
    board = moveTaskBy(board, a.id, 1)
    expect(tasksFor(board, PROJECT, "todo").map((task) => task.branch)).toEqual(["b", "a"])
    board = moveTaskBy(board, a.id, -5)
    expect(tasksFor(board, PROJECT, "todo").map((task) => task.branch)).toEqual(["a", "b"])
  })

  it("moves to the next and previous columns", () => {
    let board = boardWith([input({ branch: "a" })])
    const task = board.tasks[0]!
    board = moveTaskToCategory(board, task.id, 1)
    expect(board.tasks[0]!.categoryID).toBe("in-progress")
    board = moveTaskToCategory(board, task.id, 1)
    expect(board.tasks[0]!.categoryID).toBe("done")
    board = moveTaskToCategory(board, task.id, 1)
    expect(board.tasks[0]!.categoryID).toBe("done")
    board = moveTaskToCategory(board, task.id, -2)
    expect(board.tasks[0]!.categoryID).toBe("todo")
  })
})

describe("task updates", () => {
  it("updates title and notes and ignores a blank title", () => {
    const board = createTask(defaultBoard(), input())
    const id = board.tasks[0]!.id
    const updated = updateTask(board, id, { title: "  Better  ", notes: " why " }, 1234)
    expect(updated.tasks[0]!.title).toBe("Better")
    expect(updated.tasks[0]!.notes).toBe("why")
    expect(updated.tasks[0]!.updatedAt).toBe(1234)
    const blank = updateTask(updated, id, { title: " " })
    expect(blank.tasks[0]!.title).toBe("Better")
  })

  it("moves a task when the category changes", () => {
    const board = createTask(defaultBoard(), input())
    const updated = updateTask(board, board.tasks[0]!.id, { categoryID: "done" })
    expect(updated.tasks[0]!.categoryID).toBe("done")
  })

  it("applies tags and a category move together", () => {
    const tagged = addTag(defaultBoard(), PROJECT, "Docs")
    const tag = tagsOf(tagged, PROJECT)[0]!
    const board = createTask(tagged, input())
    const updated = updateTask(board, board.tasks[0]!.id, {
      categoryID: "done",
      tagIDs: [tag.id, "missing"],
    })
    expect(updated.tasks[0]!.categoryID).toBe("done")
    expect(updated.tasks[0]!.tagIDs).toEqual([tag.id])
  })

  it("binds a session", () => {
    const board = createTask(defaultBoard(), input())
    const updated = bindSession(board, board.tasks[0]!.id, "ses_1")
    expect(updated.tasks[0]!.sessionID).toBe("ses_1")
    const cleared = bindSession(updated, updated.tasks[0]!.id, undefined)
    expect(cleared.tasks[0]!.sessionID).toBeUndefined()
  })

  it("claims a legacy task's server when binding a session", () => {
    const board = createTask(defaultBoard(), input())
    const updated = bindSession(board, board.tasks[0]!.id, "ses_1", 5, "s1")
    expect(updated.tasks[0]!.serverID).toBe("s1")
  })

  it("claims a legacy task for a server", () => {
    const board = createTask(defaultBoard(), input())
    const claimed = claimTask(board, board.tasks[0]!.id, "s1")
    expect(claimed.tasks[0]!.serverID).toBe("s1")
  })

  it("persists, trims, clears, and normalizes harness and model independently", () => {
    const created = createTask(
      defaultBoard(),
      input({ harness: "  antigravity  ", model: "  gemini-helium-high  " }),
    )
    const id = created.tasks[0]!.id
    expect(created.tasks[0]!.harness).toBe("antigravity")
    expect(created.tasks[0]!.model).toBe("gemini-helium-high")

    const updated = updateTask(created, id, { model: "  claude-opus-5-6  " }, 2000)
    expect(updated.tasks[0]!.harness).toBe("antigravity")
    expect(updated.tasks[0]!.model).toBe("claude-opus-5-6")

    const cleared = updateTask(updated, id, { model: "   " }, 3000)
    expect(cleared.tasks[0]!.harness).toBe("antigravity")
    expect(cleared.tasks[0]!.model).toBeUndefined()

    const normalized = normalizeBoard({
      ...created,
      tasks: [{ ...created.tasks[0]!, harness: "  claude-code  ", model: "  qwen-4  " }],
    })
    expect(normalized.tasks[0]!.harness).toBe("claude-code")
    expect(normalized.tasks[0]!.model).toBe("qwen-4")

    const emptyModel = normalizeBoard({
      ...created,
      tasks: [{ ...created.tasks[0]!, model: "   " }],
    })
    expect(emptyModel.tasks[0]!.model).toBeUndefined()

    // Legacy v1 task without model stays compatible
    const legacy = normalizeBoard({
      ...created,
      tasks: [{ ...created.tasks[0]!, model: undefined }],
    })
    expect(legacy.tasks[0]!.model).toBeUndefined()
  })

  it("persists, validates, clears, and normalizes optional reasoning effort", () => {
    const created = createTask(defaultBoard(), input({ effort: "high" }))
    const id = created.tasks[0]!.id
    expect(created.tasks[0]!.effort).toBe("high")

    const updated = updateTask(created, id, { effort: "xhigh" }, 2000)
    expect(updated.tasks[0]!.effort).toBe("xhigh")

    const cleared = updateTask(updated, id, { effort: "" }, 3000)
    expect(cleared.tasks[0]!.effort).toBeUndefined()
    expect("effort" in cleared.tasks[0]!).toBe(false)

    const normalized = normalizeBoard({
      ...created,
      tasks: [{ ...created.tasks[0]!, effort: "  max  " as never }],
    })
    expect(normalized.tasks[0]!.effort).toBe("max")

    const invalid = normalizeBoard({
      ...created,
      tasks: [{ ...created.tasks[0]!, effort: "ultra" as never }],
    })
    expect(invalid.tasks[0]!.effort).toBeUndefined()
    expect("effort" in invalid.tasks[0]!).toBe(false)

    const legacy = normalizeBoard({
      ...created,
      tasks: [{ ...created.tasks[0]!, effort: undefined }],
    })
    expect(legacy.tasks[0]!.effort).toBeUndefined()
  })
})

describe("archive and delete", () => {
  it("archives, lists, and restores", () => {
    let board = createTask(defaultBoard(), input())
    const id = board.tasks[0]!.id
    board = archiveTask(board, id, 5000)
    expect(board.tasks[0]!.archived).toBe(true)
    expect(board.tasks[0]!.archivedAt).toBe(5000)
    expect(archivedTasks(board, PROJECT)).toHaveLength(1)
    expect(tasksFor(board, PROJECT, "todo")).toHaveLength(0)
    board = restoreTask(board, id, 6000)
    expect(board.tasks[0]!.archived).toBe(false)
    expect(tasksFor(board, PROJECT, "todo")).toHaveLength(1)
  })

  it("deletes and renumbers the column", () => {
    let board = boardWith([input({ branch: "a" }), input({ branch: "b" }), input({ branch: "c" })])
    const b = board.tasks.find((task) => task.branch === "b")!
    board = deleteTask(board, b.id)
    expect(tasksFor(board, PROJECT, "todo").map((task) => task.branch)).toEqual(["a", "c"])
    expect(tasksFor(board, PROJECT, "todo").map((task) => task.position)).toEqual([0, 1])
  })
})

describe("restoreDeletedTask", () => {
  it("restores a task at its old position", () => {
    let board = boardWith([input({ branch: "a" }), input({ branch: "b" }), input({ branch: "c" })])
    const snapshot = board.tasks.find((task) => task.branch === "b")!
    board = deleteTask(board, snapshot.id)
    board = restoreDeletedTask(board, snapshot)
    expect(tasksFor(board, PROJECT, "todo").map((task) => task.branch)).toEqual(["a", "b", "c"])
    expect(tasksFor(board, PROJECT, "todo").map((task) => task.position)).toEqual([0, 1, 2])
  })

  it("restores an archived task into the archive", () => {
    let board = boardWith([input()])
    const id = board.tasks[0]!.id
    board = archiveTask(board, id, 5)
    const snapshot = board.tasks.find((task) => task.id === id)!
    board = deleteTask(board, id)
    board = restoreDeletedTask(board, snapshot)
    expect(archivedTasks(board, PROJECT).map((task) => task.id)).toEqual([id])
  })

  it("clamps a deleted column and drops missing tags", () => {
    let board = addCategory(defaultBoard(), PROJECT, "Review")
    board = addTag(board, PROJECT, "Docs")
    const review = categories(board, PROJECT).find((category) => category.name === "Review")!
    const tag = tagsOf(board, PROJECT)[0]!
    board = createTask(board, input({ categoryID: review.id, tagIDs: [tag.id] }))
    const snapshot = board.tasks[0]!
    board = deleteTask(board, snapshot.id)
    board = deleteCategory(board, PROJECT, review.id)
    board = deleteTag(board, PROJECT, tag.id)
    const restored = restoreDeletedTask(board, snapshot).tasks.find((task) => task.id === snapshot.id)!
    expect(restored.categoryID).toBe("todo")
    expect(restored.tagIDs).toBeUndefined()
  })

  it("ignores a task that already exists", () => {
    const board = boardWith([input()])
    expect(restoreDeletedTask(board, board.tasks[0]!)).toBe(board)
  })
})

describe("categories", () => {
  it("adds, renames, recolors, and reorders a project's columns", () => {
    let board = addCategory(defaultBoard(), PROJECT, "Review", "#123456")
    const review = categories(board, PROJECT).find((category) => category.name === "Review")!
    expect(review.color).toBe("#123456")
    board = updateCategory(board, PROJECT, review.id, { name: "QA", color: "#654321" })
    expect(categories(board, PROJECT).find((category) => category.id === review.id)!.name).toBe("QA")
    expect(categories(board, PROJECT).find((category) => category.id === review.id)!.color).toBe("#654321")
    board = moveCategory(board, PROJECT, review.id, -1)
    expect(categories(board, PROJECT).map((category) => category.name)).toEqual([
      "Todo",
      "In progress",
      "QA",
      "Done",
    ])
    board = moveCategory(board, PROJECT, review.id, -5)
    expect(categories(board, PROJECT)[0]!.id).toBe(review.id)
  })

  it("seeds a project's set from the shared defaults on first edit", () => {
    const board = addCategory(defaultBoard(), PROJECT, "Review")
    expect(categories(board)).toEqual(defaultBoard().categories)
    expect(categories(board, PROJECT).slice(0, 3).map((category) => category.id)).toEqual([
      "todo",
      "in-progress",
      "done",
    ])
  })

  it("keeps each project's column set independent", () => {
    let board = addCategory(defaultBoard(), PROJECT, "Review")
    const review = categories(board, PROJECT).find((category) => category.name === "Review")!
    board = addCategory(board, "proj_b", "Backlog")

    expect(categories(board, PROJECT).map((category) => category.name)).toEqual([
      "Todo",
      "In progress",
      "Done",
      "Review",
    ])
    expect(categories(board, "proj_b").map((category) => category.name)).toEqual([
      "Todo",
      "In progress",
      "Done",
      "Backlog",
    ])
    expect(categories(board).map((category) => category.name)).toEqual(["Todo", "In progress", "Done"])

    board = updateCategory(board, PROJECT, review.id, { name: "QA" })
    expect(categories(board, "proj_b").some((category) => category.name === "QA")).toBe(false)
  })

  it("re-homes tasks when a project's column is deleted", () => {
    let board = boardWith([input({ categoryID: "in-progress" })])
    board = createTask(
      board,
      input({ projectID: "proj_b", projectRoot: "/other", projectName: "other", branch: "feature/b", categoryID: "in-progress" }),
    )
    board = deleteCategory(board, PROJECT, "in-progress")
    expect(categories(board, PROJECT).some((category) => category.id === "in-progress")).toBe(false)
    expect(board.tasks.find((task) => task.projectID === PROJECT)!.categoryID).toBe("todo")
    expect(board.tasks.find((task) => task.projectID === "proj_b")!.categoryID).toBe("in-progress")
    expect(tasksFor(board, PROJECT, "todo")).toHaveLength(1)
  })

  it("refuses to delete a project's last column", () => {
    const board: Board = { ...defaultBoard(), categories: [defaultBoard().categories[0]!] }
    expect(deleteCategory(board, PROJECT, "todo")).toBe(board)
  })
})

describe("normalizeBoard", () => {
  it("normalizes per-project sets and falls back missing task columns", () => {
    const board = normalizeBoard({
      categories: [{ id: "todo", name: "Todo", color: "#111111", position: 0 }],
      categoriesByProject: {
        p: [
          { id: "review", name: "Review", color: "#222222", position: 0 },
          { id: "qa", name: "QA", color: "#333333", position: 1 },
        ],
        empty: [],
      },
      tasks: [
        {
          id: "t1",
          title: "P",
          projectID: "p",
          projectRoot: "/",
          projectName: "p",
          branch: "p",
          categoryID: "todo",
          position: 0,
          createdAt: 1,
          updatedAt: 1,
          archived: false,
        },
        {
          id: "t2",
          title: "Q",
          projectID: "q",
          projectRoot: "/",
          projectName: "q",
          branch: "q",
          categoryID: "review",
          position: 0,
          createdAt: 1,
          updatedAt: 1,
          archived: false,
        },
      ],
    })
    expect(categories(board, "p").map((category) => category.id)).toEqual(["review", "qa"])
    expect(board.tasks.find((task) => task.projectID === "p")!.categoryID).toBe("review")
    expect(categories(board, "q").map((category) => category.id)).toEqual(["todo"])
    expect(board.tasks.find((task) => task.projectID === "q")!.categoryID).toBe("todo")
    expect(board.categoriesByProject?.empty).toBeUndefined()
  })

  it("repairs orphans, duplicates, and empty data", () => {
    const board = normalizeBoard({
      categories: [
        { id: "a", name: " Alpha ", color: "#111111", position: 4 },
        { id: "a", name: "duplicate", color: "#222222", position: 0 },
      ],
      tasks: [
        {
          id: "t1",
          title: "",
          branch: "feature/x",
          projectID: "p",
          categoryID: "missing",
          position: 9,
          createdAt: 10,
          updatedAt: 10,
        } as never,
        { id: "t1", branch: "duplicate" } as never,
        {
          id: "t2",
          title: "T2",
          projectID: "p",
          projectRoot: "/",
          projectName: "p",
          branch: "y",
          categoryID: "a",
          position: 0,
          createdAt: 1,
          updatedAt: 1,
          archived: false,
        },
      ],
    })
    expect(board.categories).toHaveLength(1)
    expect(board.categories[0]!.name).toBe("Alpha")
    expect(board.tasks).toHaveLength(2)
    expect(board.tasks[0]!.categoryID).toBe("a")
    expect(board.tasks[0]!.title).toBe("feature/x")
    expect(board.tasks[0]!.projectName).toBe("p")
  })

  it("seeds defaults when categories are missing", () => {
    const board = normalizeBoard(undefined)
    expect(categories(board)).toHaveLength(3)
  })

  it("leaves a valid board stable", () => {
    const original = boardWith([input(), input({ branch: "b" })])
    const normalized = normalizeBoard(original)
    expect(normalized).toEqual(original)
  })

  it("leaves a valid per-project board stable", () => {
    let board = addCategory(defaultBoard(), PROJECT, "Review")
    board = addCategory(board, "proj_b", "Backlog")
    expect(normalizeBoard(board)).toEqual(board)
  })

  it("preserves a task's server id", () => {
    const board = createTask(defaultBoard(), input({ serverID: "s1" }))
    expect(normalizeBoard(board)).toEqual(board)
  })
})

describe("queries", () => {
  it("detects duplicate branches per project", () => {
    const board = createTask(defaultBoard(), input())
    expect(hasBranch(board, PROJECT, "feature/ship")).toBe(true)
    expect(hasBranch(board, PROJECT, "feature/ship", board.tasks[0]!.id)).toBe(false)
    expect(hasBranch(board, "proj_b", "feature/ship")).toBe(false)
  })

  it("counts active and archived tasks", () => {
    let board = boardWith([input(), input({ branch: "b" })])
    board = archiveTask(board, board.tasks[1]!.id)
    expect(projectTaskCounts(board, PROJECT)).toEqual({ total: 1, archived: 1 })
  })
})

describe("colors", () => {
  it("accepts six-digit hex and rejects everything else", () => {
    expect(safeColor("#12abEF", "#000000")).toBe("#12abEF")
    expect(safeColor("red", "#000000")).toBe("#000000")
    expect(safeColor("url(javascript:1)", "#000000")).toBe("#000000")
    expect(safeColor(undefined, "#000000")).toBe("#000000")
  })

  it("sanitizes a stored category color", () => {
    const board = normalizeBoard({ categories: [{ id: "a", name: "A", color: "red; x", position: 0 }] })
    expect(board.categories[0]!.color).toMatch(/^#[0-9a-f]{6}$/i)
  })
})

describe("mergeSessionBindings", () => {
  it("preserves a current binding when the file omits it", () => {
    const current = createTask(defaultBoard(), input())
    const task = current.tasks[0]!
    const withSession = bindSession(current, task.id, "ses_keep")
    const imported = { ...withSession, tasks: withSession.tasks.map((item) => ({ ...item, sessionID: undefined })) }
    const merged = mergeSessionBindings(imported, withSession)
    expect(merged.tasks[0]!.sessionID).toBe("ses_keep")
  })

  it("lets the file override a binding and adds new tasks", () => {
    const current = createTask(defaultBoard(), input())
    const imported = { ...current, tasks: current.tasks.map((item) => ({ ...item, sessionID: "ses_file" })) }
    expect(mergeSessionBindings(imported, current).tasks[0]!.sessionID).toBe("ses_file")
  })
})

describe("tags", () => {
  it("adds, renames, recolors, and reads a project's tags", () => {
    let board = addTag(defaultBoard(), PROJECT, "Docs", "#5b8def")
    const tag = tagsOf(board, PROJECT)[0]!
    expect(tag.name).toBe("Docs")
    expect(tag.color).toBe("#5b8def")
    board = updateTag(board, PROJECT, tag.id, { name: " Documentation ", color: "#123456" })
    expect(tagsOf(board, PROJECT)[0]!.name).toBe("Documentation")
    expect(tagsOf(board, PROJECT)[0]!.color).toBe("#123456")
    expect(tagsOf(board, PROJECT)).toHaveLength(1)
    expect(tagsOf(board)).toHaveLength(0)
  })

  it("assigns only the project's tags and clears empty assignments", () => {
    let board = addTag(defaultBoard(), PROJECT, "Docs")
    const tag = tagsOf(board, PROJECT)[0]!
    board = createTask(board, input({ tagIDs: [tag.id, "missing"] }))
    expect(board.tasks[0]!.tagIDs).toEqual([tag.id])
    expect(taskTags(board, board.tasks[0]!).map((item) => item.name)).toEqual(["Docs"])
    const id = board.tasks[0]!.id
    board = updateTask(board, id, { tagIDs: [] })
    expect(board.tasks[0]!.tagIDs).toBeUndefined()
  })

  it("removes a deleted tag from that project's tasks only", () => {
    let board = addTag(defaultBoard(), PROJECT, "Docs")
    board = createTask(board, input({ tagIDs: [tagsOf(board, PROJECT)[0]!.id] }))
    board = addTag(board, "proj_b", "Estudo")
    const docs = tagsOf(board, PROJECT)[0]!
    const estudo = tagsOf(board, "proj_b")[0]!
    board = createTask(
      board,
      input({
        projectID: "proj_b",
        projectRoot: "/other",
        projectName: "other",
        branch: "feature/b",
        tagIDs: [estudo.id],
      }),
    )
    board = deleteTag(board, PROJECT, docs.id)
    expect(tagsOf(board, PROJECT)).toHaveLength(0)
    expect(tagsOf(board, "proj_b").map((tag) => tag.name)).toEqual(["Estudo"])
    expect(board.tasks.find((task) => task.projectID === PROJECT)!.tagIDs).toBeUndefined()
    expect(board.tasks.find((task) => task.projectID === "proj_b")!.tagIDs).toEqual([estudo.id])
  })

  it("keeps tag sets independent between projects", () => {
    let board = addTag(defaultBoard(), PROJECT, "Docs")
    board = addTag(board, "proj_b", "Estudo")
    const docs = tagsOf(board, PROJECT)[0]!
    board = updateTag(board, "proj_b", tagsOf(board, "proj_b")[0]!.id, { name: "Estudos" })
    expect(tagsOf(board, PROJECT).map((tag) => tag.name)).toEqual(["Docs"])
    expect(tagsOf(board, "proj_b").map((tag) => tag.name)).toEqual(["Estudos"])
    board = updateTag(board, PROJECT, docs.id, { name: "Documentation" })
    expect(tagsOf(board, PROJECT).map((tag) => tag.name)).toEqual(["Documentation"])
    expect(tagsOf(board, "proj_b").map((tag) => tag.name)).toEqual(["Estudos"])
  })

  it("rejects a tag owned by another project", () => {
    const board = addTag(defaultBoard(), "proj_b", "Estudo")
    const estudo = tagsOf(board, "proj_b")[0]!
    const created = createTask(board, input({ tagIDs: [estudo.id] }))
    expect(created.tasks[0]!.tagIDs).toBeUndefined()
  })

  it("supports optional defaultTodos on tags (normalized, capped at 30, v1-compatible)", () => {
    let board = addTag(defaultBoard(), PROJECT, "Docs", "#5b8def", "primary")
    const id = tagsOf(board, PROJECT)[0]!.id
    board = updateTag(board, PROJECT, id, {
      defaultTodos: [" Collect site docs ", "", "collect site docs", "Validate scope", 123 as unknown as string],
    })
    expect(tagsOf(board, PROJECT)[0]!.defaultTodos).toEqual(["Collect site docs", "Validate scope"])

    const many = Array.from({ length: 40 }, (_, i) => `Step ${i + 1}`)
    board = updateTag(board, PROJECT, id, { defaultTodos: many })
    expect(tagsOf(board, PROJECT)[0]!.defaultTodos).toHaveLength(30)
    expect(tagsOf(board, PROJECT)[0]!.defaultTodos![29]).toBe("Step 30")

    board = updateTag(board, PROJECT, id, { defaultTodos: [] })
    expect(tagsOf(board, PROJECT)[0]!.defaultTodos).toBeUndefined()
    expect("defaultTodos" in tagsOf(board, PROJECT)[0]!).toBe(false)

    const normalized = normalizeBoard({
      tags: [
        { id: "a", name: "A", color: "#5b8def", defaultTodos: [" One ", "one", "Two"] },
        { id: "b", name: "B", color: "#c47f2c" },
      ],
      categories: [{ id: "todo", name: "Todo", color: "#111111", position: 0 }],
      tasks: [],
    })
    expect(normalized.tags![0]!.defaultTodos).toEqual(["One", "Two"])
    expect("defaultTodos" in normalized.tags![1]!).toBe(false)
  })

  it("normalizes tags and drops orphaned task tags", () => {
    const board = normalizeBoard({
      tags: [
        { id: "docs", name: " Docs ", color: "#5b8def" },
        { id: "docs", name: "duplicate", color: "#000000" },
        { id: "bad", name: "", color: "red" },
      ],
      categories: [{ id: "a", name: "A", color: "#111111", position: 0 }],
      tasks: [
        {
          id: "t1",
          title: "T",
          projectID: "p",
          projectRoot: "/p",
          projectName: "p",
          branch: "b",
          categoryID: "a",
          position: 0,
          tagIDs: ["docs", "missing", "docs"],
          createdAt: 1,
          updatedAt: 1,
          archived: false,
        },
      ],
    })
    expect(board.tags).toHaveLength(2)
    expect(board.tags![0]!.name).toBe("Docs")
    expect(board.tags![1]!.name).toBe("Tag")
    expect(tagsOf(board, "p").map((tag) => tag.name)).toEqual(["Docs", "Tag"])
    expect(board.tasks[0]!.tagIDs).toEqual(["docs"])
  })

  it("migrates shared tags into each project's own set", () => {
    const board = normalizeBoard({
      tags: [{ id: "docs", name: "Docs", color: "#5b8def" }],
      categories: [{ id: "todo", name: "Todo", color: "#111111", position: 0 }],
      tasks: [
        {
          id: "t1",
          title: "A",
          projectID: "a",
          projectRoot: "/a",
          projectName: "a",
          branch: "a",
          categoryID: "todo",
          position: 0,
          tagIDs: ["docs"],
          createdAt: 1,
          updatedAt: 1,
          archived: false,
        },
        {
          id: "t2",
          title: "B",
          projectID: "b",
          projectRoot: "/b",
          projectName: "b",
          branch: "b",
          categoryID: "todo",
          position: 0,
          tagIDs: ["docs"],
          createdAt: 1,
          updatedAt: 1,
          archived: false,
        },
      ],
    })
    expect(tagsOf(board, "a").map((tag) => tag.id)).toEqual(["docs"])
    expect(tagsOf(board, "b").map((tag) => tag.id)).toEqual(["docs"])
    expect(board.tagsByProject?.a).not.toBe(board.tagsByProject?.b)
  })

  it("preserves an intentionally empty project tag set", () => {
    const board = normalizeBoard({
      tags: [{ id: "docs", name: "Docs", color: "#5b8def" }],
      tagsByProject: { a: [] },
      categories: [{ id: "todo", name: "Todo", color: "#111111", position: 0 }],
      tasks: [
        {
          id: "t1",
          title: "A",
          projectID: "a",
          projectRoot: "/a",
          projectName: "a",
          branch: "a",
          categoryID: "todo",
          position: 0,
          createdAt: 1,
          updatedAt: 1,
          archived: false,
        },
      ],
    })
    expect(tagsOf(board, "a")).toEqual([])
  })

  it("supports primary vs auxiliary tag roles while keeping v1 JSON compact", () => {
    expect(normalizeTagRole("primary")).toBe("primary")
    expect(normalizeTagRole("auxiliary")).toBeUndefined()
    expect(normalizeTagRole("other")).toBeUndefined()
    expect(normalizeTagRole(undefined)).toBeUndefined()

    let board = addTag(defaultBoard(), PROJECT, "Aux A", "#7a8699")
    board = addTag(board, PROJECT, "Main B", "#5b8def", "primary")
    board = addTag(board, PROJECT, "Aux C", "#2f9e6e", "auxiliary")
    board = addTag(board, PROJECT, "Main D", "#c47f2c", "primary")

    const tags = tagsOf(board, PROJECT)
    expect("role" in tags[0]!).toBe(false)
    expect(tags[1]!.role).toBe("primary")
    expect("role" in tags[2]!).toBe(false)
    expect(tags[3]!.role).toBe("primary")

    expect(tagRole(tags[0]!)).toBe("auxiliary")
    expect(tagRole(tags[1]!)).toBe("primary")

    // sortTagsByRole places primary tags first while preserving relative order
    expect(sortTagsByRole(tags).map((tag) => tag.name)).toEqual([
      "Main B",
      "Main D",
      "Aux A",
      "Aux C",
    ])

    // Unrelated update preserves primary role
    board = updateTag(board, PROJECT, tags[1]!.id, { name: "Main B2" })
    expect(tagsOf(board, PROJECT)[1]!.role).toBe("primary")

    // Updating role to auxiliary omits the role field
    board = updateTag(board, PROJECT, tags[1]!.id, { role: "auxiliary" })
    expect("role" in tagsOf(board, PROJECT)[1]!).toBe(false)

    // Updating role to primary adds role: "primary"
    board = updateTag(board, PROJECT, tags[0]!.id, { role: "primary" })
    expect(tagsOf(board, PROJECT)[0]!.role).toBe("primary")

    // normalizeBoard preserves "primary" and omits "auxiliary"/invalid/omitted roles
    const normalized = normalizeBoard({
      ...board,
      tags: [
        { id: "t1", name: "P", color: "#5b8def", role: "primary" },
        { id: "t2", name: "A", color: "#7a8699", role: "auxiliary" },
        { id: "t3", name: "Bad", color: "#2f9e6e", role: "featured" as never },
        { id: "t4", name: "Legacy", color: "#c47f2c" },
      ],
      tagsByProject: undefined,
    })
    expect(normalized.tags![0]!.role).toBe("primary")
    expect("role" in normalized.tags![1]!).toBe(false)
    expect("role" in normalized.tags![2]!).toBe(false)
    expect("role" in normalized.tags![3]!).toBe(false)
  })
})

describe("isBoardLike", () => {
  it("accepts the board shape", () => {
    expect(isBoardLike(defaultBoard())).toBe(true)
    expect(isBoardLike(boardWith([input()]))).toBe(true)
  })

  it("rejects unrelated or incomplete files", () => {
    expect(isBoardLike(undefined)).toBe(false)
    expect(isBoardLike({})).toBe(false)
    expect(isBoardLike({ categories: [], tasks: [] })).toBe(false)
    expect(isBoardLike({ categories: [{ id: "c" }], tasks: "no" })).toBe(false)
    expect(isBoardLike({ categories: [{ id: "c" }], tasks: [{ id: "t", title: "T" }] })).toBe(false)
    expect(isBoardLike(null)).toBe(false)
  })
})

describe("branches", () => {
  it("generates feature branches with a three digit suffix", () => {
    const branch = generateBranch()
    expect(branch).toMatch(/^feature\/[a-z]+-[a-z]+-\d{3}$/)
  })

  it("validates common git mistakes", () => {
    expect(validateBranch("feature/ok")).toBeUndefined()
    expect(validateBranch("")).toBe("branch-required")
    expect(validateBranch("-bad")).toBe("branch-leading-dash")
    expect(validateBranch("a..b")).toBe("branch-double-dot")
    expect(validateBranch("a b")).toBe("branch-invalid")
    expect(validateBranch("a.lock")).toBe("branch-lock")
    expect(validateBranch("/a")).toBe("branch-slash")
  })
})

describe("kanban modes and presets", () => {
  it("normalizes modes and presets strictly", () => {
    expect(normalizeKanbanMode("full")).toBe("full")
    expect(normalizeKanbanMode("simple")).toBe("simple")
    expect(normalizeKanbanMode("other")).toBeUndefined()
    expect(normalizeKanbanMode(undefined)).toBeUndefined()

    expect(normalizeBoardPreset("default")).toBe("default")
    expect(normalizeBoardPreset("architecture")).toBe("architecture")
    expect(normalizeBoardPreset("engineering")).toBe("engineering")
    expect(normalizeBoardPreset("multidisciplinary")).toBe("multidisciplinary")
    expect(normalizeBoardPreset("custom")).toBeUndefined()
    expect(normalizeBoardPreset(null)).toBeUndefined()
  })

  it("resolves effectiveKanbanMode with board > project > non-git > prefs > full precedence", () => {
    const simpleBoard = setBoardMode(defaultBoard(), "simple")
    const fullBoard = setBoardMode(defaultBoard(), "full")
    const gitProj = { isGitRepo: true, kanbanMode: undefined }
    const nonGitProj = { isGitRepo: false, kanbanMode: undefined }

    expect(effectiveKanbanMode(simpleBoard, { isGitRepo: true, kanbanMode: "full" }, { defaultKanbanMode: "full" })).toBe("simple")
    expect(effectiveKanbanMode(fullBoard, { isGitRepo: false, kanbanMode: "simple" }, { defaultKanbanMode: "simple" })).toBe("full")
    expect(effectiveKanbanMode(defaultBoard(), { isGitRepo: true, kanbanMode: "simple" }, { defaultKanbanMode: "full" })).toBe("simple")
    expect(effectiveKanbanMode(defaultBoard(), { isGitRepo: false, kanbanMode: "full" }, { defaultKanbanMode: "simple" })).toBe("full")
    expect(effectiveKanbanMode(defaultBoard(), nonGitProj, { defaultKanbanMode: "full" })).toBe("simple")
    expect(effectiveKanbanMode(defaultBoard(), gitProj, { defaultKanbanMode: "simple" })).toBe("simple")
    expect(effectiveKanbanMode(undefined, gitProj)).toBe("full")
    expect(effectiveKanbanMode(undefined, undefined)).toBe("full")
  })

  it("sets board mode immutably and keeps v1 boards free of mode", () => {
    const base = defaultBoard()
    expect("mode" in base).toBe(false)
    expect("mode" in normalizeBoard(base)).toBe(false)

    const simple = setBoardMode(base, "simple")
    expect(simple.mode).toBe("simple")
    expect(base.mode).toBeUndefined()
    expect(setBoardMode(simple, "simple")).toBe(simple)

    expect(normalizeBoard(simple).mode).toBe("simple")
    expect("mode" in normalizeBoard({ ...base, mode: "invalid" as never })).toBe(false)
  })

  it("returns localized default, architecture, engineering, and multidisciplinary presets with stable ids", () => {
    const defaultEn = presetCategories("default", "en")
    expect(defaultEn.map((category) => category.name)).toEqual(["Todo", "In progress", "Done"])
    expect(defaultEn.map((category) => category.id)).toEqual(["todo", "in-progress", "done"])
    expect(presetTags("default", "en")).toEqual([])
    expect(presetTags("default", "pt-BR")).toEqual([])

    const defaultPt = presetCategories("default", "pt-BR")
    expect(defaultPt.map((category) => category.name)).toEqual(["A fazer", "Em andamento", "Concluído"])

    const archEn = presetCategories("architecture", "en")
    expect(archEn.map((category) => category.id)).toEqual([
      "briefing",
      "estudo-preliminar",
      "anteprojeto",
      "projeto-legal",
      "projeto-executivo",
      "entrega",
    ])
    expect(archEn.map((category) => category.name)).toEqual([
      "Briefing / Survey",
      "Preliminary Study (EP)",
      "Design Dev. (AP)",
      "Legal / Permits",
      "Executive Design (PE)",
      "Delivered / As Built",
    ])
    const archPt = presetCategories("architecture", "pt-BR")
    expect(archPt.map((category) => category.id)).toEqual(archEn.map((category) => category.id))
    expect(archPt.map((category) => category.name)).toEqual([
      "Briefing / Levantamento",
      "Estudo Preliminar (EP)",
      "Anteprojeto (AP)",
      "Projeto Legal / Aprovações",
      "Projeto Executivo (PE)",
      "Entregue / As Built",
    ])
    expect(new Set(archEn.map((category) => category.color)).size).toBe(6)
    expect(presetTags("architecture", "pt-BR").length).toBeGreaterThanOrEqual(8)
    expect(presetTags("architecture", "en").map((tag) => tag.id)).toEqual(
      presetTags("architecture", "pt-BR").map((tag) => tag.id),
    )

    const engEn = presetCategories("engineering", "en")
    expect(engEn.map((category) => category.id)).toEqual([
      "dados-entrada",
      "pre-dimensionamento",
      "modelagem-calculo",
      "compatibilizacao",
      "pranchas-memoriais",
      "art-entrega",
    ])
    expect(engEn.map((category) => category.name)).toEqual([
      "Inputs / Briefing",
      "Preliminary Sizing",
      "Modeling & Calculation",
      "Coordination / Clashes",
      "Sheets & Specs",
      "Permits / Delivery",
    ])
    expect(new Set(engEn.map((category) => category.color)).size).toBe(engEn.length)
    expect(engEn.map((category) => category.position)).toEqual([0, 1, 2, 3, 4, 5])

    const engPt = presetCategories("engineering", "pt-BR")
    expect(engPt.map((category) => category.id)).toEqual(engEn.map((category) => category.id))
    expect(engPt.map((category) => category.name)).toEqual([
      "Dados de Entrada / Briefing",
      "Pré-dimensionamento",
      "Modelagem & Cálculo",
      "Compatibilização (BIM)",
      "Pranchas & Memoriais",
      "ART / Entrega",
    ])
    expect(presetTags("engineering", "pt-BR").length).toBeGreaterThanOrEqual(10)
    expect(presetTags("engineering", "en").map((tag) => tag.id)).toEqual(
      presetTags("engineering", "pt-BR").map((tag) => tag.id),
    )

    const multiEn = presetCategories("multidisciplinary", "en")
    expect(multiEn.map((category) => category.id)).toEqual([
      "briefing",
      "estudo-concepcao",
      "anteprojeto-modelagem",
      "compatibilizacao",
      "legal-executivo",
      "entrega-revisao",
    ])
    expect(multiEn.map((category) => category.name)).toEqual([
      "Briefing / Inputs",
      "Concept / Sizing",
      "Design Dev. / Calc",
      "BIM Coordination",
      "Permits & Executive",
      "Approved / Issued",
    ])
    const multiPt = presetCategories("multidisciplinary", "pt-BR")
    expect(multiPt.map((category) => category.id)).toEqual(multiEn.map((category) => category.id))
    expect(multiPt.map((category) => category.name)).toEqual([
      "Briefing / Premissas",
      "Estudo / Pré-dim.",
      "Anteprojeto / Cálculo",
      "Compatibilização BIM",
      "Legal & Executivo",
      "Aprovado / Entrega",
    ])
    expect(presetTags("multidisciplinary", "pt-BR").length).toBeGreaterThanOrEqual(13)
  })

  it("applies presets safely by re-homing tasks and merging tags without deleting user tags", () => {
    let board = addTag(defaultBoard(), PROJECT, "Custom Tag", "#123456")
    // Case-insensitive duplicate name should not be duplicated by preset merge
    board = addTag(board, PROJECT, "urgente", "#654321")
    board = createTask(board, input({ id: "t1", categoryID: "todo", branch: "a", now: 1 }))
    board = createTask(board, input({ id: "t2", categoryID: "in-progress", branch: "b", now: 2 }))
    board = createTask(board, input({ id: "t3", categoryID: "done", branch: "c", now: 3 }))
    board = createTask(
      board,
      input({
        id: "other",
        projectID: "proj_b",
        projectRoot: "/other",
        projectName: "other",
        categoryID: "in-progress",
        branch: "d",
        now: 4,
      }),
    )

    board = applyBoardPreset(board, PROJECT, "engineering", "pt-BR")
    expect(categories(board, PROJECT).map((category) => category.id)).toEqual([
      "dados-entrada",
      "pre-dimensionamento",
      "modelagem-calculo",
      "compatibilizacao",
      "pranchas-memoriais",
      "art-entrega",
    ])
    expect(tasksFor(board, PROJECT, "dados-entrada").map((task) => task.id)).toEqual(["t1", "t2", "t3"])
    expect(tasksFor(board, PROJECT, "dados-entrada").map((task) => task.position)).toEqual([0, 1, 2])
    expect(board.tasks.find((task) => task.id === "other")!.categoryID).toBe("in-progress")

    const mergedTags = tagsOf(board, PROJECT)
    expect(mergedTags.some((tag) => tag.name === "Custom Tag")).toBe(true)
    expect(mergedTags.filter((tag) => tag.name.toLowerCase() === "urgente")).toHaveLength(1)
    expect(mergedTags.some((tag) => tag.id === "tag_eng_estrutural")).toBe(true)

    // Re-applying same preset does not duplicate tags
    const countAfterFirst = mergedTags.length
    board = applyBoardPreset(board, PROJECT, "engineering", "pt-BR")
    expect(tagsOf(board, PROJECT)).toHaveLength(countAfterFirst)

    // Applying architecture preset keeps existing engineering & custom tags and adds architecture tags
    board = moveTask(board, "t2", "compatibilizacao", 0)
    board = applyBoardPreset(board, PROJECT, "architecture", "pt-BR")
    const afterArchTags = tagsOf(board, PROJECT)
    expect(afterArchTags.some((tag) => tag.name === "Custom Tag")).toBe(true)
    expect(afterArchTags.some((tag) => tag.id === "tag_eng_estrutural")).toBe(true)
    expect(afterArchTags.some((tag) => tag.id === "tag_arch_interiores")).toBe(true)

    // Applying default preset keeps all tags untouched
    board = applyBoardPreset(board, PROJECT, "default", "pt-BR")
    expect(categories(board, PROJECT).map((category) => category.name)).toEqual([
      "A fazer",
      "Em andamento",
      "Concluído",
    ])
    expect(tasksFor(board, PROJECT, "todo").map((task) => task.id)).toHaveLength(3)
    expect(tagsOf(board, PROJECT)).toHaveLength(afterArchTags.length)
  })

  it("provides localized stage checklist templates and merges them without duplicates", () => {
    const allStageIDs = new Set([
      ...presetCategories("architecture", "en").map((c) => c.id),
      ...presetCategories("engineering", "en").map((c) => c.id),
      ...presetCategories("multidisciplinary", "en").map((c) => c.id),
    ])
    for (const stageID of allStageIDs) {
      const en = stageChecklistTemplate(stageID, "en")
      const pt = stageChecklistTemplate(stageID, "pt-BR")
      expect(en.length, `en:${stageID}`).toBeGreaterThanOrEqual(4)
      expect(en.length, `en-max:${stageID}`).toBeLessThanOrEqual(5)
      expect(pt.length, `pt:${stageID}`).toBe(en.length)
      expect(en.every((item) => item.status === "pending" && !item.completed)).toBe(true)
    }

    const fallbackEn = stageChecklistTemplate("custom-col", "en")
    const fallbackPt = stageChecklistTemplate("custom-col", "pt-BR")
    expect(fallbackEn).toHaveLength(5)
    expect(fallbackPt).toHaveLength(5)

    const existing = [
      { content: fallbackEn[0]!.content.toUpperCase(), status: "completed" as const, completed: true },
    ]
    const merged = mergeChecklistItems(existing, fallbackEn)
    expect(merged.added).toBe(4)
    expect(merged.items).toHaveLength(5)
    expect(merged.items[0]!.completed).toBe(true)

    const mergedAgain = mergeChecklistItems(merged.items, fallbackEn)
    expect(mergedAgain.added).toBe(0)
    expect(mergedAgain.items).toHaveLength(5)
  })

  it("normalizes revision, dueDate, dueDateState, and allows editing task.directory", () => {
    expect(normalizeRevision("  R01  ")).toBe("R01")
    expect(normalizeRevision("   ")).toBeUndefined()
    expect(normalizeRevision("x".repeat(40))).toHaveLength(32)
    expect(normalizeRevision(123)).toBeUndefined()

    expect(normalizeDueDate("2026-12-31")).toBe("2026-12-31")
    expect(normalizeDueDate(" 2024-02-29 ")).toBe("2024-02-29")
    expect(normalizeDueDate("2026-02-29")).toBeUndefined()
    expect(normalizeDueDate("2026-02-30")).toBeUndefined()
    expect(normalizeDueDate("2026-13-01")).toBeUndefined()
    expect(normalizeDueDate("31/12/2026")).toBeUndefined()
    expect(normalizeDueDate("")).toBeUndefined()

    const now = new Date(2026, 5, 10)
    expect(dueDateState("2026-06-09", now)).toBe("overdue")
    expect(dueDateState("2026-06-10", now)).toBe("soon")
    expect(dueDateState("2026-06-13", now)).toBe("soon")
    expect(dueDateState("2026-06-14", now)).toBe("ok")
    expect(dueDateState("invalid", now)).toBeUndefined()
    expect(dueDateState(undefined, now)).toBeUndefined()

    let board = createTask(
      defaultBoard(),
      input({
        id: "ae1",
        revision: " R00 ",
        dueDate: "2026-06-15",
        directory: " /proj/01_ARQ ",
      }),
    )
    expect(board.tasks[0]).toMatchObject({
      revision: "R00",
      dueDate: "2026-06-15",
      directory: "/proj/01_ARQ",
    })
    expect(normalizeBoard(board)).toEqual(board)

    board = updateTask(board, "ae1", {
      revision: " R01 ",
      dueDate: "2026-07-01",
      directory: " /proj/02_EST ",
    })
    expect(board.tasks[0]).toMatchObject({
      revision: "R01",
      dueDate: "2026-07-01",
      directory: "/proj/02_EST",
    })

    board = updateTask(board, "ae1", {
      revision: "",
      dueDate: "not-a-date",
      directory: "   ",
    })
    expect(board.tasks[0]!.revision).toBeUndefined()
    expect(board.tasks[0]!.dueDate).toBeUndefined()
    expect(board.tasks[0]!.directory).toBeUndefined()
  })

  it("allows empty branch in simple mode when title is present and ignores empty branches in hasBranch", () => {
    let board = createTask(
      defaultBoard(),
      input({ id: "s1", title: "Levantamento topográfico", branch: undefined, allowEmptyBranch: true }),
    )
    board = createTask(
      board,
      input({ id: "s2", title: "Estudo de insolação", branch: "   ", allowEmptyBranch: true }),
    )
    expect(board.tasks.map((task) => task.branch)).toEqual(["", ""])
    expect(board.tasks.map((task) => task.title)).toEqual([
      "Levantamento topográfico",
      "Estudo de insolação",
    ])
    expect(isBoardLike(board)).toBe(true)
    expect(normalizeBoard(board)).toEqual(board)
    expect(hasBranch(board, PROJECT, "")).toBe(false)
    expect(hasBranch(board, PROJECT, "   ")).toBe(false)

    expect(() =>
      createTask(defaultBoard(), input({ title: "   ", branch: "", allowEmptyBranch: true })),
    ).toThrow("title-required")
    expect(() =>
      createTask(defaultBoard(), input({ title: "No branch", branch: "" })),
    ).toThrow("branch-required")
    expect(() =>
      createTask(defaultBoard(), input({ title: "No branch", branch: undefined })),
    ).toThrow("branch-required")
  })
})

describe("v1.2 dependencies, assignee, approval, WIP limits, and stage age", () => {
  it("normalizes approvalStatus and wipLimit strictly", () => {
    expect(VALID_APPROVAL_STATUSES).toEqual([
      "internal",
      "waiting_client",
      "waiting_agency",
      "changes_requested",
      "approved",
    ])
    for (const status of VALID_APPROVAL_STATUSES) {
      expect(normalizeApprovalStatus(status)).toBe(status)
    }
    expect(normalizeApprovalStatus("")).toBeUndefined()
    expect(normalizeApprovalStatus("pending")).toBeUndefined()
    expect(normalizeApprovalStatus(null)).toBeUndefined()

    expect(normalizeWipLimit(1)).toBe(1)
    expect(normalizeWipLimit(10)).toBe(10)
    expect(normalizeWipLimit(999)).toBe(999)
    expect(normalizeWipLimit(0)).toBeUndefined()
    expect(normalizeWipLimit(-3)).toBeUndefined()
    expect(normalizeWipLimit(1000)).toBeUndefined()
    expect(normalizeWipLimit(2.5)).toBeUndefined()
    expect(normalizeWipLimit(Number.NaN)).toBeUndefined()
    expect(normalizeWipLimit(Number.POSITIVE_INFINITY)).toBeUndefined()
    expect(normalizeWipLimit("3")).toBeUndefined()
    expect(normalizeWipLimit(null)).toBeUndefined()
    expect(normalizeWipLimit(undefined)).toBeUndefined()
  })

  it("sets, preserves, and clears Category.wipLimit", () => {
    let board = updateCategory(defaultBoard(), PROJECT, "in-progress", { wipLimit: 3 })
    expect(categories(board, PROJECT).find((c) => c.id === "in-progress")?.wipLimit).toBe(3)
    expect(normalizeBoard(board)).toEqual(board)

    // Unrelated update preserves existing wipLimit
    board = updateCategory(board, PROJECT, "in-progress", { name: "Doing" })
    expect(categories(board, PROJECT).find((c) => c.id === "in-progress")?.wipLimit).toBe(3)

    // 0 and null clear wipLimit
    board = updateCategory(board, PROJECT, "in-progress", { wipLimit: 0 })
    expect(categories(board, PROJECT).find((c) => c.id === "in-progress")?.wipLimit).toBeUndefined()
    expect("wipLimit" in categories(board, PROJECT).find((c) => c.id === "in-progress")!).toBe(false)

    board = updateCategory(board, PROJECT, "in-progress", { wipLimit: 5 })
    board = updateCategory(board, PROJECT, "in-progress", { wipLimit: null })
    expect(categories(board, PROJECT).find((c) => c.id === "in-progress")?.wipLimit).toBeUndefined()

    // normalizeBoard strips invalid wipLimit
    const bad = normalizeBoard({
      ...defaultBoard(),
      categories: [{ id: "todo", name: "Todo", color: "#5b8def", position: 0, wipLimit: -2 }],
    })
    expect("wipLimit" in bad.categories[0]!).toBe(false)
  })

  it("tracks stageEnteredAt on creation and column moves, but preserves it on same-column reorder", () => {
    let board = createTask(defaultBoard(), input({ id: "t1", branch: "b1", now: 1_000 }))
    board = createTask(board, input({ id: "t2", branch: "b2", now: 2_000 }))
    expect(board.tasks.find((t) => t.id === "t1")!.stageEnteredAt).toBe(1_000)

    // Same-column reorder preserves stageEnteredAt
    board = moveTask(board, "t2", "todo", 0, 5_000)
    expect(board.tasks.find((t) => t.id === "t2")!.stageEnteredAt).toBe(2_000)
    expect(board.tasks.find((t) => t.id === "t2")!.updatedAt).toBe(5_000)

    // Cross-column move updates stageEnteredAt
    board = moveTask(board, "t2", "in-progress", 0, 9_000)
    expect(board.tasks.find((t) => t.id === "t2")!.stageEnteredAt).toBe(9_000)

    // updateTask with categoryID change also updates stageEnteredAt
    board = updateTask(board, "t1", { categoryID: "done", title: "Moved" }, 12_000)
    expect(board.tasks.find((t) => t.id === "t1")!.stageEnteredAt).toBe(12_000)
  })

  it("persists, updates, clears, and normalizes assignee and approvalStatus", () => {
    let board = createTask(
      defaultBoard(),
      input({ id: "t1", assignee: "  Ana Silva  ", approvalStatus: "waiting_client" }),
    )
    expect(board.tasks[0]!.assignee).toBe("Ana Silva")
    expect(board.tasks[0]!.approvalStatus).toBe("waiting_client")
    expect(normalizeBoard(board)).toEqual(board)

    board = updateTask(board, "t1", { assignee: "  Bob  ", approvalStatus: "approved" })
    expect(board.tasks[0]!.assignee).toBe("Bob")
    expect(board.tasks[0]!.approvalStatus).toBe("approved")

    board = updateTask(board, "t1", { assignee: "   ", approvalStatus: "" })
    expect(board.tasks[0]!.assignee).toBeUndefined()
    expect(board.tasks[0]!.approvalStatus).toBeUndefined()
  })

  it("prevents dependency cycles, resolves blockingTasks/dependentTasks, and cleans up on delete", () => {
    let board = boardWith([
      input({ id: "a", branch: "a", categoryID: "todo", now: 1 }),
      input({ id: "other", branch: "other", projectID: "proj_b", projectRoot: "/b", projectName: "b", now: 1 }),
    ])
    board = createTask(
      board,
      input({ id: "b", branch: "b", blockedBy: ["a", "a", "missing", "other"], now: 2 }),
    )
    board = createTask(board, input({ id: "c", branch: "c", blockedBy: ["b"], now: 3 }))

    expect(board.tasks.find((t) => t.id === "b")!.blockedBy).toEqual(["a"])
    expect(board.tasks.find((t) => t.id === "c")!.blockedBy).toEqual(["b"])

    // Cycle detection
    expect(wouldCreateCycle(board, "a", "a")).toBe(true)
    expect(wouldCreateCycle(board, "a", "b")).toBe(true)
    expect(wouldCreateCycle(board, "a", "c")).toBe(true)
    expect(wouldCreateCycle(board, "c", "a")).toBe(false)

    // updateTask rejects cycle edge while accepting safe edges
    board = updateTask(board, "a", { blockedBy: ["c"] })
    expect(board.tasks.find((t) => t.id === "a")!.blockedBy).toBeUndefined()

    // Diamond DAG is allowed
    board = createTask(board, input({ id: "d", branch: "d", blockedBy: ["a"], now: 4 }))
    board = updateTask(board, "c", { blockedBy: ["b", "d"] })
    expect(board.tasks.find((t) => t.id === "c")!.blockedBy).toEqual(["b", "d"])

    // blockingTasks & dependentTasks
    const taskA = board.tasks.find((t) => t.id === "a")!
    const taskB = board.tasks.find((t) => t.id === "b")!
    expect(blockingTasks(board, taskB).map((t) => t.id)).toEqual(["a"])
    expect(dependentTasks(board, taskA).map((t) => t.id)).toEqual(["b", "d"])

    // Moving blocker to final stage ("done") unblocks B
    board = moveTask(board, "a", "done", 0)
    expect(blockingTasks(board, board.tasks.find((t) => t.id === "b")!)).toEqual([])

    // Archiving blocker also unblocks dependents
    board = moveTask(board, "a", "todo", 0)
    board = archiveTask(board, "a")
    expect(blockingTasks(board, board.tasks.find((t) => t.id === "b")!)).toEqual([])
    board = restoreTask(board, "a")

    // deleteTask removes deleted ID from all blockedBy arrays
    board = deleteTask(board, "a")
    expect(board.tasks.find((t) => t.id === "b")!.blockedBy).toBeUndefined()
    expect(board.tasks.find((t) => t.id === "d")!.blockedBy).toBeUndefined()

    // normalizeBoard breaks pre-existing cycles and strips invalid references
    const cyclic = normalizeBoard({
      ...defaultBoard(),
      tasks: [
        {
          id: "x",
          title: "X",
          projectID: PROJECT,
          projectRoot: ROOT,
          projectName: "repo",
          branch: "x",
          categoryID: "todo",
          position: 0,
          blockedBy: ["y", "x", "missing", "y"],
          createdAt: 1,
          updatedAt: 1,
          archived: false,
        },
        {
          id: "y",
          title: "Y",
          projectID: PROJECT,
          projectRoot: ROOT,
          projectName: "repo",
          branch: "y",
          categoryID: "todo",
          position: 1,
          blockedBy: ["x"],
          createdAt: 2,
          updatedAt: 2,
          archived: false,
        },
      ],
    })
    expect(cyclic.tasks.find((t) => t.id === "x")!.blockedBy).toEqual(["y"])
    expect(cyclic.tasks.find((t) => t.id === "y")!.blockedBy).toBeUndefined()
    expect(wouldCreateCycle(cyclic, "y", "x")).toBe(true)
  })
})

describe("promoteTodoToTask", () => {
  it("creates a card from a checklist item, inherits metadata/tags, removes it, and links it as a blocker", () => {
    let board = addTag(defaultBoard(), PROJECT, "Design")
    const tagID = tagsOf(board, PROJECT)[0]!.id
    board = createTask(
      board,
      input({
        id: "parent",
        categoryID: "in-progress",
        tagIDs: [tagID],
        now: 10,
        manualTodos: [
          { content: "Draft API", status: "pending", completed: false },
          { content: "Write tests", status: "pending", completed: false },
        ],
      }),
    )

    const result = promoteTodoToTask(board, "parent", 0, { newTaskID: "child" })
    expect(result).toBeDefined()
    const { board: next, task, linked } = result!
    expect(linked).toBe(true)
    expect(task).toMatchObject({
      id: "child",
      title: "Draft API",
      projectID: PROJECT,
      projectRoot: ROOT,
      projectName: "repo",
      categoryID: "todo",
      branch: "",
    })
    expect(task.tagIDs).toEqual([tagID])
    expect(task.blockedBy).toBeUndefined()

    const parent = next.tasks.find((item) => item.id === "parent")!
    expect(parent.manualTodos).toEqual([
      { content: "Write tests", status: "pending", completed: false },
    ])
    expect(parent.blockedBy).toEqual(["child"])
    expect(blockingTasks(next, parent).map((item) => item.id)).toEqual(["child"])
    expect(wouldCreateCycle(next, "parent", "child")).toBe(false)

    // The source board stays immutable.
    expect(board.tasks.find((item) => item.id === "parent")!.manualTodos).toHaveLength(2)
    expect(board.tasks.find((item) => item.id === "parent")!.blockedBy).toBeUndefined()
  })

  it("honors categoryID, skips linking when linkAsBlocker is false, and preserves existing blockers", () => {
    let board = boardWith([
      input({ id: "other", branch: "other", now: 1 }),
      input({
        id: "parent",
        branch: "parent",
        blockedBy: ["other"],
        now: 2,
        manualTodos: [{ content: "Only item", status: "pending", completed: false }],
      }),
    ])

    const custom = promoteTodoToTask(board, "parent", 0, {
      newTaskID: "child_done",
      categoryID: "done",
    })!
    expect(custom.task.categoryID).toBe("done")
    expect(custom.board.tasks.find((item) => item.id === "parent")!.blockedBy).toEqual(["other", "child_done"])
    // Promoting the only item clears the parent's checklist field.
    expect(custom.board.tasks.find((item) => item.id === "parent")!.manualTodos).toBeUndefined()

    board = updateTask(board, "parent", {
      manualTodos: [{ content: "Unlinked item", status: "pending", completed: false }],
    })
    const unlinked = promoteTodoToTask(board, "parent", 0, {
      newTaskID: "child_free",
      linkAsBlocker: false,
    })!
    expect(unlinked.linked).toBe(false)
    expect(unlinked.board.tasks.find((item) => item.id === "parent")!.blockedBy).toEqual(["other"])
    expect(unlinked.task.title).toBe("Unlinked item")

    const unknownCategory = promoteTodoToTask(board, "parent", 0, {
      newTaskID: "child_fallback",
      categoryID: "missing-column",
    })!
    expect(unknownCategory.task.categoryID).toBe("todo")
  })

  it("rejects missing parents, out-of-range items, blank content, archived parents, and colliding IDs", () => {
    const board = createTask(
      defaultBoard(),
      input({
        id: "parent",
        manualTodos: [{ content: "Existing task", status: "pending", completed: false }],
      }),
    )
    expect(promoteTodoToTask(board, "missing", 0)).toBeUndefined()
    expect(promoteTodoToTask(board, "parent", -1)).toBeUndefined()
    expect(promoteTodoToTask(board, "parent", 1)).toBeUndefined()
    expect(promoteTodoToTask(board, "parent", 0, { newTaskID: "parent" })).toBeUndefined()

    const blank = updateTask(board, "parent", {
      manualTodos: [{ content: "   ", status: "pending", completed: false }],
    })
    // Normalization drops blank items, so the task has no promotable checklist.
    expect(promoteTodoToTask(blank, "parent", 0)).toBeUndefined()

    const archived = archiveTask(board, "parent")
    expect(promoteTodoToTask(archived, "parent", 0)).toBeUndefined()
  })
})

describe("v1.4 task runs and board automations", () => {
  it("appends task runs, caps at MAX_TASK_RUNS (30), and sanitizes invalid runs in normalizeBoard", () => {
    let board = createTask(defaultBoard(), input({ id: "t_runs", now: 1 }))
    expect("runs" in board.tasks[0]!).toBe(false)

    for (let i = 1; i <= 35; i++) {
      board = appendTaskRun(
        board,
        "t_runs",
        {
          id: `run_${i}`,
          harness: "claude-code",
          model: "opus",
          startedAt: i * 1000,
          finishedAt: i * 1000 + 500,
          durationMs: 500,
          cost: i * 0.01,
          outcome: i % 2 === 0 ? "expired" : "idle",
        },
        i * 2000,
      )
    }

    const runs = board.tasks[0]!.runs!
    expect(MAX_TASK_RUNS).toBe(30)
    expect(runs).toHaveLength(30)
    expect(runs[0]!.id).toBe("run_6")
    expect(runs[29]!.id).toBe("run_35")
    expect(board.tasks[0]!.updatedAt).toBe(70_000)

    // Unknown task or invalid run leaves board unchanged
    expect(appendTaskRun(board, "missing", runs[0]!)).toBe(board)
    expect(
      appendTaskRun(board, "t_runs", { ...runs[0]!, outcome: "failed" as never }),
    ).toBe(board)

    // normalizeBoard strips invalid entries and enforces cap
    const raw = {
      ...board,
      tasks: [
        {
          ...board.tasks[0]!,
          runs: [
            { id: "", startedAt: 1, finishedAt: 2, durationMs: 1, cost: 0, outcome: "idle" },
            { id: "bad_cost", startedAt: 1, finishedAt: 2, durationMs: 1, cost: -1, outcome: "idle" },
            { id: "bad_out", startedAt: 1, finishedAt: 2, durationMs: 1, cost: 0, outcome: "crash" },
            ...Array.from({ length: 32 }, (_, idx) => ({
              id: `valid_${idx}`,
              harness: "  codex  ",
              model: "   ",
              startedAt: idx,
              finishedAt: idx + 10,
              durationMs: 10,
              cost: 0.1,
              outcome: "idle" as const,
            })),
          ] as never,
        },
      ],
    }
    const normalized = normalizeBoard(raw)
    expect(normalized.tasks[0]!.runs).toHaveLength(30)
    expect(normalized.tasks[0]!.runs![0]!.id).toBe("valid_2")
    expect(normalized.tasks[0]!.runs![0]!.harness).toBe("codex")
    expect("model" in normalized.tasks[0]!.runs![0]!).toBe(false)
  })

  it("adds, toggles, deletes, normalizes, and caps board automations at 50 rules", () => {
    let board = defaultBoard()
    expect("automations" in board).toBe(false)

    board = addAutomation(board, {
      id: "a1",
      enabled: true,
      trigger: "agent_idle_all_todos_done",
      fromCategoryID: "in-progress",
      toCategoryID: "done",
    })
    board = addAutomation(board, {
      id: "a2",
      enabled: false,
      trigger: "moved_to_category",
      fromCategoryID: "done",
      setApprovalStatus: "approved",
    })
    expect(board.automations).toHaveLength(2)

    // Invalid trigger and duplicate ID are ignored
    expect(
      addAutomation(board, { id: "a3", enabled: true, trigger: "invalid" as never }),
    ).toBe(board)
    expect(
      addAutomation(board, { id: "a1", enabled: true, trigger: "all_manual_todos_done" }),
    ).toBe(board)

    board = toggleAutomation(board, "a2", true)
    expect(board.automations![1]!.enabled).toBe(true)
    expect(toggleAutomation(board, "missing", false)).toBe(board)
    expect(toggleAutomation(board, "a2", true)).toBe(board)

    board = deleteAutomation(board, "a1")
    expect(board.automations?.map((r) => r.id)).toEqual(["a2"])
    board = deleteAutomation(board, "a2")
    expect("automations" in board).toBe(false)

    // Cap at 50 rules
    expect(MAX_BOARD_AUTOMATIONS).toBe(50)
    const many = Array.from({ length: 55 }, (_, i) => ({
      id: `r_${i}`,
      enabled: true,
      trigger: "all_manual_todos_done" as const,
      toCategoryID: "done",
    }))
    const capped = normalizeBoard({
      ...defaultBoard(),
      automations: [
        { id: "bad_trig", enabled: true, trigger: "nope" as never },
        ...many,
      ],
    })
    expect(capped.automations).toHaveLength(50)
    expect(capped.automations![0]!.id).toBe("r_0")
    expect(addAutomation(capped, { id: "r_overflow", enabled: true, trigger: "all_manual_todos_done" })).toBe(capped)
  })
})

describe("v1.5 task templates", () => {
  it("builds a template from a task and resets all manualTodos to pending", () => {
    let board = addTag(defaultBoard(), PROJECT, "Structural")
    const tagID = tagsOf(board, PROJECT)[0]!.id
    board = createTask(
      board,
      input({
        id: "t_tpl_src",
        title: "Foundation package",
        categoryID: "in-progress",
        tagIDs: [tagID],
        notes: "Include geotechnical report",
        revision: "R02",
        assignee: "Ana Silva",
        approvalStatus: "waiting_client",
        harness: "claude-code",
        model: "claude-opus-5-6",
        prompt: "Review column loads",
        manualTodos: [
          { content: "Check soil report", status: "completed", completed: true },
          { content: "Size footings", status: "in_progress", completed: false },
          { content: "  ", status: "pending", completed: false },
        ],
      }),
    )

    const draft = createTemplateFromTask(board.tasks[0]!, "  Structural Package  ")
    expect(draft).toEqual({
      name: "Structural Package",
      defaultCategoryID: "in-progress",
      tagIDs: [tagID],
      notes: "Include geotechnical report",
      revision: "R02",
      assignee: "Ana Silva",
      approvalStatus: "waiting_client",
      harness: "claude-code",
      model: "claude-opus-5-6",
      prompt: "Review column loads",
      manualTodos: [
        { content: "Check soil report", status: "pending", completed: false },
        { content: "Size footings", status: "pending", completed: false },
      ],
    })

    // Falls back to task title when name is omitted/blank
    const fallbackName = createTemplateFromTask(board.tasks[0]!, "   ")
    expect(fallbackName.name).toBe("Foundation package")
  })

  it("adds, deletes, normalizes, omits empty, and caps taskTemplates at MAX_TASK_TEMPLATES (50)", () => {
    let board = defaultBoard()
    expect("taskTemplates" in board).toBe(false)

    board = addTaskTemplate(board, {
      id: "tpl_1",
      name: "  Release Checklist  ",
      defaultCategoryID: "todo",
      tagIDs: ["tag_a", "tag_a", ""],
      notes: "  Verify gates  ",
      revision: " R00 ",
      assignee: "  Team A ",
      approvalStatus: "internal",
      harness: "  codex ",
      model: "  qwen-4 ",
      prompt: "  Run checks ",
      manualTodos: [{ content: "Run tests", status: "pending", completed: false }],
    })
    board = addTaskTemplate(board, {
      id: "tpl_2",
      name: "Permit Package",
    })
    expect(board.taskTemplates).toHaveLength(2)
    expect(board.taskTemplates![0]).toEqual({
      id: "tpl_1",
      name: "Release Checklist",
      defaultCategoryID: "todo",
      tagIDs: ["tag_a"],
      notes: "Verify gates",
      revision: "R00",
      assignee: "Team A",
      approvalStatus: "internal",
      harness: "codex",
      model: "qwen-4",
      prompt: "Run checks",
      manualTodos: [{ content: "Run tests", status: "pending", completed: false }],
    })

    // Duplicate ID and blank name ignored
    expect(addTaskTemplate(board, { id: "tpl_1", name: "Dup" })).toBe(board)
    expect(addTaskTemplate(board, { id: "tpl_3", name: "   " })).toBe(board)

    // Delete removes cleanly and omits taskTemplates key when empty
    board = deleteTaskTemplate(board, "missing")
    expect(board.taskTemplates).toHaveLength(2)
    board = deleteTaskTemplate(board, "tpl_1")
    expect(board.taskTemplates?.map((tpl) => tpl.id)).toEqual(["tpl_2"])
    board = deleteTaskTemplate(board, "tpl_2")
    expect("taskTemplates" in board).toBe(false)

    // normalizeBoard strips invalid entries, omits empty, and caps at 50
    expect(MAX_TASK_TEMPLATES).toBe(50)
    const emptyNorm = normalizeBoard({ ...defaultBoard(), taskTemplates: [] })
    expect("taskTemplates" in emptyNorm).toBe(false)

    const many = Array.from({ length: 55 }, (_, i) => ({
      id: `tpl_${i}`,
      name: `Template ${i}`,
    }))
    const capped = normalizeBoard({
      ...defaultBoard(),
      taskTemplates: [
        { id: "", name: "Bad ID" },
        { id: "bad_name", name: "  " },
        ...many,
      ],
    })
    expect(capped.taskTemplates).toHaveLength(50)
    expect(capped.taskTemplates![0]!.id).toBe("tpl_0")
    expect(capped.taskTemplates![49]!.id).toBe("tpl_49")
    expect(addTaskTemplate(capped, { id: "tpl_overflow", name: "Overflow" })).toBe(capped)
  })
})

describe("v1.9 multi-links per card", () => {
  it("normalizes, validates schemes, deduplicates, and caps links at 20", () => {
    expect(MAX_TASK_LINKS).toBe(20)
    expect(normalizeTaskLinks(undefined)).toBeUndefined()
    expect(normalizeTaskLinks([])).toBeUndefined()

    const links = normalizeTaskLinks([
      { label: "  PR  ", url: "https://github.com/org/repo/pull/42" },
      { label: "Duplicate PR", url: "https://github.com/org/repo/pull/42" },
      { label: "XSS", url: "javascript:alert(1)" },
      { label: "Data", url: "data:text/html,<h1>hi</h1>" },
      { label: "File", url: "file:///etc/passwd" },
      { label: "   ", url: "http://example.com/docs" },
    ])
    expect(links).toEqual([
      { label: "PR", url: "https://github.com/org/repo/pull/42" },
      { label: "example.com", url: "http://example.com/docs" },
    ])

    const tooMany = Array.from({ length: 25 }, (_, i) => ({
      label: `Link ${i}`,
      url: `https://example.com/${i}`,
    }))
    const capped = normalizeTaskLinks(tooMany)!
    expect(capped).toHaveLength(20)
    expect(capped[0]!.url).toBe("https://example.com/0")
    expect(capped[19]!.url).toBe("https://example.com/19")
  })

  it("persists links on createTask, updateTask, and normalizeBoard while keeping externalUrl compatible", () => {
    let board = createTask(
      defaultBoard(),
      input({
        id: "t_links",
        externalUrl: "https://github.com/org/repo/issues/1",
        links: [
          { label: "Design", url: "https://figma.com/file/abc" },
          { label: "Bad", url: "javascript:void(0)" },
        ],
      }),
    )
    const created = board.tasks[0]!
    expect(created.externalUrl).toBe("https://github.com/org/repo/issues/1")
    expect(created.links).toEqual([{ label: "Design", url: "https://figma.com/file/abc" }])
    expect(taskLinks(created)).toEqual([
      { label: "github.com", url: "https://github.com/org/repo/issues/1" },
      { label: "Design", url: "https://figma.com/file/abc" },
    ])

    // Deduplicates legacy externalUrl when also present in links
    board = updateTask(board, "t_links", {
      links: [
        { label: "Issue #1", url: "https://github.com/org/repo/issues/1" },
        { label: "Spec", url: "https://docs.example.com/spec" },
      ],
    })
    expect(taskLinks(board.tasks[0]!)).toEqual([
      { label: "github.com", url: "https://github.com/org/repo/issues/1" },
      { label: "Spec", url: "https://docs.example.com/spec" },
    ])

    // Clearing links omits the property from the task object (v1-clean)
    board = updateTask(board, "t_links", { links: [] })
    expect("links" in board.tasks[0]!).toBe(false)
    expect(taskLinks(board.tasks[0]!)).toEqual([
      { label: "github.com", url: "https://github.com/org/repo/issues/1" },
    ])

    // normalizeBoard strips invalid links and preserves valid ones
    const normalized = normalizeBoard({
      ...board,
      tasks: [
        {
          ...board.tasks[0]!,
          links: [
            { label: "Good", url: "https://example.org/a" },
            { label: "Evil", url: "javascript:alert(1)" },
          ],
        },
      ],
    })
    expect(normalized.tasks[0]!.links).toEqual([{ label: "Good", url: "https://example.org/a" }])
  })
})

describe("rejectTaskForFixes", () => {
  it("sets changes_requested, moves to the first column by default, appends notes/prompt blocks, adds pending todos, and records activity", () => {
    let board = addCategory(defaultBoard(), PROJECT, "QA")
    const qa = categories(board, PROJECT).find((category) => category.name === "QA")!
    board = createTask(
      board,
      input({
        id: "t_reject",
        title: "QA card",
        categoryID: qa.id,
        notes: "Existing notes",
        prompt: "Existing prompt",
        manualTodos: [{ content: "Keep me", status: "completed", completed: true }],
        approvalStatus: "approved",
      }),
    )
    const before = board
    const rejected = rejectTaskForFixes(
      board,
      "t_reject",
      {
        feedback: "  Fix the header layout  ",
        checklistItems: ["  Align title  ", "", "   ", "Add regression test"],
      },
      5000,
    )
    const task = rejected.tasks.find((item) => item.id === "t_reject")!
    expect(task.categoryID).toBe("todo")
    expect(task.approvalStatus).toBe("changes_requested")
    expect(task.updatedAt).toBe(5000)
    expect(task.stageEnteredAt).toBe(5000)

    expect(task.notes).toContain("Existing notes")
    expect(task.notes).toContain("[QA Changes Requested]")
    expect(task.notes).toContain("Fix the header layout")
    expect(task.notes).toContain("- [ ] Align title")
    expect(task.notes).toContain("- [ ] Add regression test")
    expect(task.prompt).toContain("Existing prompt")
    expect(task.prompt).toContain("[QA Changes Requested]")
    expect(task.prompt).toContain("- [ ] Add regression test")

    expect(task.manualTodos).toEqual([
      { content: "Keep me", status: "completed", completed: true },
      { content: "Align title", status: "pending", completed: false },
      { content: "Add regression test", status: "pending", completed: false },
    ])

    expect(task.activity?.map((event) => event.type)).toEqual(["created", "moved", "approval"])
    expect(task.activity?.at(-1)).toMatchObject({
      type: "approval",
      at: 5000,
      from: "approved",
      to: "changes_requested",
      detail: "Fix the header layout",
    })

    // Pure: the original board is untouched.
    expect(before.tasks.find((item) => item.id === "t_reject")!.categoryID).toBe(qa.id)
    expect(before.tasks.find((item) => item.id === "t_reject")!.approvalStatus).toBe("approved")
    expect(before.tasks.find((item) => item.id === "t_reject")!.notes).toBe("Existing notes")
  })

  it("moves to a valid target column and falls back to the first column for an unknown target", () => {
    const base = createTask(
      defaultBoard(),
      input({ id: "t_target", categoryID: "done", notes: "", prompt: undefined }),
    )
    const custom = rejectTaskForFixes(base, "t_target", {
      feedback: "Please revise",
      targetCategoryID: "in-progress",
    })
    expect(custom.tasks[0]!.categoryID).toBe("in-progress")

    const fallback = rejectTaskForFixes(base, "t_target", {
      feedback: "Please revise",
      targetCategoryID: "missing-column",
    })
    expect(fallback.tasks[0]!.categoryID).toBe("todo")
    expect(fallback.tasks[0]!.notes).toMatch(/^\[QA Changes Requested\]/)
    expect(fallback.tasks[0]!.prompt).toMatch(/^\[QA Changes Requested\]/)
    expect(fallback.tasks[0]!.manualTodos).toBeUndefined()
  })

  it("returns the same board for unknown tasks or blank feedback", () => {
    const board = createTask(defaultBoard(), input({ id: "t_blank" }))
    expect(rejectTaskForFixes(board, "missing", { feedback: "Fix" })).toBe(board)
    expect(rejectTaskForFixes(board, "t_blank", { feedback: "   " })).toBe(board)
  })
})

describe("v1.9 card activity timeline", () => {
  it("records created, moved, approval, archived, and restored events automatically", () => {
    let board = createTask(defaultBoard(), input({ id: "t_act", categoryID: "todo", now: 1000 }))
    expect(board.tasks[0]!.activity).toHaveLength(1)
    expect(board.tasks[0]!.activity![0]).toMatchObject({ type: "created", at: 1000, to: "todo" })

    // Reordering inside the same column does not emit a noisy moved event
    board = moveTask(board, "t_act", "todo", 0, 1100)
    expect(board.tasks[0]!.activity).toHaveLength(1)

    // Moving to a different column records moved
    board = moveTask(board, "t_act", "in-progress", 0, 2000)
    expect(board.tasks[0]!.activity).toHaveLength(2)
    expect(board.tasks[0]!.activity![1]).toMatchObject({
      type: "moved",
      at: 2000,
      from: "todo",
      to: "in-progress",
    })

    // Updating approvalStatus records approval change only when it actually changes
    board = updateTask(board, "t_act", { approvalStatus: "waiting_client" }, 3000)
    board = updateTask(board, "t_act", { approvalStatus: "waiting_client" }, 3100)
    board = updateTask(board, "t_act", { approvalStatus: "approved" }, 4000)
    expect(board.tasks[0]!.activity).toHaveLength(4)
    expect(board.tasks[0]!.activity![2]).toMatchObject({
      type: "approval",
      at: 3000,
      to: "waiting_client",
    })
    expect(board.tasks[0]!.activity![3]).toMatchObject({
      type: "approval",
      at: 4000,
      from: "waiting_client",
      to: "approved",
    })

    // Archiving twice records only one archived event; restoring twice records only one restored event
    board = archiveTask(board, "t_act", 5000)
    board = archiveTask(board, "t_act", 5100)
    board = restoreTask(board, "t_act", 6000)
    board = restoreTask(board, "t_act", 6100)
    expect(board.tasks[0]!.activity?.map((e) => e.type)).toEqual([
      "created",
      "moved",
      "approval",
      "approval",
      "archived",
      "restored",
    ])
  })

  it("normalizes activity events, drops invalid entries, and caps at newest 30", () => {
    expect(MAX_TASK_ACTIVITY).toBe(30)
    expect(normalizeTaskActivity(undefined)).toBeUndefined()
    expect(normalizeTaskActivity([])).toBeUndefined()

    let board = createTask(defaultBoard(), input({ id: "t_cap", now: 1 }))
    for (let i = 0; i < 35; i++) {
      board = appendTaskActivity(board, "t_cap", { type: "moved", from: `c${i}`, to: `c${i + 1}` }, 100 + i)
    }
    expect(board.tasks[0]!.activity).toHaveLength(30)
    expect(board.tasks[0]!.activity![0]!.at).toBe(105)
    expect(board.tasks[0]!.activity![29]!.at).toBe(134)

    const normalized = normalizeBoard({
      ...board,
      tasks: [
        {
          ...board.tasks[0]!,
          activity: [
            { id: "", type: "created", at: 1 },
            { id: "bad_type", type: "exploded", at: 2 },
            { id: "bad_at", type: "moved", at: -5 },
            ...Array.from({ length: 32 }, (_, i) => ({
              id: `ev_${i}`,
              type: "moved" as const,
              at: i,
              from: "todo",
              to: "done",
            })),
          ] as never,
        },
      ],
    })
    expect(normalized.tasks[0]!.activity).toHaveLength(30)
    expect(normalized.tasks[0]!.activity![0]!.id).toBe("ev_2")
    expect(normalized.tasks[0]!.activity![29]!.id).toBe("ev_31")
  })
})

describe("v1.7 swimlanes, savedFilters, and bulk helpers", () => {
  it("normalizes BoardGroupBy strictly", () => {
    expect(normalizeBoardGroupBy("none")).toBe("none")
    expect(normalizeBoardGroupBy("primaryTag")).toBe("primaryTag")
    expect(normalizeBoardGroupBy("assignee")).toBe("assignee")
    expect(normalizeBoardGroupBy("invalid")).toBeUndefined()
    expect(normalizeBoardGroupBy(null)).toBeUndefined()
    expect(normalizeBoardGroupBy(undefined)).toBeUndefined()
  })

  it("adds, normalizes, caps at 20, and deletes saved filter presets cleanly", () => {
    expect(MAX_SAVED_FILTERS).toBe(20)
    let board = defaultBoard()
    expect("savedFilters" in normalizeBoard(board)).toBe(false)

    board = addSavedFilter(board, {
      id: "flt_1",
      name: "  Overdue Blocked  ",
      query: "  api  ",
      tagIDs: ["t1", "t1", "  t2  ", ""],
      overdueOnly: true,
      blockedOnly: true,
      runningOnly: false,
      assignee: "  Ana  ",
    })
    expect(board.savedFilters).toEqual([
      {
        id: "flt_1",
        name: "Overdue Blocked",
        query: "api",
        tagIDs: ["t1", "t2"],
        overdueOnly: true,
        blockedOnly: true,
        assignee: "Ana",
      },
    ])
    expect(normalizeBoard(board).savedFilters).toEqual(board.savedFilters)

    // Duplicate ID ignored
    expect(addSavedFilter(board, { id: "flt_1", name: "Dup" })).toBe(board)

    // Cap at 20 presets
    for (let i = 2; i <= 25; i++) {
      board = addSavedFilter(board, { id: `flt_${i}`, name: `Preset ${i}`, runningOnly: true })
    }
    expect(board.savedFilters).toHaveLength(20)

    // Delete removes entry and omits field when empty
    let cleared = board
    for (const preset of [...(board.savedFilters ?? [])]) {
      cleared = deleteSavedFilter(cleared, preset.id)
    }
    expect("savedFilters" in cleared).toBe(false)
  })

  it("performs atomic bulk move, add/remove tag, and archive mutations", () => {
    let board = addTag(defaultBoard(), PROJECT, "Frontend", "#5b8def", "primary")
    board = addTag(board, PROJECT, "Urgent", "#d05c5c")
    const fe = tagsOf(board, PROJECT)[0]!
    const urgent = tagsOf(board, PROJECT)[1]!
    board = createTask(board, input({ id: "b1", branch: "feature/b1", categoryID: "todo", tagIDs: [fe.id], now: 1 }))
    board = createTask(board, input({ id: "b2", branch: "feature/b2", categoryID: "todo", now: 2 }))
    board = createTask(board, input({ id: "b3", branch: "feature/b3", categoryID: "in-progress", now: 3 }))

    // bulkMoveTasks skips cards already in target category
    const moved = bulkMoveTasks(board, ["b1", "b2", "b3"], "in-progress", 10)
    expect(moved.movedTaskIDs).toEqual(["b1", "b2"])
    expect(tasksFor(moved.board, PROJECT, "in-progress").map((t) => t.id)).toEqual(["b3", "b1", "b2"])

    // bulkAddTag avoids duplicate tag IDs and rejects foreign tags
    expect(bulkAddTag(moved.board, PROJECT, ["b1", "b2"], "missing")).toBe(moved.board)
    const tagged = bulkAddTag(moved.board, PROJECT, ["b1", "b2"], fe.id, 11)
    expect(tagged.tasks.find((t) => t.id === "b1")!.tagIDs).toEqual([fe.id])
    expect(tagged.tasks.find((t) => t.id === "b2")!.tagIDs).toEqual([fe.id])
    const taggedUrgent = bulkAddTag(tagged, PROJECT, ["b1", "b2"], urgent.id, 12)
    expect(taggedUrgent.tasks.find((t) => t.id === "b1")!.tagIDs).toEqual([fe.id, urgent.id])

    // bulkRemoveTag clears empty tagIDs arrays
    const untagged = bulkRemoveTag(taggedUrgent, PROJECT, ["b1", "b2"], fe.id, 13)
    expect(untagged.tasks.find((t) => t.id === "b1")!.tagIDs).toEqual([urgent.id])
    const cleared = bulkRemoveTag(untagged, PROJECT, ["b2"], urgent.id, 14)
    expect(cleared.tasks.find((t) => t.id === "b2")!.tagIDs).toBeUndefined()

    // bulkArchiveTasks archives only non-archived cards and logs activity
    const archived = bulkArchiveTasks(cleared, ["b1", "b2"], 15)
    expect(archived.archivedCount).toBe(2)
    expect(archived.board.tasks.find((t) => t.id === "b1")!.archived).toBe(true)
    expect(archived.board.tasks.find((t) => t.id === "b2")!.archived).toBe(true)
    expect(archived.board.tasks.find((t) => t.id === "b3")!.archived).toBe(false)
    expect(archived.board.tasks.find((t) => t.id === "b1")!.activity?.at(-1)?.type).toBe("archived")
    expect(bulkArchiveTasks(archived.board, ["b1", "b2"], 16).archivedCount).toBe(0)
  })
})
