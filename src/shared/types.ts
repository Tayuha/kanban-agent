/** Persisted task board types and live shapes derived from coding agents. */

export type ApprovalStatus =
  | "internal"
  | "waiting_client"
  | "waiting_agency"
  | "changes_requested"
  | "approved"

export type Category = {
  id: string
  name: string
  color: string
  position: number
  wipLimit?: number
}

export type TagRole = "primary" | "auxiliary"

export type Tag = {
  id: string
  name: string
  color: string
  /** Optional role separating primary vs auxiliary tags (defaults to "auxiliary"). */
  role?: TagRole
  /** Optional flag to hide/ignore a tag in client-facing summaries (defaults to true). */
  clientVisible?: boolean
  /** Optional default checklist suggested when a card selects this tag (capped at 30 items). */
  defaultTodos?: readonly string[]
}

export type BrandProfile = {
  name?: string
  subtitle?: string
  logoUrl?: string
  primaryColor?: string
  secondaryColor?: string
  clientName?: string
  footerText?: string
}

export type BrandPreset = BrandProfile & {
  id: string
  label: string
}

export type WorktreeMode = "branch" | "detached"

export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max"

export type DiscoveredOpenCodeModel = {
  id: string
  supportedEfforts?: readonly ReasoningEffort[]
}

export type DiscoveredOpenCodeAgent = {
  id: string
  description?: string
}

export type OpenCodeDiscovery = {
  updatedAt: number
  models: readonly DiscoveredOpenCodeModel[]
  agents: readonly DiscoveredOpenCodeAgent[]
}

export type TodoItem = {
  content: string
  status: "pending" | "in_progress" | "completed"
  completed: boolean
}

export type TodoSummary = {
  items: TodoItem[]
  total: number
  done: number
}

export type TaskLink = {
  label: string
  url: string
}

export type TaskActivityType =
  | "created"
  | "moved"
  | "approval"
  | "archived"
  | "restored"

export type TaskActivityEvent = {
  id: string
  type: TaskActivityType
  at: number
  from?: string
  to?: string
  detail?: string
}

export type TaskRunRecord = {
  id: string
  harness?: string
  model?: string
  startedAt: number
  finishedAt: number
  durationMs: number
  cost: number
  outcome: "idle" | "expired"
}

export type TaskRunState = "running" | "succeeded" | "failed" | "cancelled"

export type TaskLogStream = "stdout" | "stderr"

export type TaskLogLine = {
  stream: TaskLogStream
  line: string
  ts: number
}

export type TaskLastRun = {
  harnessId: string
  model?: string
  agent?: string
  state: TaskRunState
  exitCode?: number | null
  startedAt: number
  finishedAt?: number
}

export type TaskLogsSnapshot = {
  lines: TaskLogLine[]
  lastRun: TaskLastRun | null
}

export type TaskLogEvent = {
  projectId: string
  taskId: string
  stream: TaskLogStream
  line: string
  ts: number
}

export type TaskRunStateEvent = {
  projectId: string
  taskId: string
  state: TaskRunState
  exitCode?: number | null
}

export type AutomationTrigger =
  | "agent_idle_all_todos_done"
  | "all_manual_todos_done"
  | "moved_to_category"

export type BoardAutomationRule = {
  id: string
  enabled: boolean
  trigger: AutomationTrigger
  fromCategoryID?: string
  toCategoryID?: string
  addTagID?: string
  setApprovalStatus?: ApprovalStatus
}

