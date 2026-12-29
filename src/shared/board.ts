import { normalizeReasoningEffort } from "./effort.ts"
import { safeExternalUrl } from "./handoff.ts"
import type {
  ApprovalStatus,
  AutomationTrigger,
  Board,
  BoardAutomationRule,
  BoardGroupBy,
  BoardPreset,
  BrandProfile,
  Category,
  KanbanMode,
  Locale,
  MeetingSnapshot,
  Prefs,
  ReasoningEffort,
  RegisteredProject,
  SavedFilterPreset,
  Tag,
  TagRole,
  Task,
  TaskActivityEvent,
  TaskActivityType,
  TaskLink,
  TaskRunRecord,
  TaskTemplate,
  TodoItem,
  WorktreeMode,
} from "./types.ts"

export const BOARD_VERSION = 1
export const MAX_TASK_RUNS = 30
export const MAX_TASK_LINKS = 20
export const MAX_TASK_ACTIVITY = 30
export const MAX_BOARD_AUTOMATIONS = 50
export const MAX_TASK_TEMPLATES = 50
export const MAX_SAVED_FILTERS = 20
export const MAX_MEETING_SNAPSHOTS = 20
export const MAX_TAG_DEFAULT_TODOS = 30

export const COLORS = [
  "#5b8def",
  "#c47f2c",
  "#8b5cf6",
  "#2f9e6e",
  "#d05c5c",
  "#3f9aa8",
  "#b05c9e",
  "#7a8699",
]

export const DEFAULT_CATEGORIES: Category[] = [
  { id: "todo", name: "Todo", color: COLORS[0]!, position: 0 },
  { id: "in-progress", name: "In progress", color: COLORS[1]!, position: 1 },
  { id: "done", name: "Done", color: COLORS[3]!, position: 2 },
]

export const DEFAULT_COMMAND_TEMPLATE = "cd {{dir}} && {{harness}} {{prompt}}"

export const DEFAULT_PREFS: Prefs = {
  view: "board",
  alignment: "fit",
  columnWidth: 280,
  density: "comfortable",
  theme: "system",
  locale: "auto",
  defaultKanbanMode: "full",
  tourCompleted: false,
  notify: true,
  initialPrompt: "",
  defaultWorktreeMode: "branch",
  defaultHarness: "",
  defaultModel: "",
  handoffEditor: "vscode",
  handoffCommandTemplate: DEFAULT_COMMAND_TEMPLATE,
  defaultHandoffAction: "copy-command",
}

const ADJECTIVES = [
  "amber",
  "brave",
  "calm",
  "eager",
  "fuzzy",
  "gentle",
  "happy",
  "keen",
  "lively",
  "mellow",
  "nimble",
  "proud",
  "quiet",
  "rapid",
  "sunny",
  "tidy",
  "vivid",
  "witty",
]

const NOUNS = [
  "otter",
  "falcon",
  "harbor",
  "lens",
  "meadow",
  "comet",
  "panda",
  "quartz",
  "river",
  "saddle",
  "timber",
  "violin",
  "willow",
  "zebra",
  "anchor",
  "beacon",
  "cinder",
  "drift",
]

const HEX_COLOR = /^#[0-9a-f]{6}$/i

/** Keeps a stored or hand-edited color from reaching a style attribute unvalidated. */
export function safeColor(value: unknown, fallback: string): string {
  return typeof value === "string" && HEX_COLOR.test(value) ? value : fallback
}

export function newID(prefix: string): string {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (uuid) return `${prefix}_${uuid}`
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

function randomInt(max: number): number {
  const crypto = globalThis.crypto
  if (crypto?.getRandomValues) {
    const bytes = new Uint32Array(1)
    crypto.getRandomValues(bytes)
    return bytes[0]! % max
  }
  return Math.floor(Math.random() * max)
}

/** A branch that is readable in a worktree list and unique enough to avoid collisions. */
export function generateBranch(prefix = "feature"): string {
  const adjective = ADJECTIVES[randomInt(ADJECTIVES.length)]!
  const noun = NOUNS[randomInt(NOUNS.length)]!
  const suffix = String(randomInt(1000)).padStart(3, "0")
  return `${prefix}/${adjective}-${noun}-${suffix}`
}

/** Conservative git branch validation, enough to catch the mistakes the dialog can make. */
export function validateBranch(branch: string): string | undefined {
  const value = branch.trim()
  if (!value) return "branch-required"
  if (value.startsWith("-")) return "branch-leading-dash"
  if (value.includes("..")) return "branch-double-dot"
  if (value.endsWith(".lock")) return "branch-lock"
  if (value.endsWith("/") || value.startsWith("/")) return "branch-slash"
  if (/[\s~^:?*[\\\x00-\x1f\x7f]/.test(value)) return "branch-invalid"
  if (value === "@") return "branch-invalid"
  return undefined
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function normalizeWorktreeMode(value: unknown): WorktreeMode | undefined {
  return value === "branch" || value === "detached" ? value : undefined
}

export const VALID_APPROVAL_STATUSES: readonly ApprovalStatus[] = [
  "internal",
  "waiting_client",
  "waiting_agency",
  "changes_requested",
  "approved",
]

export function normalizeApprovalStatus(value: unknown): ApprovalStatus | undefined {
  return typeof value === "string" && (VALID_APPROVAL_STATUSES as readonly string[]).includes(value)
    ? (value as ApprovalStatus)
    : undefined
}

export function normalizeWipLimit(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    return undefined
  }
  if (value < 1 || value > 999) return undefined
  return value
}

export const VALID_AUTOMATION_TRIGGERS: readonly AutomationTrigger[] = [
  "agent_idle_all_todos_done",
  "all_manual_todos_done",
  "moved_to_category",
]

export function normalizeAutomationTrigger(value: unknown): AutomationTrigger | undefined {
  return typeof value === "string" && (VALID_AUTOMATION_TRIGGERS as readonly string[]).includes(value)
    ? (value as AutomationTrigger)
    : undefined
}

function normalizeTaskRun(raw: unknown): TaskRunRecord | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw.id !== "string") return undefined
  const id = raw.id.trim()
  if (!id) return undefined
  const outcome = raw.outcome === "idle" || raw.outcome === "expired" ? raw.outcome : undefined
  if (!outcome) return undefined
  if (typeof raw.startedAt !== "number" || !Number.isFinite(raw.startedAt) || raw.startedAt < 0) return undefined
  if (typeof raw.finishedAt !== "number" || !Number.isFinite(raw.finishedAt) || raw.finishedAt < 0) return undefined
  if (typeof raw.durationMs !== "number" || !Number.isFinite(raw.durationMs) || raw.durationMs < 0) return undefined
  if (typeof raw.cost !== "number" || !Number.isFinite(raw.cost) || raw.cost < 0) return undefined
  const harness = typeof raw.harness === "string" && raw.harness.trim() ? raw.harness.trim() : undefined
  const model = typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : undefined
  return {
    id,
    ...(harness ? { harness } : {}),
    ...(model ? { model } : {}),
    startedAt: raw.startedAt,
    finishedAt: raw.finishedAt,
    durationMs: raw.durationMs,
    cost: raw.cost,
    outcome,
  }
}

function defaultLinkLabel(safeUrl: string): string {
  try {
    const parsed = new URL(safeUrl)
    return parsed.hostname || safeUrl.slice(0, 80)
  } catch {
    return safeUrl.slice(0, 80)
  }
}

export function normalizeTaskLink(raw: unknown): TaskLink | undefined {
  if (!isRecord(raw) || typeof raw.url !== "string") return undefined
  const url = safeExternalUrl(raw.url)
  if (!url) return undefined
  const label = typeof raw.label === "string" ? raw.label.trim().slice(0, 80) : ""
  return {
    label: label || defaultLinkLabel(url),
    url,
  }
}

export function normalizeTaskLinks(value: unknown): TaskLink[] | undefined {
  if (!Array.isArray(value)) return undefined
  const links: TaskLink[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    const link = normalizeTaskLink(raw)
    if (!link || seen.has(link.url)) continue
    seen.add(link.url)
    links.push(link)
    if (links.length >= MAX_TASK_LINKS) break
  }
  return links.length > 0 ? links : undefined
}

/** Returns all safe external links for a task, combining legacy `externalUrl` with `links`. */
export function taskLinks(task: Pick<Task, "externalUrl" | "links">): TaskLink[] {
  const result: TaskLink[] = []
  const seen = new Set<string>()
  const legacyUrl = safeExternalUrl(task.externalUrl)
  if (legacyUrl) {
    seen.add(legacyUrl)
    result.push({ label: defaultLinkLabel(legacyUrl), url: legacyUrl })
  }
  for (const raw of task.links ?? []) {
    const link = normalizeTaskLink(raw)
    if (!link || seen.has(link.url)) continue
    seen.add(link.url)
    result.push(link)
    if (result.length >= MAX_TASK_LINKS) break
  }
  return result
}

export const VALID_TASK_ACTIVITY_TYPES: readonly TaskActivityType[] = [
  "created",
  "moved",
  "approval",
  "archived",
  "restored",
]

export function normalizeTaskActivityType(value: unknown): TaskActivityType | undefined {
  return typeof value === "string" && (VALID_TASK_ACTIVITY_TYPES as readonly string[]).includes(value)
    ? (value as TaskActivityType)
    : undefined
}

function normalizeTaskActivityEvent(raw: unknown): TaskActivityEvent | undefined {
  if (!isRecord(raw) || typeof raw.id !== "string") return undefined
  const id = raw.id.trim()
  if (!id) return undefined
  const type = normalizeTaskActivityType(raw.type)
  if (!type) return undefined
  if (typeof raw.at !== "number" || !Number.isFinite(raw.at) || raw.at < 0) return undefined
  const from = typeof raw.from === "string" && raw.from.trim() ? raw.from.trim().slice(0, 120) : undefined
  const to = typeof raw.to === "string" && raw.to.trim() ? raw.to.trim().slice(0, 120) : undefined
  const detail = typeof raw.detail === "string" && raw.detail.trim() ? raw.detail.trim().slice(0, 200) : undefined
  return {
    id,
    type,
    at: raw.at,
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(detail ? { detail } : {}),
  }
}

export function normalizeTaskActivity(value: unknown): TaskActivityEvent[] | undefined {
  if (!Array.isArray(value)) return undefined
  const events: TaskActivityEvent[] = []
  for (const raw of value) {
    const event = normalizeTaskActivityEvent(raw)
    if (event) events.push(event)
  }
  if (events.length === 0) return undefined
  return events.length > MAX_TASK_ACTIVITY ? events.slice(-MAX_TASK_ACTIVITY) : events
}

function makeActivityEvent(
  type: TaskActivityType,
  at: number,
  extra?: { id?: string; from?: string; to?: string; detail?: string },
): TaskActivityEvent {
  const from = extra?.from?.trim() ? extra.from.trim().slice(0, 120) : undefined
  const to = extra?.to?.trim() ? extra.to.trim().slice(0, 120) : undefined
  const detail = extra?.detail?.trim() ? extra.detail.trim().slice(0, 200) : undefined
  return {
    id: extra?.id?.trim() || newID("act"),
    type,
    at,
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(detail ? { detail } : {}),
  }
}

function pushActivity(
  existing: readonly TaskActivityEvent[] | undefined,
  event: TaskActivityEvent,
): TaskActivityEvent[] {
  const next = [...(existing ?? []), event]
  return next.length > MAX_TASK_ACTIVITY ? next.slice(-MAX_TASK_ACTIVITY) : next
}

/** Appends a bounded activity event to a task (capped at newest MAX_TASK_ACTIVITY entries). */
export function appendTaskActivity(
  board: Board,
  taskID: string,
  event: Omit<TaskActivityEvent, "id" | "at"> & { id?: string; at?: number },
  now = Date.now(),
): Board {
  if (!board.tasks.some((task) => task.id === taskID)) return board
  const candidate = normalizeTaskActivityEvent({
    ...event,
    id: event.id?.trim() || newID("act"),
    at: event.at ?? now,
  })
  if (!candidate) return board
  return {
    ...board,
    tasks: board.tasks.map((task) =>
      task.id === taskID
        ? {
            ...task,
            activity: pushActivity(task.activity, candidate),
            updatedAt: now,
          }
        : task,
    ),
  }
}

function normalizeTaskRuns(value: unknown): TaskRunRecord[] | undefined {
  if (!Array.isArray(value)) return undefined
  const runs: TaskRunRecord[] = []
  for (const raw of value) {
    const record = normalizeTaskRun(raw)
    if (record) runs.push(record)
  }
  if (runs.length === 0) return undefined
  return runs.length > MAX_TASK_RUNS ? runs.slice(-MAX_TASK_RUNS) : runs
}

