/** Pure single-pass declarative board automation engine (zero runtime deps). */

import { categories, moveTask, tagsOf, updateTask } from "./board.ts"
import type { Board } from "./types.ts"

export type AutomationEvent =
  | { kind: "agent_idle_all_todos_done"; taskID: string; allTodosDone: boolean }
  | { kind: "all_manual_todos_done"; taskID: string }
  | { kind: "moved_to_category"; taskID: string; toCategoryID: string }

/**
 * Evaluates enabled `board.automations` matching `event.kind` in a single,
 * loop-safe pass (rules never re-trigger other rules or ping-pong a card):
 *
 * - `agent_idle_all_todos_done`: requires `event.allTodosDone === true`, optional
 *   `fromCategoryID` match (against the task's initial column), and a valid
 *   `toCategoryID` different from the current column -> moves via `moveTask`.
 * - `all_manual_todos_done`: requires `task.manualTodos` to have > 0 items all with
 *   `completed === true`, optional `fromCategoryID` match (against the task's
 *   initial column), and a valid `toCategoryID` different from the current column
 *   -> moves via `moveTask`.
 * - `moved_to_category`: uses `fromCategoryID` as the canonical matched target
 *   column (also matching `toCategoryID` for compatibility) -> adds `addTagID`
 *   (if valid tag and not already on the task) and/or sets `setApprovalStatus`
 *   via `updateTask`.
 */
export function applyAutomations(
  board: Board,
  event: AutomationEvent,
  now = Date.now(),
): { board: Board; appliedRuleIDs: string[] } {
  const rules = board.automations
  if (!rules || rules.length === 0) {
    return { board, appliedRuleIDs: [] }
  }

  const initialTask = board.tasks.find((item) => item.id === event.taskID)
  if (!initialTask || initialTask.archived) {
    return { board, appliedRuleIDs: [] }
  }

  const validCategoryIDs = new Set(categories(board, initialTask.projectID).map((cat) => cat.id))
  const validTagIDs = new Set(tagsOf(board, initialTask.projectID).map((tag) => tag.id))
  const initialCategoryID = initialTask.categoryID

  let current = board
  const appliedRuleIDs: string[] = []
  let movedInPass = false

  for (const rule of rules) {
    if (!rule.enabled || rule.trigger !== event.kind) continue

    const task = current.tasks.find((item) => item.id === event.taskID)
    if (!task || task.archived) break

    if (event.kind === "agent_idle_all_todos_done") {
      if (movedInPass) continue
      if (event.allTodosDone !== true) continue
      if (rule.fromCategoryID && rule.fromCategoryID !== initialCategoryID) continue
      if (!rule.toCategoryID || rule.toCategoryID === task.categoryID) continue
      if (!validCategoryIDs.has(rule.toCategoryID)) continue

      const next = moveTask(current, task.id, rule.toCategoryID, Number.MAX_SAFE_INTEGER, now)
      if (next !== current) {
        current = next
        movedInPass = true
        appliedRuleIDs.push(rule.id)
      }
      continue
    }

    if (event.kind === "all_manual_todos_done") {
      if (movedInPass) continue
      const todos = task.manualTodos
      if (!todos || todos.length === 0 || !todos.every((item) => item.completed === true)) continue
      if (rule.fromCategoryID && rule.fromCategoryID !== initialCategoryID) continue
      if (!rule.toCategoryID || rule.toCategoryID === task.categoryID) continue
      if (!validCategoryIDs.has(rule.toCategoryID)) continue

      const next = moveTask(current, task.id, rule.toCategoryID, Number.MAX_SAFE_INTEGER, now)
      if (next !== current) {
        current = next
        movedInPass = true
        appliedRuleIDs.push(rule.id)
      }
      continue
    }

    if (event.kind === "moved_to_category") {
      // `fromCategoryID` is the canonical matched target column; `toCategoryID` is also accepted.
      const matchesTarget =
        rule.fromCategoryID === event.toCategoryID || rule.toCategoryID === event.toCategoryID
      if (!matchesTarget) continue

      const patch: { tagIDs?: string[]; approvalStatus?: typeof rule.setApprovalStatus } = {}
      let hasChange = false

      if (rule.addTagID && validTagIDs.has(rule.addTagID) && !task.tagIDs?.includes(rule.addTagID)) {
        patch.tagIDs = [...(task.tagIDs ?? []), rule.addTagID]
        hasChange = true
      }

      if (rule.setApprovalStatus && task.approvalStatus !== rule.setApprovalStatus) {
        patch.approvalStatus = rule.setApprovalStatus
        hasChange = true
      }

      if (hasChange) {
        current = updateTask(current, task.id, patch, now)
        appliedRuleIDs.push(rule.id)
      }
    }
  }

  return { board: current, appliedRuleIDs }
}
