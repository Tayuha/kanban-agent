import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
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
export const DEFAULT_PID_POLL_INTERVAL_MS = 5_000
export const LIVE_STATE_FILE = "live-state.json"
const MAX_DEDUPE_KEYS = 200
const MAX_LIVE_STATE_BYTES = 1024 * 1024
const MAX_LIVE_STATE_ENTRIES = 200

export function liveStatePath(dataDir: string): string {
  return join(dataDir, LIVE_STATE_FILE)
}

/** Native PID liveness check (zero shell) using `process.kill(pid, 0)`. */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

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
  effort?: string
  sessionID?: string
  sessionTitle?: string
  pid?: number
  cost: number
  subagents: SubagentLive[]
  todos?: TodoSummary
  startedAt?: number
  updatedAt: number
  expiresAt?: number
}

export type PersistedLiveStateEntry = {
  taskID: string
  projectID?: string
  status: TaskStatus
  harness?: string
  model?: string
  effort?: string
  sessionID?: string
  sessionTitle?: string
  pid?: number
  startedAt?: number
  updatedAt: number
  expiresAt?: number
}

export type RehydrateResult = {
  hydrated: string[]
  idled: string[]
  expired: string[]
}

export type LiveAggregatorOptions = {
  defaultTtlMs?: number
  sweepIntervalMs?: number
  dataDir?: string
  statePath?: string
  isPidAlive?: (pid: number) => boolean
  pidPollIntervalMs?: number
  onUpdate?: (projectID: string | undefined, taskID: string) => void
  onCompleted?: (event: TaskCompletedEvent) => void
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function validPid(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined
}

function parseStateEntries(raw: string, now: number): PersistedLiveStateEntry[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  const candidates =
    Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { entries?: unknown }).entries)
        ? (parsed as { entries: unknown[] }).entries
        : []
  const entries: PersistedLiveStateEntry[] = []
  for (const candidate of candidates) {
    if (entries.length >= MAX_LIVE_STATE_ENTRIES) break
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue
    const record = candidate as Record<string, unknown>
    const taskID = optionalText(record.taskID)
    if (!taskID) continue
    if (record.status !== "running") continue
    const updatedAt = finiteNumber(record.updatedAt) ?? now
    const startedAt = finiteNumber(record.startedAt)
    const expiresAt = finiteNumber(record.expiresAt)
    const projectID = optionalText(record.projectID)
    const harness = optionalText(record.harness)
    const model = optionalText(record.model)
    const effort = optionalText(record.effort)
    const sessionID = optionalText(record.sessionID)
    const sessionTitle = optionalText(record.sessionTitle)
    const pid = validPid(record.pid)
    entries.push({
      taskID,
      ...(projectID ? { projectID } : {}),
      status: "running",
      ...(harness ? { harness } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(sessionID ? { sessionID } : {}),
      ...(sessionTitle ? { sessionTitle } : {}),
      ...(pid ? { pid } : {}),
      ...(startedAt !== undefined ? { startedAt } : {}),
      updatedAt,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    })
  }
  return entries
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
  private readonly statePath?: string
  private readonly isPidAlive: (pid: number) => boolean
  private readonly pidPollIntervalMs: number
  private readonly pidWatch = new Map<string, number>()
  private readonly onUpdate?: (projectID: string | undefined, taskID: string) => void
  private readonly onCompleted?: (event: TaskCompletedEvent) => void
  private sweepTimer?: ReturnType<typeof setInterval>
  private pidTimer?: ReturnType<typeof setInterval>
  private persistChain: Promise<void> = Promise.resolve()

  constructor(options: LiveAggregatorOptions = {}) {
    this.defaultTtlMs = options.defaultTtlMs ?? DEFAULT_RUNNING_TTL_MS
    this.onUpdate = options.onUpdate
    this.onCompleted = options.onCompleted
    this.statePath =
      options.statePath ?? (options.dataDir ? liveStatePath(options.dataDir) : undefined)
    this.isPidAlive = options.isPidAlive ?? isProcessAlive
    const pidPoll = options.pidPollIntervalMs
    this.pidPollIntervalMs =
      typeof pidPoll === "number" && Number.isFinite(pidPoll) && pidPoll >= 0
        ? pidPoll
        : DEFAULT_PID_POLL_INTERVAL_MS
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

    const inputPid = validPid(input.pid)
    const nextPid = status === "running" ? (inputPid ?? previous?.pid) : undefined
    const next: StoredLiveRecord = {
      taskID,
      projectID,
      status,
      harness: input.harness?.trim() || previous?.harness || task?.harness,
      model: input.model?.trim() || previous?.model || task?.model,
      effort: input.effort?.trim() || previous?.effort,
      sessionID: input.sessionId?.trim() || previous?.sessionID,
      sessionTitle: input.sessionTitle?.trim() || previous?.sessionTitle,
      pid: nextPid,
      cost,
      subagents,
      todos: parsedTodos,
      startedAt: runStartedAt,
      updatedAt: now,
      expiresAt: status === "running" ? now + ttlMs : undefined,
    }
    this.records.set(taskID, next)

    if (this.pidWatch.has(taskID)) {
      if (status === "running" && nextPid) this.pidWatch.set(taskID, nextPid)
      else this.pidWatch.delete(taskID)
      if (this.pidWatch.size === 0) this.stopPidTimer()
    }

    if (status === "running" || previous?.status === "running") {
      this.schedulePersist()
    }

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
        pid: undefined,
        startedAt: undefined,
        updatedAt: now,
        expiresAt: undefined,
      }
      this.records.set(taskID, updated)
      if (this.pidWatch.delete(taskID) && this.pidWatch.size === 0) this.stopPidTimer()
      expiredIDs.push(taskID)
      this.emitCompleted(undefined, undefined, updated, startedAt, "expired")
      this.onUpdate?.(updated.projectID, taskID)
    }
    if (expiredIDs.length > 0) this.schedulePersist()
    return expiredIDs
  }

  /** Polls rehydrated PIDs; any process that exited transitions the task to idle. */
  pollPidWatch(now = Date.now()): string[] {
    const exitedIDs: string[] = []
    for (const [taskID, pid] of [...this.pidWatch]) {
      if (this.isPidAlive(pid)) continue
      this.pidWatch.delete(taskID)
      const record = this.records.get(taskID)
      if (record?.status === "running") {
        const startedAt = record.startedAt ?? record.updatedAt
        const updated: StoredLiveRecord = {
          ...record,
          status: "idle",
          pid: undefined,
          startedAt: undefined,
          updatedAt: now,
          expiresAt: undefined,
        }
        this.records.set(taskID, updated)
        exitedIDs.push(taskID)
        this.emitCompleted(undefined, undefined, updated, startedAt, "idle")
        this.onUpdate?.(updated.projectID, taskID)
      }
    }
    if (this.pidWatch.size === 0) this.stopPidTimer()
    if (exitedIDs.length > 0) this.schedulePersist()
    return exitedIDs
  }

  /**
   * Reads `<dataDir>/live-state.json` (tolerating missing/corrupt files),
   * drops expired records, validates PIDs, and rehydrates running tasks.
   */
  async rehydrate(now = Date.now()): Promise<RehydrateResult> {
    const result: RehydrateResult = { hydrated: [], idled: [], expired: [] }
    if (!this.statePath) return result

    let raw: string
    try {
      const info = await stat(this.statePath)
      if (info.size > MAX_LIVE_STATE_BYTES) return result
      raw = await readFile(this.statePath, "utf8")
    } catch {
      return result
    }
    if (Buffer.byteLength(raw, "utf8") > MAX_LIVE_STATE_BYTES) return result

    const entries = parseStateEntries(raw, now)
    if (entries.length === 0) return result

    for (const entry of entries) {
      const expiresAt = entry.expiresAt ?? now + this.defaultTtlMs
      if (expiresAt <= now) {
        result.expired.push(entry.taskID)
        continue
      }
      if (entry.pid && !this.isPidAlive(entry.pid)) {
        this.records.set(entry.taskID, {
          taskID: entry.taskID,
          projectID: entry.projectID,
          status: "idle",
          harness: entry.harness,
          model: entry.model,
          effort: entry.effort,
          sessionID: entry.sessionID,
          sessionTitle: entry.sessionTitle,
          cost: 0,
          subagents: [],
          startedAt: undefined,
          updatedAt: now,
          expiresAt: undefined,
        })
        result.idled.push(entry.taskID)
        continue
      }
      this.records.set(entry.taskID, {
        taskID: entry.taskID,
        projectID: entry.projectID,
        status: "running",
        harness: entry.harness,
        model: entry.model,
        effort: entry.effort,
        sessionID: entry.sessionID,
        sessionTitle: entry.sessionTitle,
        pid: entry.pid,
        cost: 0,
        subagents: [],
        startedAt: entry.startedAt ?? entry.updatedAt,
        updatedAt: entry.updatedAt,
        expiresAt,
      })
      result.hydrated.push(entry.taskID)
      if (entry.pid) this.pidWatch.set(entry.taskID, entry.pid)
    }

    if (this.pidWatch.size > 0) this.startPidTimer()
    await this.schedulePersist()
    return result
  }

  /** Waits for queued live-state.json writes to settle. */
  async flush(): Promise<void> {
    await this.persistChain
  }

  private runningEntries(): PersistedLiveStateEntry[] {
    const entries: PersistedLiveStateEntry[] = []
    for (const record of this.records.values()) {
      if (record.status !== "running") continue
      entries.push({
        taskID: record.taskID,
        ...(record.projectID ? { projectID: record.projectID } : {}),
        status: "running",
        ...(record.harness ? { harness: record.harness } : {}),
        ...(record.model ? { model: record.model } : {}),
        ...(record.effort ? { effort: record.effort } : {}),
        ...(record.sessionID ? { sessionID: record.sessionID } : {}),
        ...(record.sessionTitle ? { sessionTitle: record.sessionTitle } : {}),
        ...(record.pid ? { pid: record.pid } : {}),
        ...(record.startedAt !== undefined ? { startedAt: record.startedAt } : {}),
        updatedAt: record.updatedAt,
        ...(record.expiresAt !== undefined ? { expiresAt: record.expiresAt } : {}),
      })
    }
    if (entries.length <= MAX_LIVE_STATE_ENTRIES) return entries
    return entries
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_LIVE_STATE_ENTRIES)
  }

  private async writeStateFile(): Promise<void> {
    if (!this.statePath) return
    const payload = JSON.stringify({ version: 1, entries: this.runningEntries() }, null, 2) + "\n"
    const temporary = `${this.statePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`
    try {
      await mkdir(dirname(this.statePath), { recursive: true, mode: 0o700 })
      await writeFile(temporary, payload, { encoding: "utf8", mode: 0o600 })
      await chmod(temporary, 0o600).catch(() => undefined)
      await rename(temporary, this.statePath)
      await chmod(this.statePath, 0o600).catch(() => undefined)
    } catch {
      await rm(temporary, { force: true }).catch(() => undefined)
    }
  }

  private schedulePersist(): Promise<void> {
    if (!this.statePath) return Promise.resolve()
    const next = this.persistChain.then(() => this.writeStateFile())
    this.persistChain = next.catch(() => undefined)
    return this.persistChain
  }

  private startPidTimer(): void {
    if (this.pidTimer || this.pidWatch.size === 0 || this.pidPollIntervalMs <= 0) return
    this.pidTimer = setInterval(() => this.pollPidWatch(), this.pidPollIntervalMs)
    this.pidTimer.unref?.()
  }

  private stopPidTimer(): void {
    if (this.pidTimer) {
      clearInterval(this.pidTimer)
      this.pidTimer = undefined
    }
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
    this.stopPidTimer()
    this.pidWatch.clear()
  }
}