function normalizeAutomationRule(raw: unknown): BoardAutomationRule | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw.id !== "string") return undefined
  const id = raw.id.trim()
  if (!id) return undefined
  const trigger = normalizeAutomationTrigger(raw.trigger)
  if (!trigger) return undefined
  const enabled = raw.enabled === true
  const fromCategoryID =
    typeof raw.fromCategoryID === "string" && raw.fromCategoryID.trim() ? raw.fromCategoryID.trim() : undefined
  const toCategoryID =
    typeof raw.toCategoryID === "string" && raw.toCategoryID.trim() ? raw.toCategoryID.trim() : undefined
  const addTagID = typeof raw.addTagID === "string" && raw.addTagID.trim() ? raw.addTagID.trim() : undefined
  const setApprovalStatus = normalizeApprovalStatus(raw.setApprovalStatus)
  return {
    id,
    enabled,
    trigger,
    ...(fromCategoryID ? { fromCategoryID } : {}),
    ...(toCategoryID ? { toCategoryID } : {}),
    ...(addTagID ? { addTagID } : {}),
    ...(setApprovalStatus ? { setApprovalStatus } : {}),
  }
}

function normalizeAutomations(value: unknown): BoardAutomationRule[] | undefined {
  if (!Array.isArray(value)) return undefined
  const rules: BoardAutomationRule[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    const rule = normalizeAutomationRule(raw)
    if (!rule || seen.has(rule.id)) continue
    seen.add(rule.id)
    rules.push(rule)
    if (rules.length >= MAX_BOARD_AUTOMATIONS) break
  }
  return rules.length > 0 ? rules : undefined
}

/** Appends a run record to a task's history, keeping the newest MAX_TASK_RUNS entries. */
export function appendTaskRun(board: Board, taskID: string, run: TaskRunRecord, now = Date.now()): Board {
  const validRun = normalizeTaskRun(run)
  if (!validRun) return board
  if (!board.tasks.some((task) => task.id === taskID)) return board
  return {
    ...board,
    tasks: board.tasks.map((task) => {
      if (task.id !== taskID) return task
      const nextRuns = [...(task.runs ?? []), validRun].slice(-MAX_TASK_RUNS)
      return {
        ...task,
        runs: nextRuns,
        updatedAt: now,
      }
    }),
  }
}

/** Adds a declarative automation rule to the board (capped at MAX_BOARD_AUTOMATIONS). */
export function addAutomation(
  board: Board,
  rule: Omit<BoardAutomationRule, "id"> & { id?: string },
): Board {
  const current = board.automations ?? []
  if (current.length >= MAX_BOARD_AUTOMATIONS) return board
  const candidate = normalizeAutomationRule({
    ...rule,
    id: rule.id?.trim() || newID("auto"),
  })
  if (!candidate) return board
  if (current.some((item) => item.id === candidate.id)) return board
  return {
    ...board,
    automations: [...current, candidate],
  }
}

/** Enables or disables an existing automation rule. */
export function toggleAutomation(board: Board, ruleID: string, enabled: boolean): Board {
  const current = board.automations
  if (!current || current.length === 0) return board
  let changed = false
  const next = current.map((rule) => {
    if (rule.id !== ruleID) return rule
    if (rule.enabled === enabled) return rule
    changed = true
    return { ...rule, enabled }
  })
  return changed ? { ...board, automations: next } : board
}

/** Deletes an automation rule, omitting `board.automations` when none remain. */
export function deleteAutomation(board: Board, ruleID: string): Board {
  const current = board.automations
  if (!current || current.length === 0) return board
  const next = current.filter((rule) => rule.id !== ruleID)
  if (next.length === current.length) return board
  if (next.length === 0) {
    const { automations: _removed, ...rest } = board
    return rest
  }
  return { ...board, automations: next }
}

function normalizeTaskTemplate(raw: unknown): TaskTemplate | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw.id !== "string" || typeof raw.name !== "string") return undefined
  const id = raw.id.trim()
  const name = raw.name.trim()
  if (!id || !name) return undefined
  const defaultCategoryID =
    typeof raw.defaultCategoryID === "string" && raw.defaultCategoryID.trim()
      ? raw.defaultCategoryID.trim()
      : undefined
  const tagIDs = Array.isArray(raw.tagIDs)
    ? [...new Set((raw.tagIDs as unknown[]).filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim()))]
    : undefined
  const notes = typeof raw.notes === "string" && raw.notes.trim() ? raw.notes.trim() : undefined
  const manualTodos = normalizeManualTodos(raw.manualTodos)
  const revision = normalizeRevision(raw.revision)
  const assignee = typeof raw.assignee === "string" && raw.assignee.trim() ? raw.assignee.trim() : undefined
  const approvalStatus = normalizeApprovalStatus(raw.approvalStatus)
  const harness = typeof raw.harness === "string" && raw.harness.trim() ? raw.harness.trim() : undefined
  const model = typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : undefined
  const prompt = typeof raw.prompt === "string" && raw.prompt.trim() ? raw.prompt.trim() : undefined
  return {
    id,
    name,
    ...(defaultCategoryID ? { defaultCategoryID } : {}),
    ...(tagIDs && tagIDs.length > 0 ? { tagIDs } : {}),
    ...(notes ? { notes } : {}),
    ...(manualTodos ? { manualTodos } : {}),
    ...(revision ? { revision } : {}),
    ...(assignee ? { assignee } : {}),
    ...(approvalStatus ? { approvalStatus } : {}),
    ...(harness ? { harness } : {}),
    ...(model ? { model } : {}),
    ...(prompt ? { prompt } : {}),
  }
}

function normalizeTaskTemplates(value: unknown): TaskTemplate[] | undefined {
  if (!Array.isArray(value)) return undefined
  const templates: TaskTemplate[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    const template = normalizeTaskTemplate(raw)
    if (!template || seen.has(template.id)) continue
    seen.add(template.id)
    templates.push(template)
    if (templates.length >= MAX_TASK_TEMPLATES) break
  }
  return templates.length > 0 ? templates : undefined
}

/** Builds a reusable template from an existing task, resetting all checklist items to pending. */
export function createTemplateFromTask(task: Task, name?: string): Omit<TaskTemplate, "id"> {
  const templateName = name?.trim() || task.title.trim() || "Template"
  const tagIDs = task.tagIDs
    ? [...new Set(task.tagIDs.filter((item) => typeof item === "string" && item.trim().length > 0).map((item) => item.trim()))]
    : undefined
  const manualTodos: TodoItem[] = (task.manualTodos ?? [])
    .map((item) => item.content.trim())
    .filter((content) => content.length > 0)
    .slice(0, 200)
    .map((content) => ({ content, status: "pending" as const, completed: false }))
  const defaultCategoryID = task.categoryID.trim() || undefined
  const notes = task.notes?.trim() || undefined
  const revision = normalizeRevision(task.revision)
  const assignee = task.assignee?.trim() || undefined
  const approvalStatus = normalizeApprovalStatus(task.approvalStatus)
  const harness = task.harness?.trim() || undefined
  const model = task.model?.trim() || undefined
  const prompt = task.prompt?.trim() || undefined
  return {
    name: templateName,
    ...(defaultCategoryID ? { defaultCategoryID } : {}),
    ...(tagIDs && tagIDs.length > 0 ? { tagIDs } : {}),
    ...(notes ? { notes } : {}),
    ...(manualTodos.length > 0 ? { manualTodos } : {}),
    ...(revision ? { revision } : {}),
    ...(assignee ? { assignee } : {}),
    ...(approvalStatus ? { approvalStatus } : {}),
    ...(harness ? { harness } : {}),
    ...(model ? { model } : {}),
    ...(prompt ? { prompt } : {}),
  }
}

/** Adds a reusable task template to the board (capped at MAX_TASK_TEMPLATES). */
export function addTaskTemplate(
  board: Board,
  template: Omit<TaskTemplate, "id"> & { id?: string },
): Board {
  const current = board.taskTemplates ?? []
  if (current.length >= MAX_TASK_TEMPLATES) return board
  const candidate = normalizeTaskTemplate({
    ...template,
    id: template.id?.trim() || newID("tpl"),
  })
  if (!candidate) return board
  if (current.some((item) => item.id === candidate.id)) return board
  return {
    ...board,
    taskTemplates: [...current, candidate],
  }
}

/** Deletes a task template, omitting `board.taskTemplates` when none remain. */
export function deleteTaskTemplate(board: Board, templateID: string): Board {
  const current = board.taskTemplates
  if (!current || current.length === 0) return board
  const next = current.filter((item) => item.id !== templateID)
  if (next.length === current.length) return board
  if (next.length === 0) {
    const { taskTemplates: _removed, ...rest } = board
    return rest
  }
  return { ...board, taskTemplates: next }
}

export function normalizeBoardGroupBy(value: unknown): BoardGroupBy | undefined {
  return value === "none" || value === "primaryTag" || value === "assignee" ? value : undefined
}

export function normalizeSavedFilterPreset(raw: unknown): SavedFilterPreset | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw.id !== "string" || typeof raw.name !== "string") return undefined
  const id = raw.id.trim()
  const name = raw.name.trim().slice(0, 80)
  if (!id || !name) return undefined
  const query = typeof raw.query === "string" && raw.query.trim() ? raw.query.trim().slice(0, 200) : undefined
  const tagIDs = Array.isArray(raw.tagIDs)
    ? [...new Set((raw.tagIDs as unknown[]).filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim()))]
    : undefined
  const runningOnly = raw.runningOnly === true ? true : undefined
  const overdueOnly = raw.overdueOnly === true ? true : undefined
  const blockedOnly = raw.blockedOnly === true ? true : undefined
  const assignee = typeof raw.assignee === "string" && raw.assignee.trim() ? raw.assignee.trim().slice(0, 120) : undefined
  return {
    id,
    name,
    ...(query ? { query } : {}),
    ...(tagIDs && tagIDs.length > 0 ? { tagIDs } : {}),
    ...(runningOnly ? { runningOnly } : {}),
    ...(overdueOnly ? { overdueOnly } : {}),
    ...(blockedOnly ? { blockedOnly } : {}),
    ...(assignee ? { assignee } : {}),
  }
}

export function normalizeSavedFilters(value: unknown): SavedFilterPreset[] | undefined {
  if (!Array.isArray(value)) return undefined
  const presets: SavedFilterPreset[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    const preset = normalizeSavedFilterPreset(raw)
    if (!preset || seen.has(preset.id)) continue
    seen.add(preset.id)
    presets.push(preset)
    if (presets.length >= MAX_SAVED_FILTERS) break
  }
  return presets.length > 0 ? presets : undefined
}

/** Adds a saved filter preset to the board (capped at MAX_SAVED_FILTERS). */
export function addSavedFilter(
  board: Board,
  preset: Omit<SavedFilterPreset, "id"> & { id?: string },
): Board {
  const current = board.savedFilters ?? []
  if (current.length >= MAX_SAVED_FILTERS) return board
  const candidate = normalizeSavedFilterPreset({
    ...preset,
    id: preset.id?.trim() || newID("flt"),
  })
  if (!candidate) return board
  if (current.some((item) => item.id === candidate.id)) return board
  return {
    ...board,
    savedFilters: [...current, candidate],
  }
}

/** Deletes a saved filter preset, omitting `board.savedFilters` when none remain. */
export function deleteSavedFilter(board: Board, presetID: string): Board {
  const current = board.savedFilters
  if (!current || current.length === 0) return board
  const next = current.filter((item) => item.id !== presetID)
  if (next.length === current.length) return board
  if (next.length === 0) {
    const { savedFilters: _removed, ...rest } = board
    return rest
  }
  return { ...board, savedFilters: next }
}

function normalizeSnapshotTaskIDs(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const ids: string[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    if (typeof raw !== "string") continue
    const id = raw.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
    if (ids.length >= 500) break
  }
  return ids
}

export function normalizeMeetingSnapshot(raw: unknown): MeetingSnapshot | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw.id !== "string") return undefined
  const id = raw.id.trim()
  if (!id) return undefined
  const date = normalizeDueDate(raw.date)
  if (!date) return undefined
  const label = typeof raw.label === "string" && raw.label.trim() ? raw.label.trim().slice(0, 80) : undefined
  const totalTasks =
    typeof raw.totalTasks === "number" && Number.isFinite(raw.totalTasks) && raw.totalTasks >= 0
      ? Math.floor(raw.totalTasks)
      : undefined
  const checklistDone =
    typeof raw.checklistDone === "number" && Number.isFinite(raw.checklistDone) && raw.checklistDone >= 0
      ? Math.floor(raw.checklistDone)
      : undefined
  const checklistTotal =
    typeof raw.checklistTotal === "number" && Number.isFinite(raw.checklistTotal) && raw.checklistTotal >= 0
      ? Math.floor(raw.checklistTotal)
      : undefined
  if (totalTasks === undefined || checklistDone === undefined || checklistTotal === undefined) return undefined
  return {
    id,
    date,
    ...(label ? { label } : {}),
    completedTaskIDs: normalizeSnapshotTaskIDs(raw.completedTaskIDs),
    blockedTaskIDs: normalizeSnapshotTaskIDs(raw.blockedTaskIDs),
    totalTasks,
    checklistDone: Math.min(checklistDone, checklistTotal),
    checklistTotal,
  }
}