export type Task = {
  id: string
  title: string
  projectID: string
  projectRoot: string
  projectName: string
  /** Optional server identifier preserved from legacy opencode-kanban-desktop boards. */
  serverID?: string
  branch: string
  baseBranch?: string
  worktreePath?: string
  worktreeMode?: WorktreeMode
  /** An existing folder chosen for the task; never removed by kanban-agent. */
  directory?: string
  categoryID: string
  position: number
  tagIDs?: readonly string[]
  /** Optional linked session identifier (legacy or agent-reported). */
  sessionID?: string
  /** Optional harness label (e.g. antigravity, claude-code, opencode, cursor, codex, unsloth). */
  harness?: string
  /** Optional AI model label (e.g. gemini-helium-high, claude-opus-5-6, qwen-4). */
  model?: string
  /** Optional reasoning effort supported by the selected model/provider. */
  effort?: ReasoningEffort
  /** Optional task prompt kept on the card for one-click copy/handoff. */
  prompt?: string
  /** Optional external URL (PR, issue, or remote session link). */
  externalUrl?: string
  /** Optional named external links (capped at 20, each validated with safeExternalUrl). */
  links?: readonly TaskLink[]
  /** Optional lightweight bounded activity timeline (capped at newest 30 entries). */
  activity?: readonly TaskActivityEvent[]
  /** Optional revision label (e.g. R00, R01, As Built). */
  revision?: string
  /** Optional target due date in YYYY-MM-DD format. */
  dueDate?: string
  /** Optional persisted checklist used when no live agent reports todos. */
  manualTodos?: readonly TodoItem[]
  /** Optional IDs of same-project tasks that must reach the final stage first. */
  blockedBy?: readonly string[]
  /** Optional person or team responsible for this task. */
  assignee?: string
  /** Optional approval / review status. */
  approvalStatus?: ApprovalStatus
  /** Optional epoch ms timestamp when the task entered its current column. */
  stageEnteredAt?: number
  /** Optional bounded execution history (capped at newest 30 records). */
  runs?: readonly TaskRunRecord[]
  notes?: string
  createdAt: number
  updatedAt: number
  archived: boolean
  archivedAt?: number
}

export type TaskTemplate = {
  id: string
  name: string
  defaultCategoryID?: string
  tagIDs?: readonly string[]
  notes?: string
  manualTodos?: readonly TodoItem[]
  revision?: string
  assignee?: string
  approvalStatus?: ApprovalStatus
  harness?: string
  model?: string
  prompt?: string
}

export type OverviewProjectRow = {
  project: RegisteredProject
  mode: KanbanMode
  totalTasks: number
  completedStageTasks: number
  pendingTasks: number
  overdueCount: number
  soonCount: number
  blockedCount: number
  runningAgents: number
  checklistDone: number
  checklistTotal: number
  checklistPercent: number
}

export type OverviewAttentionTask = {
  projectID: string
  projectName: string
  mode: KanbanMode
  taskID: string
  title: string
  stageName: string
  revision?: string
  assignee?: string
  dueDate?: string
  dueState?: "overdue" | "soon" | "ok"
  blockedCount: number
  running: boolean
}

export type OverviewSnapshot = {
  projects: OverviewProjectRow[]
  attentionTasks: OverviewAttentionTask[]
  updatedAt: number
}

export type SavedFilterPreset = {
  id: string
  name: string
  query?: string
  tagIDs?: readonly string[]
  runningOnly?: boolean
  overdueOnly?: boolean
  blockedOnly?: boolean
  assignee?: string
}

export type MeetingSnapshot = {
  id: string
  date: string
  label?: string
  completedTaskIDs: readonly string[]
  blockedTaskIDs: readonly string[]
  totalTasks: number
  checklistDone: number
  checklistTotal: number
}

export type Board = {
  version: number
  /** Optional board presentation mode ("full" git+agents or "simple" engineering/architecture). */
  mode?: KanbanMode
  /** The project's tags. */
  tags?: readonly Tag[]
  /** Independent tag sets keyed by project id (accepted from legacy multi-project files). */
  tagsByProject?: Readonly<Record<string, readonly Tag[]>>
  /** The project's columns. */
  categories: readonly Category[]
  /** Independent column sets keyed by project id (accepted from legacy multi-project files). */
  categoriesByProject?: Readonly<Record<string, readonly Category[]>>
  /** Optional declarative board automation rules (capped at 50 rules). */
  automations?: readonly BoardAutomationRule[]
  /** Optional reusable task templates (capped at 50 per board). */
  taskTemplates?: readonly TaskTemplate[]
  /** Optional saved filter presets (capped at 20 per board). */
  savedFilters?: readonly SavedFilterPreset[]
  /** Optional lightweight meeting milestones for progress diffing (capped at 20 per board). */
  meetingSnapshots?: readonly MeetingSnapshot[]
  /** Optional customizable brand identity for client-facing summaries and PDF reports. */
  brandProfile?: BrandProfile
  tasks: readonly Task[]
}

/** Every project folder owns one board, keyed by its canonical project root. */
export type BoardMap = Readonly<Record<string, Board>>

export type BoardView = "board" | "schedule" | "overview" | "detail" | "archive" | "help"
export type BoardGroupBy = "none" | "primaryTag" | "assignee"
export type Alignment = "fit" | "scroll"
export type Density = "comfortable" | "compact"
export type ThemeMode = "system" | "light" | "dark"
export type HandoffEditor = "vscode" | "cursor" | "zed" | "custom"
export type HandoffAction = "editor" | "copy-command" | "copy-prompt" | "url"
export type KanbanMode = "full" | "simple"
export type BoardPreset = "default" | "architecture" | "engineering" | "multidisciplinary"
export type Locale = "en" | "pt-BR"
export type LocalePref = "auto" | Locale

