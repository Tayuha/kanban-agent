import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import {
  DEFAULT_COMMAND_TEMPLATE,
  DEFAULT_PREFS,
  normalizeBoardGroupBy,
  normalizeBrandProfile,
  normalizeKanbanMode,
} from "../shared/board.ts"
import { normalizeReasoningEffort, normalizeReasoningEfforts } from "../shared/effort.ts"
import { baseName } from "../shared/projects.ts"
import { normalizePath } from "../shared/status.ts"
import type {
  Alignment,
  BoardView,
  BrandPreset,
  Density,
  DiscoveredOpenCodeAgent,
  DiscoveredOpenCodeModel,
  ExecutionProfile,
  HandoffAction,
  HandoffEditor,
  KanbanMode,
  LocalePref,
  OpenCodeDiscovery,
  Prefs,
  RegisteredProject,
  ThemeMode,
  WorktreeMode,
} from "../shared/types.ts"
import { BOARD_FILE } from "./board-file.ts"
import { sanitizeWebhooks } from "./webhooks.ts"

const APP_DIR = "kanban-agent"

export type AppConfig = {
  version: 1
  projects: RegisteredProject[]
  prefs: Prefs
}

export function resolveConfigDir(override?: string): string {
  if (override?.trim()) return resolve(override.trim())
  if (process.env.KANBAN_AGENT_CONFIG_DIR?.trim()) {
    return resolve(process.env.KANBAN_AGENT_CONFIG_DIR.trim())
  }
  const xdg = process.env.XDG_CONFIG_HOME?.trim()
  return join(xdg || join(homedir(), ".config"), APP_DIR)
}

export function resolveDataDir(override?: string): string {
  if (override?.trim()) return resolve(override.trim())
  if (process.env.KANBAN_AGENT_DATA_DIR?.trim()) {
    return resolve(process.env.KANBAN_AGENT_DATA_DIR.trim())
  }
  const xdg = process.env.XDG_DATA_HOME?.trim()
  return join(xdg || join(homedir(), ".local", "share"), APP_DIR)
}

export function projectIdForRoot(canonicalRoot: string): string {
  const hash = createHash("sha256").update(normalizePath(canonicalRoot)).digest("hex").slice(0, 12)
  return `proj_${hash}`
}

const VALID_VIEWS = new Set<BoardView>(["board", "schedule", "overview", "detail", "archive", "help"])
const VALID_ALIGNMENTS = new Set<Alignment>(["fit", "scroll"])
const VALID_DENSITIES = new Set<Density>(["comfortable", "compact"])
const VALID_THEMES = new Set<ThemeMode>(["system", "light", "dark"])
const VALID_LOCALES = new Set<LocalePref>(["auto", "en", "pt-BR"])
const VALID_WORKTREE_MODES = new Set<WorktreeMode>(["branch", "detached"])
const VALID_EDITORS = new Set<HandoffEditor>(["vscode", "cursor", "zed", "custom"])
const VALID_HANDOFF_ACTIONS = new Set<HandoffAction>(["editor", "copy-command", "copy-prompt", "url"])
const MAX_EXECUTION_PROFILES = 30
export const MAX_DISCOVERED_OPENCODE_MODELS = 500
export const MAX_DISCOVERED_OPENCODE_AGENTS = 500
const MAX_BRAND_PRESETS = 20

function sanitizeBrandPresets(raw: unknown): BrandPreset[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const presets: BrandPreset[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === "string" ? rec.id.trim() : ""
    const label = typeof rec.label === "string" ? rec.label.trim().slice(0, 80) : ""
    if (!id || !label || seen.has(id)) continue
    const profile = normalizeBrandProfile(rec)
    if (!profile) continue
    seen.add(id)
    presets.push({ ...profile, id, label })
    if (presets.length >= MAX_BRAND_PRESETS) break
  }
  return presets.length > 0 ? presets : undefined
}

