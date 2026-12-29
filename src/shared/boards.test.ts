import { describe, expect, it } from "vitest"
import {
  boardForProject,
  boardIn,
  boardKeyFor,
  findTaskIn,
  projectKey,
  remapImportedBoard,
  scopeBoardToProject,
  splitLegacyBoard,
  withBoard,
} from "./boards.ts"
import {
  addAutomation,
  addCategory,
  addTag,
  addTaskTemplate,
  bindSession,
  categories,
  createTask,
  defaultBoard,
  normalizeBoard,
  setBoardMode,
  setBrandProfile,
  tagsOf,
  updateTag,
} from "./board.ts"
import type { Board } from "./types.ts"

const ROOT = "/work/alpha"
const OTHER = "/work/beta"

function task(board: Board, overrides: { id: string; projectID: string; projectRoot: string; title?: string; categoryID?: string }) {
  return createTask(board, {
    id: overrides.id,
    title: overrides.title ?? overrides.id,
    branch: `feature/${overrides.id}`,
    projectID: overrides.projectID,
    projectRoot: overrides.projectRoot,
    projectName: overrides.projectRoot.split("/").pop() ?? overrides.projectID,
    categoryID: overrides.categoryID ?? "todo",
    now: 1000,
  })
}

describe("projectKey", () => {
  it("normalizes trailing slashes and Windows separators", () => {
    expect(projectKey("/work/alpha/")).toBe("/work/alpha")
    expect(projectKey("C:\\Work\\Alpha\\")).toBe("c:/work/alpha")
  })

  it("falls back to a project id when a legacy task has no root", () => {
    expect(projectKey("", "proj_a")).toBe("id:proj_a")
    expect(projectKey(undefined)).toBe("")
  })
})

describe("board lookup and writes", () => {
  it("returns an empty board for an unknown project", () => {
    expect(boardIn({}, ROOT).tasks).toEqual([])
    expect(boardForProject({}, ROOT, "p").categories.length).toBeGreaterThan(0)
  })

  it("resolves a migrated root-less board by project id", () => {
    const legacy = task(defaultBoard(), { id: "task_a", projectID: "p", projectRoot: "" })
    const key = projectKey("", "p")
    const map = { [key]: legacy }
    expect(boardKeyFor(map, ROOT, "p")).toBe(key)
    expect(boardForProject(map, ROOT, "p").tasks.map((item) => item.id)).toEqual(["task_a"])
  })

  it("writes immutably and skips an unchanged board", () => {
    const board = task(defaultBoard(), { id: "task_a", projectID: "p", projectRoot: ROOT })
    const first = withBoard({}, ROOT, board)
    expect(first[ROOT]?.tasks).toHaveLength(1)
    expect(withBoard(first, ROOT, board)).toBe(first)
  })

  it("finds a task across every project board", () => {
    const board = task(defaultBoard(), { id: "task_a", projectID: "p", projectRoot: ROOT })
    const found = findTaskIn({ [ROOT]: board }, "task_a")
    expect(found?.key).toBe(ROOT)
    expect(found?.task.title).toBe("task_a")
    expect(findTaskIn({ [ROOT]: board }, "missing")).toBeUndefined()
  })
})