export function normalizeMeetingSnapshots(value: unknown): MeetingSnapshot[] | undefined {
  if (!Array.isArray(value)) return undefined
  const snapshots: MeetingSnapshot[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    const snapshot = normalizeMeetingSnapshot(raw)
    if (!snapshot || seen.has(snapshot.id)) continue
    seen.add(snapshot.id)
    snapshots.push(snapshot)
    if (snapshots.length >= MAX_MEETING_SNAPSHOTS) break
  }
  return snapshots.length > 0 ? snapshots : undefined
}

/** Adds a meeting snapshot to the board (capped at MAX_MEETING_SNAPSHOTS). */
export function addMeetingSnapshot(
  board: Board,
  snapshot: Omit<MeetingSnapshot, "id"> & { id?: string },
): Board {
  const current = board.meetingSnapshots ?? []
  if (current.length >= MAX_MEETING_SNAPSHOTS) return board
  const candidate = normalizeMeetingSnapshot({
    ...snapshot,
    id: snapshot.id?.trim() || newID("mtg"),
  })
  if (!candidate) return board
  if (current.some((item) => item.id === candidate.id)) return board
  return {
    ...board,
    meetingSnapshots: [...current, candidate],
  }
}

/** Deletes a meeting snapshot, omitting `board.meetingSnapshots` when none remain. */
export function deleteMeetingSnapshot(board: Board, snapshotID: string): Board {
  const current = board.meetingSnapshots
  if (!current || current.length === 0) return board
  const next = current.filter((item) => item.id !== snapshotID)
  if (next.length === current.length) return board
  if (next.length === 0) {
    const { meetingSnapshots: _removed, ...rest } = board
    return rest
  }
  return { ...board, meetingSnapshots: next }
}

export function normalizeKanbanMode(value: unknown): KanbanMode | undefined {
  return value === "full" || value === "simple" ? value : undefined
}

export function normalizeBoardPreset(value: unknown): BoardPreset | undefined {
  return value === "default" ||
    value === "architecture" ||
    value === "engineering" ||
    value === "multidisciplinary"
    ? value
    : undefined
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

export function normalizeRevision(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed.slice(0, 32)
}

export function normalizeDueDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  const match = ISO_DATE.exec(trimmed)
  if (!match) return undefined
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return undefined
  }
  return trimmed
}

export function dueDateState(
  dueDate: string | undefined,
  now: Date = new Date(),
): "overdue" | "soon" | "ok" | undefined {
  const valid = normalizeDueDate(dueDate)
  if (!valid) return undefined
  const [year, month, day] = valid.split("-").map(Number)
  const targetUtc = Date.UTC(year!, month! - 1, day!)
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  const diffDays = Math.round((targetUtc - todayUtc) / 86_400_000)
  if (diffDays < 0) return "overdue"
  if (diffDays <= 3) return "soon"
  return "ok"
}

export function effectiveKanbanMode(
  board: Board | undefined,
  project: Pick<RegisteredProject, "kanbanMode" | "isGitRepo"> | undefined,
  prefs?: Pick<Prefs, "defaultKanbanMode">,
): KanbanMode {
  return board?.mode ?? project?.kanbanMode ?? (project && !project.isGitRepo ? "simple" : prefs?.defaultKanbanMode ?? "full")
}

export function setBoardMode(board: Board, mode: KanbanMode): Board {
  return board.mode === mode ? board : { ...board, mode }
}

export function presetCategories(preset: BoardPreset, locale: Locale = "en"): Category[] {
  if (preset === "architecture") {
    const names =
      locale === "pt-BR"
        ? [
            "Briefing / Levantamento",
            "Estudo Preliminar (EP)",
            "Anteprojeto (AP)",
            "Projeto Legal / Aprovações",
            "Projeto Executivo (PE)",
            "Entregue / As Built",
          ]
        : [
            "Briefing / Survey",
            "Preliminary Study (EP)",
            "Design Dev. (AP)",
            "Legal / Permits",
            "Executive Design (PE)",
            "Delivered / As Built",
          ]
    return [
      { id: "briefing", name: names[0]!, color: COLORS[0]!, position: 0 },
      { id: "estudo-preliminar", name: names[1]!, color: COLORS[2]!, position: 1 },
      { id: "anteprojeto", name: names[2]!, color: COLORS[1]!, position: 2 },
      { id: "projeto-legal", name: names[3]!, color: COLORS[4]!, position: 3 },
      { id: "projeto-executivo", name: names[4]!, color: COLORS[5]!, position: 4 },
      { id: "entrega", name: names[5]!, color: COLORS[3]!, position: 5 },
    ]
  }
  if (preset === "engineering") {
    const names =
      locale === "pt-BR"
        ? [
            "Dados de Entrada / Briefing",
            "Pré-dimensionamento",
            "Modelagem & Cálculo",
            "Compatibilização (BIM)",
            "Pranchas & Memoriais",
            "ART / Entrega",
          ]
        : [
            "Inputs / Briefing",
            "Preliminary Sizing",
            "Modeling & Calculation",
            "Coordination / Clashes",
            "Sheets & Specs",
            "Permits / Delivery",
          ]
    return [
      { id: "dados-entrada", name: names[0]!, color: COLORS[0]!, position: 0 },
      { id: "pre-dimensionamento", name: names[1]!, color: COLORS[2]!, position: 1 },
      { id: "modelagem-calculo", name: names[2]!, color: COLORS[1]!, position: 2 },
      { id: "compatibilizacao", name: names[3]!, color: COLORS[5]!, position: 3 },
      { id: "pranchas-memoriais", name: names[4]!, color: COLORS[6]!, position: 4 },
      { id: "art-entrega", name: names[5]!, color: COLORS[3]!, position: 5 },
    ]
  }
  if (preset === "multidisciplinary") {
    const names =
      locale === "pt-BR"
        ? [
            "Briefing / Premissas",
            "Estudo / Pré-dim.",
            "Anteprojeto / Cálculo",
            "Compatibilização BIM",
            "Legal & Executivo",
            "Aprovado / Entrega",
          ]
        : [
            "Briefing / Inputs",
            "Concept / Sizing",
            "Design Dev. / Calc",
            "BIM Coordination",
            "Permits & Executive",
            "Approved / Issued",
          ]
    return [
      { id: "briefing", name: names[0]!, color: COLORS[0]!, position: 0 },
      { id: "estudo-concepcao", name: names[1]!, color: COLORS[2]!, position: 1 },
      { id: "anteprojeto-modelagem", name: names[2]!, color: COLORS[1]!, position: 2 },
      { id: "compatibilizacao", name: names[3]!, color: COLORS[5]!, position: 3 },
      { id: "legal-executivo", name: names[4]!, color: COLORS[6]!, position: 4 },
      { id: "entrega-revisao", name: names[5]!, color: COLORS[3]!, position: 5 },
    ]
  }
  const names =
    locale === "pt-BR"
      ? ["A fazer", "Em andamento", "Concluído"]
      : ["Todo", "In progress", "Done"]
  return [
    { id: "todo", name: names[0]!, color: COLORS[0]!, position: 0 },
    { id: "in-progress", name: names[1]!, color: COLORS[1]!, position: 1 },
    { id: "done", name: names[2]!, color: COLORS[3]!, position: 2 },
  ]
}

export function presetTags(preset: BoardPreset, locale: Locale = "en"): Tag[] {
  const pt = locale === "pt-BR"
  if (preset === "architecture") {
    return [
      { id: "tag_arch_interiores", name: pt ? "Interiores" : "Interiors", color: COLORS[6]! },
      { id: "tag_arch_legal", name: pt ? "Legal / Prefeitura" : "Legal / City Hall", color: COLORS[4]! },
      { id: "tag_arch_condominio", name: pt ? "Condomínio" : "Condo / HOA", color: COLORS[1]! },
      { id: "tag_arch_compatibilizacao", name: pt ? "Compatibilização" : "Coordination", color: COLORS[5]! },
      { id: "tag_arch_aguardando_cliente", name: pt ? "Aguardando Cliente" : "Waiting Client", color: COLORS[7]! },
      { id: "tag_arch_comunique_se", name: pt ? "Comunique-se" : "Agency Comments", color: COLORS[4]! },
      { id: "tag_arch_urgente", name: pt ? "Urgente" : "Urgent", color: COLORS[4]! },
      { id: "tag_arch_rrt", name: pt ? "RRT Emitida" : "RRT Issued", color: COLORS[3]! },
    ]
  }
  if (preset === "engineering") {
    return [
      { id: "tag_eng_estrutural", name: pt ? "Estrutural" : "Structural", color: COLORS[0]! },
      { id: "tag_eng_fundacoes", name: pt ? "Fundações / Geotecnia" : "Foundations / Geotech", color: COLORS[1]! },
      { id: "tag_eng_hidrossanitario", name: pt ? "Hidrossanitário" : "Plumbing", color: COLORS[5]! },
      { id: "tag_eng_eletrico", name: pt ? "Elétrico / SPDA" : "Electrical / LPS", color: COLORS[2]! },
      { id: "tag_eng_ppci", name: pt ? "PPCI / Incêndio" : "Fire Protection", color: COLORS[4]! },
      { id: "tag_eng_hvac", name: pt ? "HVAC / Climatização" : "HVAC", color: COLORS[3]! },
      { id: "tag_eng_orcamento", name: pt ? "Orçamento / Cronograma" : "Cost / Schedule", color: COLORS[7]! },
      { id: "tag_eng_revisao", name: pt ? "Revisão R01+" : "Revision R01+", color: COLORS[6]! },
      { id: "tag_eng_aguardando_arq", name: pt ? "Aguardando Arquitetura" : "Waiting Architecture", color: COLORS[7]! },
      { id: "tag_eng_urgente", name: pt ? "Urgente" : "Urgent", color: COLORS[4]! },
    ]
  }
  if (preset === "multidisciplinary") {
    return [
      { id: "tag_multi_arquitetura", name: pt ? "Arquitetura" : "Architecture", color: COLORS[0]! },
      { id: "tag_multi_interiores", name: pt ? "Interiores" : "Interiors", color: COLORS[6]! },
      { id: "tag_multi_estrutural", name: pt ? "Estrutural" : "Structural", color: COLORS[0]! },
      { id: "tag_multi_hidrossanitario", name: pt ? "Hidrossanitário" : "Plumbing", color: COLORS[5]! },
      { id: "tag_multi_eletrico", name: pt ? "Elétrico / SPDA" : "Electrical / LPS", color: COLORS[2]! },
      { id: "tag_multi_ppci", name: pt ? "PPCI / Incêndio" : "Fire Protection", color: COLORS[4]! },
      { id: "tag_multi_hvac", name: "HVAC", color: COLORS[3]! },
      { id: "tag_multi_fundacoes", name: pt ? "Fundações" : "Foundations", color: COLORS[1]! },
      { id: "tag_multi_aguardando_cliente", name: pt ? "Aguardando Cliente" : "Waiting Client", color: COLORS[7]! },
      { id: "tag_multi_orgao", name: pt ? "Órgão / Prefeitura" : "Agency / Permits", color: COLORS[4]! },
      { id: "tag_multi_clash", name: pt ? "Clash Aberto" : "Open Clash", color: COLORS[4]! },
      { id: "tag_multi_revisao", name: pt ? "Revisão R01+" : "Revision R01+", color: COLORS[6]! },
      { id: "tag_multi_urgente", name: pt ? "Urgente" : "Urgent", color: COLORS[4]! },
    ]
  }
  return []
}