function sanitizeExecutionProfiles(raw: unknown): ExecutionProfile[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const profiles: ExecutionProfile[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === "string" ? rec.id.trim() : ""
    const name = typeof rec.name === "string" ? rec.name.trim() : ""
    const harness = typeof rec.harness === "string" ? rec.harness.trim() : ""
    if (!id || !name || !harness || seen.has(id)) continue
    seen.add(id)
    const model = typeof rec.model === "string" && rec.model.trim() ? rec.model.trim() : undefined
    const effort = normalizeReasoningEffort(rec.effort)
    const supportedEfforts = normalizeReasoningEfforts(rec.supportedEfforts)
    const commandTemplate =
      typeof rec.commandTemplate === "string" && rec.commandTemplate.trim()
        ? rec.commandTemplate.trim()
        : undefined
    const editor =
      typeof rec.editor === "string" && VALID_EDITORS.has(rec.editor as HandoffEditor)
        ? (rec.editor as HandoffEditor)
        : undefined
    profiles.push({
      id,
      name,
      harness,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(supportedEfforts ? { supportedEfforts } : {}),
      ...(commandTemplate ? { commandTemplate } : {}),
      ...(editor ? { editor } : {}),
    })
    if (profiles.length >= MAX_EXECUTION_PROFILES) break
  }
  return profiles.length > 0 ? profiles : undefined
}

function sanitizeOpenCodeDiscovery(raw: unknown): OpenCodeDiscovery | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  if (typeof rec.updatedAt !== "number" || !Number.isFinite(rec.updatedAt) || rec.updatedAt <= 0) {
    return undefined
  }
  const rawModels = Array.isArray(rec.models) ? rec.models : []
  const rawAgents = Array.isArray(rec.agents) ? rec.agents : []

  const models: DiscoveredOpenCodeModel[] = []
  const seenModels = new Set<string>()
  for (const item of rawModels) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue
    const modelRec = item as Record<string, unknown>
    const id = typeof modelRec.id === "string" ? modelRec.id.trim().slice(0, 160) : ""
    if (!id || seenModels.has(id)) continue
    seenModels.add(id)
    const supportedEfforts = normalizeReasoningEfforts(modelRec.supportedEfforts)
    models.push({ id, ...(supportedEfforts ? { supportedEfforts } : {}) })
    if (models.length >= MAX_DISCOVERED_OPENCODE_MODELS) break
  }

  const agents: DiscoveredOpenCodeAgent[] = []
  const seenAgents = new Set<string>()
  for (const item of rawAgents) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue
    const agentRec = item as Record<string, unknown>
    const id = typeof agentRec.id === "string" ? agentRec.id.trim().slice(0, 120) : ""
    if (!id || id.startsWith("-") || seenAgents.has(id)) continue
    seenAgents.add(id)
    const description =
      typeof agentRec.description === "string" && agentRec.description.trim()
        ? agentRec.description.trim().slice(0, 500)
        : undefined
    agents.push({ id, ...(description ? { description } : {}) })
    if (agents.length >= MAX_DISCOVERED_OPENCODE_AGENTS) break
  }

  return { updatedAt: rec.updatedAt, models, agents }
}