describe("splitLegacyBoard", () => {
  it("splits one global board into one board per project folder", () => {
    let legacy = defaultBoard()
    legacy = addTag(legacy, "p", "UI")
    legacy = task(legacy, { id: "task_a", projectID: "p", projectRoot: ROOT })
    legacy = addTag(legacy, "q", "Docs")
    legacy = task(legacy, { id: "task_b", projectID: "q", projectRoot: OTHER })

    const map = splitLegacyBoard(legacy)
    expect(Object.keys(map).sort()).toEqual([OTHER, ROOT].sort())
    expect(map[ROOT]?.tasks.map((item) => item.id)).toEqual(["task_a"])
    expect(map[ROOT]?.tags?.map((tag) => tag.name)).toEqual(["UI"])
    expect(map[OTHER]?.tasks.map((item) => item.id)).toEqual(["task_b"])
    expect(map[OTHER]?.tags?.map((tag) => tag.name)).toEqual(["Docs"])
  })

  it("groups duplicate project ids for the same folder", () => {
    let legacy = defaultBoard()
    legacy = task(legacy, { id: "task_a", projectID: "p", projectRoot: ROOT })
    legacy = task(legacy, { id: "task_b", projectID: "global", projectRoot: `${ROOT}/` })

    const map = splitLegacyBoard(legacy)
    expect(Object.keys(map)).toEqual([ROOT])
    expect(map[ROOT]?.tasks.map((item) => item.id).sort()).toEqual(["task_a", "task_b"])
  })

  it("preserves board.mode on split boards", () => {
    let legacy = setBoardMode(defaultBoard(), "simple")
    legacy = task(legacy, { id: "task_a", projectID: "p", projectRoot: ROOT })
    legacy = task(legacy, { id: "task_b", projectID: "q", projectRoot: OTHER })

    const map = splitLegacyBoard(legacy)
    expect(map[ROOT]?.mode).toBe("simple")
    expect(map[OTHER]?.mode).toBe("simple")
  })

  it("preserves board.automations on split boards", () => {
    let legacy = addAutomation(defaultBoard(), {
      id: "auto_1",
      enabled: true,
      trigger: "agent_idle_all_todos_done",
      toCategoryID: "done",
    })
    legacy = task(legacy, { id: "task_a", projectID: "p", projectRoot: ROOT })
    legacy = task(legacy, { id: "task_b", projectID: "q", projectRoot: OTHER })

    const map = splitLegacyBoard(legacy)
    expect(map[ROOT]?.automations?.map((r) => r.id)).toEqual(["auto_1"])
    expect(map[OTHER]?.automations?.map((r) => r.id)).toEqual(["auto_1"])
  })

  it("preserves board.taskTemplates on split boards", () => {
    let legacy = addTaskTemplate(defaultBoard(), {
      id: "tpl_1",
      name: "Standard Task",
      notes: "Checklist included",
    })
    legacy = task(legacy, { id: "task_a", projectID: "p", projectRoot: ROOT })
    legacy = task(legacy, { id: "task_b", projectID: "q", projectRoot: OTHER })

    const map = splitLegacyBoard(legacy)
    expect(map[ROOT]?.taskTemplates?.map((tpl) => tpl.id)).toEqual(["tpl_1"])
    expect(map[OTHER]?.taskTemplates?.map((tpl) => tpl.id)).toEqual(["tpl_1"])
  })
})

