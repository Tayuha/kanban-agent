import {
  createContext,
  createEffect,
  createSignal,
  onCleanup,
  Show,
  useContext,
  type JSX,
} from "solid-js"
import { applyAutomations } from "../shared/automations.ts"
import {
  addTaskTemplate,
  archiveTask as archiveTaskModel,
  createTask as createTaskModel,
  createTemplateFromTask,
  DEFAULT_PREFS,
  defaultBoard,
  deleteTask as deleteTaskModel,
  deleteTaskTemplate as deleteTaskTemplateModel,
  effectiveKanbanMode,
  hasManagedWorktree,
  moveTaskBy,
  moveTaskToCategory,
  newID,
  promoteTodoToTask as promoteTodoToTaskModel,
  restoreDeletedTask,
  restoreTask as restoreTaskModel,
  setBoardMode,
  taskDirectory,
  updateTask as updateTaskModel,
} from "../shared/board.ts"
import type { ImportMode } from "../shared/boards.ts"
import { renderTaskBriefMarkdown } from "../shared/brief.ts"
import { editorUri, renderCommandTemplate, safeExternalUrl } from "../shared/handoff.ts"
import { resolveLocale, t as translate } from "../shared/i18n.ts"
import type {
  ApprovalStatus,
  Board,
  BoardPreset,
  ExecutionProfile,
  HandoffAction,
  KanbanMode,
  LiveSnapshot,
  Locale,
  OpenCodeDiscovery,
  Prefs,
  ReasoningEffort,
  RegisteredProject,
  Task,
  TaskClaim,
  TaskLastRun,
  TaskLogEvent,
  TaskLogLine,
  TaskLogsSnapshot,
  TaskRunStateEvent,
  TodoItem,
  VcsSummary,
  WorktreeMode,
} from "../shared/types.ts"
import {
  api,
  ApiError,
  subscribeEvents,
  type BranchList,
  type ConnectionState,
  type DispatchResult,
  type DispatchTaskPayload,
  type DispatchWavePayload,
  type DispatchWaveResult,
  type HarnessInfo,
  type SyncPullResult,
  type SyncPushResult,
} from "./api-client.ts"
import { Button, Dialog, TextInput } from "./ui/primitives.tsx"
import { ToastStack, type ToastAction, type ToastItem } from "./ui/ToastStack.tsx"

export type CreateTaskInputArgs = {
  projectID: string
  title: string
  branch?: string
  baseBranch?: string
  categoryID: string
  directory?: string
  notes?: string
  prompt?: string
  harness?: string
  model?: string
  effort?: ReasoningEffort
  externalUrl?: string
  revision?: string
  dueDate?: string
  assignee?: string
  approvalStatus?: ApprovalStatus
  blockedBy?: string[]
  tagIDs?: string[]
  manualTodos?: readonly TodoItem[]
  makeWorktree: boolean
  worktreeMode: WorktreeMode
  attachExisting?: boolean
}

type ConfirmModal = {
  kind: "confirm"
  title: string
  description: string
  confirmLabel: string
  danger?: boolean
  resolve(value: boolean): void
}

type PromptModal = {
  kind: "prompt"
  title: string
  value: string
  submitLabel: string
  resolve(value: string | undefined): void
}

type SelectModal = {
  kind: "select"
  title: string
  description?: string
  options: readonly { value: string; title: string; description?: string }[]
  resolve(value: string | undefined): void
}

type SystemModal = ConfirmModal | PromptModal | SelectModal

export type HealthInfo = {
  version: string
  url?: string
  port?: number
  pid?: number
  configDir: string
  dataDir: string
}

