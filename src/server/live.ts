import { newID } from "../shared/board.ts"
import { normalizePath } from "../shared/status.ts"
import { normalizeTodos } from "../shared/todo.ts"
import type {
  AgentEventInput,
  Board,
  LiveSnapshot,
  LiveTask,
  RegisteredProject,
  SubagentLive,
  Task,
  TaskRunRecord,
  TaskStatus,
  TodoSummary,
} from "../shared/types.ts"

export const DEFAULT_RUNNING_TTL_MS = 10 * 60 * 1000
const MAX_DEDUPE_KEYS = 200

export type TaskCompletedEvent = {
  projectID: string
  projectName: string
  taskID: string
  taskTitle: string
  sessionID?: string
  harness?: string
  model?: string
  updatedAt: number
  run: TaskRunRecord
  allTodosDone: boolean
}

type StoredLiveRecord = {
  taskID: string
  projectID?: string
  status: TaskStatus
  harness?: string
  model?: string
  sessionID?: string
  sessionTitle?: string
  cost: number
  subagents: SubagentLive[]
  todos?: TodoSummary
  startedAt?: number
  updatedAt: number
  expiresAt?: number
}

export type LiveAggregatorOptions = {
  defaultTtlMs?: number
  sweepIntervalMs?: number
  onUpdate?: (projectID: string | undefined, taskID: string) => void
  onCompleted?: (event: TaskCompletedEvent) => void
}

function normalizeStatus(value: unknown): TaskStatus {
  if (value === "running" || value === "idle" || value === "none") return value
  return "idle"
}

function normalizeSubagents(raw: AgentEventInput["subagents"], fallbackUpdated: number): SubagentLive[] {
  if (!Array.isArray(raw)) return []
  const result: SubagentLive[] = []
  for (const item of raw) {
    if (!item || typeof item.id !== "string" || !item.id.trim()) continue
    const todos = item.todos ? normalizeTodos(item.todos) : undefined
    result.push({
      id: item.id.trim(),
      title: typeof item.title === "string" && item.title.trim() ? item.title.trim() : item.id.trim(),
      status: normalizeStatus(item.status),
      cost: typeof item.cost === "number" && Number.isFinite(item.cost) && item.cost >= 0 ? item.cost : 0,
      updated: typeof item.updated === "number" && Number.isFinite(item.updated) ? item.updated : fallbackUpdated,
      todos,
    })
  }
  return result
}

function matchTaskByCwd(
  cwd: string,
  projects: readonly RegisteredProject[],
  boards: ReadonlyMap<string, Board>,
  projectIdFilter?: string,
): { project: RegisteredProject; task: Task } | undefined {
  const target = normalizePath(cwd)
  const scopedProjects = projectIdFilter
    ? projects.filter((project) => project.id === projectIdFilter)
    : projects

  // Pass 1: exact match against a task's managed worktree or explicit folder.
  for (const project of scopedProjects) {
    const board = boards.get(project.id)
    if (!board) continue
    const candidates = board.tasks
      .filter((task) => !task.archived && (task.worktreePath || task.directory))
      .filter((task) => normalizePath(task.directory ?? task.worktreePath!) === target)
      .sort((a, b) => b.updatedAt - a.updatedAt)
    if (candidates[0]) return { project, task: candidates[0] }
  }

  // Pass 2: fallback match against projectRoot when only one active non-worktree task exists there.
  for (const project of scopedProjects) {
    if (normalizePath(project.root) !== target) continue
    const board = boards.get(project.id)
    if (!board) continue
    const candidates = board.tasks
      .filter((task) => !task.archived && !task.worktreePath && !task.directory)
      .sort((a, b) => b.updatedAt - a.updatedAt)
    if (candidates[0]) return { project, task: candidates[0] }
  }

  return undefined
}

/**
 * Aggregates agent-agnostic live status events (from MCP, HTTP hooks, or CLI)
 * with heartbeat TTL expiration and deduplicated running -> idle completion events.
 */
