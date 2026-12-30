import type { ImportMode, RemapImportedBoardResult } from "../shared/boards.ts"
import type {
  Board,
  BoardPreset,
  KanbanMode,
  LiveSnapshot,
  OpenCodeDiscovery,
  OverviewSnapshot,
  Prefs,
  ReasoningEffort,
  RegisteredProject,
  Task,
  TaskClaim,
  TaskLastRun,
  TaskLogEvent,
  TaskLogLine,
  TaskRunStateEvent,
  VcsDiff,
  VcsSummary,
  WorktreeMode,
} from "../shared/types.ts"

export type SyncPushResult = {
  ok: true
  projectID: string
  syncDir: string
  fileName: string
  path: string
  bytes: number
  tasks: number
  updatedAt: number
}

export type SyncPullResult = {
  ok: true
  projectID: string
  mode: ImportMode
  syncDir: string
  fileName: string
  sourcePath: string
  path: string
  backupPath: string
  board: Board
  remappedFrom: RemapImportedBoardResult["remappedFrom"]
  stats: RemapImportedBoardResult["stats"]
  updatedAt: number
  etag: string
}

export type BranchList = {
  isRepo: boolean
  branches: string[]
  base?: string
  current?: string
}

export type DispatchMode = "terminal" | "headless"

export type HarnessAgentOption = {
  id: string
  label: string
  kind: "profile" | "agent" | "model"
  source: "profile" | "local" | "preset"
  agent?: string
  model?: string
  effort?: ReasoningEffort
  supportedEfforts?: readonly ReasoningEffort[]
  profileId?: string
  description?: string
}

export type HarnessCapabilities = {
  terminal: boolean
  headless: boolean
  supportsAgent: boolean
  supportsModel: boolean
}

export type HarnessInfo = {
  id: string
  name: string
  detected: boolean
  status: "installed" | "outdated" | "not_installed" | "not_detected"
  binaryPath?: string
  configPath: string
  capabilities: HarnessCapabilities
  profiles: HarnessAgentOption[]
  agents: HarnessAgentOption[]
  models: HarnessAgentOption[]
}

export type DispatchTaskPayload = {
  harnessId: string
  mode?: DispatchMode
  model?: string
  effort?: ReasoningEffort
  agent?: string
  profileId?: string
  prompt?: string
  dryRun?: boolean
  allowBlocked?: boolean
}

export type DispatchResult = {
  ok: boolean
  harnessId: string
  harnessName: string
  mode: DispatchMode
  command: string
  args: string[]
  cwd: string
  dryRun: boolean
  pid?: number
  model?: string
  effort?: ReasoningEffort
  agent?: string
  profileId?: string
  warning?: string
}

export type DispatchWavePayload = {
  harnessId: string
  mode?: DispatchMode
  model?: string
  agent?: string
  limit: number
  categoryId?: string
  tagIds?: string[]
  createWorktrees?: boolean
  dryRun?: boolean
}

export type DispatchWaveItem = {
  taskId: string
  title?: string
  started: boolean
  worktreePath?: string
  error?: string
}

export type DispatchWaveResult = {
  ok: boolean
  dryRun: boolean
  limit: number
  results: DispatchWaveItem[]
}

export type TaskLogsResponse = {
  projectId: string
  taskId: string
  lines: TaskLogLine[]
  lastRun: TaskLastRun | null
  active?: boolean
}

export type StopTaskResult = {
  ok: boolean
  taskId: string
  stopped: boolean
  kind?: "process" | "live" | "none"
  clearedLive?: boolean
}

export type TaskDiffResponse = VcsDiff & {
  projectId: string
  taskId: string
}

export type GitHubIssue = {
  number: number
  title: string
  url: string
  labels: string[]
  state: string
  assignees: string[]
}

export type GitHubIssuesResponse = {
  available: boolean
  authenticated: boolean
  issues: GitHubIssue[]
  message?: string
}