describe("scopeBoardToProject", () => {
  it("keeps only the requested project's tasks and columns", () => {
    let file = defaultBoard()
    file = addTag(file, "p", "UI")
    file = addTag(file, "q", "Docs")
    file = task(file, { id: "task_a", projectID: "p", projectRoot: ROOT })
    file = task(file, { id: "task_b", projectID: "q", projectRoot: OTHER })

    const scoped = scopeBoardToProject(normalizeBoard(file), ROOT, "p")
    expect(scoped.tasks.map((item) => item.id)).toEqual(["task_a"])
    expect(scoped.tags?.map((tag) => tag.name)).toEqual(["UI"])
    expect(scoped.categories.some((category) => category.id === "todo")).toBe(true)
  })

  it("accepts a legacy task by project id when the file has no root", () => {
    const file = task(defaultBoard(), { id: "task_a", projectID: "p", projectRoot: "" })
    const scoped = scopeBoardToProject(file, ROOT, "p")
    expect(scoped.tasks.map((item) => item.id)).toEqual(["task_a"])
  })

  it("preserves board.mode with or without tasks and omits it on v1 boards", () => {
    const emptySimple = setBoardMode(defaultBoard(), "simple")
    expect(scopeBoardToProject(emptySimple, ROOT, "p").mode).toBe("simple")

    const withTask = task(emptySimple, { id: "task_a", projectID: "p", projectRoot: ROOT })
    expect(scopeBoardToProject(withTask, ROOT, "p").mode).toBe("simple")

    const v1 = task(defaultBoard(), { id: "task_b", projectID: "p", projectRoot: ROOT })
    expect("mode" in scopeBoardToProject(v1, ROOT, "p")).toBe(false)
  })

  it("preserves board.automations with or without tasks and omits it on v1 boards", () => {
    const emptyWithAuto = addAutomation(defaultBoard(), {
      id: "auto_1",
      enabled: true,
      trigger: "all_manual_todos_done",
      toCategoryID: "done",
    })
    expect(scopeBoardToProject(emptyWithAuto, ROOT, "p").automations?.map((r) => r.id)).toEqual(["auto_1"])

    const withTask = task(emptyWithAuto, { id: "task_a", projectID: "p", projectRoot: ROOT })
    expect(scopeBoardToProject(withTask, ROOT, "p").automations?.map((r) => r.id)).toEqual(["auto_1"])

    const v1 = task(defaultBoard(), { id: "task_b", projectID: "p", projectRoot: ROOT })
    expect("automations" in scopeBoardToProject(v1, ROOT, "p")).toBe(false)
  })

  it("preserves board.taskTemplates with or without tasks and omits it on v1 boards", () => {
    const emptyWithTpl = addTaskTemplate(defaultBoard(), {
      id: "tpl_1",
      name: "Permit Review",
      revision: "R00",
    })
    expect(scopeBoardToProject(emptyWithTpl, ROOT, "p").taskTemplates?.map((tpl) => tpl.id)).toEqual(["tpl_1"])

    const withTask = task(emptyWithTpl, { id: "task_a", projectID: "p", projectRoot: ROOT })
    expect(scopeBoardToProject(withTask, ROOT, "p").taskTemplates?.map((tpl) => tpl.id)).toEqual(["tpl_1"])

    const v1 = task(defaultBoard(), { id: "task_b", projectID: "p", projectRoot: ROOT })
    expect("taskTemplates" in scopeBoardToProject(v1, ROOT, "p")).toBe(false)
  })
})