type AppContextValue = {
  t: (key: string, params?: Record<string, string | number>) => string
  locale: () => Locale
  kanbanMode: (projectID?: string) => KanbanMode
  setKanbanMode(projectID: string, mode: KanbanMode): Promise<void>
  projects: () => RegisteredProject[]
  activeProjectID: () => string | undefined
  activeProject: () => RegisteredProject | undefined
  setActiveProjectID(id: string): void
  board: (projectID?: string) => Board
  etag: (projectID?: string) => string | undefined
  conflictProjectID: () => string | undefined
  live: (projectID?: string) => LiveSnapshot | undefined
  prefs: () => Prefs
  updatePrefs(patch: Partial<Prefs>): Promise<boolean>
  resolvedTheme: () => "light" | "dark"
  cycleTheme(): void
  connection: () => ConnectionState
  selectedTaskID: () => string | undefined
  selectTask(id: string | undefined): void
  toast(
    variant: ToastItem["variant"],
    title: string,
    description?: string,
    actions?: readonly ToastAction[],
    durationMs?: number,
  ): void
  confirm(opts: { title: string; description: string; confirmLabel?: string; danger?: boolean }): Promise<boolean>
  prompt(opts: { title: string; value?: string; submitLabel?: string }): Promise<string | undefined>
  select<T extends string>(opts: {
    title: string
    description?: string
    options: readonly { value: T; title: string; description?: string }[]
  }): Promise<T | undefined>
  refreshProjects(): Promise<void>
  addProject(
    path: string,
    name?: string,
    options?: { kanbanMode?: KanbanMode; preset?: BoardPreset },
  ): Promise<RegisteredProject>
  updateProject(id: string, patch: { name?: string; kanbanMode?: KanbanMode }): Promise<RegisteredProject>
  removeProject(id: string): Promise<void>
  loadBoard(projectID: string): Promise<void>
  saveBoard(projectID: string, next: Board, options?: { force?: boolean }): Promise<boolean>
  reloadBoard(projectID: string, confirmBackup?: boolean): Promise<void>
  backupBoard(projectID: string): Promise<void>
  syncPush(projectID: string, syncDir?: string): Promise<SyncPushResult | undefined>
  syncPull(
    projectID: string,
    mode?: ImportMode,
    syncDir?: string,
  ): Promise<SyncPullResult | undefined>
  refreshLive(projectID: string): Promise<void>
  createTask(input: CreateTaskInputArgs): Promise<Task>
  updateTask(
    task: Task,
    patch: {
      title?: string
      notes?: string
      categoryID?: string
      tagIDs?: string[]
      directory?: string
      harness?: string
      model?: string
      effort?: ReasoningEffort | ""
      prompt?: string
      externalUrl?: string
      revision?: string
      dueDate?: string
      assignee?: string
      approvalStatus?: ApprovalStatus | ""
      blockedBy?: string[]
      manualTodos?: readonly TodoItem[]
    },
  ): Promise<void>
  promoteTodo(task: Task, todoIndex: number): Promise<Task | undefined>
  moveTask(task: Task, direction: "left" | "right" | "up" | "down"): Promise<void>
  archiveTask(task: Task): Promise<void>
  restoreTask(task: Task): Promise<void>
  deleteTask(task: Task, removeWorktree: boolean): Promise<void>
  saveTaskTemplate(task: Task): Promise<void>
  deleteTaskTemplate(projectID: string, templateID: string): Promise<void>
  branches(projectID: string): Promise<BranchList>
  copy(text: string, messageKey?: string, params?: Record<string, string | number>): Promise<void>
  commandFor(task: Task): string
  commandForProfile(task: Task, profile: ExecutionProfile): string
  copyWithProfile(task: Task, profile: ExecutionProfile): Promise<void>
  copyBrief(task: Task, vcsSummary?: VcsSummary | null): Promise<void>
  claimFor(projectID: string, taskID: string): TaskClaim | undefined
  releaseClaim(projectID: string, taskID: string): Promise<void>
  fetchHarnesses(projectID?: string): Promise<HarnessInfo[]>
  discoverOpenCode(projectID?: string): Promise<OpenCodeDiscovery>
  dispatchTask(task: Task, payload: DispatchTaskPayload): Promise<DispatchResult | undefined>
  dispatchWave(projectID: string, payload: DispatchWavePayload): Promise<DispatchWaveResult | undefined>
  taskLogs(projectID: string, taskID: string): TaskLogsSnapshot | undefined
  refreshTaskLogs(projectID: string, taskID: string): Promise<void>
  stopTask(task: Task): Promise<boolean>
  openEditor(task: Task): void
  copyCommand(task: Task): Promise<void>
  copyPrompt(task: Task): Promise<void>
  openUrl(task: Task): void
  runHandoff(task: Task, action?: HandoffAction): Promise<void>
  dismissConflict(projectID: string): void
  checkServer(): Promise<boolean>
  healthInfo: () => HealthInfo | undefined
}