export type GitHubImportResponse = {
  available: boolean
  authenticated: boolean
  imported: number
  skipped: number
  tasks: Task[]
  message?: string
  board?: Board
  etag?: string
}

export class ApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly data?: Record<string, unknown>

  constructor(message: string, status: number, code?: string, data?: Record<string, unknown>) {
    super(message)
    this.name = "ApiError"
    this.status = status
    this.code = code
    this.data = data
  }
}

async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: {
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  })
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    throw new ApiError(
      typeof data.error === "string" ? data.error : `HTTP ${res.status}`,
      res.status,
      typeof data.code === "string" ? data.code : undefined,
      data,
    )
  }
  return data as T
}

export const api = {
  health: () =>
    requestJson<{
      ok: boolean
      version: string
      url?: string
      port?: number
      pid?: number
      configDir: string
      dataDir: string
    }>("/api/health"),

  listProjects: () => requestJson<{ projects: RegisteredProject[] }>("/api/projects"),

  addProject: (
    path: string,
    name?: string,
    options?: { kanbanMode?: KanbanMode; preset?: BoardPreset },
  ) =>
    requestJson<{ project: RegisteredProject; created: boolean }>("/api/projects", {
      method: "POST",
      body: JSON.stringify({
        path,
        name,
        ...(options?.kanbanMode !== undefined ? { kanbanMode: options.kanbanMode } : {}),
        ...(options?.preset !== undefined ? { preset: options.preset } : {}),
      }),
    }),

  updateProject: (id: string, patch: { name?: string; kanbanMode?: KanbanMode }) =>
    requestJson<{ project: RegisteredProject }>(`/api/projects/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  removeProject: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE" }),

  getPrefs: () => requestJson<Prefs>("/api/prefs"),

  updatePrefs: (patch: Partial<Prefs>) =>
    requestJson<Prefs>("/api/prefs", { method: "PUT", body: JSON.stringify(patch) }),

  testWebhook: (id: string) =>
    requestJson<{ ok: boolean; status?: number }>("/api/webhooks/test", {
      method: "POST",
      body: JSON.stringify({ id }),
    }),

  getBoard: (projectID: string) =>
    requestJson<{ projectID: string; board: Board; etag: string; exists: boolean }>(
      `/api/projects/${encodeURIComponent(projectID)}/board`,
    ),

  saveBoard: (projectID: string, board: Board, ifMatch?: string, force = false) =>
    requestJson<{ projectID: string; board: Board; etag: string; path: string; backupPath?: string }>(
      `/api/projects/${encodeURIComponent(projectID)}/board`,
      {
        method: "PUT",
        headers: ifMatch && !force ? { "If-Match": ifMatch } : {},
        body: JSON.stringify({ board, force }),
      },
    ),

  backupBoard: (projectID: string, board: Board) =>
    requestJson<{ path: string }>(`/api/projects/${encodeURIComponent(projectID)}/board/backup`, {
      method: "POST",
      body: JSON.stringify({ board }),
    }),

  syncPush: (projectID: string, syncDir?: string) =>
    requestJson<SyncPushResult>(`/api/projects/${encodeURIComponent(projectID)}/sync/push`, {
      method: "POST",
      body: JSON.stringify(syncDir?.trim() ? { syncDir: syncDir.trim() } : {}),
    }),

  syncPull: (projectID: string, mode: ImportMode = "merge", syncDir?: string) =>
    requestJson<SyncPullResult>(`/api/projects/${encodeURIComponent(projectID)}/sync/pull`, {
      method: "POST",
      body: JSON.stringify({
        mode,
        ...(syncDir?.trim() ? { syncDir: syncDir.trim() } : {}),
      }),
    }),

  reloadBoard: (projectID: string, currentBoard: Board, backup = true) =>
    requestJson<{ projectID: string; board: Board; etag: string; exists: boolean }>(
      `/api/projects/${encodeURIComponent(projectID)}/board/reload`,
      {
        method: "POST",
        body: JSON.stringify({ currentBoard, backup }),
      },
    ),

  listBranches: (projectID: string) =>
    requestJson<BranchList>(`/api/projects/${encodeURIComponent(projectID)}/vcs/branches`),

  vcsChanges: (projectID: string, taskId: string) =>
    requestJson<{ summary: VcsSummary | null }>(
      `/api/projects/${encodeURIComponent(projectID)}/vcs/changes?taskId=${encodeURIComponent(taskId)}`,
    ),

  createWorktree: (
    projectID: string,
    input: { branch: string; baseBranch?: string; mode: WorktreeMode; attachExisting?: boolean },
  ) =>
    requestJson<{ worktreePath: string; branch: string; mode: WorktreeMode; baseBranch?: string }>(
      `/api/projects/${encodeURIComponent(projectID)}/worktrees`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),

  removeWorktree: (projectID: string, input: { worktreePath?: string; taskId?: string; force?: boolean }) =>
    requestJson<{ ok: boolean }>(`/api/projects/${encodeURIComponent(projectID)}/worktrees`, {
      method: "DELETE",
      body: JSON.stringify(input),
    }),

  getLive: (projectID: string) =>
    requestJson<LiveSnapshot>(`/api/live?projectId=${encodeURIComponent(projectID)}`),

  getOverview: () => requestJson<OverviewSnapshot>("/api/overview"),

  listClaims: (projectID: string) =>
    requestJson<{ claims: TaskClaim[] }>(
      `/api/projects/${encodeURIComponent(projectID)}/claims`,
    ),

  releaseClaim: (projectID: string, taskId: string, owner?: string) =>
    requestJson<{ released: boolean }>(
      `/api/projects/${encodeURIComponent(projectID)}/claims/${encodeURIComponent(taskId)}/release`,
      {
        method: "POST",
        body: JSON.stringify(owner ? { owner } : {}),
      },
    ),

  fetchHarnesses: (projectID?: string) =>
    requestJson<{ harnesses: HarnessInfo[] }>(
      projectID
        ? `/api/harnesses?projectId=${encodeURIComponent(projectID)}`
        : "/api/harnesses",
    ),

  discoverOpenCode: (projectID?: string) =>
    requestJson<OpenCodeDiscovery>("/api/harnesses/opencode/discover", {
      method: "POST",
      body: JSON.stringify(projectID ? { projectId: projectID } : {}),
    }),

  dispatchTask: (projectID: string, taskId: string, payload: DispatchTaskPayload) =>
    requestJson<DispatchResult>(
      `/api/projects/${encodeURIComponent(projectID)}/tasks/${encodeURIComponent(taskId)}/dispatch`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),

  dispatchWave: (projectID: string, payload: DispatchWavePayload) =>
    requestJson<DispatchWaveResult>(
      `/api/projects/${encodeURIComponent(projectID)}/dispatch-wave`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),

  getTaskLogs: (projectID: string, taskId: string) =>
    requestJson<TaskLogsResponse>(
      `/api/projects/${encodeURIComponent(projectID)}/tasks/${encodeURIComponent(taskId)}/logs`,
    ),

  getTaskDiff: (projectID: string, taskId: string, file?: string) =>
    requestJson<TaskDiffResponse>(
      `/api/projects/${encodeURIComponent(projectID)}/tasks/${encodeURIComponent(taskId)}/diff${
        file ? `?file=${encodeURIComponent(file)}` : ""
      }`,
    ),

  stopTask: (projectID: string, taskId: string) =>
    requestJson<StopTaskResult>(
      `/api/projects/${encodeURIComponent(projectID)}/tasks/${encodeURIComponent(taskId)}/stop`,
      { method: "POST" },
    ),

  listGitHubIssues: (projectID: string, options?: { limit?: number; state?: string }) => {
    const params = new URLSearchParams()
    if (options?.limit !== undefined) params.set("limit", String(options.limit))
    if (options?.state) params.set("state", options.state)
    const query = params.toString()
    return requestJson<GitHubIssuesResponse>(
      `/api/projects/${encodeURIComponent(projectID)}/github/issues${query ? `?${query}` : ""}`,
    )
  },

  importGitHubIssues: (
    projectID: string,
    input: { numbers?: number[]; state?: string; limit?: number } = {},
  ) =>
    requestJson<GitHubImportResponse>(
      `/api/projects/${encodeURIComponent(projectID)}/github/import`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),
}

export type ConnectionState = "connected" | "reconnecting" | "offline"

export type SseHandlers = {
  onState(state: ConnectionState): void
  onBoardChanged(payload: { projectID: string; etag: string; board: Board; source: string }): void
  onLiveUpdated(payload: { projectID?: string; taskID?: string; updatedAt: number }): void
  onTaskCompleted(payload: {
    projectID: string
    projectName: string
    taskID: string
    taskTitle: string
    harness?: string
    updatedAt: number
  }): void
  onProjectsChanged(payload: { projects: RegisteredProject[] }): void
  onPrefsChanged(prefs: Prefs): void
  onClaimsUpdated?: (payload: { projectID: string; claims: TaskClaim[] }) => void
  onTaskLog?: (payload: TaskLogEvent) => void
  onTaskRunState?: (payload: TaskRunStateEvent) => void
}

export function subscribeEvents(handlers: SseHandlers): () => void {
  let source: EventSource | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let closed = false

  const connect = () => {
    if (closed) return
    source = new EventSource("/api/events", { withCredentials: true })

    source.onopen = () => {
      handlers.onState("connected")
    }
    source.addEventListener("connected", () => {
      handlers.onState("connected")
    })
    source.addEventListener("board.changed", (event) => {
      try {
        handlers.onBoardChanged(JSON.parse((event as MessageEvent<string>).data))
      } catch {
        // Ignore malformed payloads
      }
    })
    source.addEventListener("live.updated", (event) => {
      try {
        handlers.onLiveUpdated(JSON.parse((event as MessageEvent<string>).data))
      } catch {
        // Ignore malformed payloads
      }
    })
    source.addEventListener("task.completed", (event) => {
      try {
        handlers.onTaskCompleted(JSON.parse((event as MessageEvent<string>).data))
      } catch {
        // Ignore malformed payloads
      }
    })
    source.addEventListener("projects.changed", (event) => {
      try {
        handlers.onProjectsChanged(JSON.parse((event as MessageEvent<string>).data))
      } catch {
        // Ignore malformed payloads
      }
    })
    source.addEventListener("prefs.changed", (event) => {
      try {
        handlers.onPrefsChanged(JSON.parse((event as MessageEvent<string>).data))
      } catch {
        // Ignore malformed payloads
      }
    })
    source.addEventListener("claims.updated", (event) => {
      try {
        handlers.onClaimsUpdated?.(JSON.parse((event as MessageEvent<string>).data))
      } catch {
        // Ignore malformed payloads
      }
    })
    source.addEventListener("task.log", (event) => {
      try {
        handlers.onTaskLog?.(JSON.parse((event as MessageEvent<string>).data))
      } catch {
        // Ignore malformed payloads
      }
    })
    source.addEventListener("task.run_state", (event) => {
      try {
        handlers.onTaskRunState?.(JSON.parse((event as MessageEvent<string>).data))
      } catch {
        // Ignore malformed payloads
      }
    })
    source.onerror = () => {
      if (closed) return
      source?.close()
      source = undefined
      handlers.onState("reconnecting")
      if (!retryTimer) {
        retryTimer = setTimeout(() => {
          retryTimer = undefined
          connect()
        }, 2000)
      }
    }
  }

  connect()
  return () => {
    closed = true
    if (retryTimer) clearTimeout(retryTimer)
    source?.close()
  }
}