const STAGE_CHECKLISTS: Record<string, { en: readonly string[]; ptBR: readonly string[] }> = {
  briefing: {
    ptBR: [
      "Coletar documentos do terreno/imóvel (matrícula, IPTU, levantamento topográfico)",
      "Levantar restrições legais (zoneamento, Código de Obras, regras do condomínio)",
      "Realizar visita técnica e registro fotográfico / levantamento métrico",
      "Consolidar Programa de Necessidades (PGN) e referências do cliente",
      "Validar viabilidade, escopo contratual e cronograma de entregas",
    ],
    en: [
      "Collect site documents (deed, tax parcel, topographic survey)",
      "Review zoning, building code, and HOA/condo restrictions",
      "Complete site visit, photos, and as-is measurements",
      "Consolidate program of needs and client references",
      "Validate feasibility, contract scope, and delivery schedule",
    ],
  },
  "estudo-preliminar": {
    ptBR: [
      "Definir partido arquitetônico, implantação, insolação e acessos",
      "Desenvolver plantas baixas esquemáticas e setorização de ambientes",
      "Gerar cortes esquemáticos, volumetria 3D e perspectivas conceituais",
      "Validar estimativa preliminar de área construída e ordem de custo",
      "Apresentar ao cliente e registrar aprovação formal do EP",
    ],
    en: [
      "Define design concept, site layout, sun/wind orientation, and access",
      "Draft schematic floor plans and functional zoning",
      "Produce schematic sections, 3D massing, and concept visuals",
      "Validate preliminary built area and rough cost estimate",
      "Present to client and record formal EP sign-off",
    ],
  },
  anteprojeto: {
    ptBR: [
      "Consolidar plantas, cortes, fachadas e cobertura com cotas principais",
      "Definir sistemas construtivos, pés-direitos, esquadrias e acessibilidade (NBR 9050)",
      "Reservar shafts, prumadas e áreas técnicas junto às engenharias complementares",
      "Elaborar memorial descritivo preliminar e especificação macro de materiais",
      "Congelar base do AP e liberar modelos para complementares (Shared)",
    ],
    en: [
      "Consolidate plans, sections, elevations, and roof with main dimensions",
      "Define structural systems, ceiling heights, openings, and accessibility",
      "Reserve shafts, risers, and mechanical areas with engineering teams",
      "Draft preliminary specification sheet and macro material selections",
      "Freeze AP baseline and share models with engineering (Shared)",
    ],
  },
  "projeto-legal": {
    ptBR: [
      "Formatar pranchas no padrão da Prefeitura / Condomínio (NBR 6492:2021)",
      "Conferir quadro de áreas, taxa de ocupação, aproveitamento e permeabilidade",
      "Emitir e vincular RRT de projeto legal (CAU)",
      "Protocolar dossiê e registrar número do protocolo",
      "Responder exigências (comunique-se) e anexar alvará aprovado",
    ],
    en: [
      "Format permit sheets per city hall / HOA standards",
      "Verify area schedule, lot coverage, FAR, and permeability",
      "Issue and attach legal design license / RRT",
      "Submit permit package and record filing number",
      "Resolve agency comments and attach approved permit",
    ],
  },
  "projeto-executivo": {
    ptBR: [
      "Finalizar plantas de locação, alvenaria, pontos, forro, iluminação e layout",
      "Detalhar paginação, áreas molhadas (1:20/1:25) e marcenaria/interiores",
      "Elaborar caderno de esquadrias, cortes construtivos e tabela de acabamentos",
      "Incorporar ajustes finais de compatibilização com complementares (R01)",
      "Revisar carimbos, quadro de revisões (NBR 6492:2021) e memorial final",
    ],
    en: [
      "Finalize setting-out, masonry, MEP points, ceiling, lighting, and layout plans",
      "Detail tile layouts, wet areas (1:20/1:25), and millwork/interiors",
      "Prepare window/door schedule, construction sections, and finish schedule",
      "Incorporate final engineering coordination updates (R01)",
      "Review title blocks, revision table, sheet index, and final specs",
    ],
  },
  entrega: {
    ptBR: [
      "Exportar pacote final (PDF + DWG/IFC/modelo nativo) e conferir revisão",
      "Emitir/arquivar RRT definitiva de projeto executivo",
      "Coletar aceite formal de entrega com o cliente",
      "Registrar alterações de obra para compor As Built (NBR 14645)",
    ],
    en: [
      "Export final package (PDF + DWG/IFC/native model) and check revision",
      "Issue and archive final executive design RRT",
      "Collect formal client handover sign-off",
      "Log field changes for As Built documentation",
    ],
  },
  "dados-entrada": {
    ptBR: [
      "Confirmar recebimento da base arquitetônica atualizada (revisão e data congeladas)",
      "Reunir insumos específicos (sondagem SPT, topografia, parecer de concessionária)",
      "Verificar normas ABNT NBR e instruções técnicas locais aplicáveis",
      "Definir critérios de projeto, cargas/demandas e escopo no BEP/contrato",
    ],
    en: [
      "Confirm receipt of latest frozen architectural baseline (revision and date)",
      "Gather technical inputs (soil report, survey, utility letters)",
      "Verify applicable codes, standards, and local technical instructions",
      "Define design criteria, loads/demands, and BEP/contract scope",
    ],
  },
  "pre-dimensionamento": {
    ptBR: [
      "Estudar concepção técnica (sistemas, reservatórios, quadro geral ou rota de dutos)",
      "Validar pilares, vigas de transição, shafts, prumadas e áreas técnicas com Arquitetura",
      "Checar interferências macro (pés-direitos livres, vãos e alturas de forro)",
      "Registrar aprovação preliminar do partido técnico antes de detalhar",
    ],
    en: [
      "Evaluate technical system options (structure, tanks, main panel, duct routes)",
      "Validate columns, transfer beams, shafts, risers, and plant rooms with Architecture",
      "Check macro clearances (headroom, spans, ceiling heights)",
      "Record preliminary technical concept sign-off before detailing",
    ],
  },
  "modelagem-calculo": {
    ptBR: [
      "Modelar elementos paramétricos / lançar geometria no software de cálculo",
      "Executar verificações normativas de dimensionamento e segurança",
      "Gerar e revisar memória de cálculo / relatórios técnicos",
      "Exportar modelo IFC / DWG de trabalho para compatibilização (Shared)",
    ],
    en: [
      "Model parametric elements and geometry in authoring/calculation software",
      "Run code checks for sizing, serviceability, and safety",
      "Generate and review calculation reports and backup sheets",
      "Export working IFC / DWG model for coordination (Shared)",
    ],
  },
  compatibilizacao: {
    ptBR: [
      "Executar verificação de interferências (hard clashes e soft clashes de manutenção)",
      "Analisar relatório de conflitos entre arquitetura e complementares",
      "Participar da reunião de coordenação e definir responsáveis pelos ajustes",
      "Atualizar modelo corrigido e confirmar encerramento de colisões críticas",
    ],
    en: [
      "Run clash detection (hard clashes and soft maintenance clearances)",
      "Review conflict report across architecture and engineering disciplines",
      "Hold coordination meeting and assign adjustment owners",
      "Update resolved model and confirm closure of critical clashes",
    ],
  },
  "pranchas-memoriais": {
    ptBR: [
      "Gerar pranchas executivas (plantas, cortes, isométricos, detalhes e diagramas)",
      "Conferir carimbo, escala, legendas e quadro de revisões (NBR 6492:2021)",
      "Redigir/revisar Memorial Descritivo e especificações técnicas",
      "Extrair e conferir Lista de Materiais / Quantitativos para orçamento",
      "Realizar verificação técnica independente (peer review / plotagem)",
    ],
    en: [
      "Generate executive sheets (plans, sections, isometrics, details, schematics)",
      "Verify title block, scale, legends, and revision table",
      "Write and review technical specifications and narratives",
      "Extract and check bill of materials / quantities for costing",
      "Complete independent peer review and print check",
    ],
  },
  "art-entrega": {
    ptBR: [
      "Emitir e quitar ART no CREA vinculada ao escopo e revisão",
      "Protocolar em órgão ou concessionária, quando aplicável",
      "Publicar pacote final (PDF assinado + DWG/IFC + Memoriais + ART) e arquivar revisão anterior",
      "Registrar histórico de revisão (R00 → R01…) e motivo da emissão",
    ],
    en: [
      "Issue and pay engineering liability certificate (ART) tied to revision",
      "File with authority or utility provider if applicable",
      "Publish final package (signed PDF + DWG/IFC + specs + ART) and archive prior revision",
      "Log revision history (R00 → R01…) and reason for issue",
    ],
  },
  "estudo-concepcao": {
    ptBR: [
      "Alinhar partido arquitetônico e pré-dimensionamento macro das disciplinas",
      "Validar implantação, acessos, vãos principais e reservas de áreas técnicas",
      "Consolidar estimativa inicial de área, escopo e viabilidade de custo",
      "Aprovar concepção com cliente antes de iniciar anteprojeto/modelagem",
    ],
    en: [
      "Align architectural concept with macro engineering sizing",
      "Validate site layout, access, primary spans, and technical zones",
      "Consolidate preliminary area, scope, and cost feasibility",
      "Approve concept with client before starting design dev. and modeling",
    ],
  },
  "anteprojeto-modelagem": {
    ptBR: [
      "Consolidar anteprojeto arquitetônico (AP) com cotas e sistemas definidos",
      "Avançar modelagem e dimensionamento das disciplinas complementares",
      "Compartilhar modelos atualizados (IFC/DWG) no ambiente comum (Shared)",
      "Preparar pacote de entrada para rodada de compatibilização BIM",
    ],
    en: [
      "Consolidate architectural design development (AP) with dimensions and systems",
      "Advance engineering modeling and calculation for all disciplines",
      "Share updated models (IFC/DWG) in the common environment (Shared)",
      "Prepare baseline package for BIM coordination review",
    ],
  },
  "legal-executivo": {
    ptBR: [
      "Formatar e protocolar pranchas legais (Prefeitura / Condomínio / Bombeiros)",
      "Detalhar projeto executivo arquitetônico e pranchas das complementares",
      "Revisar memoriais descritivos, especificações e quantitativos",
      "Conferir carimbos e quadro de revisões (NBR 6492:2021) em todas as disciplinas",
      "Confirmar resolução de exigências de órgãos e pendências de obra",
    ],
    en: [
      "Format and submit permit sheets (city hall / HOA / fire department)",
      "Detail executive architectural and engineering sheets",
      "Review technical specifications and bills of quantities",
      "Check title blocks and revision tables across all disciplines",
      "Verify agency comments and field RFIs are closed",
    ],
  },
  "entrega-revisao": {
    ptBR: [
      "Emitir/vincular RRT e ART definitivas de todas as disciplinas aplicáveis",
      "Publicar pacote final coordenado (PDF + DWG/IFC + Memoriais) e arquivar revisão anterior",
      "Registrar revisão oficial (R00/R01…) e ata de aceite de entrega",
      "Controlar eventuais alterações de campo para As Built",
    ],
    en: [
      "Issue and link final RRT/ART certificates across applicable disciplines",
      "Publish coordinated final package (PDF + DWG/IFC + specs) and archive prior revision",
      "Record official revision (R00/R01…) and handover sign-off",
      "Track field changes for As Built documentation",
    ],
  },
}

const DEFAULT_STAGE_CHECKLIST = {
  ptBR: [
    "Confirmar base de referência vigente e escopo do cartão",
    "Executar entrega técnica atendendo às normas aplicáveis",
    "Revisar interferências e alinhar pendências com outras disciplinas",
    "Conferir pranchas, memorial e quadro de revisões (R00/R01)",
    "Vincular RRT/ART (quando aplicável) e arquivar versão anterior",
  ],
  en: [
    "Confirm current reference baseline and card scope",
    "Complete technical deliverable per applicable standards",
    "Review clashes and align open items with other disciplines",
    "Verify sheets, specifications, and revision table (R00/R01)",
    "Attach RRT/ART (if applicable) and archive previous revision",
  ],
} as const

export function stageChecklistTemplate(categoryID: string, locale: Locale = "en"): TodoItem[] {
  const entry = STAGE_CHECKLISTS[categoryID] ?? DEFAULT_STAGE_CHECKLIST
  const lines = locale === "pt-BR" ? entry.ptBR : entry.en
  return lines.map((content) => ({ content, status: "pending", completed: false }))
}

export function mergeChecklistItems(
  existing: readonly TodoItem[] | undefined,
  template: readonly TodoItem[],
): { items: TodoItem[]; added: number } {
  const items: TodoItem[] = (existing ?? []).map((item) => ({ ...item }))
  const seen = new Set(items.map((item) => item.content.trim().toLowerCase()))
  let added = 0
  for (const candidate of template) {
    const content = candidate.content.trim()
    if (!content) continue
    const key = content.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    items.push({
      content,
      status: candidate.status ?? "pending",
      completed: candidate.completed === true || candidate.status === "completed",
    })
    added += 1
  }
  return { items, added }
}

