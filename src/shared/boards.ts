import type {
  Board,
  BoardAutomationRule,
  BoardMap,
  Category,
  Task,
  TaskTemplate,
  Tag,
} from "./types.ts"
import {
  BOARD_VERSION,
  defaultBoard,
  mergeSessionBindings,
  normalizeBoard,
  sameBoard,
  tagsOf,
} from "./board.ts"
import { normalizePath } from "./status.ts"

/**
 * A board's storage key is its canonical project folder. Tasks from duplicate
 * OpenCode project ids for the same folder therefore share one board.
 * A task without a root falls back to `id:<projectID>` for migration.
 */
export function projectKey(root: string | undefined, fallbackID = ""): string {
  const clean = normalizePath(root ?? "")
  if (clean) return clean
  return fallbackID ? `id:${fallbackID}` : ""
}

/** Resolves the key to read/write, keeping a migrated root-less board addressable. */
export function boardKeyFor(
  map: BoardMap,
  root: string | undefined,
  projectID?: string,
): string {
  const key = projectKey(root, projectID)
  const legacy = projectID ? projectKey(undefined, projectID) : ""
  if (key && map[key]) return key
  if (legacy && map[legacy]) return legacy
  return key
}

export function boardIn(map: BoardMap, key: string | undefined): Board {
  return key && map[key] ? map[key]! : defaultBoard()
}

export function boardForProject(
  map: BoardMap,
  root: string | undefined,
  projectID?: string,
): Board {
  return boardIn(map, boardKeyFor(map, root, projectID))
}

export function findTaskIn(
  map: BoardMap,
  taskID: string | undefined,
): { key: string; board: Board; task: Task } | undefined {
  if (!taskID) return undefined
  for (const [key, board] of Object.entries(map)) {
    const task = board.tasks.find((item) => item.id === taskID)
    if (task) return { key, board, task }
  }
  return undefined
}

export function withBoard(map: BoardMap, key: string, board: Board): BoardMap {
  if (!key) return map
  const current = map[key]
  if (current && sameBoard(current, board)) return map
  return { ...map, [key]: board }
}

function projectSlice(board: Board, key: string, projectID?: string): Board {
  const hasAutomations = Boolean(board.automations && board.automations.length > 0)
  const hasTemplates = Boolean(board.taskTemplates && board.taskTemplates.length > 0)
  const hasBrand = Boolean(board.brandProfile && Object.keys(board.brandProfile).length > 0)
  const withMeta = (next: Board): Board => {
    if (!board.mode && !hasAutomations && !hasTemplates && !hasBrand) return next
    return {
      ...next,
      ...(board.mode ? { mode: board.mode } : {}),
      ...(hasAutomations ? { automations: board.automations } : {}),
      ...(hasTemplates ? { taskTemplates: board.taskTemplates } : {}),
      ...(hasBrand ? { brandProfile: board.brandProfile } : {}),
    }
  }
  if (!key && !projectID) return withMeta(defaultBoard())
  const match = (task: Task) =>
    (!!key && projectKey(task.projectRoot, task.projectID) === key) ||
    (!!projectID && !task.projectRoot && task.projectID === projectID)
  const tasks = board.tasks.filter(match)
  if (tasks.length === 0) return withMeta(defaultBoard())

  const owner = tasks[0]!.projectID
  const columns: readonly Category[] =
    board.categoriesByProject?.[owner] ?? board.categories
  const tags: readonly Tag[] = tagsOf(board, owner)
  return normalizeBoard({
    version: BOARD_VERSION,
    ...(board.mode ? { mode: board.mode } : {}),
    ...(hasAutomations ? { automations: board.automations } : {}),
    ...(hasTemplates ? { taskTemplates: board.taskTemplates } : {}),
    ...(hasBrand ? { brandProfile: board.brandProfile } : {}),
    categories: columns,
    tags: [...tags],
    tasks,
  })
}

/**
 * Keeps only one project's slice of a board file. This makes a legacy whole-installation
 * snapshot safe to load per project and ignores hand-edited tasks for other folders.
 */