export class LiveAggregator {
  private readonly records = new Map<string, StoredLiveRecord>()
  private readonly notified = new Set<string>()
  private readonly defaultTtlMs: number
  private readonly onUpdate?: (projectID: string | undefined, taskID: string) => void
  private readonly onCompleted?: (event: TaskCompletedEvent) => void
  private sweepTimer?: ReturnType<typeof setInterval>

  constructor(options: LiveAggregatorOptions = {}) {
    this.defaultTtlMs = options.defaultTtlMs ?? DEFAULT_RUNNING_TTL_MS
    this.onUpdate = options.onUpdate
    this.onCompleted = options.onCompleted
    const sweepMs = options.sweepIntervalMs ?? 30_000
    if (sweepMs > 0) {
      this.sweepTimer = setInterval(() => this.sweepExpired(), sweepMs)
      this.sweepTimer.unref?.()
    }
  }

  private emitCompleted(
    task: Task | undefined,
    project: RegisteredProject | undefined,
    record: StoredLiveRecord,
    startedAt: number,
    outcome: "idle" | "expired",
  ): void {
    const key = `${record.taskID}:${record.sessionID ?? ""}:${record.updatedAt}`
    if (this.notified.has(key)) return
    this.notified.add(key)
    if (this.notified.size > MAX_DEDUPE_KEYS) this.notified.clear()
    const harness = record.harness ?? task?.harness
    const model = record.model ?? task?.model
    const finishedAt = record.updatedAt
    const durationMs = Math.max(0, finishedAt - startedAt)
    const run: TaskRunRecord = {
      id: newID("run"),
      ...(harness ? { harness } : {}),
      ...(model ? { model } : {}),
      startedAt,
      finishedAt,
      durationMs,
      cost: record.cost,
      outcome,
    }
    const allTodosDone = Boolean(
      record.todos && record.todos.total > 0 && record.todos.done === record.todos.total,
    )
    this.onCompleted?.({
      projectID: record.projectID ?? project?.id ?? task?.projectID ?? "",
      projectName: project?.name ?? task?.projectName ?? "",
      taskID: record.taskID,
      taskTitle: task?.title ?? record.taskID,
      sessionID: record.sessionID,
      harness,
      model,
      updatedAt: record.updatedAt,
      run,
      allTodosDone,
    })
  }