/** Replaces a project's columns with a preset and merges preset tags without removing existing user tags. */
export function applyBoardPreset(
  board: Board,
  projectID: string,
  preset: BoardPreset,
  locale: Locale = "en",
): Board {
  const next = presetCategories(preset, locale)
  const valid = new Set(next.map((category) => category.id))
  const fallback = next[0]!.id
  const mapped = board.tasks.map((task) =>
    task.projectID === projectID && !valid.has(task.categoryID)
      ? { ...task, categoryID: fallback }
      : task,
  )
  let tasks = mapped
  for (const category of next) {
    tasks = renumberGroup(tasks, projectID, category.id)
  }
  let result: Board = {
    ...writeCategories(board, projectID, next),
    tasks,
  }
  const incomingTags = presetTags(preset, locale)
  if (incomingTags.length > 0) {
    const currentTags = [...tagsOf(result, projectID)]
    const seenIDs = new Set(currentTags.map((tag) => tag.id))
    const seenNames = new Set(currentTags.map((tag) => tag.name.trim().toLowerCase()))
    let changed = false
    for (const tag of incomingTags) {
      const nameKey = tag.name.trim().toLowerCase()
      if (seenIDs.has(tag.id) || seenNames.has(nameKey)) continue
      seenIDs.add(tag.id)
      seenNames.add(nameKey)
      currentTags.push({ ...tag })
      changed = true
    }
    if (changed) {
      result = writeTags(result, projectID, currentTags)
    }
  }
  return result
}

function normalizeManualTodos(value: unknown): TodoItem[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items: TodoItem[] = []
  for (const raw of value) {
    if (!isRecord(raw) || typeof raw.content !== "string") continue
    const content = raw.content.trim()
    if (!content) continue
    const status: TodoItem["status"] =
      raw.completed === true || raw.status === "completed"
        ? "completed"
        : raw.status === "in_progress"
          ? "in_progress"
          : "pending"
    items.push({ content, status, completed: status === "completed" })
    if (items.length >= 200) break
  }
  return items.length > 0 ? items : undefined
}

/** A cheap shape check before a file is allowed to replace the board. */
export function isBoardLike(value: unknown): value is Board {
  if (!isRecord(value)) return false
  if (!Array.isArray(value.categories) || value.categories.length === 0) return false
  if (!Array.isArray(value.tasks)) return false
  if (!value.categories.every((category) => isRecord(category) && typeof category.id === "string")) return false
  return value.tasks.every(
    (task) =>
      isRecord(task) &&
      typeof task.id === "string" &&
      typeof task.title === "string" &&
      typeof task.projectID === "string" &&
      typeof task.branch === "string" &&
      typeof task.categoryID === "string",
  )
}

export function defaultBoard(): Board {
  return {
    version: BOARD_VERSION,
    tags: [],
    categories: DEFAULT_CATEGORIES.map((category) => ({ ...category })),
    tasks: [],
  }
}

export function tagsOf(board: Board, projectID?: string): readonly Tag[] {
  if (projectID) {
    const project = board.tagsByProject?.[projectID]
    if (project) return project
  }
  return board.tags ?? []
}

function writeTags(board: Board, projectID: string, tags: readonly Tag[]): Board {
  return {
    ...board,
    tagsByProject: {
      ...(board.tagsByProject ?? {}),
      [projectID]: [...tags],
    },
  }
}

function sortedCategories(categories: readonly Category[]): Category[] {
  return [...categories].sort((a, b) => a.position - b.position)
}

function renumberCategories(categories: readonly Category[]): Category[] {
  return sortedCategories(categories).map((category, index) => ({ ...category, position: index }))
}

function categorySet(board: Board, projectID?: string): readonly Category[] {
  if (projectID) {
    const project = board.categoriesByProject?.[projectID]
    if (project && project.length > 0) return project
  }
  return board.categories
}

/** Stores a project's own columns. The global set stays untouched as the shared default. */
function writeCategories(board: Board, projectID: string, categories: readonly Category[]): Board {
  return {
    ...board,
    categoriesByProject: {
      ...(board.categoriesByProject ?? {}),
      [projectID]: categories.map((category, position) => ({ ...category, position })),
    },
  }
}

/** Legacy tasks without a server id are visible on any server that lists the project. */
export function taskInScope(task: Task, projectID: string, serverID?: string): boolean {
  return task.projectID === projectID && (!serverID || !task.serverID || task.serverID === serverID)
}

/** The directory a task runs in: an explicit existing folder, its worktree, or the project root. */
export function taskDirectory(task: Pick<Task, "directory" | "worktreePath" | "projectRoot">): string {
  return task.directory ?? task.worktreePath ?? task.projectRoot
}

/** Only a tool-created worktree is eligible for removal; an existing folder is never removed. */
export function hasManagedWorktree(task: Pick<Task, "directory" | "worktreePath">): boolean {
  return !!task.worktreePath && !task.directory
}

function groupOf(tasks: readonly Task[], projectID: string, categoryID: string, serverID?: string): Task[] {
  return tasks
    .filter(
      (task) => taskInScope(task, projectID, serverID) && task.categoryID === categoryID,
    )
    .sort((a, b) => a.position - b.position || a.createdAt - b.createdAt)
}

function renumberGroup(tasks: readonly Task[], projectID: string, categoryID: string, serverID?: string): Task[] {
  const group = groupOf(tasks, projectID, categoryID, serverID)
  const positions = new Map(group.map((task, index) => [task.id, index]))
  return tasks.map((task) =>
    taskInScope(task, projectID, serverID) && task.categoryID === categoryID
      ? { ...task, position: positions.get(task.id) ?? task.position }
      : task,
  )
}

export function categoryPosition(board: Board, projectID: string, categoryID: string): number {
  return sortedCategories(categorySet(board, projectID)).findIndex((category) => category.id === categoryID)
}

/** Returns true if adding `taskID` blocked by `depID` creates a self-loop or transitive cycle. */
export function wouldCreateCycle(board: Board, taskID: string, depID: string): boolean {
  if (!taskID || !depID) return false
  if (taskID === depID) return true
  const byID = new Map(board.tasks.map((item) => [item.id, item]))
  const visited = new Set<string>()
  const stack = [depID]
  while (stack.length > 0) {
    const current = stack.pop()!
    if (current === taskID) return true
    if (visited.has(current)) continue
    visited.add(current)
    const currentTask = byID.get(current)
    if (!currentTask?.blockedBy) continue
    for (const next of currentTask.blockedBy) {
      if (!visited.has(next)) stack.push(next)
    }
  }
  return false
}

/** Non-archived same-project dependencies that have not reached the final stage. */
export function blockingTasks(board: Board, task: Task): Task[] {
  if (!task.blockedBy || task.blockedBy.length === 0) return []
  const cols = sortedCategories(categorySet(board, task.projectID))
  const finalCategoryID = cols.length > 1 ? cols[cols.length - 1]!.id : undefined
  const byID = new Map(board.tasks.map((item) => [item.id, item]))
  const seen = new Set<string>()
  const result: Task[] = []
  for (const depID of task.blockedBy) {
    if (seen.has(depID) || depID === task.id) continue
    seen.add(depID)
    const dep = byID.get(depID)
    if (!dep || dep.projectID !== task.projectID || dep.archived) continue
    if (finalCategoryID && dep.categoryID === finalCategoryID) continue
    result.push(dep)
  }
  return result
}

/** Non-archived same-project tasks whose `blockedBy` includes `task.id`. */
export function dependentTasks(board: Board, task: Task): Task[] {
  return board.tasks.filter(
    (item) =>
      item.id !== task.id &&
      item.projectID === task.projectID &&
      !item.archived &&
      Boolean(item.blockedBy?.includes(task.id)),
  )
}

function sanitizeBlockedBy(
  board: Board,
  projectID: string,
  taskID: string,
  rawIDs: readonly string[] | undefined,
  enforceCycleCheck: boolean,
): string[] | undefined {
  if (!rawIDs || rawIDs.length === 0) return undefined
  const byID = new Map(board.tasks.map((item) => [item.id, item]))
  const accepted: string[] = []
  const seen = new Set<string>()
  for (const depID of rawIDs) {
    if (typeof depID !== "string" || !depID || depID === taskID || seen.has(depID)) continue
    const dep = byID.get(depID)
    if (!dep || dep.projectID !== projectID) continue
    if (enforceCycleCheck) {
      const trialBoard: Board = {
        ...board,
        tasks: board.tasks.map((item) =>
          item.id === taskID ? { ...item, blockedBy: accepted.length ? accepted : undefined } : item,
        ),
      }
      if (wouldCreateCycle(trialBoard, taskID, depID)) continue
    }
    seen.add(depID)
    accepted.push(depID)
  }
  return accepted.length > 0 ? accepted : undefined
}

export type CreateTaskInput = {
  title: string
  branch?: string
  allowEmptyBranch?: boolean
  projectID: string
  projectRoot: string
  projectName: string
  serverID?: string
  categoryID: string
  baseBranch?: string
  worktreePath?: string
  worktreeMode?: WorktreeMode
  directory?: string
  sessionID?: string
  harness?: string
  model?: string
  effort?: ReasoningEffort
  prompt?: string
  externalUrl?: string
  links?: readonly TaskLink[]
  revision?: string
  dueDate?: string
  manualTodos?: readonly TodoItem[]
  blockedBy?: readonly string[]
  assignee?: string
  approvalStatus?: ApprovalStatus
  notes?: string
  tagIDs?: string[]
  now?: number
  id?: string
}

export function createTask(board: Board, input: CreateTaskInput): Board {
  const branch = (input.branch ?? "").trim()
  const title = input.title.trim()
  if (!branch && !input.allowEmptyBranch) throw new Error("branch-required")
  if (!branch && !title) throw new Error("title-required")
  const columns = sortedCategories(categorySet(board, input.projectID))
  const category = columns.find((item) => item.id === input.categoryID) ?? columns[0]
  if (!category) throw new Error("category-required")

  const now = input.now ?? Date.now()
  const id = input.id ?? newID("task")
  const position = groupOf(board.tasks, input.projectID, category.id, input.serverID).length
  const tagIDs = [...new Set(input.tagIDs ?? [])].filter((tagID) =>
    tagsOf(board, input.projectID).some((tag) => tag.id === tagID),
  )
  const manualTodos = normalizeManualTodos(input.manualTodos)
  const blockedBy = sanitizeBlockedBy(board, input.projectID, id, input.blockedBy, false)
  const links = normalizeTaskLinks(input.links)
  const activity = [makeActivityEvent("created", now, { to: category.id })]
  const effort = normalizeReasoningEffort(input.effort)
  const task: Task = {
    id,
    title: title || branch,
    projectID: input.projectID,
    projectRoot: input.projectRoot,
    projectName: input.projectName,
    serverID: input.serverID,
    branch,
    baseBranch: input.baseBranch?.trim() || undefined,
    worktreePath: input.worktreePath,
    worktreeMode: normalizeWorktreeMode(input.worktreeMode),
    directory: input.directory?.trim() || undefined,
    categoryID: category.id,
    position,
    tagIDs: tagIDs.length ? tagIDs : undefined,
    sessionID: input.sessionID,
    harness: input.harness?.trim() || undefined,
    model: input.model?.trim() || undefined,
    ...(effort ? { effort } : {}),
    prompt: input.prompt?.trim() || undefined,
    externalUrl: input.externalUrl?.trim() || undefined,
    ...(links ? { links } : {}),
    activity,
    revision: normalizeRevision(input.revision),
    dueDate: normalizeDueDate(input.dueDate),
    manualTodos,
    blockedBy,
    assignee: input.assignee?.trim() || undefined,
    approvalStatus: normalizeApprovalStatus(input.approvalStatus),
    stageEnteredAt: now,
    notes: input.notes?.trim() || undefined,
    createdAt: now,
    updatedAt: now,
    archived: false,
  }

  return { ...board, tasks: [...board.tasks, task] }
}

/**
 * A per-project board must use the current project id for that folder.
 * Duplicate project records can otherwise hide cards while leaving columns and tags visible.
 */
export function adoptProject(board: Board, projectID: string, projectRoot: string): Board {
  if (!projectID || !projectRoot) return board
  let changed = false
  const tasks = board.tasks.map((task) => {
    if (task.projectID === projectID && task.projectRoot === projectRoot) return task
    changed = true
    return { ...task, projectID, projectRoot }
  })
  return changed ? { ...board, tasks } : board
}

export type UpdateTaskPatch = {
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
  links?: readonly TaskLink[]
  revision?: string
  dueDate?: string
  manualTodos?: readonly TodoItem[]
  blockedBy?: string[]
  assignee?: string
  approvalStatus?: ApprovalStatus | ""
}