export function sanitizePrefs(raw: unknown, base: Prefs = DEFAULT_PREFS): Prefs {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const view = typeof input.view === "string" && VALID_VIEWS.has(input.view as BoardView)
    ? (input.view as BoardView)
    : base.view
  const groupBy =
    input.groupBy === null
      ? undefined
      : normalizeBoardGroupBy(input.groupBy) ?? base.groupBy
  const alignment = typeof input.alignment === "string" && VALID_ALIGNMENTS.has(input.alignment as Alignment)
    ? (input.alignment as Alignment)
    : base.alignment
  const columnWidth = typeof input.columnWidth === "number" && Number.isFinite(input.columnWidth) && input.columnWidth >= 180 && input.columnWidth <= 520
    ? Math.round(input.columnWidth)
    : base.columnWidth
  const density = typeof input.density === "string" && VALID_DENSITIES.has(input.density as Density)
    ? (input.density as Density)
    : base.density
  const theme = typeof input.theme === "string" && VALID_THEMES.has(input.theme as ThemeMode)
    ? (input.theme as ThemeMode)
    : base.theme
  const locale = typeof input.locale === "string" && VALID_LOCALES.has(input.locale as LocalePref)
    ? (input.locale as LocalePref)
    : base.locale
  const defaultKanbanMode = normalizeKanbanMode(input.defaultKanbanMode) ?? base.defaultKanbanMode
  const tourCompleted = typeof input.tourCompleted === "boolean" ? input.tourCompleted : base.tourCompleted
  const notify = typeof input.notify === "boolean" ? input.notify : base.notify
  const defaultCategoryID =
    input.defaultCategoryID === null || input.defaultCategoryID === ""
      ? undefined
      : typeof input.defaultCategoryID === "string"
        ? input.defaultCategoryID
        : base.defaultCategoryID
  const initialPrompt = typeof input.initialPrompt === "string" ? input.initialPrompt : base.initialPrompt
  const defaultWorktreeMode =
    typeof input.defaultWorktreeMode === "string" && VALID_WORKTREE_MODES.has(input.defaultWorktreeMode as WorktreeMode)
      ? (input.defaultWorktreeMode as WorktreeMode)
      : base.defaultWorktreeMode
  const defaultHarness = typeof input.defaultHarness === "string" ? input.defaultHarness.trim() : base.defaultHarness
  const defaultModel = typeof input.defaultModel === "string" ? input.defaultModel.trim() : base.defaultModel
  const defaultEffort =
    input.defaultEffort === null || input.defaultEffort === ""
      ? undefined
      : input.defaultEffort === undefined
        ? base.defaultEffort
        : normalizeReasoningEffort(input.defaultEffort) ?? base.defaultEffort
  const handoffEditor =
    typeof input.handoffEditor === "string" && VALID_EDITORS.has(input.handoffEditor as HandoffEditor)
      ? (input.handoffEditor as HandoffEditor)
      : base.handoffEditor
  const handoffCustomUri =
    input.handoffCustomUri === null || input.handoffCustomUri === ""
      ? undefined
      : typeof input.handoffCustomUri === "string"
        ? input.handoffCustomUri.trim()
        : base.handoffCustomUri
  const handoffCommandTemplate =
    typeof input.handoffCommandTemplate === "string"
      ? input.handoffCommandTemplate.trim() || DEFAULT_COMMAND_TEMPLATE
      : base.handoffCommandTemplate
  const defaultHandoffAction =
    typeof input.defaultHandoffAction === "string" && VALID_HANDOFF_ACTIONS.has(input.defaultHandoffAction as HandoffAction)
      ? (input.defaultHandoffAction as HandoffAction)
      : base.defaultHandoffAction
  const worktreeBaseDir =
    input.worktreeBaseDir === null || input.worktreeBaseDir === ""
      ? undefined
      : typeof input.worktreeBaseDir === "string"
        ? input.worktreeBaseDir.trim()
        : base.worktreeBaseDir
  const syncDir =
    input.syncDir === null || input.syncDir === ""
      ? undefined
      : typeof input.syncDir === "string"
        ? input.syncDir.trim() || undefined
        : base.syncDir
  const lastProjectID =
    input.lastProjectID === null || input.lastProjectID === ""
      ? undefined
      : typeof input.lastProjectID === "string"
        ? input.lastProjectID
        : base.lastProjectID
  const lastBoardKey =
    input.lastBoardKey === null || input.lastBoardKey === ""
      ? undefined
      : typeof input.lastBoardKey === "string"
        ? input.lastBoardKey
        : base.lastBoardKey
  const executionProfiles =
    input.executionProfiles === null
      ? undefined
      : Array.isArray(input.executionProfiles)
        ? sanitizeExecutionProfiles(input.executionProfiles)
        : base.executionProfiles
          ? sanitizeExecutionProfiles(base.executionProfiles)
          : undefined
  const discoveredOpenCode =
    input.discoveredOpenCode === null
      ? undefined
      : input.discoveredOpenCode === undefined
        ? base.discoveredOpenCode
        : sanitizeOpenCodeDiscovery(input.discoveredOpenCode)
  const brandPresets =
    input.brandPresets === null
      ? undefined
      : Array.isArray(input.brandPresets)
        ? sanitizeBrandPresets(input.brandPresets)
        : base.brandPresets
          ? sanitizeBrandPresets(base.brandPresets)
          : undefined
  const webhooks =
    input.webhooks === null
      ? undefined
      : Array.isArray(input.webhooks)
        ? sanitizeWebhooks(input.webhooks)
        : base.webhooks
          ? sanitizeWebhooks(base.webhooks)
          : undefined

  return {
    view,
    ...(groupBy ? { groupBy } : {}),
    alignment,
    columnWidth,
    density,
    theme,
    locale,
    defaultKanbanMode,
    tourCompleted,
    notify,
    ...(defaultCategoryID ? { defaultCategoryID } : {}),
    initialPrompt,
    defaultWorktreeMode,
    defaultHarness,
    defaultModel,
    ...(defaultEffort ? { defaultEffort } : {}),
    handoffEditor,
    ...(handoffCustomUri ? { handoffCustomUri } : {}),
    handoffCommandTemplate,
    defaultHandoffAction,
    ...(executionProfiles ? { executionProfiles } : {}),
    ...(discoveredOpenCode ? { discoveredOpenCode } : {}),
    ...(brandPresets ? { brandPresets } : {}),
    ...(webhooks ? { webhooks } : {}),
    ...(worktreeBaseDir ? { worktreeBaseDir } : {}),
    ...(syncDir ? { syncDir } : {}),
    ...(lastProjectID ? { lastProjectID } : {}),
    ...(lastBoardKey ? { lastBoardKey } : {}),
  }
}