describe("remapImportedBoard", () => {
  const LINUX_ROOT = "/home/lucas/projects/alpha"
  const WIN_ROOT = "C:\\Users\\lucas\\projects\\alpha"
  const WIN_TARGET = { id: "win_proj", root: WIN_ROOT, name: "Alpha Win" }
  const LINUX_TARGET = { id: "linux_proj", root: LINUX_ROOT, name: "Alpha Linux" }

  it("remaps a Linux backup onto a Windows project in replace mode", () => {
    let imported = setBoardMode(defaultBoard(), "simple")
    imported = addCategory(imported, "linux_proj", "Review", "#8b5cf6")
    imported = addTag(imported, "linux_proj", "Internal", "#7a8699")
    const internalTagID = tagsOf(imported, "linux_proj")[0]!.id
    imported = updateTag(imported, "linux_proj", internalTagID, { clientVisible: false })
    imported = addAutomation(imported, {
      id: "auto_1",
      enabled: true,
      trigger: "all_manual_todos_done",
      toCategoryID: "done",
    })
    imported = addTaskTemplate(imported, { id: "tpl_1", name: "Permit Check" })
    imported = setBrandProfile(imported, { name: "Studio Alpha" })
    imported = createTask(imported, {
      id: "task_1",
      title: "Migrate board",
      branch: "feature/migrate",
      projectID: "linux_proj",
      projectRoot: LINUX_ROOT,
      projectName: "Alpha Linux",
      categoryID: "todo",
      tagIDs: [internalTagID],
      worktreePath: "/home/lucas/projects/alpha/.worktrees/migrate",
      directory: "/home/lucas/existing",
      now: 1000,
    })

    const res = remapImportedBoard(imported, WIN_TARGET, { mode: "replace" })
    expect(res.remappedFrom.crossProject).toBe(true)
    expect(res.remappedFrom.crossOs).toBe(true)
    expect(res.remappedFrom.projectID).toBe("linux_proj")
    expect(res.remappedFrom.projectRoot).toBe(LINUX_ROOT)
    expect(res.stats).toMatchObject({
      importedTasks: 1,
      addedTasks: 1,
      updatedTasks: 0,
      totalTasks: 1,
      tagsCount: 1,
      templatesAdded: 1,
      automationsAdded: 1,
    })

    expect(res.board.version).toBe(1)
    expect(res.board.mode).toBe("simple")
    expect(res.board.brandProfile?.name).toBe("Studio Alpha")
    expect(res.board.automations?.map((r) => r.id)).toEqual(["auto_1"])
    expect(res.board.taskTemplates?.map((tpl) => tpl.id)).toEqual(["tpl_1"])

    // Old foreign project keys must be removed and remapped to WIN_TARGET.id
    expect(Object.keys(res.board.tagsByProject ?? {})).toEqual(["win_proj"])
    expect(Object.keys(res.board.categoriesByProject ?? {})).toEqual(["win_proj"])
    expect(tagsOf(res.board, "win_proj")[0]).toMatchObject({
      id: internalTagID,
      name: "Internal",
      clientVisible: false,
    })
    expect(categories(res.board, "win_proj").some((c) => c.name === "Review")).toBe(true)

    const remappedTask = res.board.tasks[0]!
    expect(remappedTask.projectID).toBe("win_proj")
    expect(remappedTask.projectRoot).toBe(WIN_ROOT)
    expect(remappedTask.projectName).toBe("Alpha Win")
    expect(remappedTask.tagIDs).toEqual([internalTagID])
    expect(remappedTask.worktreePath).toBe("/home/lucas/projects/alpha/.worktrees/migrate")
    expect(remappedTask.directory).toBe("/home/lucas/existing")
  })

  it("detects Windows to Linux cross-OS imports", () => {
    const imported = task(defaultBoard(), {
      id: "task_win",
      projectID: "win_proj",
      projectRoot: WIN_ROOT,
    })
    const res = remapImportedBoard(imported, LINUX_TARGET, { mode: "replace" })
    expect(res.remappedFrom.crossProject).toBe(true)
    expect(res.remappedFrom.crossOs).toBe(true)
    expect(res.board.tasks[0]?.projectRoot).toBe(LINUX_ROOT)
  })

  it("preserves current sessionID bindings on same-project replace", () => {
    let current = task(defaultBoard(), {
      id: "task_1",
      projectID: "linux_proj",
      projectRoot: LINUX_ROOT,
    })
    current = bindSession(current, "task_1", "sess_live_42", 2000)

    const imported = task(defaultBoard(), {
      id: "task_1",
      projectID: "linux_proj",
      projectRoot: LINUX_ROOT,
      title: "Updated title",
    })

    const res = remapImportedBoard(imported, LINUX_TARGET, {
      mode: "replace",
      currentBoard: current,
    })
    expect(res.remappedFrom.crossProject).toBe(false)
    expect(res.remappedFrom.crossOs).toBe(false)
    expect(res.board.tasks[0]?.title).toBe("Updated title")
    expect(res.board.tasks[0]?.sessionID).toBe("sess_live_42")
  })

  it("merges tasks by timestamp, deduplicates tags by name, and preserves local sessions", () => {
    let current = setBoardMode(defaultBoard(), "full")
    current = addCategory(current, "win_proj", "Local Col", "#2f9e6e")
    current = addTag(current, "win_proj", "Frontend", "#5b8def")
    const localFrontendTagID = tagsOf(current, "win_proj")[0]!.id
    current = addAutomation(current, {
      id: "auto_keep",
      enabled: true,
      trigger: "moved_to_category",
      toCategoryID: "done",
    })
    current = addTaskTemplate(current, { id: "tpl_keep", name: "Local Template" })
    current = createTask(current, {
      id: "task_local_newer",
      title: "Local newer",
      branch: "feature/local-newer",
      projectID: "win_proj",
      projectRoot: WIN_ROOT,
      projectName: "Alpha Win",
      categoryID: "todo",
      now: 5000,
    })
    current = createTask(current, {
      id: "task_shared",
      title: "Old shared title",
      branch: "feature/shared",
      projectID: "win_proj",
      projectRoot: WIN_ROOT,
      projectName: "Alpha Win",
      categoryID: "todo",
      now: 1000,
    })
    current = bindSession(current, "task_shared", "sess_keep", 1500)

    let imported = setBoardMode(defaultBoard(), "simple")
    imported = addCategory(imported, "linux_proj", "Imported Col", "#d05c5c")
    const importedColID = categories(imported, "linux_proj").find((c) => c.name === "Imported Col")!.id
    imported = addTag(imported, "linux_proj", "frontend", "#c47f2c")
    imported = addTag(imported, "linux_proj", "Backend", "#3f9aa8")
    const importedFrontendTagID = tagsOf(imported, "linux_proj").find((t) => t.name === "frontend")!.id
    const importedBackendTagID = tagsOf(imported, "linux_proj").find((t) => t.name === "Backend")!.id
    imported = addAutomation(imported, {
      id: "auto_keep",
      enabled: false,
      trigger: "moved_to_category",
      toCategoryID: "todo",
    })
    imported = addAutomation(imported, {
      id: "auto_new",
      enabled: true,
      trigger: "all_manual_todos_done",
      toCategoryID: "done",
    })
    imported = addTaskTemplate(imported, { id: "tpl_new", name: "Imported Template" })
    imported = createTask(imported, {
      id: "task_local_newer",
      title: "Stale backup title",
      branch: "feature/local-newer",
      projectID: "linux_proj",
      projectRoot: LINUX_ROOT,
      projectName: "Alpha Linux",
      categoryID: "todo",
      now: 2000,
    })
    imported = createTask(imported, {
      id: "task_shared",
      title: "Newer backup title",
      branch: "feature/shared",
      projectID: "linux_proj",
      projectRoot: LINUX_ROOT,
      projectName: "Alpha Linux",
      categoryID: "in-progress",
      tagIDs: [importedFrontendTagID],
      now: 9000,
    })
    imported = createTask(imported, {
      id: "task_new",
      title: "Imported task",
      branch: "feature/new",
      projectID: "linux_proj",
      projectRoot: LINUX_ROOT,
      projectName: "Alpha Linux",
      categoryID: importedColID,
      tagIDs: [importedFrontendTagID, importedBackendTagID],
      blockedBy: ["task_shared"],
      now: 3000,
    })

    const res = remapImportedBoard(imported, WIN_TARGET, {
      mode: "merge",
      currentBoard: current,
    })

    expect(res.stats).toMatchObject({
      importedTasks: 3,
      addedTasks: 1,
      updatedTasks: 1,
      totalTasks: 3,
      tagsCount: 2,
      templatesAdded: 1,
      automationsAdded: 1,
    })
    expect(res.board.mode).toBe("full")
    expect(res.board.automations?.map((r) => r.id)).toEqual(["auto_keep", "auto_new"])
    expect(res.board.automations?.find((r) => r.id === "auto_keep")?.enabled).toBe(true)
    expect(res.board.taskTemplates?.map((tpl) => tpl.id)).toEqual(["tpl_keep", "tpl_new"])

    const mergedCats = categories(res.board, "win_proj")
    expect(mergedCats.some((c) => c.name === "Local Col")).toBe(true)
    expect(mergedCats.some((c) => c.name === "Imported Col")).toBe(true)
    expect(Object.keys(res.board.categoriesByProject ?? {})).toEqual(["win_proj"])
    expect(Object.keys(res.board.tagsByProject ?? {})).toEqual(["win_proj"])

    // Tag deduplicated by case-insensitive name, remapping task tagIDs
    const mergedTags = tagsOf(res.board, "win_proj")
    expect(mergedTags.map((t) => t.name)).toEqual(["Frontend", "Backend"])

    const localNewer = res.board.tasks.find((t) => t.id === "task_local_newer")!
    expect(localNewer.title).toBe("Local newer")

    const shared = res.board.tasks.find((t) => t.id === "task_shared")!
    expect(shared.title).toBe("Newer backup title")
    expect(shared.sessionID).toBe("sess_keep")
    expect(shared.projectID).toBe("win_proj")
    expect(shared.projectRoot).toBe(WIN_ROOT)
    expect(shared.tagIDs).toEqual([localFrontendTagID])

    const added = res.board.tasks.find((t) => t.id === "task_new")!
    expect(added.categoryID).toBe(importedColID)
    expect(added.tagIDs).toEqual([localFrontendTagID, importedBackendTagID])
    expect(added.blockedBy).toEqual(["task_shared"])

    // Ensure inputs were not mutated
    expect(imported.tasks[0]?.projectID).toBe("linux_proj")
    expect(current.tasks).toHaveLength(2)
  })

  it("remaps multi-project legacy backups and empty backups cleanly", () => {
    let multi = defaultBoard()
    multi = addTag(multi, "p1", "UI")
    multi = addTag(multi, "p2", "API")
    const uiTag = tagsOf(multi, "p1")[0]!.id
    const apiTag = tagsOf(multi, "p2")[0]!.id
    multi = createTask(multi, {
      id: "task_1",
      title: "One",
      branch: "feature/one",
      projectID: "p1",
      projectRoot: "/old/one",
      projectName: "One",
      categoryID: "todo",
      tagIDs: [uiTag],
      now: 1000,
    })
    multi = createTask(multi, {
      id: "task_2",
      title: "Two",
      branch: "feature/two",
      projectID: "p2",
      projectRoot: "/old/two",
      projectName: "Two",
      categoryID: "todo",
      tagIDs: [apiTag],
      now: 2000,
    })

    const multiRes = remapImportedBoard(multi, WIN_TARGET, {
      mode: "replace",
      sourceProjectID: "p2",
    })
    expect(multiRes.remappedFrom.projectID).toBe("p2")
    expect(multiRes.remappedFrom.projectIDs.sort()).toEqual(["p1", "p2"])
    expect(multiRes.board.tasks.every((t) => t.projectID === "win_proj" && t.projectRoot === WIN_ROOT)).toBe(true)
    expect(tagsOf(multiRes.board, "win_proj").map((t) => t.name).sort()).toEqual(["API", "UI"])
    expect(Object.keys(multiRes.board.tagsByProject ?? {})).toEqual(["win_proj"])

    let empty = defaultBoard()
    empty = addCategory(empty, "old_empty", "Custom Stage", "#5b8def")
    empty = addTag(empty, "old_empty", "Design", "#8b5cf6")
    const emptyRes = remapImportedBoard(empty, WIN_TARGET, { mode: "replace" })
    expect(emptyRes.remappedFrom.crossProject).toBe(true)
    expect(Object.keys(emptyRes.board.categoriesByProject ?? {})).toEqual(["win_proj"])
    expect(Object.keys(emptyRes.board.tagsByProject ?? {})).toEqual(["win_proj"])
    expect(categories(emptyRes.board, "win_proj").some((c) => c.name === "Custom Stage")).toBe(true)
    expect(tagsOf(emptyRes.board, "win_proj").map((t) => t.name)).toEqual(["Design"])
  })

  it("omits categoriesByProject when neither source nor current board uses it", () => {
    const plain = task(defaultBoard(), {
      id: "task_plain",
      projectID: "old_plain",
      projectRoot: "/old/plain",
    })
    const res = remapImportedBoard(plain, WIN_TARGET, { mode: "replace" })
    expect(res.board.categoriesByProject).toBeUndefined()
    expect(res.board.tagsByProject).toBeUndefined()
    expect(res.board.tasks[0]?.projectID).toBe("win_proj")
  })
})