export function updateTask(board: Board, taskID: string, patch: UpdateTaskPatch, now = Date.now()): Board {
  const task = board.tasks.find((item) => item.id === taskID)
  if (!task) return board

  const moved =
    patch.categoryID && patch.categoryID !== task.categoryID
      ? moveTask(board, taskID, patch.categoryID, Number.MAX_SAFE_INTEGER, now)
      : board

  const tagIDs =
    patch.tagIDs === undefined
      ? undefined
      : [...new Set(patch.tagIDs)].filter((id) => tagsOf(moved, task.projectID).some((tag) => tag.id === id))

  const blockedBy =
    patch.blockedBy === undefined
      ? undefined
      : sanitizeBlockedBy(moved, task.projectID, taskID, patch.blockedBy, true)

  return {
    ...moved,
    tasks: moved.tasks.map((item) => {
      if (item.id !== taskID) return item
      const nextApprovalStatus =
        patch.approvalStatus === undefined
          ? item.approvalStatus
          : patch.approvalStatus === ""
            ? undefined
            : normalizeApprovalStatus(patch.approvalStatus)
      const approvalChanged =
        patch.approvalStatus !== undefined && nextApprovalStatus !== item.approvalStatus
      const nextLinks =
        patch.links === undefined ? item.links : normalizeTaskLinks(patch.links)
      const nextEffort =
        patch.effort === undefined ? item.effort : normalizeReasoningEffort(patch.effort)
      const { links: _oldLinks, effort: _oldEffort, ...rest } = item
      const activity = approvalChanged
        ? pushActivity(
            item.activity,
            makeActivityEvent("approval", now, {
              from: item.approvalStatus,
              to: nextApprovalStatus,
            }),
          )
        : item.activity
      return {
        ...rest,
        title: patch.title?.trim() || item.title,
        notes: patch.notes === undefined ? item.notes : patch.notes.trim() || undefined,
        directory: patch.directory === undefined ? item.directory : patch.directory.trim() || undefined,
        harness: patch.harness === undefined ? item.harness : patch.harness.trim() || undefined,
        model: patch.model === undefined ? item.model : patch.model.trim() || undefined,
        ...(nextEffort ? { effort: nextEffort } : {}),
        prompt: patch.prompt === undefined ? item.prompt : patch.prompt.trim() || undefined,
        externalUrl: patch.externalUrl === undefined ? item.externalUrl : patch.externalUrl.trim() || undefined,
        ...(nextLinks ? { links: nextLinks } : {}),
        ...(activity ? { activity } : {}),
        revision: patch.revision === undefined ? item.revision : normalizeRevision(patch.revision),
        dueDate: patch.dueDate === undefined ? item.dueDate : normalizeDueDate(patch.dueDate),
        manualTodos: patch.manualTodos === undefined ? item.manualTodos : normalizeManualTodos(patch.manualTodos),
        blockedBy: patch.blockedBy === undefined ? item.blockedBy : blockedBy,
        assignee: patch.assignee === undefined ? item.assignee : patch.assignee.trim() || undefined,
        approvalStatus: nextApprovalStatus,
        tagIDs: patch.tagIDs === undefined ? item.tagIDs : tagIDs?.length ? tagIDs : undefined,
        updatedAt: now,
      }
    }),
  }
}

export type PromoteTodoOptions = {
  newTaskID?: string
  categoryID?: string
  linkAsBlocker?: boolean
}

export type PromoteTodoResult = {
  board: Board
  task: Task
  linked: boolean
}

/**
 * Promotes one manual checklist item from a parent task into a new card in the
 * same project. The new card inherits project metadata and tags, the promoted
 * item is removed from the parent checklist, and the parent is optionally
 * blocked by the new card when that does not create a dependency cycle.
 */
export function promoteTodoToTask(
  board: Board,
  parentTaskID: string,
  todoIndex: number,
  options: PromoteTodoOptions = {},
): PromoteTodoResult | undefined {
  const parent = board.tasks.find((task) => task.id === parentTaskID)
  if (!parent || parent.archived) return undefined
  const todos = parent.manualTodos ?? []
  if (!Number.isInteger(todoIndex) || todoIndex < 0 || todoIndex >= todos.length) return undefined
  const todo = todos[todoIndex]
  const title = todo?.content.trim()
  if (!title) return undefined

  const requestedID = options.newTaskID?.trim()
  const newTaskID = requestedID || newID("task")
  if (board.tasks.some((task) => task.id === newTaskID)) return undefined

  const columns = sortedCategories(categorySet(board, parent.projectID))
  const requestedCategory = options.categoryID
    ? columns.find((category) => category.id === options.categoryID)
    : undefined
  const category = requestedCategory ?? columns[0]
  if (!category) return undefined

  const now = Date.now()
  const created = createTask(board, {
    id: newTaskID,
    title,
    branch: "",
    allowEmptyBranch: true,
    projectID: parent.projectID,
    projectRoot: parent.projectRoot,
    projectName: parent.projectName,
    serverID: parent.serverID,
    categoryID: category.id,
    tagIDs: parent.tagIDs ? [...parent.tagIDs] : undefined,
    now,
  })

  const remainingTodos = todos.filter((_, index) => index !== todoIndex)
  let nextBoard = updateTask(created, parentTaskID, { manualTodos: remainingTodos }, now)
  let linked = false
  if (options.linkAsBlocker !== false) {
    const parentAfter = nextBoard.tasks.find((task) => task.id === parentTaskID)
    const existing = parentAfter?.blockedBy ?? []
    if (
      parentAfter &&
      !existing.includes(newTaskID) &&
      !wouldCreateCycle(nextBoard, parentTaskID, newTaskID)
    ) {
      nextBoard = updateTask(nextBoard, parentTaskID, { blockedBy: [...existing, newTaskID] }, now)
      linked = Boolean(nextBoard.tasks.find((task) => task.id === parentTaskID)?.blockedBy?.includes(newTaskID))
    }
  }
  const task = nextBoard.tasks.find((item) => item.id === newTaskID)
  if (!task) return undefined
  return { board: nextBoard, task, linked }
}

/** Records the server that owns a legacy task without touching its session or position. */
export function claimTask(board: Board, taskID: string, serverID: string, now = Date.now()): Board {
  return {
    ...board,
    tasks: board.tasks.map((task) =>
      task.id === taskID && !task.serverID ? { ...task, serverID, updatedAt: now } : task,
    ),
  }
}

/** Binds a task to a session, claiming a legacy task for the current server. */
export function bindSession(
  board: Board,
  taskID: string,
  sessionID: string | undefined,
  now = Date.now(),
  serverID?: string,
): Board {
  return {
    ...board,
    tasks: board.tasks.map((task) =>
      task.id === taskID
        ? { ...task, sessionID, serverID: task.serverID ?? serverID, updatedAt: now }
        : task,
    ),
  }
}

export function moveTask(
  board: Board,
  taskID: string,
  categoryID: string,
  index: number,
  now = Date.now(),
): Board {
  const task = board.tasks.find((item) => item.id === taskID)
  if (!task || !sortedCategories(categorySet(board, task.projectID)).some((category) => category.id === categoryID)) {
    return board
  }

  const changedCategory = categoryID !== task.categoryID
  const source = groupOf(board.tasks, task.projectID, task.categoryID, task.serverID).filter((item) => item.id !== taskID)
  const target = !changedCategory
    ? source
    : groupOf(board.tasks, task.projectID, categoryID, task.serverID).filter((item) => item.id !== taskID)

  const insertAt = Math.max(0, Math.min(index, target.length))
  target.splice(insertAt, 0, {
    ...task,
    categoryID,
    updatedAt: now,
    ...(changedCategory ? { stageEnteredAt: now } : {}),
  })

  const positions = new Map<string, number>()
  source.forEach((item, position) => positions.set(item.id, position))
  target.forEach((item, position) => positions.set(item.id, position))

  return {
    ...board,
    tasks: board.tasks.map((item) => {
      if (!taskInScope(item, task.projectID, task.serverID)) return item
      if (item.categoryID !== task.categoryID && item.categoryID !== categoryID) return item
      const position = positions.get(item.id)
      if (position === undefined) return item
      if (item.id === taskID) {
        const activity = changedCategory
          ? pushActivity(
              item.activity,
              makeActivityEvent("moved", now, { from: task.categoryID, to: categoryID }),
            )
          : item.activity
        return {
          ...item,
          categoryID,
          position,
          updatedAt: now,
          ...(changedCategory ? { stageEnteredAt: now } : {}),
          ...(activity ? { activity } : {}),
        }
      }
      return { ...item, position }
    }),
  }
}

export function moveTaskBy(board: Board, taskID: string, delta: number, now = Date.now()): Board {
  const task = board.tasks.find((item) => item.id === taskID)
  if (!task) return board
  const group = groupOf(board.tasks, task.projectID, task.categoryID, task.serverID)
  const current = group.findIndex((item) => item.id === taskID)
  if (current < 0) return board
  const next = Math.max(0, Math.min(group.length - 1, current + delta))
  if (next === current) return board
  return moveTask(board, taskID, task.categoryID, next, now)
}

export function moveTaskToCategory(board: Board, taskID: string, delta: number, now = Date.now()): Board {
  const task = board.tasks.find((item) => item.id === taskID)
  if (!task) return board
  const categories = sortedCategories(categorySet(board, task.projectID))
  const current = categories.findIndex((category) => category.id === task.categoryID)
  if (current < 0) return board
  const next = Math.max(0, Math.min(categories.length - 1, current + delta))
  if (next === current) return board
  const target = categories[next]!
  return moveTask(board, taskID, target.id, Number.MAX_SAFE_INTEGER, now)
}

export type RejectTaskForFixesOptions = {
  feedback: string
  checklistItems?: readonly string[]
  targetCategoryID?: string
}

/**
 * Sends a QA card back for fixes:
 * - sets approvalStatus to "changes_requested"
 * - moves the card to targetCategoryID (defaults to the project's first column)
 * - appends a structured "[QA Changes Requested]" block to notes and prompt
 * - appends unchecked manualTodos for each checklist item and records an activity event
 */
export function rejectTaskForFixes(
  board: Board,
  taskID: string,
  options: RejectTaskForFixesOptions,
  now = Date.now(),
): Board {
  const task = board.tasks.find((item) => item.id === taskID)
  if (!task) return board
  const feedback = (options.feedback ?? "").trim()
  if (!feedback) return board
  const columns = sortedCategories(categorySet(board, task.projectID))
  if (columns.length === 0) return board
  const target =
    (options.targetCategoryID
      ? columns.find((category) => category.id === options.targetCategoryID)
      : undefined) ?? columns[0]!
  const checklistItems = (options.checklistItems ?? [])
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
  const blockLines = ["[QA Changes Requested]", feedback]
  if (checklistItems.length > 0) {
    blockLines.push("", "Checklist:", ...checklistItems.map((item) => `- [ ] ${item}`))
  }
  const block = blockLines.join("\n")
  const appendBlock = (existing: string | undefined): string => {
    const trimmed = existing?.trim()
    return trimmed ? `${trimmed}\n\n${block}` : block
  }
  const nextNotes = appendBlock(task.notes)
  const nextPrompt = appendBlock(task.prompt)
  const nextTodos: TodoItem[] = [
    ...(task.manualTodos ?? []).map((item) => ({ ...item })),
    ...checklistItems.map((content) => ({
      content,
      status: "pending" as const,
      completed: false,
    })),
  ]
  const moved = target.id === task.categoryID ? board : moveTask(board, taskID, target.id, Number.MAX_SAFE_INTEGER, now)
  return {
    ...moved,
    tasks: moved.tasks.map((item) => {
      if (item.id !== taskID) return item
      const { manualTodos: _oldManualTodos, ...rest } = item
      const activity = pushActivity(
        item.activity,
        makeActivityEvent("approval", now, {
          from: item.approvalStatus,
          to: "changes_requested",
          detail: feedback,
        }),
      )
      return {
        ...rest,
        notes: nextNotes,
        prompt: nextPrompt,
        ...(nextTodos.length > 0 ? { manualTodos: nextTodos } : {}),
        approvalStatus: "changes_requested",
        activity,
        updatedAt: now,
      }
    }),
  }
}

export function archiveTask(board: Board, taskID: string, now = Date.now()): Board {
  return {
    ...board,
    tasks: board.tasks.map((task) =>
      task.id === taskID
        ? {
            ...task,
            archived: true,
            archivedAt: now,
            updatedAt: now,
            ...(!task.archived
              ? { activity: pushActivity(task.activity, makeActivityEvent("archived", now)) }
              : {}),
          }
        : task,
    ),
  }
}

export function restoreTask(board: Board, taskID: string, now = Date.now()): Board {
  return {
    ...board,
    tasks: board.tasks.map((task) =>
      task.id === taskID
        ? {
            ...task,
            archived: false,
            archivedAt: undefined,
            updatedAt: now,
            ...(task.archived
              ? { activity: pushActivity(task.activity, makeActivityEvent("restored", now)) }
              : {}),
          }
        : task,
    ),
  }
}