  ingest(
    input: AgentEventInput,
    projects: readonly RegisteredProject[],
    boards: ReadonlyMap<string, Board>,
    now = Date.now(),
  ): { matched: boolean; taskID?: string; projectID?: string; record?: LiveTask } {
    let project: RegisteredProject | undefined
    let task: Task | undefined

    if (input.taskId?.trim()) {
      const id = input.taskId.trim()
      for (const candidateProject of projects) {
        if (input.projectId && candidateProject.id !== input.projectId) continue
        const found = boards.get(candidateProject.id)?.tasks.find((item) => item.id === id)
        if (found) {
          project = candidateProject
          task = found
          break
        }
      }
      if (!task && !input.projectId) {
        return { matched: false }
      }
      if (!task && input.projectId) {
        project = projects.find((item) => item.id === input.projectId)
      }
    } else if (input.cwd?.trim()) {
      const matched = matchTaskByCwd(input.cwd.trim(), projects, boards, input.projectId)
      if (!matched) return { matched: false }
      project = matched.project
      task = matched.task
    } else {
      return { matched: false }
    }

    const taskID = task?.id ?? input.taskId!.trim()
    const projectID = project?.id ?? task?.projectID ?? input.projectId
    const previous = this.records.get(taskID)
    const status = normalizeStatus(input.status)
    const ttlMs =
      typeof input.ttlMs === "number" && Number.isFinite(input.ttlMs) && input.ttlMs > 0
        ? input.ttlMs
        : this.defaultTtlMs
    const parsedTodos = input.todos !== undefined ? normalizeTodos(input.todos) : previous?.todos
    const subagents =
      input.subagents !== undefined
        ? normalizeSubagents(input.subagents, now)
        : (previous?.subagents ?? [])
    const cost =
      typeof input.cost === "number" && Number.isFinite(input.cost) && input.cost >= 0
        ? input.cost
        : (previous?.cost ?? 0)

    const wasRunning = previous?.status === "running"
    const runStartedAt =
      status === "running"
        ? wasRunning
          ? (previous?.startedAt ?? previous?.updatedAt ?? now)
          : now
        : undefined
    const completedStart = wasRunning ? (previous?.startedAt ?? previous?.updatedAt ?? now) : undefined

    const next: StoredLiveRecord = {
      taskID,
      projectID,
      status,
      harness: input.harness?.trim() || previous?.harness || task?.harness,
      model: input.model?.trim() || previous?.model || task?.model,
      sessionID: input.sessionId?.trim() || previous?.sessionID,
      sessionTitle: input.sessionTitle?.trim() || previous?.sessionTitle,
      cost,
      subagents,
      todos: parsedTodos,
      startedAt: runStartedAt,
      updatedAt: now,
      expiresAt: status === "running" ? now + ttlMs : undefined,
    }
    this.records.set(taskID, next)

    if (wasRunning && (status === "idle" || status === "none")) {
      this.emitCompleted(task, project, next, completedStart ?? now, "idle")
    }
    this.onUpdate?.(projectID, taskID)

    const fallbackTodos =
      next.todos ?? (task?.manualTodos ? normalizeTodos(task.manualTodos) : undefined)
    const liveTask: LiveTask = {
      taskID: next.taskID,
      status: next.status,
      harness: next.harness,
      model: next.model,
      sessionID: next.sessionID,
      sessionTitle: next.sessionTitle,
      sessionUpdated: next.updatedAt,
      cost: next.cost,
      subagents: next.subagents,
      runningSubagents: next.subagents.filter((s) => s.status === "running").length,
      todos: fallbackTodos,
      updatedAt: next.updatedAt,
    }
    return { matched: true, taskID, projectID, record: liveTask }
  }

  sweepExpired(now = Date.now()): string[] {
    const expiredIDs: string[] = []
    for (const [taskID, record] of this.records) {
      if (record.status !== "running" || !record.expiresAt || record.expiresAt > now) continue
      const startedAt = record.startedAt ?? record.updatedAt
      const updated: StoredLiveRecord = {
        ...record,
        status: "idle",
        startedAt: undefined,
        updatedAt: now,
        expiresAt: undefined,
      }
      this.records.set(taskID, updated)
      expiredIDs.push(taskID)
      this.emitCompleted(undefined, undefined, updated, startedAt, "expired")
      this.onUpdate?.(updated.projectID, taskID)
    }
    return expiredIDs
  }

  snapshot(board: Board, now = Date.now()): LiveSnapshot {
    const tasks: Record<string, LiveTask> = {}
    for (const task of board.tasks) {
      const record = this.records.get(task.id)
      const manualTodos = task.manualTodos ? normalizeTodos(task.manualTodos) : undefined
      if (!record) {
        tasks[task.id] = {
          taskID: task.id,
          status: "none",
          harness: task.harness,
          model: task.model,
          sessionID: task.sessionID,
          cost: 0,
          subagents: [],
          runningSubagents: 0,
          todos: manualTodos,
          updatedAt: now,
        }
        continue
      }
      tasks[task.id] = {
        taskID: task.id,
        status: record.status,
        harness: record.harness ?? task.harness,
        model: record.model ?? task.model,
        sessionID: record.sessionID ?? task.sessionID,
        sessionTitle: record.sessionTitle,
        sessionUpdated: record.updatedAt,
        cost: record.cost,
        subagents: record.subagents,
        runningSubagents: record.subagents.filter((s) => s.status === "running").length,
        todos: record.todos ?? manualTodos,
        updatedAt: record.updatedAt,
      }
    }
    return { tasks, updatedAt: now }
  }

  dispose(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = undefined
    }
  }
}