async function writeFileAtomic(path: string, content: string, mode = 0o600): Promise<void> {
  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`
  try {
    await writeFile(tmp, content, { encoding: "utf8", mode })
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
}

export class ProjectRegistry {
  readonly configDir: string
  readonly dataDir: string
  readonly configPath: string
  private config: AppConfig = { version: 1, projects: [], prefs: { ...DEFAULT_PREFS } }

  constructor(options?: { configDir?: string; dataDir?: string }) {
    this.configDir = resolveConfigDir(options?.configDir)
    this.dataDir = resolveDataDir(options?.dataDir)
    this.configPath = join(this.configDir, "config.json")
  }

  async load(): Promise<void> {
    await mkdir(this.configDir, { recursive: true, mode: 0o700 })
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 })
    try {
      const raw = await readFile(this.configPath, "utf8")
      const parsed = JSON.parse(raw) as Partial<AppConfig>
      const rawProjects = Array.isArray(parsed.projects) ? parsed.projects : []
      const seen = new Set<string>()
      const projects: RegisteredProject[] = []
      for (const item of rawProjects) {
        if (!item || typeof item.id !== "string" || typeof item.root !== "string" || !item.root) continue
        const key = normalizePath(item.root)
        if (seen.has(key)) continue
        seen.add(key)
        projects.push({
          id: item.id,
          name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : baseName(item.root),
          root: item.root,
          isGitRepo: Boolean(item.isGitRepo),
          hasBoardFile: existsSync(join(item.root, BOARD_FILE)),
          kanbanMode: normalizeKanbanMode(item.kanbanMode),
          defaultWorktreeMode:
            item.defaultWorktreeMode === "branch" || item.defaultWorktreeMode === "detached"
              ? item.defaultWorktreeMode
              : undefined,
          defaultHarness: typeof item.defaultHarness === "string" && item.defaultHarness.trim()
            ? item.defaultHarness.trim()
            : undefined,
          defaultModel: typeof item.defaultModel === "string" && item.defaultModel.trim()
            ? item.defaultModel.trim()
            : undefined,
          worktreeBaseDir: typeof item.worktreeBaseDir === "string" && item.worktreeBaseDir.trim()
            ? item.worktreeBaseDir.trim()
            : undefined,
          addedAt: typeof item.addedAt === "number" && Number.isFinite(item.addedAt) ? item.addedAt : Date.now(),
        })
      }
      this.config = {
        version: 1,
        projects: projects.sort((a, b) => a.name.localeCompare(b.name)),
        prefs: sanitizePrefs(parsed.prefs, DEFAULT_PREFS),
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === "ENOENT") {
        this.config = { version: 1, projects: [], prefs: { ...DEFAULT_PREFS } }
        return
      }
      throw error
    }
  }

  private async save(): Promise<void> {
    await mkdir(this.configDir, { recursive: true, mode: 0o700 })
    await writeFileAtomic(this.configPath, JSON.stringify(this.config, null, 2) + "\n", 0o600)
  }

  listProjects(): RegisteredProject[] {
    return this.config.projects.map((project) => ({
      ...project,
      hasBoardFile: existsSync(join(project.root, BOARD_FILE)),
    }))
  }

  getProject(id: string): RegisteredProject | undefined {
    const found = this.config.projects.find((project) => project.id === id)
    if (!found) return undefined
    return { ...found, hasBoardFile: existsSync(join(found.root, BOARD_FILE)) }
  }

  async addProject(
    dirPath: string,
    options: { name?: string; kanbanMode?: KanbanMode; checkGit?: (root: string) => Promise<boolean> } = {},
  ): Promise<{ project: RegisteredProject; created: boolean }> {
    const trimmed = dirPath.trim()
    if (!trimmed) throw new Error("Project directory path is required.")
    const candidate = resolve(trimmed)
    let info
    try {
      info = await stat(candidate)
    } catch {
      throw new Error(`Directory does not exist: ${candidate}`)
    }
    if (!info.isDirectory()) {
      throw new Error(`Path is not a directory: ${candidate}`)
    }
    const canonical = await realpath(candidate)
    const normalized = normalizePath(canonical)
    const existing = this.config.projects.find((item) => normalizePath(item.root) === normalized)
    const isGitRepo = options.checkGit ? await options.checkGit(canonical) : existsSync(join(canonical, ".git"))

    const requestedMode = normalizeKanbanMode(options.kanbanMode)
    if (existing) {
      const updated: RegisteredProject = {
        ...existing,
        root: canonical,
        name: options.name?.trim() || existing.name,
        isGitRepo,
        hasBoardFile: existsSync(join(canonical, BOARD_FILE)),
        kanbanMode: requestedMode ?? existing.kanbanMode,
      }
      this.config.projects = this.config.projects
        .map((item) => (item.id === existing.id ? updated : item))
        .sort((a, b) => a.name.localeCompare(b.name))
      await this.save()
      return { project: updated, created: false }
    }

    const project: RegisteredProject = {
      id: projectIdForRoot(canonical),
      name: options.name?.trim() || baseName(canonical),
      root: canonical,
      isGitRepo,
      hasBoardFile: existsSync(join(canonical, BOARD_FILE)),
      kanbanMode: requestedMode ?? (isGitRepo ? "full" : "simple"),
      addedAt: Date.now(),
    }
    this.config.projects = [...this.config.projects, project].sort((a, b) => a.name.localeCompare(b.name))
    await this.save()
    return { project, created: true }
  }

  async updateProject(
    id: string,
    patch: { name?: string; kanbanMode?: KanbanMode },
  ): Promise<RegisteredProject | undefined> {
    const existing = this.config.projects.find((item) => item.id === id)
    if (!existing) return undefined
    const nextName = typeof patch.name === "string" && patch.name.trim() ? patch.name.trim() : existing.name
    const nextMode = normalizeKanbanMode(patch.kanbanMode) ?? existing.kanbanMode
    const updated: RegisteredProject = {
      ...existing,
      name: nextName,
      hasBoardFile: existsSync(join(existing.root, BOARD_FILE)),
      ...(nextMode ? { kanbanMode: nextMode } : {}),
    }
    this.config.projects = this.config.projects
      .map((item) => (item.id === id ? updated : item))
      .sort((a, b) => a.name.localeCompare(b.name))
    await this.save()
    return updated
  }

  async removeProject(id: string): Promise<boolean> {
    const before = this.config.projects.length
    this.config.projects = this.config.projects.filter((project) => project.id !== id)
    if (this.config.projects.length === before) return false
    if (this.config.prefs.lastProjectID === id) {
      this.config.prefs = sanitizePrefs({ ...this.config.prefs, lastProjectID: undefined })
    }
    await this.save()
    return true
  }

  getPrefs(): Prefs {
    return { ...this.config.prefs }
  }

  async updatePrefs(patch: unknown): Promise<Prefs> {
    this.config.prefs = sanitizePrefs(patch, this.config.prefs)
    await this.save()
    return { ...this.config.prefs }
  }
}