/** Moves multiple tasks to the end of `categoryID` in a single atomic board update. */
export function bulkMoveTasks(
  board: Board,
  taskIDs: readonly string[],
  categoryID: string,
  now = Date.now(),
): { board: Board; movedTaskIDs: string[] } {
  const targets = new Set(taskIDs)
  if (targets.size === 0) return { board, movedTaskIDs: [] }
  let next = board
  const movedTaskIDs: string[] = []
  for (const id of targets) {
    const task = next.tasks.find((item) => item.id === id)
    if (!task || task.archived || task.categoryID === categoryID) continue
    const updated = moveTask(next, id, categoryID, Number.MAX_SAFE_INTEGER, now)
    if (updated !== next) {
      next = updated
      movedTaskIDs.push(id)
    }
  }
  return { board: next, movedTaskIDs }
}

/** Adds a project tag to multiple tasks in a single atomic board update. */
export function bulkAddTag(
  board: Board,
  projectID: string,
  taskIDs: readonly string[],
  tagID: string,
  now = Date.now(),
): Board {
  const targets = new Set(taskIDs)
  if (targets.size === 0) return board
  if (!tagsOf(board, projectID).some((tag) => tag.id === tagID)) return board
  let changed = false
  const tasks = board.tasks.map((task) => {
    if (!targets.has(task.id) || task.projectID !== projectID || task.archived) return task
    if (task.tagIDs?.includes(tagID)) return task
    changed = true
    return {
      ...task,
      tagIDs: [...(task.tagIDs ?? []), tagID],
      updatedAt: now,
    }
  })
  return changed ? { ...board, tasks } : board
}

/** Removes a project tag from multiple tasks in a single atomic board update. */
export function bulkRemoveTag(
  board: Board,
  projectID: string,
  taskIDs: readonly string[],
  tagID: string,
  now = Date.now(),
): Board {
  const targets = new Set(taskIDs)
  if (targets.size === 0) return board
  let changed = false
  const tasks = board.tasks.map((task) => {
    if (!targets.has(task.id) || task.projectID !== projectID || task.archived) return task
    if (!task.tagIDs?.includes(tagID)) return task
    changed = true
    const tagIDs = task.tagIDs.filter((id) => id !== tagID)
    return {
      ...task,
      tagIDs: tagIDs.length > 0 ? tagIDs : undefined,
      updatedAt: now,
    }
  })
  return changed ? { ...board, tasks } : board
}

/** Archives multiple non-archived tasks in a single atomic board update. */
export function bulkArchiveTasks(
  board: Board,
  taskIDs: readonly string[],
  now = Date.now(),
): { board: Board; archivedCount: number } {
  const targets = new Set(taskIDs)
  if (targets.size === 0) return { board, archivedCount: 0 }
  let archivedCount = 0
  const tasks = board.tasks.map((task) => {
    if (!targets.has(task.id) || task.archived) return task
    archivedCount += 1
    return {
      ...task,
      archived: true,
      archivedAt: now,
      updatedAt: now,
      activity: pushActivity(task.activity, makeActivityEvent("archived", now)),
    }
  })
  return archivedCount > 0 ? { board: { ...board, tasks }, archivedCount } : { board, archivedCount: 0 }
}

export function deleteTask(board: Board, taskID: string): Board {
  const task = board.tasks.find((item) => item.id === taskID)
  if (!task) return board
  const tasks = board.tasks
    .filter((item) => item.id !== taskID)
    .map((item) => {
      if (!item.blockedBy?.includes(taskID)) return item
      const nextBlockedBy = item.blockedBy.filter((id) => id !== taskID)
      return { ...item, blockedBy: nextBlockedBy.length ? nextBlockedBy : undefined }
    })
  return {
    ...board,
    tasks: renumberGroup(tasks, task.projectID, task.categoryID, task.serverID),
  }
}

/** Re-inserts a task snapshot after a delete, clamped to the current column and tag set. */
export function restoreDeletedTask(board: Board, task: Task): Board {
  if (board.tasks.some((item) => item.id === task.id)) return board
  const projectCategories = sortedCategories(categorySet(board, task.projectID))
  const category = projectCategories.find((item) => item.id === task.categoryID) ?? projectCategories[0]
  if (!category) return board

  const projectTags = tagsOf(board, task.projectID)
  const tagIDs = (task.tagIDs ?? []).filter((id) => projectTags.some((tag) => tag.id === id))
  const restored: Task = {
    ...task,
    categoryID: category.id,
    tagIDs: tagIDs.length ? tagIDs : undefined,
  }

  const group = groupOf(board.tasks, task.projectID, category.id, task.serverID)
  const index = Math.max(0, Math.min(task.position, group.length))
  group.splice(index, 0, restored)
  const positions = new Map(group.map((item, position) => [item.id, position]))

  return {
    ...board,
    tasks: [
      ...board.tasks.map((item) => {
        if (!taskInScope(item, task.projectID, task.serverID) || item.categoryID !== category.id) return item
        const position = positions.get(item.id)
        return position === undefined ? item : { ...item, position }
      }),
      restored,
    ],
  }
}

export function normalizeTagRole(value: unknown): TagRole | undefined {
  return value === "primary" ? "primary" : undefined
}

/** Normalizes a tag's optional default checklist: trimmed, de-duplicated, capped at 30 items. */
export function normalizeTagDefaultTodos(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items: string[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    if (typeof raw !== "string") continue
    const content = raw.trim()
    if (!content) continue
    const key = content.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    items.push(content)
    if (items.length >= MAX_TAG_DEFAULT_TODOS) break
  }
  return items.length > 0 ? items : undefined
}

export function tagRole(tag: Pick<Tag, "role">): TagRole {
  return tag.role === "primary" ? "primary" : "auxiliary"
}

/** Returns tags with primary tags placed before auxiliary tags while preserving relative order. */
export function sortTagsByRole(tags: readonly Tag[]): Tag[] {
  const primaries: Tag[] = []
  const auxiliaries: Tag[] = []
  for (const tag of tags) {
    if (tag.role === "primary") primaries.push(tag)
    else auxiliaries.push(tag)
  }
  return [...primaries, ...auxiliaries]
}

export function addTag(
  board: Board,
  projectID: string,
  name: string,
  color?: string,
  role?: TagRole,
): Board {
  const current = tagsOf(board, projectID)
  const tag: Tag = {
    id: newID("tag"),
    name: name.trim() || "Tag",
    color: safeColor(color, COLORS[current.length % COLORS.length]!),
    ...(role === "primary" ? { role: "primary" } : {}),
  }
  return writeTags(board, projectID, [...current, tag])
}

export const MAX_BRAND_LOGO_LENGTH = 500_000
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+$/i

/** Validates a brand logo URL: allows only http(s) URLs or bounded base64 data:image/* URIs. */
export function safeBrandLogoUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_BRAND_LOGO_LENGTH) return undefined
  if (SAFE_DATA_IMAGE_RE.test(trimmed)) return trimmed
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString()
    }
  } catch {
    return undefined
  }
  return undefined
}

function cleanBrandText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim().slice(0, maxLength)
  return trimmed || undefined
}

export function normalizeBrandProfile(input: unknown): BrandProfile | undefined {
  if (!isRecord(input)) return undefined
  const name = cleanBrandText(input.name, 120)
  const subtitle = cleanBrandText(input.subtitle, 160)
  const logoUrl = safeBrandLogoUrl(input.logoUrl)
  const primaryColor =
    typeof input.primaryColor === "string" && /^#[0-9a-f]{6}$/i.test(input.primaryColor.trim())
      ? input.primaryColor.trim().toLowerCase()
      : undefined
  const secondaryColor =
    typeof input.secondaryColor === "string" && /^#[0-9a-f]{6}$/i.test(input.secondaryColor.trim())
      ? input.secondaryColor.trim().toLowerCase()
      : undefined
  const clientName = cleanBrandText(input.clientName, 120)
  const footerText = cleanBrandText(input.footerText, 240)
  const out: BrandProfile = {
    ...(name ? { name } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(logoUrl ? { logoUrl } : {}),
    ...(primaryColor ? { primaryColor } : {}),
    ...(secondaryColor ? { secondaryColor } : {}),
    ...(clientName ? { clientName } : {}),
    ...(footerText ? { footerText } : {}),
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function setBrandProfile(board: Board, profile: BrandProfile | null | undefined): Board {
  const normalized = profile ? normalizeBrandProfile(profile) : undefined
  if (!normalized) {
    if (!board.brandProfile) return board
    const { brandProfile: _removed, ...rest } = board
    return rest
  }
  return { ...board, brandProfile: normalized }
}

export function updateTag(
  board: Board,
  projectID: string,
  tagID: string,
  patch: {
    name?: string
    color?: string
    clientVisible?: boolean
    role?: TagRole
    defaultTodos?: readonly string[] | null
  },
): Board {
  const current = tagsOf(board, projectID)
  if (!current.some((tag) => tag.id === tagID)) return board
  return writeTags(
    board,
    projectID,
    current.map((tag) => {
      if (tag.id !== tagID) return tag
      const clientVisible =
        patch.clientVisible === undefined ? tag.clientVisible : patch.clientVisible === false ? false : undefined
      const role = patch.role === undefined ? tag.role : normalizeTagRole(patch.role)
      const defaultTodos =
        patch.defaultTodos === undefined
          ? tag.defaultTodos
          : patch.defaultTodos === null
            ? undefined
            : normalizeTagDefaultTodos(patch.defaultTodos)
      const { clientVisible: _oldVis, role: _oldRole, defaultTodos: _oldDefaultTodos, ...rest } = tag
      return {
        ...rest,
        name: patch.name?.trim() || tag.name,
        color: patch.color ? safeColor(patch.color, tag.color) : tag.color,
        ...(role === "primary" ? { role: "primary" } : {}),
        ...(clientVisible === false ? { clientVisible: false } : {}),
        ...(defaultTodos && defaultTodos.length > 0 ? { defaultTodos } : {}),
      }
    }),
  )
}

/** Deletes a project's tag and removes it from that project's tasks only. */
export function deleteTag(board: Board, projectID: string, tagID: string): Board {
  const current = tagsOf(board, projectID)
  if (!current.some((tag) => tag.id === tagID)) return board
  return {
    ...writeTags(
      board,
      projectID,
      current.filter((tag) => tag.id !== tagID),
    ),
    tasks: board.tasks.map((task) => {
      if (task.projectID !== projectID || !task.tagIDs?.includes(tagID)) return task
      const tagIDs = task.tagIDs.filter((id) => id !== tagID)
      return { ...task, tagIDs: tagIDs.length ? tagIDs : undefined }
    }),
  }
}

export function taskTags(board: Board, task: Task): Tag[] {
  const ids = new Set(task.tagIDs ?? [])
  return tagsOf(board, task.projectID).filter((tag) => ids.has(tag.id))
}

export function addCategory(board: Board, projectID: string, name: string, color?: string): Board {
  const current = sortedCategories(categorySet(board, projectID))
  const category: Category = {
    id: newID("category"),
    name: name.trim() || "Column",
    color: safeColor(color, COLORS[current.length % COLORS.length]!),
    position: current.length,
  }
  return writeCategories(board, projectID, [...current, category])
}

export function updateCategory(
  board: Board,
  projectID: string,
  categoryID: string,
  patch: { name?: string; color?: string; wipLimit?: number | null },
): Board {
  const current = sortedCategories(categorySet(board, projectID))
  if (!current.some((category) => category.id === categoryID)) return board
  return writeCategories(
    board,
    projectID,
    current.map((category) => {
      if (category.id !== categoryID) return category
      const { wipLimit: _oldWip, ...rest } = category
      const wipLimit =
        patch.wipLimit === undefined
          ? category.wipLimit
          : patch.wipLimit === null
            ? undefined
            : normalizeWipLimit(patch.wipLimit)
      return {
        ...rest,
        name: patch.name?.trim() || category.name,
        color: patch.color ? safeColor(patch.color, category.color) : category.color,
        ...(wipLimit !== undefined ? { wipLimit } : {}),
      }
    }),
  )
}

export function moveCategory(board: Board, projectID: string, categoryID: string, delta: number): Board {
  const categories = sortedCategories(categorySet(board, projectID))
  const current = categories.findIndex((category) => category.id === categoryID)
  if (current < 0) return board
  const next = Math.max(0, Math.min(categories.length - 1, current + delta))
  if (next === current) return board
  const [moved] = categories.splice(current, 1)
  if (!moved) return board
  categories.splice(next, 0, moved)
  return writeCategories(board, projectID, categories)
}

/** Deletes a project's column and re-homes its tasks. The last column cannot be deleted. */
export function deleteCategory(board: Board, projectID: string, categoryID: string): Board {
  const current = sortedCategories(categorySet(board, projectID))
  if (!current.some((category) => category.id === categoryID)) return board
  if (current.length <= 1) return board
  const remaining = current.filter((category) => category.id !== categoryID)
  const fallback = remaining[0]
  if (!fallback) return board

  const mapped = board.tasks.map((task) =>
    task.projectID === projectID && task.categoryID === categoryID
      ? { ...task, categoryID: fallback.id }
      : task,
  )
  const tasks = renumberGroup(mapped, projectID, fallback.id)

  return {
    ...writeCategories(board, projectID, remaining),
    tasks,
  }
}

function normalizeCategoryList(input: unknown): Category[] {
  const rawList = Array.isArray(input) ? input : []
  const categories: Category[] = []
  const seen = new Set<string>()
  for (const raw of rawList) {
    if (!raw || typeof raw.id !== "string" || !raw.id || seen.has(raw.id)) continue
    seen.add(raw.id)
    const wipLimit = normalizeWipLimit(raw.wipLimit)
    categories.push({
      id: raw.id,
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "Column",
      color: safeColor(raw.color, COLORS[categories.length % COLORS.length]!),
      position: typeof raw.position === "number" && Number.isFinite(raw.position) ? raw.position : categories.length,
      ...(wipLimit !== undefined ? { wipLimit } : {}),
    })
  }
  return renumberCategories(categories)
}

function normalizeTagList(input: unknown): Tag[] {
  const rawList = Array.isArray(input) ? input : []
  const tags: Tag[] = []
  const seen = new Set<string>()
  for (const raw of rawList) {
    if (!raw || typeof raw.id !== "string" || !raw.id || seen.has(raw.id)) continue
    seen.add(raw.id)
    const defaultTodos = normalizeTagDefaultTodos(raw.defaultTodos)
    tags.push({
      id: raw.id,
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "Tag",
      color: safeColor(raw.color, COLORS[tags.length % COLORS.length]!),
      ...(raw.role === "primary" ? { role: "primary" } : {}),
      ...(raw.clientVisible === false ? { clientVisible: false } : {}),
      ...(defaultTodos ? { defaultTodos } : {}),
    })
  }
  return tags
}

/** A stable board key for equality checks; object key order does not matter. */
export function boardKey(board: Board): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical)
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.keys(value as Record<string, unknown>)
          .sort()
          .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
      )
    }
    return value
  }
  return JSON.stringify(canonical(board))
}