const AppContext = createContext<AppContextValue>()

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function AppProvider(props: { children: JSX.Element }) {
  const [projects, setProjects] = createSignal<RegisteredProject[]>([])
  const [activeProjectID, setActiveProjectIDRaw] = createSignal<string | undefined>()
  const [boards, setBoards] = createSignal<Record<string, Board>>({})
  const [etags, setEtags] = createSignal<Record<string, string>>({})
  const [conflictProjectID, setConflictProjectID] = createSignal<string | undefined>()
  const [liveMap, setLiveMap] = createSignal<Record<string, LiveSnapshot>>({})
  const [claimsMap, setClaimsMap] = createSignal<Record<string, TaskClaim[]>>({})
  const [taskLogsMap, setTaskLogsMap] = createSignal<Record<string, TaskLogsSnapshot>>({})
  const [prefs, setPrefs] = createSignal<Prefs>({ ...DEFAULT_PREFS })
  const [connection, setConnection] = createSignal<ConnectionState>("reconnecting")
  const [selectedTaskID, setSelectedTaskID] = createSignal<string | undefined>()
  const [toasts, setToasts] = createSignal<ToastItem[]>([])
  const [modal, setModal] = createSignal<SystemModal | undefined>()
  const [promptValue, setPromptValue] = createSignal("")
  const [healthInfo, setHealthInfo] = createSignal<HealthInfo | undefined>()
  const [systemDark, setSystemDark] = createSignal(
    typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches,
  )

  const toastTimers = new Map<string, ReturnType<typeof setTimeout>>()

  createEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)")
    if (!mq) return
    const listener = (event: MediaQueryListEvent) => setSystemDark(event.matches)
    mq.addEventListener("change", listener)
    onCleanup(() => mq.removeEventListener("change", listener))
  })

  const resolvedTheme = (): "light" | "dark" => {
    const mode = prefs().theme
    if (mode === "light" || mode === "dark") return mode
    return systemDark() ? "dark" : "light"
  }

  const locale = (): Locale =>
    resolveLocale(prefs().locale, typeof navigator !== "undefined" ? navigator.language : undefined)

  const t = (key: string, params?: Record<string, string | number>): string =>
    translate(key, params, locale())

  createEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme()
  })

  createEffect(() => {
    document.documentElement.lang = locale()
  })

  const dismissToast = (id: string) => {
    const timer = toastTimers.get(id)
    if (timer) clearTimeout(timer)
    toastTimers.delete(id)
    setToasts((list) => list.filter((item) => item.id !== id))
  }

  const toast = (
    variant: ToastItem["variant"],
    title: string,
    description?: string,
    actions?: readonly ToastAction[],
    durationMs = actions && actions.length > 0 ? 8000 : 4500,
  ) => {
    const id = newID("toast")
    setToasts((list) => [...list.slice(-4), { id, variant, title, description, actions }])
    const timer = setTimeout(() => dismissToast(id), durationMs)
    toastTimers.set(id, timer)
  }

  onCleanup(() => {
    for (const timer of toastTimers.values()) clearTimeout(timer)
    toastTimers.clear()
  })

  const activeProject = () => projects().find((p) => p.id === activeProjectID())
  const board = (projectID?: string) => {
    const id = projectID ?? activeProjectID()
    return (id && boards()[id]) || defaultBoard()
  }
  const etag = (projectID?: string) => {
    const id = projectID ?? activeProjectID()
    return id ? etags()[id] : undefined
  }
  const live = (projectID?: string) => {
    const id = projectID ?? activeProjectID()
    return id ? liveMap()[id] : undefined
  }

  const kanbanMode = (projectID?: string): KanbanMode => {
    const id = projectID ?? activeProjectID()
    return effectiveKanbanMode(
      id ? boards()[id] : undefined,
      projects().find((p) => p.id === id),
      prefs(),
    )
  }

  const loadBoard = async (projectID: string) => {
    try {
      const res = await api.getBoard(projectID)
      setBoards((prev) => ({ ...prev, [projectID]: res.board }))
      setEtags((prev) => ({ ...prev, [projectID]: res.etag }))
      if (conflictProjectID() === projectID) setConflictProjectID(undefined)
    } catch (error) {
      toast("error", t("toast.error"), errorMessage(error))
    }
  }

  const refreshLive = async (projectID: string) => {
    try {
      const snap = await api.getLive(projectID)
      setLiveMap((prev) => ({ ...prev, [projectID]: snap }))
    } catch {
      // Keep last good live snapshot
    }
  }

  const refreshClaims = async (projectID: string) => {
    try {
      const res = await api.listClaims(projectID)
      setClaimsMap((prev) => ({ ...prev, [projectID]: res.claims }))
    } catch {
      // Keep last good claims snapshot
    }
  }

  const claimFor = (projectID: string, taskID: string): TaskClaim | undefined => {
    const list = claimsMap()[projectID]
    if (!list) return undefined
    const now = Date.now()
    return list.find((item) => item.taskID === taskID && item.expiresAt > now)
  }

  const releaseClaim = async (projectID: string, taskID: string) => {
    try {
      await api.releaseClaim(projectID, taskID)
      await refreshClaims(projectID)
      toast("success", t("toast.claimReleased"))
    } catch (error) {
      toast("error", t("toast.error"), errorMessage(error))
    }
  }

  const fetchHarnesses = async (projectID?: string): Promise<HarnessInfo[]> => {
    const res = await api.fetchHarnesses(projectID)
    return res.harnesses
  }

  const taskLogKey = (projectID: string, taskID: string) => `${projectID}:${taskID}`

  const taskLogs = (projectID: string, taskID: string): TaskLogsSnapshot | undefined =>
    taskLogsMap()[taskLogKey(projectID, taskID)]

  const refreshTaskLogs = async (projectID: string, taskID: string): Promise<void> => {
    try {
      const res = await api.getTaskLogs(projectID, taskID)
      const key = taskLogKey(projectID, taskID)
      setTaskLogsMap((prev) => {
        const current = prev[key]
        const isNewRun = Boolean(
          res.lastRun &&
            current?.lastRun &&
            (res.lastRun.startedAt > current.lastRun.startedAt ||
              (res.lastRun.state === "running" && current.lastRun.state !== "running")),
        )
        let lines = res.lines
        if (!isNewRun && current && current.lines.length > 0) {
          const seen = new Set<string>()
          const merged: TaskLogLine[] = []
          for (const line of [...res.lines, ...current.lines]) {
            const id = `${line.ts}\u0000${line.stream}\u0000${line.line}`
            if (seen.has(id)) continue
            seen.add(id)
            merged.push(line)
          }
          lines = merged.length > 500 ? merged.slice(-500) : merged
        }
        return { ...prev, [key]: { lines, lastRun: res.lastRun } }
      })
    } catch {
      // Keep last good logs snapshot
    }
  }

  const appendTaskLog = (payload: TaskLogEvent) => {
    const key = taskLogKey(payload.projectId, payload.taskId)
    setTaskLogsMap((prev) => {
      const current = prev[key] ?? { lines: [], lastRun: null }
      const lines = [...current.lines, { stream: payload.stream, line: payload.line, ts: payload.ts }]
      if (lines.length > 500) lines.splice(0, lines.length - 500)
      return { ...prev, [key]: { ...current, lines } }
    })
  }

  const applyTaskRunState = (payload: TaskRunStateEvent) => {
    const key = taskLogKey(payload.projectId, payload.taskId)
    setTaskLogsMap((prev) => {
      const current = prev[key] ?? { lines: [], lastRun: null }
      if (payload.state === "running") {
        const isNewRun = current.lastRun?.state !== "running"
        return {
          ...prev,
          [key]: {
            lines: isNewRun ? [] : current.lines,
            lastRun: {
              harnessId: current.lastRun?.harnessId ?? "",
              ...(current.lastRun?.model ? { model: current.lastRun.model } : {}),
              ...(current.lastRun?.agent ? { agent: current.lastRun.agent } : {}),
              state: "running",
              exitCode: null,
              startedAt: isNewRun ? Date.now() : current.lastRun?.startedAt ?? Date.now(),
            },
          },
        }
      }
      const lastRun: TaskLastRun = {
        harnessId: current.lastRun?.harnessId ?? "",
        ...(current.lastRun?.model ? { model: current.lastRun.model } : {}),
        ...(current.lastRun?.agent ? { agent: current.lastRun.agent } : {}),
        state: payload.state,
        exitCode: payload.exitCode ?? null,
        startedAt: current.lastRun?.startedAt ?? Date.now(),
        finishedAt: Date.now(),
      }
      return { ...prev, [key]: { ...current, lastRun } }
    })
    if (payload.state !== "running") {
      void refreshTaskLogs(payload.projectId, payload.taskId)
    }
  }

  const stopTask = async (task: Task): Promise<boolean> => {
    try {
      const res = await api.stopTask(task.projectID, task.id)
      if (res.stopped) {
        if (res.kind === "live" || res.clearedLive) {
          toast("success", t("toast.liveStatusCleared"))
        } else {
          toast("default", t("toast.stopRequested"))
        }
        void refreshLive(task.projectID)
        void refreshTaskLogs(task.projectID, task.id)
      }
      return res.stopped
    } catch (error) {
      toast("error", t("toast.error"), errorMessage(error))
      return false
    }
  }

  const dispatchTask = async (
    task: Task,
    payload: DispatchTaskPayload,
  ): Promise<DispatchResult | undefined> => {
    try {
      const result = await api.dispatchTask(task.projectID, task.id, payload)
      const modelLabel = payload.model
        ? payload.effort
          ? `${payload.model}#${payload.effort}`
          : payload.model
        : undefined
      const label = modelLabel
        ? `${result.harnessName} · ${modelLabel}`
        : payload.agent
          ? `${result.harnessName} · ${payload.agent}`
          : result.harnessName
      toast(
        "success",
        result.mode === "headless"
          ? t("toast.dispatched.headless", { harness: label })
          : t("toast.dispatched.terminal", { harness: label }),
        result.warning,
      )
      if (result.mode === "headless") {
        void refreshLive(task.projectID)
        void refreshTaskLogs(task.projectID, task.id)
      }
      return result
    } catch (error) {
      if (error instanceof ApiError && error.code === "task_running") {
        toast("error", t("toast.taskAlreadyRunning"))
        void refreshLive(task.projectID)
        return undefined
      }
      toast(
        "error",
        t("toast.dispatchFailed", { harness: payload.harnessId }),
        errorMessage(error),
      )
      return undefined
    }
  }

  const discoverOpenCode = async (projectID?: string): Promise<OpenCodeDiscovery> => {
    const result = await api.discoverOpenCode(projectID)
    setPrefs((prev) => ({ ...prev, discoveredOpenCode: result }))
    return result
  }

  const dispatchWave = async (
    projectID: string,
    payload: DispatchWavePayload,
  ): Promise<DispatchWaveResult | undefined> => {
    try {
      const result = await api.dispatchWave(projectID, payload)
      if (!payload.dryRun) {
        const started = result.results.filter((item) => item.started).length
        const failed = result.results.length - started
        if (started > 0 && failed > 0) {
          toast(
            "default",
            t("wave.toast.partial", { started, failed }),
          )
        } else if (started > 0) {
          toast("success", t("wave.toast.started", { count: started }))
        } else if (failed > 0) {
          toast("error", t("wave.toast.failed", { count: failed }))
        } else {
          toast("default", t("wave.toast.none"))
        }
        void loadBoard(projectID)
        void refreshLive(projectID)
        void refreshClaims(projectID)
      }
      return result
    } catch (error) {
      toast("error", t("toast.error"), errorMessage(error))
      return undefined
    }
  }

  const setActiveProjectID = (id: string) => {
    setActiveProjectIDRaw(id)
    setSelectedTaskID(undefined)
    void loadBoard(id)
    void refreshLive(id)
    void refreshClaims(id)
    void updatePrefs({ lastProjectID: id })
  }

  const updatePrefs = async (patch: Partial<Prefs>): Promise<boolean> => {
    const previous = prefs()
    const optimistic = { ...previous, ...patch }
    const payload: Record<string, unknown> = { ...optimistic }
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) payload[key] = null
    }
    setPrefs(optimistic)
    try {
      const saved = await api.updatePrefs(payload as Partial<Prefs>)
      setPrefs(saved)
      return true
    } catch (error) {
      setPrefs(previous)
      toast("error", t("toast.error"), errorMessage(error))
      return false
    }
  }

  const cycleTheme = () => {
    const order: Prefs["theme"][] = ["system", "light", "dark"]
    const next = order[(order.indexOf(prefs().theme) + 1) % order.length]!
    void updatePrefs({ theme: next })
  }

  const refreshProjects = async () => {
    const res = await api.listProjects()
    setProjects(res.projects)
    const current = activeProjectID()
    if (!current || !res.projects.some((p) => p.id === current)) {
      const preferred = prefs().lastProjectID
      const next = res.projects.find((p) => p.id === preferred)?.id ?? res.projects[0]?.id
      setActiveProjectIDRaw(next)
      if (next) {
        await Promise.all([loadBoard(next), refreshLive(next), refreshClaims(next)])
      }
    }
  }

  const addProject = async (
    path: string,
    name?: string,
    options?: { kanbanMode?: KanbanMode; preset?: BoardPreset },
  ) => {
    const res = await api.addProject(path, name, options)
    await refreshProjects()
    setActiveProjectID(res.project.id)
    toast("success", t("toast.projectAdded"), res.project.root)
    return res.project
  }

  const updateProject = async (id: string, patch: { name?: string; kanbanMode?: KanbanMode }) => {
    const res = await api.updateProject(id, patch)
    setProjects((prev) => prev.map((p) => (p.id === id ? res.project : p)))
    return res.project
  }

  const removeProject = async (id: string) => {
    await api.removeProject(id)
    await refreshProjects()
    toast("success", t("toast.projectRemoved"))
  }

  const saveQueues = new Map<string, Promise<boolean>>()
  const saveSeqs = new Map<string, number>()

  const saveBoard = (projectID: string, next: Board, options?: { force?: boolean }): Promise<boolean> => {
    const previous = boards()[projectID]
    const seq = (saveSeqs.get(projectID) ?? 0) + 1
    saveSeqs.set(projectID, seq)
    setBoards((prev) => ({ ...prev, [projectID]: next }))

    const run = async (): Promise<boolean> => {
      try {
        const saved = await api.saveBoard(projectID, next, etags()[projectID], options?.force)
        setEtags((prev) => ({ ...prev, [projectID]: saved.etag }))
        if (saveSeqs.get(projectID) === seq) {
          setBoards((prev) => ({ ...prev, [projectID]: saved.board }))
        }
        if (conflictProjectID() === projectID) setConflictProjectID(undefined)
        return true
      } catch (error) {
        if (error instanceof ApiError && error.status === 409 && error.code === "conflict") {
          setConflictProjectID(projectID)
          toast("error", t("toast.boardConflict"), undefined, [
            { label: t("board.conflict.reload"), run: () => void reloadBoard(projectID, false) },
          ])
          return false
        }
        if (saveSeqs.get(projectID) === seq && previous) {
          setBoards((prev) => ({ ...prev, [projectID]: previous }))
        }
        toast("error", t("toast.error"), errorMessage(error))
        return false
      }
    }

    const prior = saveQueues.get(projectID)
    const chained = prior ? prior.then(run, run) : run()
    saveQueues.set(projectID, chained)
    return chained
  }

  const setKanbanMode = async (projectID: string, mode: KanbanMode) => {
    try {
      await updateProject(projectID, { kanbanMode: mode })
      let current = boards()[projectID]
      if (!current) {
        const loaded = await api.getBoard(projectID)
        current = loaded.board
        setBoards((prev) => ({ ...prev, [projectID]: loaded.board }))
        setEtags((prev) => ({ ...prev, [projectID]: loaded.etag }))
      }
      const ok = await saveBoard(projectID, setBoardMode(current, mode))
      if (ok) {
        toast("success", t("mode.switched", { mode: mode === "simple" ? t("mode.simple.short") : t("mode.full.short") }))
      }
    } catch (error) {
      toast("error", t("toast.error"), errorMessage(error))
    }
  }

  const backupBoard = async (projectID: string) => {
    try {
      const res = await api.backupBoard(projectID, board(projectID))
      toast("success", t("toast.boardExported"), res.path)
    } catch (error) {
      toast("error", t("toast.error"), errorMessage(error))
    }
  }

  const syncPush = async (projectID: string, syncDir?: string) => {
    try {
      const res = await api.syncPush(projectID, syncDir ?? prefs().syncDir)
      toast("success", t("toast.syncPushed"), res.path)
      return res
    } catch (error) {
      toast("error", t("toast.error"), errorMessage(error))
      return undefined
    }
  }

  const syncPull = async (projectID: string, mode: ImportMode = "merge", syncDir?: string) => {
    if (mode === "replace" && board(projectID).tasks.length > 0) {
      const ok = await confirm({
        title: t("sync.pull.confirm.title"),
        description: t("sync.pull.confirm.description", { count: board(projectID).tasks.length }),
        confirmLabel: t("sync.pull.replace"),
        danger: true,
      })
      if (!ok) return undefined
    }
    try {
      const res = await api.syncPull(projectID, mode, syncDir ?? prefs().syncDir)
      setBoards((prev) => ({ ...prev, [projectID]: res.board }))
      setEtags((prev) => ({ ...prev, [projectID]: res.etag }))
      if (conflictProjectID() === projectID) setConflictProjectID(undefined)
      toast("success", t("toast.syncPulled"), res.backupPath)
      void refreshLive(projectID)
      return res
    } catch (error) {
      toast("error", t("toast.error"), errorMessage(error))
      return undefined
    }
  }

  const reloadBoard = async (projectID: string, confirmBackup = true) => {
    const current = board(projectID)
    if (confirmBackup && current.tasks.length > 0) {
      const ok = await confirm({
        title: t("action.reloadBoard"),
        description: "Reloading replaces the current view with kanban-board.json on disk. A backup is written first.",
        confirmLabel: t("action.reloadBoard"),
      })
      if (!ok) return
    }
    try {
      const res = await api.reloadBoard(projectID, current, confirmBackup)
      setBoards((prev) => ({ ...prev, [projectID]: res.board }))
      setEtags((prev) => ({ ...prev, [projectID]: res.etag }))
      if (conflictProjectID() === projectID) setConflictProjectID(undefined)
      toast("success", t("toast.boardReloaded"))
    } catch (error) {
      toast("error", t("toast.error"), errorMessage(error))
    }
  }

  const copy = async (text: string, messageKey = "toast.copied", params?: Record<string, string | number>) => {
    try {
      await navigator.clipboard.writeText(text)
      toast("success", t(messageKey, params))
    } catch {
      toast("error", t("toast.copyFailed"))
    }
  }

  const commandFor = (task: Task) =>
    renderCommandTemplate(prefs().handoffCommandTemplate, {
      dir: taskDirectory(task),
      branch: task.branch,
      title: task.title,
      prompt: task.prompt ?? "",
      harness: task.harness || prefs().defaultHarness,
      model: task.model || prefs().defaultModel,
      taskId: task.id,
    })

  const commandForProfile = (task: Task, profile: ExecutionProfile) =>
    renderCommandTemplate(profile.commandTemplate || prefs().handoffCommandTemplate, {
      dir: taskDirectory(task),
      branch: task.branch,
      title: task.title,
      prompt: task.prompt ?? "",
      harness: profile.harness,
      model: profile.model || task.model || prefs().defaultModel,
      taskId: task.id,
    })

  const copyWithProfile = async (task: Task, profile: ExecutionProfile) => {
    await copy(commandForProfile(task, profile), "toast.profileCommandCopied", { profile: profile.name })
  }

  const copyBrief = async (task: Task, vcsSummary?: VcsSummary | null) => {
    const markdown = renderTaskBriefMarkdown(board(task.projectID), task, {
      locale: locale(),
      mode: kanbanMode(task.projectID),
      vcsSummary,
    })
    await copy(markdown, "toast.briefCopied")
  }

  const openEditor = (task: Task) => {
    const uri = editorUri(prefs().handoffEditor, taskDirectory(task), prefs().handoffCustomUri)
    if (!uri) {
      toast("error", t("toast.editorUnavailable"))
      return
    }
    const anchor = document.createElement("a")
    anchor.href = uri
    anchor.rel = "noopener noreferrer"
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
  }

  const copyCommand = async (task: Task) => {
    await copy(commandFor(task), "toast.commandCopied")
  }

  const copyPrompt = async (task: Task) => {
    if (!task.prompt?.trim()) {
      toast("default", t("toast.noPrompt"))
      return
    }
    await copy(task.prompt, "toast.promptCopied")
  }

  const openUrl = (task: Task) => {
    const safe = safeExternalUrl(task.externalUrl)
    if (!safe) {
      toast("default", t("toast.noUrl"))
      return
    }
    window.open(safe, "_blank", "noopener,noreferrer")
  }

  const runHandoff = async (task: Task, action?: HandoffAction) => {
    const chosen = action ?? prefs().defaultHandoffAction
    if (chosen === "editor") {
      openEditor(task)
      return
    }
    if (chosen === "copy-prompt") {
      await copyPrompt(task)
      return
    }
    if (chosen === "url") {
      openUrl(task)
      return
    }
    await copyCommand(task)
  }

  const createTask = async (input: CreateTaskInputArgs): Promise<Task> => {
    const project = projects().find((p) => p.id === input.projectID)
    if (!project) throw new Error(t("task.validation.project"))

    const isSimple = kanbanMode(project.id) === "simple"
    const branch = input.branch ?? ""
    let worktreePath: string | undefined
    let worktreeMode: WorktreeMode | undefined
    if (!isSimple && input.makeWorktree && project.isGitRepo) {
      const created = await api.createWorktree(project.id, {
        branch,
        baseBranch: input.baseBranch,
        mode: input.worktreeMode,
        attachExisting: input.attachExisting,
      })
      worktreePath = created.worktreePath
      worktreeMode = created.mode
    }

    const id = newID("task")
    const nextBoard = createTaskModel(board(project.id), {
      id,
      title: input.title,
      branch,
      allowEmptyBranch: isSimple ? true : undefined,
      baseBranch: isSimple ? undefined : input.baseBranch,
      projectID: project.id,
      projectRoot: project.root,
      projectName: project.name,
      categoryID: input.categoryID,
      tagIDs: input.tagIDs,
      worktreePath,
      worktreeMode,
      directory: input.directory,
      harness: input.harness,
      model: input.model,
      effort: input.effort,
      prompt: input.prompt,
      externalUrl: input.externalUrl,
      revision: input.revision,
      dueDate: input.dueDate,
      assignee: input.assignee,
      approvalStatus: input.approvalStatus,
      blockedBy: input.blockedBy,
      manualTodos: input.manualTodos,
      notes: input.notes,
    })
    const ok = await saveBoard(project.id, nextBoard)
    if (!ok) throw new Error(t("task.error.create"))
    const task = nextBoard.tasks.find((item) => item.id === id)!
    void refreshLive(project.id)
    if (isSimple) {
      toast("success", t("toast.createdSimple"), project.root)
    } else {
      toast(
        "success",
        worktreePath ? t("toast.createdWorktree") : t("toast.created"),
        worktreePath ?? project.root,
        [
          { label: t("action.copyCommand"), run: () => void copyCommand(task) },
          { label: t("action.openEditor"), run: () => openEditor(task) },
        ],
      )
    }
    return task
  }

  const updateTask = async (
    task: Task,
    patch: {
      title?: string
      notes?: string
      categoryID?: string
      tagIDs?: string[]
      directory?: string
      harness?: string
      model?: string
      effort?: ReasoningEffort | ""
      prompt?: string
      externalUrl?: string
      revision?: string
      dueDate?: string
      assignee?: string
      approvalStatus?: ApprovalStatus | ""
      blockedBy?: string[]
      manualTodos?: readonly TodoItem[]
    },
  ) => {
    let next = updateTaskModel(board(task.projectID), task.id, patch)
    let automationApplied = false
    if (
      patch.manualTodos !== undefined &&
      patch.manualTodos.length > 0 &&
      patch.manualTodos.every((item) => item.completed === true)
    ) {
      const auto = applyAutomations(next, { kind: "all_manual_todos_done", taskID: task.id })
      if (auto.appliedRuleIDs.length > 0) {
        next = auto.board
        automationApplied = true
      }
    }
    const ok = await saveBoard(task.projectID, next)
    if (ok && automationApplied) {
      toast("success", t("toast.automationApplied"))
    }
    void refreshLive(task.projectID)
  }

  const promoteTodo = async (task: Task, todoIndex: number): Promise<Task | undefined> => {
    const result = promoteTodoToTaskModel(board(task.projectID), task.id, todoIndex)
    if (!result) return undefined
    const ok = await saveBoard(task.projectID, result.board)
    if (!ok) return undefined
    void refreshLive(task.projectID)
    toast("success", t("toast.todoPromoted", { title: result.task.title }))
    return result.task
  }

  const moveTask = async (task: Task, direction: "left" | "right" | "up" | "down") => {
    const current = board(task.projectID)
    let next =
      direction === "left"
        ? moveTaskToCategory(current, task.id, -1)
        : direction === "right"
          ? moveTaskToCategory(current, task.id, 1)
          : moveTaskBy(current, task.id, direction === "up" ? -1 : 1)
    let automationApplied = false
    if (direction === "left" || direction === "right") {
      const movedTask = next.tasks.find((item) => item.id === task.id)
      if (movedTask && movedTask.categoryID !== task.categoryID) {
        const auto = applyAutomations(next, {
          kind: "moved_to_category",
          taskID: task.id,
          toCategoryID: movedTask.categoryID,
        })
        if (auto.appliedRuleIDs.length > 0) {
          next = auto.board
          automationApplied = true
        }
      }
    }
    const ok = await saveBoard(task.projectID, next)
    if (ok && automationApplied) {
      toast("success", t("toast.automationApplied"))
    }
  }

  const archiveTask = async (task: Task) => {
    const ok = await saveBoard(task.projectID, archiveTaskModel(board(task.projectID), task.id))
    if (!ok) return
    if (selectedTaskID() === task.id) setSelectedTaskID(undefined)
    toast("success", t("toast.taskArchived"), task.title, [
      { label: t("action.undo"), run: () => void restoreTask(task) },
    ])
  }

  const restoreTask = async (task: Task) => {
    const ok = await saveBoard(task.projectID, restoreTaskModel(board(task.projectID), task.id))
    if (ok) toast("success", t("action.restore"), task.title)
  }

  const deleteTask = async (task: Task, removeWorktreeFlag: boolean) => {
    const managed = hasManagedWorktree(task)
    if (removeWorktreeFlag && managed) {
      try {
        await api.removeWorktree(task.projectID, { taskId: task.id, force: false })
      } catch (error) {
        if (error instanceof ApiError && error.code === "dirty") {
          const forceOk = await confirm({
            title: t("task.delete.force.title"),
            description: `${t("task.delete.force.description")}\n\n${error.message}`,
            confirmLabel: t("task.delete.force.confirm"),
            danger: true,
          })
          if (!forceOk) return
          await api.removeWorktree(task.projectID, { taskId: task.id, force: true })
        } else {
          throw error
        }
      }
    }

    const ok = await saveBoard(task.projectID, deleteTaskModel(board(task.projectID), task.id))
    if (!ok) return
    if (selectedTaskID() === task.id) setSelectedTaskID(undefined)
    if (removeWorktreeFlag && managed) {
      toast("success", t("toast.taskDeleted"), `${task.title} · ${t("toast.worktreeRemoved")}`)
    } else {
      const desc = managed ? `${task.title} · ${t("toast.worktreeKept")}` : task.title
      toast("success", t("toast.taskDeleted"), desc, [
        {
          label: t("action.undo"),
          run: () => void saveBoard(task.projectID, restoreDeletedTask(board(task.projectID), task)),
        },
      ])
    }
  }

  const saveTaskTemplate = async (task: Task): Promise<void> => {
    const name = await prompt({
      title: t("template.save.prompt"),
      value: task.title,
      submitLabel: t("action.save"),
    })
    const trimmed = name?.trim()
    if (!trimmed) return
    const current = board(task.projectID)
    const next = addTaskTemplate(current, createTemplateFromTask(task, trimmed))
    if (next === current) return
    const ok = await saveBoard(task.projectID, next)
    if (ok) {
      toast("success", t("template.saved", { name: trimmed }))
    }
  }

  const deleteTaskTemplate = async (projectID: string, templateID: string): Promise<void> => {
    const current = board(projectID)
    const next = deleteTaskTemplateModel(current, templateID)
    if (next === current) return
    const ok = await saveBoard(projectID, next)
    if (ok) {
      toast("success", t("template.deleted"))
    }
  }

  const confirm = (opts: { title: string; description: string; confirmLabel?: string; danger?: boolean }) =>
    new Promise<boolean>((resolvePromise) => {
      setModal({
        kind: "confirm",
        title: opts.title,
        description: opts.description,
        confirmLabel: opts.confirmLabel ?? t("action.done"),
        danger: opts.danger,
        resolve: resolvePromise,
      })
    })

  const prompt = (opts: { title: string; value?: string; submitLabel?: string }) =>
    new Promise<string | undefined>((resolvePromise) => {
      setPromptValue(opts.value ?? "")
      setModal({
        kind: "prompt",
        title: opts.title,
        value: opts.value ?? "",
        submitLabel: opts.submitLabel ?? t("action.save"),
        resolve: resolvePromise,
      })
    })

  const select = <T extends string>(opts: {
    title: string
    description?: string
    options: readonly { value: T; title: string; description?: string }[]
  }) =>
    new Promise<T | undefined>((resolvePromise) => {
      setModal({
        kind: "select",
        title: opts.title,
        description: opts.description,
        options: opts.options,
        resolve: (value) => resolvePromise(value as T | undefined),
      })
    })

  const closeModal = (accepted: boolean) => {
    const current = modal()
    setModal(undefined)
    if (!current) return
    if (current.kind === "confirm") current.resolve(accepted)
    else if (current.kind === "prompt") current.resolve(accepted ? promptValue().trim() || undefined : undefined)
    else current.resolve(undefined)
  }

  const checkServer = async (): Promise<boolean> => {
    try {
      const health = await api.health()
      setHealthInfo({
        version: health.version,
        url: health.url,
        port: health.port,
        pid: health.pid,
        configDir: health.configDir,
        dataDir: health.dataDir,
      })
      setConnection("connected")
      await refreshProjects()
      toast("success", t("toast.serverConnected"))
      return true
    } catch {
      setConnection("offline")
      toast("error", t("toast.serverOffline"))
      return false
    }
  }

  createEffect(() => {
    let stop: (() => void) | undefined
    void (async () => {
      try {
        const [health, loadedPrefs, projRes] = await Promise.all([
          api.health(),
          api.getPrefs(),
          api.listProjects(),
        ])
        setHealthInfo({
          version: health.version,
          url: health.url,
          port: health.port,
          pid: health.pid,
          configDir: health.configDir,
          dataDir: health.dataDir,
        })
        setPrefs(loadedPrefs)
        setProjects(projRes.projects)
        const initial =
          projRes.projects.find((p) => p.id === loadedPrefs.lastProjectID)?.id ?? projRes.projects[0]?.id
        if (initial) {
          setActiveProjectIDRaw(initial)
          await Promise.all([loadBoard(initial), refreshLive(initial), refreshClaims(initial)])
        }
      } catch (error) {
        setConnection("offline")
        toast("error", t("toast.error"), errorMessage(error))
      }

      stop = subscribeEvents({
        onState: setConnection,
        onBoardChanged: (payload) => {
          const currentEtag = etags()[payload.projectID]
          if (currentEtag === payload.etag) return
          setBoards((prev) => ({ ...prev, [payload.projectID]: payload.board }))
          setEtags((prev) => ({ ...prev, [payload.projectID]: payload.etag }))
          if (payload.source === "disk") {
            toast("default", t("toast.boardAutoReloaded"))
          }
          void refreshLive(payload.projectID)
        },
        onLiveUpdated: (payload) => {
          const pid = payload.projectID ?? activeProjectID()
          if (pid) void refreshLive(pid)
        },
        onTaskCompleted: (payload) => {
          if (!prefs().notify) return
          if (typeof Notification !== "undefined" && Notification.permission === "granted") {
            new Notification(t("notify.done", { title: payload.taskTitle }), {
              body: t("notify.done.body", { project: payload.projectName || "kanban-agent" }),
              tag: `kanban-agent:${payload.taskID}:${payload.updatedAt}`,
            })
          } else {
            toast(
              "default",
              t("notify.done", { title: payload.taskTitle }),
              t("notify.done.body", { project: payload.projectName || "kanban-agent" }),
            )
          }
        },
        onProjectsChanged: (payload) => {
          setProjects(payload.projects)
          const cur = activeProjectID()
          if (cur && !payload.projects.some((p) => p.id === cur)) {
            const next = payload.projects[0]?.id
            setActiveProjectIDRaw(next)
            if (next) void Promise.all([loadBoard(next), refreshLive(next), refreshClaims(next)])
          }
        },
        onPrefsChanged: (next) => setPrefs(next),
        onClaimsUpdated: (payload) => {
          setClaimsMap((prev) => ({ ...prev, [payload.projectID]: payload.claims }))
        },
        onTaskLog: appendTaskLog,
        onTaskRunState: applyTaskRunState,
      })
    })()

    onCleanup(() => stop?.())
  })

  const value: AppContextValue = {
    t,
    locale,
    kanbanMode,
    setKanbanMode,
    projects,
    activeProjectID,
    activeProject,
    setActiveProjectID,
    board,
    etag,
    conflictProjectID,
    live,
    prefs,
    updatePrefs,
    resolvedTheme,
    cycleTheme,
    connection,
    selectedTaskID,
    selectTask: setSelectedTaskID,
    toast,
    confirm,
    prompt,
    select,
    refreshProjects,
    addProject,
    updateProject,
    removeProject,
    loadBoard,
    saveBoard,
    reloadBoard,
    backupBoard,
    syncPush,
    syncPull,
    refreshLive,
    createTask,
    updateTask,
    promoteTodo,
    moveTask,
    archiveTask,
    restoreTask,
    deleteTask,
    saveTaskTemplate,
    deleteTaskTemplate,
    branches: api.listBranches,
    copy,
    commandFor,
    commandForProfile,
    copyWithProfile,
    copyBrief,
    claimFor,
    releaseClaim,
    fetchHarnesses,
    discoverOpenCode,
    dispatchTask,
    dispatchWave,
    taskLogs,
    refreshTaskLogs,
    stopTask,
    openEditor,
    copyCommand,
    copyPrompt,
    openUrl,
    runHandoff,
    dismissConflict: (projectID) => {
      if (conflictProjectID() === projectID) setConflictProjectID(undefined)
    },
    checkServer,
    healthInfo,
  }

  return (
    <AppContext.Provider value={value}>
      {props.children}
      <ToastStack items={toasts()} onDismiss={dismissToast} />
      <Show when={modal()}>
        {(current) => {
          const item = current()
          if (item.kind === "confirm") {
            return (
              <Dialog
                title={item.title}
                description={item.description}
                onClose={() => closeModal(false)}
                footer={
                  <div class="kb-form-footer">
                    <Button variant="ghost" onClick={() => closeModal(false)}>
                      {t("action.cancel")}
                    </Button>
                    <Button variant={item.danger ? "danger" : "contrast"} onClick={() => closeModal(true)}>
                      {item.confirmLabel}
                    </Button>
                  </div>
                }
              >
                <span class="kb-note">{item.description}</span>
              </Dialog>
            )
          }
          if (item.kind === "prompt") {
            return (
              <Dialog
                title={item.title}
                onClose={() => closeModal(false)}
                footer={
                  <div class="kb-form-footer">
                    <Button variant="ghost" onClick={() => closeModal(false)}>
                      {t("action.cancel")}
                    </Button>
                    <Button variant="contrast" onClick={() => closeModal(true)}>
                      {item.submitLabel}
                    </Button>
                  </div>
                }
              >
                <TextInput
                  label={item.title}
                  value={promptValue()}
                  onInput={setPromptValue}
                  onSubmit={() => closeModal(true)}
                  autofocus
                />
              </Dialog>
            )
          }
          return (
            <Dialog title={item.title} description={item.description} onClose={() => closeModal(false)}>
              <div class="kb-choice-list">
                {item.options.map((opt) => (
                  <button
                    type="button"
                    class="kb-choice-item"
                    onClick={() => {
                      setModal(undefined)
                      item.resolve(opt.value)
                    }}
                  >
                    <span class="kb-choice-title">{opt.title}</span>
                    <Show when={opt.description}>
                      <span class="kb-choice-desc">{opt.description}</span>
                    </Show>
                  </button>
                ))}
              </div>
            </Dialog>
          )
        }}
      </Show>
    </AppContext.Provider>
  )
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error("useApp must be used inside AppProvider")
  return ctx
}
