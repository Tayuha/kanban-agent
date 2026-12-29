import type { Board, LiveSnapshot, Task } from "./types.ts"
import { archivedTasks, blockingTasks, categories, dueDateState, tasksFor } from "./board.ts"

export const UNASSIGNED_FILTER = "__unassigned__"

export type TaskFilterOptions = {
  runningOnly?: boolean
  overdueOnly?: boolean
  blockedOnly?: boolean
  assignee?: string
  live?: LiveSnapshot
  now?: Date
}

export function hasQuickFilters(filters?: TaskFilterOptions): boolean {
  if (!filters) return false
  return Boolean(
    filters.runningOnly ||
      filters.overdueOnly ||
      filters.blockedOnly ||
      (filters.assignee && filters.assignee.trim().length > 0),
  )
}

export function matchesFilters(task: Task, board: Board, filters?: TaskFilterOptions): boolean {
  if (!filters) return true
  if (filters.runningOnly && filters.live?.tasks[task.id]?.status !== "running") return false
  if (filters.overdueOnly && dueDateState(task.dueDate, filters.now) !== "overdue") return false
  if (filters.blockedOnly && blockingTasks(board, task).length === 0) return false
  const assignee = filters.assignee?.trim()
  if (assignee) {
    if (assignee === UNASSIGNED_FILTER) {
      if (task.assignee?.trim()) return false
    } else if ((task.assignee?.trim() ?? "").toLowerCase() !== assignee.toLowerCase()) {
      return false
    }
  }
  return true
}

/** Sorted distinct non-empty assignees across non-archived tasks in a project. */
export function boardAssignees(board: Board, projectID: string): string[] {
  const seen = new Map<string, string>()
  for (const task of board.tasks) {
    if (task.projectID !== projectID || task.archived) continue
    const value = task.assignee?.trim()
    if (!value) continue
    const key = value.toLowerCase()
    if (!seen.has(key)) seen.set(key, value)
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b))
}

export function matchesQuery(task: Task, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  return [
    task.title,
    task.branch,
    task.projectName,
    task.revision ?? "",
    task.assignee ?? "",
    task.harness ?? "",
    task.model ?? "",
    task.notes ?? "",
  ].some((value) => value.toLowerCase().includes(needle))
}

/** Tags use AND semantics: a task must carry every selected tag. */
export function matchesTags(task: Task, tagIDs: readonly string[]): boolean {
  if (tagIDs.length === 0) return true
  const assigned = new Set(task.tagIDs ?? [])
  return tagIDs.every((id) => assigned.has(id))
}

export function visibleTasks(
  board: Board,
  projectID: string,
  categoryID: string,
  query: string,
  tagIDs: readonly string[] = [],
  serverID?: string,
  filters?: TaskFilterOptions,
): Task[] {
  return tasksFor(board, projectID, categoryID, false, serverID).filter(
    (task) => matchesQuery(task, query) && matchesTags(task, tagIDs) && matchesFilters(task, board, filters),
  )
}

export function visibleArchive(
  board: Board,
  projectID: string,
  query: string,
  tagIDs: readonly string[] = [],
  serverID?: string,
  filters?: TaskFilterOptions,
): Task[] {
  return archivedTasks(board, projectID, serverID).filter(
    (task) => matchesQuery(task, query) && matchesTags(task, tagIDs) && matchesFilters(task, board, filters),
  )
}

export function visibleBoard(
  board: Board,
  projectID: string,
  query: string,
  tagIDs: readonly string[] = [],
  serverID?: string,
  filters?: TaskFilterOptions,
): { categoryID: string; tasks: Task[] }[] {
  return categories(board, projectID).map((category) => ({
    categoryID: category.id,
    tasks: visibleTasks(board, projectID, category.id, query, tagIDs, serverID, filters),
  }))
}

export function firstVisibleTask(
  board: Board,
  projectID: string,
  categoryID: string | undefined,
  query: string,
  tagIDs: readonly string[] = [],
  serverID?: string,
  filters?: TaskFilterOptions,
): Task | undefined {
  const ordered = categoryID
    ? visibleTasks(board, projectID, categoryID, query, tagIDs, serverID, filters)
    : visibleBoard(board, projectID, query, tagIDs, serverID, filters).flatMap((column) => column.tasks)
  return ordered[0]
}

export function neighbours(
  board: Board,
  task: Task,
  query: string,
  tagIDs: readonly string[] = [],
  filters?: TaskFilterOptions,
): { previous?: Task; next?: Task } {
  const list = visibleTasks(board, task.projectID, task.categoryID, query, tagIDs, task.serverID, filters)
  const index = list.findIndex((item) => item.id === task.id)
  if (index < 0) return {}
  return { previous: list[index - 1], next: list[index + 1] }
}

export function statusLabelKey(status: string): string {
  switch (status) {
    case "running":
      return "status.running"
    case "idle":
      return "status.idle"
    default:
      return "status.noSession"
  }
}