export function scopeBoardToProject(board: Board, key: string, projectID?: string): Board {
  return projectSlice(normalizeBoard(board), key, projectID)
}

/** Splits the legacy single global board into one board per project folder. */
export function splitLegacyBoard(legacy: Board): BoardMap {
  const normalized = normalizeBoard(legacy)
  const groups = new Map<string, Task[]>()
  for (const task of normalized.tasks) {
    const key = projectKey(task.projectRoot, task.projectID)
    if (!key) continue
    const group = groups.get(key)
    if (group) group.push(task)
    else groups.set(key, [task])
  }

  const map: Record<string, Board> = {}
  for (const [key, tasks] of groups) {
    const owner = tasks[0]?.projectID
    const columns = owner
      ? (normalized.categoriesByProject?.[owner] ?? normalized.categories)
      : normalized.categories
    const tags = owner ? tagsOf(normalized, owner) : (normalized.tags ?? [])
    map[key] = normalizeBoard({
      version: BOARD_VERSION,
      ...(normalized.mode ? { mode: normalized.mode } : {}),
      ...(normalized.automations && normalized.automations.length > 0
        ? { automations: normalized.automations }
        : {}),
      ...(normalized.taskTemplates && normalized.taskTemplates.length > 0
        ? { taskTemplates: normalized.taskTemplates }
        : {}),
      ...(normalized.brandProfile ? { brandProfile: normalized.brandProfile } : {}),
      categories: columns,
      tags: [...tags],
      tasks,
    })
  }
  return map
}

export type ImportMode = "replace" | "merge"

export type ImportTargetProject = {
  id: string
  root: string
  name: string
}

export type RemapImportedBoardOptions = {
  mode: ImportMode
  currentBoard?: Board
  /** Optional explicit source projectID when a backup contains multiple projects. */
  sourceProjectID?: string
}

export type RemapImportedBoardResult = {
  board: Board
  remappedFrom: {
    projectID?: string
    projectRoot?: string
    projectIDs: string[]
    projectRoots: string[]
    crossProject: boolean
    crossOs: boolean
  }
  stats: {
    importedTasks: number
    addedTasks: number
    updatedTasks: number
    totalTasks: number
    categoriesCount: number
    tagsCount: number
    templatesAdded: number
    automationsAdded: number
  }
}

type PathStyle = "windows" | "posix" | "unknown"

function detectPathStyle(path: string): PathStyle {
  const trimmed = path.trim()
  if (!trimmed) return "unknown"
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || /^\\\\/.test(trimmed) || trimmed.includes("\\")) {
    return "windows"
  }
  if (trimmed.startsWith("/")) return "posix"
  return "unknown"
}

function collectSourceProjects(
  board: Board,
  explicitSourceID?: string,
  targetID?: string,
): { projectIDs: string[]; projectRoots: string[]; primaryID?: string; primaryRoot?: string } {
  const idSet = new Set<string>()
  const rootSet = new Set<string>()
  const addID = (id: string | undefined) => {
    const clean = id?.trim()
    if (clean) idSet.add(clean)
  }
  const addRoot = (root: string | undefined) => {
    const clean = root?.trim()
    if (clean) rootSet.add(clean)
  }

  for (const task of board.tasks) {
    addID(task.projectID)
    addRoot(task.projectRoot)
  }
  for (const key of Object.keys(board.categoriesByProject ?? {})) addID(key)
  for (const key of Object.keys(board.tagsByProject ?? {})) addID(key)

  const projectIDs = [...idSet]
  const projectRoots = [...rootSet]
  const primaryID =
    (explicitSourceID && projectIDs.includes(explicitSourceID) ? explicitSourceID : undefined) ??
    (targetID && projectIDs.includes(targetID) ? targetID : undefined) ??
    projectIDs[0]
  const primaryRoot =
    (primaryID
      ? board.tasks.find((task) => task.projectID === primaryID && task.projectRoot.trim())?.projectRoot
      : undefined) ?? projectRoots[0]

  return { projectIDs, projectRoots, primaryID, primaryRoot }
}