export function sameBoard(a: Board, b: Board): boolean {
  return boardKey(a) === boardKey(b)
}

/** Repairs stored data after a schema change or hand-edited board file. */
export function normalizeBoard(input: Partial<Board> | undefined): Board {
  const categories = normalizeCategoryList(input?.categories)
  if (categories.length === 0) categories.push(...defaultBoard().categories)
  const orderedCategories = renumberCategories(categories)

  const rawByProject = isRecord(input?.categoriesByProject) ? input!.categoriesByProject : {}
  const byProject: Record<string, Category[]> = {}
  for (const [projectID, rawList] of Object.entries(rawByProject)) {
    if (!projectID) continue
    const list = normalizeCategoryList(rawList)
    if (list.length > 0) byProject[projectID] = list
  }

  const tags = normalizeTagList(input?.tags)
  const rawTagsByProject = isRecord(input?.tagsByProject) ? input!.tagsByProject : {}
  const tagsByProject: Record<string, Tag[]> = {}
  for (const [projectID, rawList] of Object.entries(rawTagsByProject)) {
    if (!projectID) continue
    tagsByProject[projectID] = normalizeTagList(rawList)
  }

  const tasksInput = Array.isArray(input?.tasks) ? input!.tasks : []
  if (tags.length > 0) {
    for (const raw of tasksInput) {
      if (!raw || typeof raw.id !== "string" || typeof raw.projectID !== "string" || !raw.projectID) continue
      if (Object.prototype.hasOwnProperty.call(tagsByProject, raw.projectID)) continue
      tagsByProject[raw.projectID] = tags.map((tag) => ({ ...tag }))
    }
  }

  const tasks: Task[] = []
  const seenTasks = new Set<string>()
  for (const raw of tasksInput) {
    if (!raw || typeof raw.id !== "string" || !raw.id || seenTasks.has(raw.id)) continue
    if (typeof raw.branch !== "string" || typeof raw.projectID !== "string") continue
    seenTasks.add(raw.id)
    const projectCategories = byProject[raw.projectID] ?? orderedCategories
    const latest = new Map(projectCategories.map((category) => [category.id, category.position]))
    const fallback = projectCategories[0]!.id
    const categoryID = typeof raw.categoryID === "string" && latest.has(raw.categoryID) ? raw.categoryID : fallback
    const createdAt = typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now()
    const rawTagIDs: string[] = Array.isArray(raw.tagIDs)
      ? (raw.tagIDs as unknown[]).filter((id): id is string => typeof id === "string")
      : []
    const projectTags = tagsByProject[raw.projectID] ?? tags
    const tagIDs = [...new Set<string>(rawTagIDs)].filter((id: string) =>
      projectTags.some((tag) => tag.id === id),
    )
    tasks.push({
      id: raw.id,
      title: typeof raw.title === "string" && raw.title.trim() ? raw.title : raw.branch,
      projectID: raw.projectID,
      projectRoot: typeof raw.projectRoot === "string" ? raw.projectRoot : "",
      projectName: typeof raw.projectName === "string" && raw.projectName ? raw.projectName : raw.projectID,
      serverID: typeof raw.serverID === "string" && raw.serverID ? raw.serverID : undefined,
      branch: raw.branch,
      baseBranch: typeof raw.baseBranch === "string" ? raw.baseBranch : undefined,
      worktreePath: typeof raw.worktreePath === "string" ? raw.worktreePath : undefined,
      worktreeMode: normalizeWorktreeMode(raw.worktreeMode),
      directory: typeof raw.directory === "string" && raw.directory.trim() ? raw.directory.trim() : undefined,
      categoryID,
      position: typeof raw.position === "number" && Number.isFinite(raw.position) ? raw.position : 0,
      tagIDs: tagIDs.length ? tagIDs : undefined,
      sessionID: typeof raw.sessionID === "string" ? raw.sessionID : undefined,
      harness: typeof raw.harness === "string" && raw.harness.trim() ? raw.harness.trim() : undefined,
      model: typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : undefined,
      ...(() => {
        const effort = normalizeReasoningEffort(raw.effort)
        return effort ? { effort } : {}
      })(),
      prompt: typeof raw.prompt === "string" && raw.prompt.trim() ? raw.prompt.trim() : undefined,
      externalUrl: typeof raw.externalUrl === "string" && raw.externalUrl.trim() ? raw.externalUrl.trim() : undefined,
      ...(() => {
        const links = normalizeTaskLinks(raw.links)
        return links ? { links } : {}
      })(),
      ...(() => {
        const activity = normalizeTaskActivity(raw.activity)
        return activity ? { activity } : {}
      })(),
      revision: normalizeRevision(raw.revision),
      dueDate: normalizeDueDate(raw.dueDate),
      manualTodos: normalizeManualTodos(raw.manualTodos),
      blockedBy: Array.isArray(raw.blockedBy)
        ? (raw.blockedBy as unknown[]).filter((id): id is string => typeof id === "string" && id.length > 0)
        : undefined,
      assignee: typeof raw.assignee === "string" && raw.assignee.trim() ? raw.assignee.trim() : undefined,
      approvalStatus: normalizeApprovalStatus(raw.approvalStatus),
      stageEnteredAt:
        typeof raw.stageEnteredAt === "number" && Number.isFinite(raw.stageEnteredAt)
          ? raw.stageEnteredAt
          : undefined,
      ...(() => {
        const runs = normalizeTaskRuns(raw.runs)
        return runs ? { runs } : {}
      })(),
      notes: typeof raw.notes === "string" ? raw.notes : undefined,
      createdAt,
      updatedAt: typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt,
      archived: raw.archived === true,
      archivedAt: typeof raw.archivedAt === "number" ? raw.archivedAt : undefined,
    })
  }

  // Sanitize blockedBy references (same-project, existing IDs, deduped, no self-reference, acyclic).
  const taskByID = new Map(tasks.map((task) => [task.id, task]))
  const acceptedBlockedBy = new Map<string, string[]>()
  const dagView: Board = { version: BOARD_VERSION, categories: orderedCategories, tasks: tasks.map((task) => ({ ...task, blockedBy: undefined })) }
  const dagTaskIndex = new Map(dagView.tasks.map((task, idx) => [task.id, idx]))
  const dagTasks = [...dagView.tasks]
  for (const task of tasks) {
    if (!task.blockedBy || task.blockedBy.length === 0) continue
    const accepted: string[] = []
    const seenDeps = new Set<string>()
    for (const depID of task.blockedBy) {
      if (depID === task.id || seenDeps.has(depID)) continue
      const dep = taskByID.get(depID)
      if (!dep || dep.projectID !== task.projectID) continue
      const trial: Board = { version: BOARD_VERSION, categories: orderedCategories, tasks: dagTasks }
      if (wouldCreateCycle(trial, task.id, depID)) continue
      seenDeps.add(depID)
      accepted.push(depID)
      const idx = dagTaskIndex.get(task.id)
      if (idx !== undefined) {
        dagTasks[idx] = { ...dagTasks[idx]!, blockedBy: [...accepted] }
      }
    }
    if (accepted.length > 0) acceptedBlockedBy.set(task.id, accepted)
  }

  let renumbered: Task[] = tasks.map((task) => ({
    ...task,
    blockedBy: acceptedBlockedBy.get(task.id),
  }))
  for (const projectID of new Set(renumbered.map((task) => task.projectID))) {
    for (const category of byProject[projectID] ?? orderedCategories) {
      renumbered = renumberGroup(renumbered, projectID, category.id)
    }
  }

  const mode = normalizeKanbanMode(input?.mode)
  const automations = normalizeAutomations(input?.automations)
  const taskTemplates = normalizeTaskTemplates(input?.taskTemplates)
  const savedFilters = normalizeSavedFilters(input?.savedFilters)
  const meetingSnapshots = normalizeMeetingSnapshots(input?.meetingSnapshots)
  const brandProfile = normalizeBrandProfile(input?.brandProfile)
  return {
    version: BOARD_VERSION,
    ...(mode ? { mode } : {}),
    tags,
    ...(Object.keys(tagsByProject).length > 0 ? { tagsByProject } : {}),
    categories: orderedCategories,
    ...(Object.keys(byProject).length > 0 ? { categoriesByProject: byProject } : {}),
    ...(automations ? { automations } : {}),
    ...(taskTemplates ? { taskTemplates } : {}),
    ...(savedFilters ? { savedFilters } : {}),
    ...(meetingSnapshots ? { meetingSnapshots } : {}),
    ...(brandProfile ? { brandProfile } : {}),
    tasks: renumbered,
  }
}

export function categories(board: Board, projectID?: string): Category[] {
  return sortedCategories(categorySet(board, projectID))
}

export function tasksFor(
  board: Board,
  projectID: string,
  categoryID: string,
  archived = false,
  serverID?: string,
): Task[] {
  return groupOf(board.tasks, projectID, categoryID, serverID).filter((task) => task.archived === archived)
}

export function archivedTasks(board: Board, projectID: string, serverID?: string): Task[] {
  return board.tasks
    .filter((task) => taskInScope(task, projectID, serverID) && task.archived)
    .sort((a, b) => (b.archivedAt ?? b.updatedAt) - (a.archivedAt ?? a.updatedAt))
}

/** Keeps a task's current session binding when the imported file omits one. */
export function mergeSessionBindings(imported: Board, current: Board): Board {
  const byID = new Map(current.tasks.map((task) => [task.id, task]))
  return {
    ...imported,
    tasks: imported.tasks.map((task) => ({
      ...task,
      sessionID: task.sessionID ?? byID.get(task.id)?.sessionID,
    })),
  }
}

export function projectTaskCounts(
  board: Board,
  projectID: string,
  serverID?: string,
): { total: number; archived: number } {
  const tasks = board.tasks.filter((task) => taskInScope(task, projectID, serverID))
  return { total: tasks.filter((task) => !task.archived).length, archived: tasks.filter((task) => task.archived).length }
}

export function categoryAt(board: Board, projectID: string, index: number): Category | undefined {
  return sortedCategories(categorySet(board, projectID))[index]
}

export function categoryOf(board: Board, task: Task): Category | undefined {
  return categorySet(board, task.projectID).find((category) => category.id === task.categoryID)
}

export function categoryIndex(board: Board, projectID: string, categoryID: string): number {
  return categoryPosition(board, projectID, categoryID)
}

export function hasBranch(
  board: Board,
  projectID: string,
  branch: string,
  exceptTaskID?: string,
  serverID?: string,
): boolean {
  const value = branch.trim()
  if (!value) return false
  return board.tasks.some(
    (task) =>
      taskInScope(task, projectID, serverID) &&
      task.branch === value &&
      task.id !== exceptTaskID,
  )
}

export function taskByID(board: Board, taskID: string): Task | undefined {
  return board.tasks.find((task) => task.id === taskID)
}