export type ExecutionProfile = {
  id: string
  name: string
  harness: string
  model?: string
  effort?: ReasoningEffort
  /** Optional user-defined effort levels for custom/new models and providers. */
  supportedEfforts?: readonly ReasoningEffort[]
  commandTemplate?: string
  editor?: HandoffEditor
}

export type TaskClaim = {
  taskID: string
  projectID: string
  owner: string
  harness?: string
  model?: string
  claimedAt: number
  expiresAt: number
}

export type WebhookKind = "generic" | "discord" | "slack"

export type WebhookEvent = "agent_idle" | "moved_to_qa" | "task_completed"

export type WebhookTarget = {
  id: string
  name: string
  url: string
  kind: WebhookKind
  events: readonly WebhookEvent[]
  enabled: boolean
}

export type Prefs = {
  view: BoardView
  groupBy?: BoardGroupBy
  alignment: Alignment
  columnWidth: number
  density: Density
  theme: ThemeMode
  locale: LocalePref
  defaultKanbanMode: KanbanMode
  tourCompleted: boolean
  notify: boolean
  defaultCategoryID?: string
  initialPrompt: string
  defaultWorktreeMode: WorktreeMode
  defaultHarness: string
  defaultModel: string
  defaultEffort?: ReasoningEffort
  handoffEditor: HandoffEditor
  handoffCustomUri?: string
  handoffCommandTemplate: string
  defaultHandoffAction: HandoffAction
  executionProfiles?: readonly ExecutionProfile[]
  discoveredOpenCode?: OpenCodeDiscovery
  /** Reusable brand identities saved across projects (capped at 20). */
  brandPresets?: readonly BrandPreset[]
  /** Optional outbound webhook targets (capped at 10, strict URL validation). */
  webhooks?: readonly WebhookTarget[]
  worktreeBaseDir?: string
  /** Optional local folder mirrored by a cloud drive (Drive, OneDrive, Dropbox, Syncthing). */
  syncDir?: string
  lastProjectID?: string
  lastBoardKey?: string
}

export type ProjectRow = {
  id: string
  name: string
  root: string
}

export type RegisteredProject = ProjectRow & {
  isGitRepo: boolean
  hasBoardFile: boolean
  kanbanMode?: KanbanMode
  defaultWorktreeMode?: WorktreeMode
  defaultHarness?: string
  defaultModel?: string
  worktreeBaseDir?: string
  addedAt: number
}

/** A session reduced to the fields a board reads, kept completely SDK-free. */
export type SessionRow = {
  id: string
  parentID?: string
  projectID: string
  directory: string
  title?: string
  cost: number
  updated: number
  running: boolean
}

export type TaskStatus = "none" | "idle" | "running"

export type SubagentLive = {
  id: string
  title: string
  status: TaskStatus
  cost: number
  updated: number
  todos?: TodoSummary
}

export type LiveTask = {
  taskID: string
  status: TaskStatus
  harness?: string
  model?: string
  sessionID?: string
  sessionTitle?: string
  sessionUpdated?: number
  cost: number
  subagents: SubagentLive[]
  runningSubagents: number
  todos?: TodoSummary
  updatedAt: number
}

export type LiveSnapshot = {
  tasks: Record<string, LiveTask>
  updatedAt: number
}

export type VcsFile = {
  file: string
  status: "added" | "deleted" | "modified" | "untracked"
  additions: number
  deletions: number
}

export type VcsSummary = {
  branch?: string
  base?: string
  files: VcsFile[]
  additions: number
  deletions: number
}

export type VcsDiff = {
  file?: string
  diff: string
  truncated: boolean
  bytes: number
  maxBytes: number
  untracked?: boolean
}

export type AgentEventInput = {
  status: TaskStatus
  taskId?: string
  projectId?: string
  cwd?: string
  harness?: string
  model?: string
  effort?: string
  sessionId?: string
  sessionTitle?: string
  pid?: number
  cost?: number
  todos?: readonly unknown[]
  subagents?: readonly {
    id: string
    title?: string
    status?: TaskStatus
    cost?: number
    updated?: number
    todos?: readonly unknown[]
  }[]
  ttlMs?: number
}

export function emptyTodo(): TodoSummary {
  return { items: [], total: 0, done: 0 }
}