function collectOrderedCategories(board: Board, primaryID: string | undefined, projectIDs: string[]): Category[] {
  const ordered: Category[] = []
  const seen = new Set<string>()
  const pushList = (list: readonly Category[] | undefined) => {
    if (!list) return
    const sorted = [...list].sort((a, b) => a.position - b.position)
    for (const cat of sorted) {
      if (!cat.id || seen.has(cat.id)) continue
      seen.add(cat.id)
      ordered.push({ ...cat })
    }
  }

  if (primaryID) pushList(board.categoriesByProject?.[primaryID])
  pushList(board.categories)
  for (const pid of projectIDs) {
    if (pid === primaryID) continue
    pushList(board.categoriesByProject?.[pid])
  }
  if (ordered.length === 0) pushList(defaultBoard().categories)
  return ordered.map((cat, position) => ({ ...cat, position }))
}

function mergeCategoryLists(base: readonly Category[], incoming: readonly Category[]): Category[] {
  const merged = [...base]
    .sort((a, b) => a.position - b.position)
    .map((cat) => ({ ...cat }))
  const seen = new Set(merged.map((cat) => cat.id))
  for (const cat of incoming) {
    if (!cat.id || seen.has(cat.id)) continue
    seen.add(cat.id)
    merged.push({ ...cat })
  }
  return merged.map((cat, position) => ({ ...cat, position }))
}

function collectOrderedTags(board: Board, primaryID: string | undefined, projectIDs: string[]): {
  tags: Tag[]
  idMap: Map<string, string>
} {
  const tags: Tag[] = []
  const idMap = new Map<string, string>()
  const seenIDs = new Set<string>()
  const byName = new Map<string, string>()

  const pushList = (list: readonly Tag[] | undefined) => {
    if (!list) return
    for (const tag of list) {
      if (!tag.id) continue
      if (seenIDs.has(tag.id)) {
        idMap.set(tag.id, tag.id)
        continue
      }
      const nameKey = tag.name.trim().toLowerCase()
      const existingByName = nameKey ? byName.get(nameKey) : undefined
      if (existingByName) {
        idMap.set(tag.id, existingByName)
        continue
      }
      seenIDs.add(tag.id)
      if (nameKey) byName.set(nameKey, tag.id)
      idMap.set(tag.id, tag.id)
      tags.push({ ...tag })
    }
  }

  if (primaryID) pushList(board.tagsByProject?.[primaryID])
  pushList(board.tags)
  for (const pid of projectIDs) {
    if (pid === primaryID) continue
    pushList(board.tagsByProject?.[pid])
  }
  return { tags, idMap }
}

function mergeTagLists(base: readonly Tag[], incoming: readonly Tag[]): {
  tags: Tag[]
  idMap: Map<string, string>
} {
  const tags: Tag[] = []
  const idMap = new Map<string, string>()
  const seenIDs = new Set<string>()
  const byName = new Map<string, string>()

  for (const tag of base) {
    if (!tag.id || seenIDs.has(tag.id)) continue
    seenIDs.add(tag.id)
    const nameKey = tag.name.trim().toLowerCase()
    if (nameKey && !byName.has(nameKey)) byName.set(nameKey, tag.id)
    idMap.set(tag.id, tag.id)
    tags.push({ ...tag })
  }

  for (const tag of incoming) {
    if (!tag.id) continue
    if (seenIDs.has(tag.id)) {
      idMap.set(tag.id, tag.id)
      continue
    }
    const nameKey = tag.name.trim().toLowerCase()
    const existingByName = nameKey ? byName.get(nameKey) : undefined
    if (existingByName) {
      idMap.set(tag.id, existingByName)
      continue
    }
    seenIDs.add(tag.id)
    if (nameKey) byName.set(nameKey, tag.id)
    idMap.set(tag.id, tag.id)
    tags.push({ ...tag })
  }

  return { tags, idMap }
}

