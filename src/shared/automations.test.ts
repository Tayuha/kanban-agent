import { describe, expect, it } from "vitest"
import { applyAutomations } from "./automations.ts"
import {
  addAutomation,
  addCategory,
  addTag,
  archiveTask,
  categories,
  createTask,
  defaultBoard,
  tagsOf,
} from "./board.ts"
import type { Board } from "./types.ts"

const PROJECT = "proj_auto"

function baseBoard(): Board {
  let board = addCategory(defaultBoard(), PROJECT, "Review")
  board = addTag(board, PROJECT, "Ready QA")
  board = createTask(board, {
    id: "t1",
    title: "Automated card",
    branch: "feature/auto",
    projectID: PROJECT,
    projectRoot: "/repo",
    projectName: "repo",
    categoryID: "in-progress",
    now: 100,
  })
  return board
}

describe("applyAutomations", () => {
  it("returns unchanged board when no automations exist or task is missing/archived", () => {
    const board = baseBoard()
    expect(applyAutomations(board, { kind: "agent_idle_all_todos_done", taskID: "t1", allTodosDone: true })).toEqual({
      board,
      appliedRuleIDs: [],
    })

    let withRule = addAutomation(board, {
      id: "r1",
      enabled: true,
      trigger: "agent_idle_all_todos_done",
      toCategoryID: "done",
    })
    expect(applyAutomations(withRule, { kind: "agent_idle_all_todos_done", taskID: "missing", allTodosDone: true })).toEqual({
      board: withRule,
      appliedRuleIDs: [],
    })

    withRule = archiveTask(withRule, "t1")
    expect(applyAutomations(withRule, { kind: "agent_idle_all_todos_done", taskID: "t1", allTodosDone: true })).toEqual({
      board: withRule,
      appliedRuleIDs: [],
    })
  })

  it("handles agent_idle_all_todos_done with fromCategoryID, disabled rules, and allTodosDone guard", () => {
    let board = baseBoard()
    const reviewID = categories(board, PROJECT).find((c) => c.name === "Review")!.id
    board = addAutomation(board, {
      id: "r_disabled",
      enabled: false,
      trigger: "agent_idle_all_todos_done",
      toCategoryID: "done",
    })
    board = addAutomation(board, {
      id: "r_wrong_from",
      enabled: true,
      trigger: "agent_idle_all_todos_done",
      fromCategoryID: "todo",
      toCategoryID: "done",
    })
    board = addAutomation(board, {
      id: "r_invalid_to",
      enabled: true,
      trigger: "agent_idle_all_todos_done",
      fromCategoryID: "in-progress",
      toCategoryID: "does-not-exist",
    })
    board = addAutomation(board, {
      id: "r_match",
      enabled: true,
      trigger: "agent_idle_all_todos_done",
      fromCategoryID: "in-progress",
      toCategoryID: reviewID,
    })

    // allTodosDone = false does not fire
    expect(applyAutomations(board, { kind: "agent_idle_all_todos_done", taskID: "t1", allTodosDone: false }, 200)).toEqual({
      board,
      appliedRuleIDs: [],
    })

    // allTodosDone = true moves card to Review
    const result = applyAutomations(board, { kind: "agent_idle_all_todos_done", taskID: "t1", allTodosDone: true }, 200)
    expect(result.appliedRuleIDs).toEqual(["r_match"])
    expect(result.board.tasks[0]!.categoryID).toBe(reviewID)
    expect(result.board.tasks[0]!.stageEnteredAt).toBe(200)

    // Re-running on already moved card is a no-op
    expect(applyAutomations(result.board, { kind: "agent_idle_all_todos_done", taskID: "t1", allTodosDone: true }, 300)).toEqual({
      board: result.board,
      appliedRuleIDs: [],
    })
  })

  it("handles all_manual_todos_done only when checklist is non-empty and 100% completed", () => {
    let board = baseBoard()
    board = addAutomation(board, {
      id: "r_check",
      enabled: true,
      trigger: "all_manual_todos_done",
      toCategoryID: "done",
    })

    // No manualTodos -> no-op
    expect(applyAutomations(board, { kind: "all_manual_todos_done", taskID: "t1" }, 200)).toEqual({
      board,
      appliedRuleIDs: [],
    })

    // Partial manualTodos -> no-op
    const partial: Board = {
      ...board,
      tasks: [
        {
          ...board.tasks[0]!,
          manualTodos: [
            { content: "A", status: "completed", completed: true },
            { content: "B", status: "pending", completed: false },
          ],
        },
      ],
    }
    expect(applyAutomations(partial, { kind: "all_manual_todos_done", taskID: "t1" }, 200)).toEqual({
      board: partial,
      appliedRuleIDs: [],
    })

    // All completed -> moves to done
    const allDone: Board = {
      ...board,
      tasks: [
        {
          ...board.tasks[0]!,
          manualTodos: [
            { content: "A", status: "completed", completed: true },
            { content: "B", status: "completed", completed: true },
          ],
        },
      ],
    }
    const result = applyAutomations(allDone, { kind: "all_manual_todos_done", taskID: "t1" }, 300)
    expect(result.appliedRuleIDs).toEqual(["r_check"])
    expect(result.board.tasks[0]!.categoryID).toBe("done")
  })

  it("handles moved_to_category by adding valid tags and setting approvalStatus idempotently", () => {
    let board = baseBoard()
    const reviewID = categories(board, PROJECT).find((c) => c.name === "Review")!.id
    const tagID = tagsOf(board, PROJECT)[0]!.id

    board = addAutomation(board, {
      id: "r_from_col",
      enabled: true,
      trigger: "moved_to_category",
      fromCategoryID: reviewID,
      addTagID: tagID,
      setApprovalStatus: "waiting_client",
    })
    board = addAutomation(board, {
      id: "r_bad_tag",
      enabled: true,
      trigger: "moved_to_category",
      fromCategoryID: reviewID,
      addTagID: "missing_tag",
    })
    board = addAutomation(board, {
      id: "r_to_col_compat",
      enabled: true,
      trigger: "moved_to_category",
      toCategoryID: "done",
      setApprovalStatus: "approved",
    })

    // Different column -> no-op
    expect(applyAutomations(board, { kind: "moved_to_category", taskID: "t1", toCategoryID: "todo" }, 200)).toEqual({
      board,
      appliedRuleIDs: [],
    })

    // Match canonical fromCategoryID
    const first = applyAutomations(board, { kind: "moved_to_category", taskID: "t1", toCategoryID: reviewID }, 200)
    expect(first.appliedRuleIDs).toEqual(["r_from_col"])
    expect(first.board.tasks[0]!.tagIDs).toEqual([tagID])
    expect(first.board.tasks[0]!.approvalStatus).toBe("waiting_client")

    // Re-running is idempotent
    expect(applyAutomations(first.board, { kind: "moved_to_category", taskID: "t1", toCategoryID: reviewID }, 250)).toEqual({
      board: first.board,
      appliedRuleIDs: [],
    })

    // Match compatibility toCategoryID
    const second = applyAutomations(first.board, { kind: "moved_to_category", taskID: "t1", toCategoryID: "done" }, 300)
    expect(second.appliedRuleIDs).toEqual(["r_to_col_compat"])
    expect(second.board.tasks[0]!.approvalStatus).toBe("approved")
  })

  it("is single-pass and loop-safe (cannot ping-pong or cascade into other trigger kinds)", () => {
    let board = baseBoard()
    const tagID = tagsOf(board, PROJECT)[0]!.id
    board = addAutomation(board, {
      id: "r_move_1",
      enabled: true,
      trigger: "agent_idle_all_todos_done",
      fromCategoryID: "in-progress",
      toCategoryID: "done",
    })
    board = addAutomation(board, {
      id: "r_move_pingpong",
      enabled: true,
      trigger: "agent_idle_all_todos_done",
      fromCategoryID: "done",
      toCategoryID: "in-progress",
    })
    board = addAutomation(board, {
      id: "r_move_second",
      enabled: true,
      trigger: "agent_idle_all_todos_done",
      toCategoryID: "todo",
    })
    board = addAutomation(board, {
      id: "r_cascade_tag",
      enabled: true,
      trigger: "moved_to_category",
      fromCategoryID: "done",
      addTagID: tagID,
    })

    const result = applyAutomations(
      board,
      { kind: "agent_idle_all_todos_done", taskID: "t1", allTodosDone: true },
      500,
    )
    expect(result.appliedRuleIDs).toEqual(["r_move_1"])
    expect(result.board.tasks[0]!.categoryID).toBe("done")
    expect(result.board.tasks[0]!.tagIDs).toBeUndefined()
  })
})