function remapTaskTagIDs(tagIDs: readonly string[] | undefined, idMap: Map<string, string>): string[] | undefined {
  if (!tagIDs || tagIDs.length === 0) return undefined
  const mapped: string[] = []
  const seen = new Set<string>()
  for (const id of tagIDs) {
    const resolved = idMap.get(id) ?? id
    if (!seen.has(resolved)) {
      seen.add(resolved)
      mapped.push(resolved)
    }
  }
  return mapped.length > 0 ? mapped : undefined
}

function mergeByID<T extends { id: string }>(
  base: readonly T[] | undefined,
  incoming: readonly T[] | undefined,
): { items: T[] | undefined; added: number } {
  const result: T[] = (base ?? []).map((item) => ({ ...item }))
  const seen = new Set(result.map((item) => item.id))
  let added = 0
  for (const item of incoming ?? []) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    result.push({ ...item })
    added += 1
  }
  return { items: result.length > 0 ? result : undefined, added }
}

/**
 * Remaps an imported backup board snapshot onto a target project across machines,
 * OS path styles (e.g. Linux <-> Windows), or project IDs. Supports both "replace"
 * and "merge" modes while keeping kanban-board.json v1-compatible.
 */
export function remapImportedBoard(
  imported: Board,
  targetProject: ImportTargetProject,
  options: RemapImportedBoardOptions,
): RemapImportedBoardResult {
  const normalizedImported = normalizeBoard(imported)
  const normalizedCurrent = options.currentBoard ? normalizeBoard(options.currentBoard) : undefined
  const source = collectSourceProjects(
    normalizedImported,
    options.sourceProjectID,
    targetProject.id,
  )

  const targetRootNorm = normalizePath(targetProject.root)
  const targetStyle = detectPathStyle(targetProject.root)
  const crossProject =
    source.projectIDs.some((id) => id !== targetProject.id) ||
    source.projectRoots.some((root) => {
      const norm = normalizePath(root)
      return Boolean(norm && targetRootNorm && norm !== targetRootNorm)
    })
  const crossOs =
    targetStyle !== "unknown" &&
    source.projectRoots.some((root) => {
      const style = detectPathStyle(root)
      return style !== "unknown" && style !== targetStyle
    })

  const hasSourceCategoriesByProject = Object.keys(normalizedImported.categoriesByProject ?? {}).length > 0
  const hasCurrentCategoriesByProject = Object.keys(normalizedCurrent?.categoriesByProject ?? {}).length > 0
  const hasSourceTagsByProject = Object.keys(normalizedImported.tagsByProject ?? {}).length > 0
  const hasCurrentTagsByProject = Object.keys(normalizedCurrent?.tagsByProject ?? {}).length > 0

  const sourceCategories = collectOrderedCategories(
    normalizedImported,
    source.primaryID,
    source.projectIDs,
  )
  const sourceTagsResult = collectOrderedTags(
    normalizedImported,
    source.primaryID,
    source.projectIDs,
  )

  const remapTask = (task: Task, tagIDMap: Map<string, string>): Task => {
    const tagIDs = remapTaskTagIDs(task.tagIDs, tagIDMap)
    const { tagIDs: _oldTags, ...rest } = task
    return {
      ...rest,
      projectID: targetProject.id,
      projectRoot: targetProject.root,
      projectName: targetProject.name,
      ...(tagIDs ? { tagIDs } : {}),
    }
  }

  let nextCategories: Category[]
  let nextTags: Tag[]
  let nextTasks: Task[]
  let nextMode = normalizedImported.mode
  let nextBrand = normalizedImported.brandProfile
  let nextAutomations: readonly BoardAutomationRule[] | undefined = normalizedImported.automations
  let nextTemplates: readonly TaskTemplate[] | undefined = normalizedImported.taskTemplates
  let addedTasks = 0
  let updatedTasks = 0
  let templatesAdded = normalizedImported.taskTemplates?.length ?? 0
  let automationsAdded = normalizedImported.automations?.length ?? 0

  if (options.mode === "merge" && normalizedCurrent) {
    const currentCategories =
      normalizedCurrent.categoriesByProject?.[targetProject.id] ?? normalizedCurrent.categories
    nextCategories = mergeCategoryLists(currentCategories, sourceCategories)

    const currentTags = tagsOf(normalizedCurrent, targetProject.id)
    const mergedTagsResult = mergeTagLists(currentTags, sourceTagsResult.tags)
    nextTags = mergedTagsResult.tags

    // Compose imported->deduped->merged tag ID lookup.
    const combinedTagIDMap = new Map<string, string>()
    for (const [oldID, dedupedID] of sourceTagsResult.idMap) {
      combinedTagIDMap.set(oldID, mergedTagsResult.idMap.get(dedupedID) ?? dedupedID)
    }

    const existingByID = new Map(normalizedCurrent.tasks.map((task) => [task.id, task]))
    const nextByID = new Map(existingByID)
    const order = normalizedCurrent.tasks.map((task) => task.id)

    for (const rawTask of normalizedImported.tasks) {
      const remapped = remapTask(rawTask, combinedTagIDMap)
      const existing = existingByID.get(remapped.id)
      if (!existing) {
        nextByID.set(remapped.id, remapped)
        order.push(remapped.id)
        addedTasks += 1
      } else if (remapped.updatedAt > existing.updatedAt) {
        nextByID.set(remapped.id, {
          ...remapped,
          sessionID: remapped.sessionID ?? existing.sessionID,
        })
        updatedTasks += 1
      }
    }

    nextTasks = order.map((id) => nextByID.get(id)!)
    nextMode = normalizedCurrent.mode ?? normalizedImported.mode
    nextBrand = normalizedCurrent.brandProfile ?? normalizedImported.brandProfile

    const mergedAuto = mergeByID(normalizedCurrent.automations, normalizedImported.automations)
    nextAutomations = mergedAuto.items
    automationsAdded = mergedAuto.added

    const mergedTpl = mergeByID(normalizedCurrent.taskTemplates, normalizedImported.taskTemplates)
    nextTemplates = mergedTpl.items
    templatesAdded = mergedTpl.added
  } else {
    nextCategories = sourceCategories
    nextTags = sourceTagsResult.tags
    nextTasks = normalizedImported.tasks.map((task) => remapTask(task, sourceTagsResult.idMap))
    addedTasks = nextTasks.length
    updatedTasks = 0
  }

  const includeCategoriesByProject =
    hasSourceCategoriesByProject || (options.mode === "merge" && hasCurrentCategoriesByProject)
  const includeTagsByProject =
    nextTags.length > 0 ||
    hasSourceTagsByProject ||
    (options.mode === "merge" && hasCurrentTagsByProject)

  const assembled: Board = {
    version: BOARD_VERSION,
    ...(nextMode ? { mode: nextMode } : {}),
    tags: nextTags,
    ...(includeTagsByProject ? { tagsByProject: { [targetProject.id]: nextTags } } : {}),
    categories: nextCategories,
    ...(includeCategoriesByProject
      ? { categoriesByProject: { [targetProject.id]: nextCategories } }
      : {}),
    ...(nextAutomations && nextAutomations.length > 0 ? { automations: nextAutomations } : {}),
    ...(nextTemplates && nextTemplates.length > 0 ? { taskTemplates: nextTemplates } : {}),
    ...(nextBrand ? { brandProfile: nextBrand } : {}),
    tasks: nextTasks,
  }

  let normalizedResult = normalizeBoard(assembled)
  if (options.mode === "replace" && normalizedCurrent) {
    normalizedResult = mergeSessionBindings(normalizedResult, normalizedCurrent)
  }

  return {
    board: normalizedResult,
    remappedFrom: {
      projectID: source.primaryID,
      projectRoot: source.primaryRoot,
      projectIDs: source.projectIDs,
      projectRoots: source.projectRoots,
      crossProject,
      crossOs,
    },
    stats: {
      importedTasks: normalizedImported.tasks.length,
      addedTasks,
      updatedTasks,
      totalTasks: normalizedResult.tasks.length,
      categoriesCount: nextCategories.length,
      tagsCount: nextTags.length,
      templatesAdded,
      automationsAdded,
    },
  }
}
