import { For, Match, Show, Switch, createEffect, createSignal, on, onCleanup } from "solid-js"
import { applyAutomations } from "../../shared/automations.ts"
import {
  MAX_SAVED_FILTERS,
  addSavedFilter,
  bulkAddTag,
  bulkArchiveTasks,
  bulkMoveTasks,
  bulkRemoveTag,
  categories,
  deleteSavedFilter,
  hasManagedWorktree,
  tagsOf,
} from "../../shared/board.ts"
import {
  UNASSIGNED_FILTER,
  boardAssignees,
  firstVisibleTask,
  hasQuickFilters,
  visibleTasks,
  type TaskFilterOptions,
} from "../../shared/select.ts"
import type { BoardGroupBy, BoardView as ViewMode, LocalePref, Task } from "../../shared/types.ts"
import { api, type DispatchMode, type DispatchWaveItem, type HarnessInfo } from "../api-client.ts"
import { useApp } from "../context.tsx"
import { Icon } from "../ui/icons.tsx"
import { Button, Dialog, IconButton, Loader, Select, Switch as Toggle, Tooltip } from "../ui/primitives.tsx"
import { ArchiveView } from "./ArchiveView.tsx"
import { BoardView } from "./BoardView.tsx"
import { ClientSummaryDialog } from "./ClientSummaryDialog.tsx"
import { CommandPalette, type PaletteCommand } from "./CommandPalette.tsx"
import { DetailView } from "./DetailView.tsx"
import { ColumnsDialog, TagsDialog, TaskDialog } from "./Dialogs.tsx"
import { GitHubImportDialog } from "./GitHubImportDialog.tsx"
import { HelpView } from "./HelpView.tsx"
import { MetricsDialog } from "./MetricsDialog.tsx"
import { OnboardingTour } from "./OnboardingTour.tsx"
import { OverviewView } from "./OverviewView.tsx"
import { ProjectManagerDialog } from "./ProjectManagerDialog.tsx"
import { ScheduleView } from "./ScheduleView.tsx"
import { ServerDialog } from "./ServerDialog.tsx"
import { SettingsDialog } from "./SettingsDialog.tsx"

export function Workspace() {
  const app = useApp()
  const [query, setQuery] = createSignal("")
  const [selectedTagIDs, setSelectedTagIDs] = createSignal<string[]>([])
  const [runningOnly, setRunningOnly] = createSignal(false)
  const [overdueOnly, setOverdueOnly] = createSignal(false)
  const [blockedOnly, setBlockedOnly] = createSignal(false)
  const [assigneeFilter, setAssigneeFilter] = createSignal("")
  const [activePresetID, setActivePresetID] = createSignal("")
  const [selectedTaskIDs, setSelectedTaskIDs] = createSignal<string[]>([])
  const [taskModal, setTaskModal] = createSignal<{ projectID: string; categoryID?: string; task?: Task } | undefined>()
  const [showProjects, setShowProjects] = createSignal(false)
  const [showColumns, setShowColumns] = createSignal(false)
  const [tagsProjectID, setTagsProjectID] = createSignal<string | undefined>()
  const [showSettings, setShowSettings] = createSignal(false)
  const [showServer, setShowServer] = createSignal(false)
  const [showSummary, setShowSummary] = createSignal(false)
  const [showMetrics, setShowMetrics] = createSignal(false)
  const [showWave, setShowWave] = createSignal(false)
  const [showGitHubImport, setShowGitHubImport] = createSignal(false)
  const [showTour, setShowTour] = createSignal(false)
  const [tourBannerDismissed, setTourBannerDismissed] = createSignal(false)
  const [showPalette, setShowPalette] = createSignal(false)
  const [drawerOpen, setDrawerOpen] = createSignal(false)
  const [inlineTitleTaskID, setInlineTitleTaskID] = createSignal<string | undefined>()
  const [inlineTitleValue, setInlineTitleValue] = createSignal("")
  const [wide, setWide] = createSignal(
    typeof window !== "undefined" ? window.innerWidth >= 1024 : true,
  )
  let searchRef: HTMLInputElement | undefined

  createEffect(() => {
    const mq = window.matchMedia?.("(min-width: 1024px)")
    if (!mq) return
    setWide(mq.matches)
    const listener = (event: MediaQueryListEvent) => setWide(event.matches)
    mq.addEventListener("change", listener)
    onCleanup(() => mq.removeEventListener("change", listener))
  })

  const projectID = () => app.activeProjectID() ?? ""
  const project = () => app.activeProject()
  const board = () => app.board(projectID())
  const view = () => app.prefs().view
  const groupBy = (): BoardGroupBy => app.prefs().groupBy ?? "none"
  const compact = () => app.prefs().density === "compact"
  const isSimple = () => app.kanbanMode(projectID()) === "simple"
  const projectTags = () => tagsOf(board(), projectID())
  const primaryTags = () => projectTags().filter((tag) => tag.role === "primary")
  const auxiliaryTags = () => projectTags().filter((tag) => tag.role !== "primary")
  const assignees = () => boardAssignees(board(), projectID())
  const savedFilters = () => board().savedFilters ?? []
  const quickFilters = (): TaskFilterOptions => ({
    runningOnly: runningOnly() || undefined,
    overdueOnly: overdueOnly() || undefined,
    blockedOnly: blockedOnly() || undefined,
    assignee: assigneeFilter() || undefined,
    live: app.live(projectID()),
  })
  const hasActiveFilters = () =>
    selectedTagIDs().length > 0 || query().trim().length > 0 || hasQuickFilters(quickFilters())
  const filteredTaskCount = () =>
    categories(board(), projectID()).reduce(
      (sum, category) =>
        sum +
        visibleTasks(board(), projectID(), category.id, query(), selectedTagIDs(), undefined, quickFilters()).length,
      0,
    )
  const removableTagIDs = () => {
    const selectedSet = new Set(selectedTaskIDs())
    const present = new Set<string>()
    for (const task of board().tasks) {
      if (!selectedSet.has(task.id) || task.projectID !== projectID() || task.archived) continue
      for (const id of task.tagIDs ?? []) present.add(id)
    }
    return projectTags().filter((tag) => present.has(tag.id))
  }

  createEffect(
    on(projectID, () => {
      setSelectedTagIDs([])
      setRunningOnly(false)
      setOverdueOnly(false)
      setBlockedOnly(false)
      setAssigneeFilter("")
      setActivePresetID("")
      setSelectedTaskIDs([])
      setDrawerOpen(false)
      setInlineTitleTaskID(undefined)
      setInlineTitleValue("")
    }),
  )

  createEffect(
    on(
      () => projectTags().map((tag) => tag.id).join("|"),
      () => {
        const valid = new Set(projectTags().map((tag) => tag.id))
        setSelectedTagIDs((ids) => ids.filter((id) => valid.has(id)))
      },
    ),
  )

  createEffect(
    on(
      () =>
        board()
          .tasks.filter((task) => task.projectID === projectID() && !task.archived)
          .map((task) => task.id)
          .join("|"),
      () => {
        const valid = new Set(
          board()
            .tasks.filter((task) => task.projectID === projectID() && !task.archived)
            .map((task) => task.id),
        )
        setSelectedTaskIDs((ids) => {
          const next = ids.filter((id) => valid.has(id))
          return next.length === ids.length ? ids : next
        })
      },
    ),
  )

  const selectedTask = (): Task | undefined => {
    const id = app.selectedTaskID()
    if (!id) return undefined
    return board().tasks.find((item) => item.id === id && item.projectID === projectID())
  }

  const isTaskVisibleInBoard = (task: Task) =>
    visibleTasks(
      board(),
      projectID(),
      task.categoryID,
      query(),
      selectedTagIDs(),
      undefined,
      quickFilters(),
    ).some((item) => item.id === task.id)

  const startInlineTitleEdit = (task: Task) => {
    if (!task || task.projectID !== projectID()) return
    setInlineTitleTaskID(task.id)
    setInlineTitleValue(task.title)
  }

  const cancelInlineTitleEdit = () => {
    setInlineTitleTaskID(undefined)
    setInlineTitleValue("")
  }

  const commitInlineTitleEdit = (task: Task) => {
    if (inlineTitleTaskID() !== task.id) return
    const nextTitle = inlineTitleValue().trim()
    cancelInlineTitleEdit()
    if (!nextTitle || nextTitle === task.title) return
    void app.updateTask(task, { title: nextTitle })
  }

  const setView = (next: ViewMode) => {
    void app.updatePrefs({ view: next })
    if (next === "detail" && !selectedTask() && projectID()) {
      const first = firstVisibleTask(board(), projectID(), undefined, query(), selectedTagIDs(), undefined, quickFilters())
      if (first) app.selectTask(first.id)
    }
  }

  const toggleCompact = () =>
    void app.updatePrefs({ density: compact() ? "comfortable" : "compact" })

  const toggleTag = (tagID: string, options?: { multi?: boolean }) => {
    const tags = projectTags()
    const target = tags.find((tag) => tag.id === tagID)
    const isPrimary = target?.role === "primary"
    const primaryIDSet = new Set(tags.filter((tag) => tag.role === "primary").map((tag) => tag.id))

    setSelectedTagIDs((ids) => {
      if (!isPrimary || options?.multi) {
        return ids.includes(tagID) ? ids.filter((id) => id !== tagID) : [...ids, tagID]
      }
      const currentPrimaries = ids.filter((id) => primaryIDSet.has(id))
      const currentAux = ids.filter((id) => !primaryIDSet.has(id))
      if (currentPrimaries.length === 1 && currentPrimaries[0] === tagID) {
        return currentAux
      }
      return [tagID, ...currentAux]
    })
  }

  const clearFilters = () => {
    setSelectedTagIDs([])
    setQuery("")
    setRunningOnly(false)
    setOverdueOnly(false)
    setBlockedOnly(false)
    setAssigneeFilter("")
    setActivePresetID("")
  }

  const applyFilterPreset = (presetID: string) => {
    if (!presetID) {
      setActivePresetID("")
      return
    }
    const preset = savedFilters().find((item) => item.id === presetID)
    if (!preset) return
    const validTagIDs = new Set(projectTags().map((tag) => tag.id))
    setQuery(preset.query ?? "")
    setSelectedTagIDs((preset.tagIDs ?? []).filter((id) => validTagIDs.has(id)))
    setRunningOnly(Boolean(preset.runningOnly))
    setOverdueOnly(Boolean(preset.overdueOnly))
    setBlockedOnly(Boolean(preset.blockedOnly))
    setAssigneeFilter(preset.assignee ?? "")
    setActivePresetID(preset.id)
  }

  const saveCurrentFilterPreset = async () => {
    const pid = projectID()
    if (!pid) return
    if (savedFilters().length >= MAX_SAVED_FILTERS) {
      app.toast("error", app.t("filters.presets.limit"))
      return
    }
    const name = await app.prompt({
      title: app.t("filters.presets.prompt"),
      value: "",
      submitLabel: app.t("action.save"),
    })
    if (!name?.trim()) return
    const beforeIDs = new Set(savedFilters().map((item) => item.id))
    const next = addSavedFilter(board(), {
      name: name.trim(),
      query: query().trim() || undefined,
      tagIDs: selectedTagIDs().length > 0 ? [...selectedTagIDs()] : undefined,
      runningOnly: runningOnly() || undefined,
      overdueOnly: overdueOnly() || undefined,
      blockedOnly: blockedOnly() || undefined,
      assignee: assigneeFilter() || undefined,
    })
    const created = next.savedFilters?.find((item) => !beforeIDs.has(item.id))
    const ok = await app.saveBoard(pid, next)
    if (ok) {
      if (created) setActivePresetID(created.id)
      app.toast("success", app.t("filters.presets.saved", { name: name.trim() }))
    }
  }

  const removeActiveFilterPreset = async () => {
    const pid = projectID()
    const presetID = activePresetID()
    if (!pid || !presetID) return
    const next = deleteSavedFilter(board(), presetID)
    const ok = await app.saveBoard(pid, next)
    if (ok) {
      setActivePresetID("")
      app.toast("default", app.t("filters.presets.deleted"))
    }
  }

  const toggleSelectBulk = (taskID: string) => {
    setSelectedTaskIDs((ids) =>
      ids.includes(taskID) ? ids.filter((id) => id !== taskID) : [...ids, taskID],
    )
  }

  const bulkMoveTo = async (categoryID: string) => {
    const pid = projectID()
    const ids = selectedTaskIDs()
    if (!pid || !categoryID || ids.length === 0) return
    const targetCol = categories(board(), pid).find((col) => col.id === categoryID)
    if (!targetCol) return
    const result = bulkMoveTasks(board(), ids, categoryID)
    if (result.movedTaskIDs.length === 0) return
    let next = result.board
    let automationApplied = false
    for (const taskID of result.movedTaskIDs) {
      const auto = applyAutomations(next, {
        kind: "moved_to_category",
        taskID,
        toCategoryID: categoryID,
      })
      if (auto.appliedRuleIDs.length > 0) {
        next = auto.board
        automationApplied = true
      }
    }
    const ok = await app.saveBoard(pid, next)
    if (ok) {
      app.toast("success", app.t("bulk.toast.moved", { count: result.movedTaskIDs.length, column: targetCol.name }))
      if (automationApplied) app.toast("success", app.t("toast.automationApplied"))
    }
  }

  const bulkAddTagAction = async (tagID: string) => {
    const pid = projectID()
    const ids = selectedTaskIDs()
    if (!pid || !tagID || ids.length === 0) return
    const tag = projectTags().find((item) => item.id === tagID)
    if (!tag) return
    const current = board()
    const next = bulkAddTag(current, pid, ids, tagID)
    if (next === current) return
    const ok = await app.saveBoard(pid, next)
    if (ok) {
      app.toast("success", app.t("bulk.toast.tagAdded", { tag: tag.name, count: ids.length }))
    }
  }

  const bulkRemoveTagAction = async (tagID: string) => {
    const pid = projectID()
    const ids = selectedTaskIDs()
    if (!pid || !tagID || ids.length === 0) return
    const tag = projectTags().find((item) => item.id === tagID)
    if (!tag) return
    const current = board()
    const next = bulkRemoveTag(current, pid, ids, tagID)
    if (next === current) return
    const ok = await app.saveBoard(pid, next)
    if (ok) {
      app.toast("success", app.t("bulk.toast.tagRemoved", { tag: tag.name, count: ids.length }))
    }
  }

  const bulkArchiveSelected = async () => {
    const pid = projectID()
    const ids = selectedTaskIDs()
    if (!pid || ids.length === 0) return
    const result = bulkArchiveTasks(board(), ids)
    if (result.archivedCount === 0) return
    const ok = await app.saveBoard(pid, result.board)
    if (ok) {
      setSelectedTaskIDs([])
      app.toast("default", app.t("bulk.toast.archived", { count: result.archivedCount }))
    }
  }

  const defaultCategoryID = () => {
    const list = categories(board(), projectID())
    const preferred = app.prefs().defaultCategoryID
    return list.find((category) => category.id === preferred)?.id ?? list[0]?.id ?? "todo"
  }

  const openNewTask = (categoryID?: string) => {
    if (!projectID()) {
      setShowProjects(true)
      app.toast("default", app.t("toast.noProject"))
      return
    }
    setTaskModal({ projectID: projectID(), categoryID: categoryID ?? defaultCategoryID() })
  }

  const openTaskDetail = (task: Task) => {
    app.selectTask(task.id)
    if (wide() && view() === "board") {
      setDrawerOpen(true)
    } else {
      setView("detail")
    }
  }

  const removeTask = async (task: Task) => {
    let removeWorktree = false
    if (hasManagedWorktree(task)) {
      const choice = await app.select<"keep" | "remove">({
        title: app.t("task.delete.title"),
        description: app.t("task.delete.description", { title: task.title }),
        options: [
          {
            value: "keep",
            title: app.t("task.delete.keep"),
            description: app.t("task.delete.keep.description"),
          },
          {
            value: "remove",
            title: app.t("task.delete.remove"),
            description: app.t("task.delete.remove.description"),
          },
        ],
      })
      if (!choice) return
      removeWorktree = choice === "remove"
    } else {
      const ok = await app.confirm({
        title: app.t("task.delete.title"),
        description: app.t("task.delete.description", { title: task.title }),
        confirmLabel: app.t("action.delete"),
        danger: true,
      })
      if (!ok) return
    }
    try {
      await app.deleteTask(task, removeWorktree)
    } catch (error) {
      app.toast("error", app.t("task.error.deleteWorktree"), error instanceof Error ? error.message : String(error))
    }
  }

  const moveSelection = (dx: number, dy: number, shift: boolean) => {
    const pid = projectID()
    if (!pid) return
    const current = selectedTask()
    if (!current) {
      const first = firstVisibleTask(board(), pid, undefined, query(), selectedTagIDs(), undefined, quickFilters())
      if (first) app.selectTask(first.id)
      return
    }
    if (shift) {
      if (dx !== 0) void app.moveTask(current, dx < 0 ? "left" : "right")
      if (dy !== 0) void app.moveTask(current, dy < 0 ? "up" : "down")
      return
    }
    const cols = categories(board(), pid)
    if (dx !== 0) {
      const index = cols.findIndex((c) => c.id === current.categoryID)
      const target = cols[Math.max(0, Math.min(cols.length - 1, index + dx))]
      if (!target) return
      const targetList = visibleTasks(board(), pid, target.id, query(), selectedTagIDs(), undefined, quickFilters())
      const currentList = visibleTasks(board(), pid, current.categoryID, query(), selectedTagIDs(), undefined, quickFilters())
      const pos = currentList.findIndex((t) => t.id === current.id)
      const next = targetList[Math.max(0, Math.min(targetList.length - 1, pos))]
      if (next) app.selectTask(next.id)
      return
    }
    if (dy !== 0) {
      const list = visibleTasks(board(), pid, current.categoryID, query(), selectedTagIDs(), undefined, quickFilters())
      const idx = list.findIndex((t) => t.id === current.id)
      const next = list[Math.max(0, Math.min(list.length - 1, idx + dy))]
      if (next) app.selectTask(next.id)
    }
  }

  const hasOpenModal = () =>
    Boolean(
      taskModal() ||
        showProjects() ||
        showColumns() ||
        tagsProjectID() ||
        showSettings() ||
        showServer() ||
        showSummary() ||
        showMetrics() ||
        showWave() ||
        showTour() ||
        showPalette(),
    )

  const cycleLocale = () => {
    const order: LocalePref[] = ["auto", "pt-BR", "en"]
    const next = order[(order.indexOf(app.prefs().locale) + 1) % order.length]!
    void app.updatePrefs({ locale: next })
  }

  const commands = (): PaletteCommand[] => {
    const task = selectedTask()
    const hasProject = Boolean(projectID())
    const simple = isSimple()
    const list: PaletteCommand[] = [
      { id: "new-task", label: app.t("command.newTask"), icon: "plus", shortcut: "N", run: () => openNewTask() },
      { id: "run-wave", label: app.t("action.runWave"), icon: "terminal", disabled: !hasProject || simple, run: () => setShowWave(true) },
      { id: "projects", label: app.t("command.projects"), icon: "folder", run: () => setShowProjects(true) },
      { id: "columns", label: app.t("command.columns"), icon: "sliders", disabled: !hasProject, run: () => setShowColumns(true) },
      { id: "tags", label: app.t("command.tags"), icon: "tags", disabled: !hasProject, run: () => setTagsProjectID(projectID()) },
      { id: "client-summary", label: app.t("command.clientSummary"), icon: "file-text", disabled: !hasProject, run: () => setShowSummary(true) },
      { id: "metrics", label: app.t("command.metrics"), icon: "chart", disabled: !hasProject || simple, run: () => setShowMetrics(true) },
      { id: "settings", label: app.t("command.settings"), icon: "settings", run: () => setShowSettings(true) },
      { id: "server", label: app.t("command.server"), icon: "refresh", run: () => setShowServer(true) },
      { id: "tour", label: app.t("command.tour"), icon: "help", run: () => setShowTour(true) },
      { id: "search", label: app.t("command.search"), icon: "search", shortcut: "/", run: () => { setView("board"); queueMicrotask(() => searchRef?.focus()) } },
      { id: "compact", label: app.t("command.compact"), icon: compact() ? "expand" : "collapse", shortcut: "C", run: toggleCompact },
      { id: "theme", label: `${app.t("command.theme")} (${app.prefs().theme})`, icon: app.resolvedTheme() === "dark" ? "sun" : "moon", run: () => app.cycleTheme() },
      { id: "toggle-mode", label: `${app.t("command.toggleMode")} (${simple ? app.t("mode.full.short") : app.t("mode.simple.short")})`, icon: "sliders", disabled: !hasProject, run: () => void app.setKanbanMode(projectID(), simple ? "full" : "simple") },
      { id: "cycle-locale", label: `${app.t("command.cycleLocale")} (${app.t(`locale.${app.prefs().locale}`)})`, icon: "refresh", run: cycleLocale },
      { id: "board", label: app.t("command.boardView"), icon: "task", run: () => setView("board") },
      { id: "schedule", label: app.t("command.scheduleView"), icon: "file-text", run: () => setView("schedule") },
      { id: "overview", label: app.t("command.overview"), icon: "chart", run: () => setView("overview") },
      { id: "detail", label: app.t("command.detail"), icon: "expand", shortcut: "V", disabled: !task, run: () => task && openTaskDetail(task) },
      { id: "archive-view", label: app.t("command.archiveView"), icon: "archive", shortcut: "Shift+V", run: () => setView("archive") },
      { id: "help", label: app.t("command.help"), icon: "help", run: () => setView("help") },
      { id: "refresh", label: app.t("command.refresh"), icon: "refresh", disabled: !hasProject, run: () => void Promise.all([app.loadBoard(projectID()), app.refreshLive(projectID())]) },
      { id: "reload", label: app.t("command.reloadBoard"), icon: "download", disabled: !hasProject, run: () => void app.reloadBoard(projectID(), true) },
      { id: "backup", label: app.t("command.exportBoard"), icon: "upload", disabled: !hasProject, run: () => void app.backupBoard(projectID()) },
    ]
    list.push({
      id: "copy-brief",
      label: app.t("command.copyBrief"),
      icon: "file-text",
      disabled: !task,
      run: () => task && void app.copyBrief(task),
    })
    if (!simple) {
      list.push(
        { id: "copy-cmd", label: app.t("command.copyCommand"), icon: "terminal", disabled: !task, run: () => task && void app.copyCommand(task) },
        { id: "copy-prompt", label: app.t("command.copyPrompt"), icon: "prompt", disabled: !task?.prompt, run: () => task && void app.copyPrompt(task) },
        { id: "open-editor", label: app.t("command.openEditor"), icon: "external", disabled: !task, run: () => task && app.openEditor(task) },
      )
    }
    list.push(
      { id: "archive-task", label: app.t("command.archive"), icon: "archive", shortcut: "A", disabled: !task, run: () => task && void app.archiveTask(task) },
      { id: "move-left", label: app.t("command.moveLeft"), icon: "arrow-left", shortcut: "Shift+←", disabled: !task, run: () => task && void app.moveTask(task, "left") },
      { id: "move-right", label: app.t("command.moveRight"), icon: "expand", shortcut: "Shift+→", disabled: !task, run: () => task && void app.moveTask(task, "right") },
      { id: "move-up", label: app.t("command.moveUp"), icon: "arrow-up", shortcut: "Shift+↑", disabled: !task, run: () => task && void app.moveTask(task, "up") },
      { id: "move-down", label: app.t("command.moveDown"), icon: "arrow-down", shortcut: "Shift+↓", disabled: !task, run: () => task && void app.moveTask(task, "down") },
    )
    return list
  }

  createEffect(() => {
    const onGlobalKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault()
        setShowPalette((value) => !value)
        return
      }
      if (hasOpenModal()) return
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return

      const target = event.target as HTMLElement | null
      const editable =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable === true
      const interactive = target?.closest("button, [role='menu'], [role='dialog']")

      if (event.key === "Escape") {
        if (query()) setQuery("")
        else if (selectedTaskIDs().length > 0) setSelectedTaskIDs([])
        else if (drawerOpen()) setDrawerOpen(false)
        else app.selectTask(undefined)
        return
      }
      if (editable || interactive) return

      const task = selectedTask()
      switch (event.key) {
        case "n":
          event.preventDefault()
          openNewTask()
          return
        case "e":
          event.preventDefault()
          if (task) setTaskModal({ projectID: task.projectID, task })
          else app.toast("default", app.t("toast.noTask"))
          return
        case "a":
          event.preventDefault()
          if (task) void app.archiveTask(task)
          else app.toast("default", app.t("toast.noTask"))
          return
        case "F2":
          event.preventDefault()
          if (!task) {
            app.toast("default", app.t("toast.noTask"))
          } else if (!isTaskVisibleInBoard(task)) {
            app.toast("default", app.t("toast.taskHidden"))
          } else {
            if (view() !== "board") setView("board")
            startInlineTitleEdit(task)
          }
          return
        case "v":
        case "V":
          event.preventDefault()
          if (event.shiftKey) setView("archive")
          else if (task && wide() && view() === "board") setDrawerOpen((o) => !o)
          else setView(view() === "detail" ? "board" : "detail")
          return
        case "c":
          event.preventDefault()
          toggleCompact()
          return
        case "Enter":
          if (task) {
            event.preventDefault()
            if (isSimple()) openTaskDetail(task)
            else void app.runHandoff(task)
          }
          return
        case "/":
          event.preventDefault()
          setView("board")
          queueMicrotask(() => searchRef?.focus())
          return
        case "ArrowLeft":
          event.preventDefault()
          moveSelection(-1, 0, event.shiftKey)
          return
        case "ArrowRight":
          event.preventDefault()
          moveSelection(1, 0, event.shiftKey)
          return
        case "ArrowUp":
          event.preventDefault()
          moveSelection(0, -1, event.shiftKey)
          return
        case "ArrowDown":
          event.preventDefault()
          moveSelection(0, 1, event.shiftKey)
          return
      }
    }
    window.addEventListener("keydown", onGlobalKey)
    onCleanup(() => window.removeEventListener("keydown", onGlobalKey))
  })

  const activeTasks = () => board().tasks.filter((task) => task.projectID === projectID() && !task.archived)
  const runningCount = () => {
    const snap = app.live(projectID())
    if (!snap) return 0
    return activeTasks().filter((task) => snap.tasks[task.id]?.status === "running").length
  }

  return (
    <div class="kb kb-app" data-mode={app.resolvedTheme()}>
      <header class="kb-topbar">
        <div class="kb-brand">
          <Icon name="task" />
          <span class="kb-title">{app.t("panel.title")}</span>
          <Show when={project()}>
            <span
              class="kb-chip"
              data-tone={runningCount() > 0 ? "warning" : undefined}
            >
              {runningCount() > 0
                ? app.t("pill.running", { count: runningCount() })
                : app.t("pill.tasks", { count: activeTasks().length })}
            </span>
          </Show>
          <button
            type="button"
            class="kb-conn"
            data-tour="server"
            data-state={app.connection()}
            title={app.t("action.server")}
            aria-label={app.t("action.server")}
            onClick={() => setShowServer(true)}
          >
            <span class="kb-conn-dot" />
            <span>{app.t(`conn.${app.connection()}`)}</span>
          </button>
        </div>

        <div class="kb-topbar-project" data-tour="projects">
          <Select
            label={app.t("project.label")}
            options={app.projects().map((p) => ({ value: p.id, label: p.name }))}
            value={app.activeProjectID()}
            placeholder={app.t("project.noProjects")}
            disabled={app.projects().length === 0}
            onChange={(id) => app.setActiveProjectID(id)}
          />
          <Button variant="neutral" size="small" icon="folder" onClick={() => setShowProjects(true)}>
            {app.t("action.projects")}
          </Button>
          <Show when={projectID()}>
            <div class="kb-mode-switch" data-tour="mode" role="group" aria-label={app.t("mode.label")}>
              {(["full", "simple"] as const).map((mode) => {
                const active = () => app.kanbanMode(projectID()) === mode
                return (
                  <button
                    type="button"
                    data-mode-option={mode}
                    data-active={active() ? "true" : undefined}
                    aria-pressed={active()}
                    title={app.t(mode === "simple" ? "mode.simple.description" : "mode.full.description")}
                    onClick={() => void app.setKanbanMode(projectID(), mode)}
                  >
                    {app.t(mode === "simple" ? "mode.simple.short" : "mode.full.short")}
                  </button>
                )
              })}
            </div>
          </Show>
        </div>

        <div class="kb-actions">
          <span class="kb-tour-anchor" data-tour="new-task">
            <Button variant="contrast" size="small" icon="plus" onClick={() => openNewTask()}>
              {app.t("action.newTask")}
            </Button>
          </span>
          <Show when={projectID() && !isSimple()}>
            <button
              type="button"
              class="kb-btn"
              data-variant="neutral"
              data-size="small"
              data-action="run-wave"
              aria-label={app.t("action.runWave")}
              title={app.t("wave.description")}
              onClick={() => setShowWave(true)}
            >
              <Icon name="terminal" size="small" />
              <span>{app.t("action.runWave")}</span>
            </button>
          </Show>
          <button
            type="button"
            class="kb-btn"
            data-variant="neutral"
            data-size="small"
            data-action="client-summary"
            disabled={!projectID()}
            aria-label={app.t("action.clientSummary")}
            title={app.t("command.clientSummary")}
            onClick={() => setShowSummary(true)}
          >
            <Icon name="file-text" size="small" />
            <span>{app.t("action.clientSummary")}</span>
          </button>
          <Show when={projectID() && !isSimple()}>
            <Tooltip value={app.t("command.metrics")}>
              <IconButton
                icon="chart"
                label={app.t("action.metrics")}
                size="small"
                data-action="metrics"
                onClick={() => setShowMetrics(true)}
              />
            </Tooltip>
          </Show>
          <Show when={projectID() && !isSimple() && project()?.isGitRepo}>
            <button
              type="button"
              class="kb-btn"
              data-variant="neutral"
              data-size="small"
              data-action="github-import"
              disabled={!projectID()}
              aria-label={app.t("action.githubImport")}
              title={app.t("command.githubImport")}
              onClick={() => setShowGitHubImport(true)}
            >
              <Icon name="download" size="small" />
              <span>{app.t("action.githubImport")}</span>
            </button>
          </Show>
          <Tooltip value={app.t("command.palette")}>
            <IconButton icon="command" label={app.t("command.palette")} size="small" onClick={() => setShowPalette(true)} />
          </Tooltip>
          <span class="kb-tour-anchor" data-tour="columns">
            <Tooltip value={app.t("action.columns")}>
              <IconButton icon="sliders" label={app.t("action.columns")} size="small" disabled={!projectID()} onClick={() => setShowColumns(true)} />
            </Tooltip>
          </span>
          <Tooltip value={app.t("action.tags")}>
            <IconButton icon="tags" label={app.t("action.tags")} size="small" disabled={!projectID()} onClick={() => setTagsProjectID(projectID())} />
          </Tooltip>
          <Tooltip value={compact() ? app.t("action.comfortable") : app.t("action.compact")}>
            <IconButton
              icon={compact() ? "expand" : "collapse"}
              label={compact() ? app.t("action.comfortable") : app.t("action.compact")}
              size="small"
              pressed={compact()}
              onClick={toggleCompact}
            />
          </Tooltip>
          <Tooltip value={app.t("action.exportBoard")}>
            <IconButton icon="upload" label={app.t("action.exportBoard")} size="small" disabled={!projectID()} onClick={() => void app.backupBoard(projectID())} />
          </Tooltip>
          <Tooltip value={app.t("action.reloadBoard")}>
            <IconButton icon="download" label={app.t("action.reloadBoard")} size="small" disabled={!projectID()} onClick={() => void app.reloadBoard(projectID(), true)} />
          </Tooltip>
          <Tooltip value={app.t("command.theme")}>
            <IconButton
              icon={app.resolvedTheme() === "dark" ? "sun" : "moon"}
              label={app.t("command.theme")}
              size="small"
              onClick={() => app.cycleTheme()}
            />
          </Tooltip>
          <span class="kb-tour-anchor" data-tour="settings">
            <Tooltip value={app.t("action.settings")}>
              <IconButton icon="settings" label={app.t("action.settings")} size="small" onClick={() => setShowSettings(true)} />
            </Tooltip>
          </span>
          <button
            type="button"
            class="kb-btn"
            data-variant="neutral"
            data-size="small"
            data-action="tour"
            aria-label={app.t("action.tour")}
            title={app.t("command.tour")}
            onClick={() => setShowTour(true)}
          >
            <Icon name="help" size="small" />
            <span>{app.t("action.tour")}</span>
          </button>
          <Tooltip value={app.t("action.help")}>
            <IconButton
              icon="help"
              label={app.t("action.help")}
              size="small"
              pressed={view() === "help"}
              onClick={() => setView(view() === "help" ? "board" : "help")}
            />
          </Tooltip>
        </div>
      </header>

      <Show when={projectID()}>
        <div class="kb-subbar">
          <div class="kb-switch" role="group" aria-label={app.t("aria.view")}>
            {(["board", "schedule", "overview", "detail", "archive"] as const).map((tab) => (
              <button
                type="button"
                data-active={view() === tab ? "true" : undefined}
                aria-pressed={view() === tab}
                onClick={() => setView(tab)}
              >
                {app.t(`view.${tab}`)}
              </button>
            ))}
          </div>

          <div class="kb-search kb-subbar-search">
            <Icon name="search" size="small" />
            <input
              ref={(el) => {
                searchRef = el
              }}
              type="search"
              aria-label={app.t("search.label")}
              placeholder={app.t(isSimple() ? "search.placeholder.simple" : "search.placeholder")}
              value={query()}
              onInput={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation()
                  setQuery("")
                  event.currentTarget.blur()
                }
              }}
            />
            <Show when={query()}>
              <button
                type="button"
                class="kb-search-clear"
                aria-label={app.t("search.clear")}
                onClick={() => {
                  setQuery("")
                  searchRef?.focus()
                }}
              >
                ×
              </button>
            </Show>
          </div>

          <Show when={view() === "board"}>
            <div class="kb-groupby" role="group" aria-label={app.t("swimlanes.label")}>
              <span class="kb-groupby-label">{app.t("swimlanes.label")}</span>
              <select
                class="kb-select kb-groupby-select"
                aria-label={app.t("swimlanes.label")}
                data-groupby-select="true"
                value={groupBy()}
                onChange={(event) =>
                  void app.updatePrefs({ groupBy: event.currentTarget.value as BoardGroupBy })
                }
              >
                <option value="none">{app.t("swimlanes.none")}</option>
                <option value="primaryTag">{app.t("swimlanes.primaryTag")}</option>
                <option value="assignee">{app.t("swimlanes.assignee")}</option>
              </select>
            </div>
          </Show>

          <Show when={projectTags().length > 0}>
            <div class="kb-tags-filter" role="group" aria-label={app.t("tags.filter")} title={app.t("tags.filter.hint")}>
              <Show when={primaryTags().length > 0}>
                <div class="kb-tags-group" data-tag-group="primary">
                  <span class="kb-tags-group-label">{app.t("tags.filter.primary")}</span>
                  <For each={primaryTags()}>
                    {(tag) => (
                      <button
                        type="button"
                        class="kb-tag"
                        style={{ "--kb-tag": tag.color }}
                        data-role="primary"
                        data-active={selectedTagIDs().includes(tag.id) ? "true" : undefined}
                        aria-pressed={selectedTagIDs().includes(tag.id)}
                        onClick={(event) => toggleTag(tag.id, { multi: event.ctrlKey || event.metaKey })}
                      >
                        {tag.name}
                      </button>
                    )}
                  </For>
                </div>
              </Show>
              <Show when={primaryTags().length > 0 && auxiliaryTags().length > 0}>
                <span class="kb-tags-divider" aria-hidden="true" />
              </Show>
              <Show when={auxiliaryTags().length > 0}>
                <div class="kb-tags-group" data-tag-group="auxiliary">
                  <Show when={primaryTags().length > 0}>
                    <span class="kb-tags-group-label">{app.t("tags.filter.auxiliary")}</span>
                  </Show>
                  <For each={auxiliaryTags()}>
                    {(tag) => (
                      <button
                        type="button"
                        class="kb-tag"
                        style={{ "--kb-tag": tag.color }}
                        data-role="auxiliary"
                        data-active={selectedTagIDs().includes(tag.id) ? "true" : undefined}
                        aria-pressed={selectedTagIDs().includes(tag.id)}
                        onClick={() => toggleTag(tag.id)}
                      >
                        {tag.name}
                      </button>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          </Show>

          <div class="kb-quick-filters" role="group" aria-label={app.t("filters.quick.label")}>
            <button
              type="button"
              class="kb-filter-chip"
              data-filter-chip="running"
              data-active={runningOnly() ? "true" : undefined}
              aria-pressed={runningOnly()}
              onClick={() => {
                setRunningOnly((value) => !value)
                setActivePresetID("")
              }}
            >
              <span class="kb-dot" data-status="running" aria-hidden="true" />
              <span>{app.t("filters.running")}</span>
            </button>
            <button
              type="button"
              class="kb-filter-chip"
              data-filter-chip="overdue"
              data-active={overdueOnly() ? "true" : undefined}
              aria-pressed={overdueOnly()}
              onClick={() => {
                setOverdueOnly((value) => !value)
                setActivePresetID("")
              }}
            >
              <span>{app.t("filters.overdue")}</span>
            </button>
            <button
              type="button"
              class="kb-filter-chip"
              data-filter-chip="blocked"
              data-active={blockedOnly() ? "true" : undefined}
              aria-pressed={blockedOnly()}
              onClick={() => {
                setBlockedOnly((value) => !value)
                setActivePresetID("")
              }}
            >
              <span>{app.t("filters.blocked")}</span>
            </button>

            <select
              class="kb-select kb-filter-select"
              aria-label={app.t("filters.assignee")}
              data-filter-assignee="true"
              value={assigneeFilter()}
              onChange={(event) => {
                setAssigneeFilter(event.currentTarget.value)
                setActivePresetID("")
              }}
            >
              <option value="">{app.t("filters.allAssignees")}</option>
              <option value={UNASSIGNED_FILTER}>{app.t("filters.unassigned")}</option>
              <For each={assignees()}>
                {(name) => <option value={name}>{name}</option>}
              </For>
            </select>

            <Show when={savedFilters().length > 0 || hasActiveFilters()}>
              <span class="kb-tags-divider" aria-hidden="true" />
            </Show>

            <Show when={savedFilters().length > 0}>
              <select
                class="kb-select kb-filter-select"
                aria-label={app.t("filters.presets")}
                data-filter-preset-select="true"
                value={activePresetID()}
                onChange={(event) => applyFilterPreset(event.currentTarget.value)}
              >
                <option value="">{app.t("filters.presets.none")}</option>
                <For each={savedFilters()}>
                  {(preset) => <option value={preset.id}>{preset.name}</option>}
                </For>
              </select>
            </Show>

            <Show when={hasActiveFilters()}>
              <button
                type="button"
                class="kb-filter-chip kb-filter-action"
                data-action="save-filter-preset"
                onClick={() => void saveCurrentFilterPreset()}
              >
                {app.t("filters.presets.save")}
              </button>
            </Show>

            <Show when={activePresetID()}>
              <button
                type="button"
                class="kb-filter-chip kb-filter-action kb-tone-danger"
                data-action="delete-filter-preset"
                title={app.t("filters.presets.delete")}
                aria-label={app.t("filters.presets.delete")}
                onClick={() => void removeActiveFilterPreset()}
              >
                ×
              </button>
            </Show>

            <Show when={hasActiveFilters()}>
              <span class="kb-tags-count" data-filter-count="true">
                {app.t("tags.filterCount", { shown: filteredTaskCount(), total: activeTasks().length })}
              </span>
              <button
                type="button"
                class="kb-search-clear kb-tags-clear"
                data-action="clear-filters"
                onClick={clearFilters}
              >
                {app.t("tags.clearFilters")}
              </button>
            </Show>
          </div>
        </div>
      </Show>

      <Show when={app.connection() === "offline"}>
        <div class="kb-offline-banner" role="alert">
          <span>{app.t("server.offline.banner")}</span>
          <div class="kb-conflict-actions">
            <Button variant="neutral" size="small" icon="refresh" onClick={() => setShowServer(true)}>
              {app.t("server.offline.action")}
            </Button>
          </div>
        </div>
      </Show>

      <Show when={!app.prefs().tourCompleted && !tourBannerDismissed() && !showTour()}>
        <div class="kb-tour-banner" data-tour-banner="true">
          <div class="kb-tour-banner-copy">
            <strong>{app.t("tour.banner.title")}</strong>{" "}
            <span class="kb-note">{app.t("tour.banner.body")}</span>
          </div>
          <div class="kb-conflict-actions">
            <Button variant="contrast" size="small" onClick={() => setShowTour(true)}>
              {app.t("tour.banner.start")}
            </Button>
            <Button
              variant="ghost"
              size="small"
              onClick={() => {
                setTourBannerDismissed(true)
                void app.updatePrefs({ tourCompleted: true })
              }}
            >
              {app.t("tour.banner.dismiss")}
            </Button>
          </div>
        </div>
      </Show>

      <Show when={app.conflictProjectID() && app.conflictProjectID() === projectID()}>
        <div class="kb-conflict-banner" role="alert">
          <span>
            <strong>{app.t("board.conflict.title")}:</strong> {app.t("board.conflict.body")}
          </span>
          <div class="kb-conflict-actions">
            <Button variant="neutral" size="small" onClick={() => void app.reloadBoard(projectID(), false)}>
              {app.t("board.conflict.reload")}
            </Button>
            <Button variant="ghost" size="small" onClick={() => app.dismissConflict(projectID())}>
              {app.t("action.close")}
            </Button>
          </div>
        </div>
      </Show>

      <main class="kb-body">
        <Show
          when={projectID()}
          fallback={
            <div class="kb-welcome">
              <Icon name="task" />
              <h1>{app.t("panel.title")}</h1>
              <p class="kb-note">{app.t("project.noProjects")}</p>
              <div class="kb-welcome-actions">
                <Button variant="contrast" icon="folder" onClick={() => setShowProjects(true)}>
                  {app.t("project.add")}
                </Button>
                <Button variant="neutral" icon="help" onClick={() => setShowTour(true)}>
                  {app.t("action.tour")}
                </Button>
                <Button variant="neutral" icon="refresh" onClick={() => setShowServer(true)}>
                  {app.t("action.server")}
                </Button>
              </div>
            </div>
          }
        >
          <Switch>
            <Match when={view() === "board"}>
              <div class="kb-workspace-split">
                <div class="kb-workspace-main">
                  <BoardView
                    projectID={projectID()}
                    query={query()}
                    selectedID={app.selectedTaskID()}
                    tagIDs={selectedTagIDs()}
                    quickFilters={quickFilters()}
                    groupBy={groupBy()}
                    selectedIDs={selectedTaskIDs()}
                    editingTitleID={inlineTitleTaskID()}
                    editingTitle={inlineTitleValue()}
                    onTitleInput={setInlineTitleValue}
                    onStartTitleEdit={startInlineTitleEdit}
                    onCommitTitleEdit={commitInlineTitleEdit}
                    onCancelTitleEdit={cancelInlineTitleEdit}
                    onToggleSelectBulk={toggleSelectBulk}
                    onToggleTag={toggleTag}
                    onSelect={(id) => {
                      app.selectTask(id)
                      if (id && wide()) setDrawerOpen(true)
                    }}
                    onNewTask={(cat) => openNewTask(cat)}
                    onEdit={(task) => setTaskModal({ projectID: task.projectID, task })}
                    onOpenDetail={openTaskDetail}
                  />
                </div>
                <Show when={wide() && drawerOpen() && selectedTask()}>
                  <aside class="kb-drawer" aria-label={app.t("view.detail")}>
                    <DetailView
                      drawer
                      task={selectedTask()}
                      onBack={() => setDrawerOpen(false)}
                      onEdit={(task) => setTaskModal({ projectID: task.projectID, task })}
                      onArchive={(task) => void app.archiveTask(task)}
                      onDelete={(task) => void removeTask(task)}
                    />
                  </aside>
                </Show>
              </div>
            </Match>
            <Match when={view() === "schedule"}>
              <div class="kb-scroll kb-narrow-page kb-schedule-page">
                <ScheduleView
                  projectID={projectID()}
                  query={query()}
                  tagIDs={selectedTagIDs()}
                  onOpenDetail={openTaskDetail}
                />
              </div>
            </Match>
            <Match when={view() === "overview"}>
              <div class="kb-scroll kb-narrow-page kb-overview-page">
                <OverviewView
                  onOpenProject={(pid) => {
                    app.setActiveProjectID(pid)
                    setView("board")
                  }}
                  onOpenTask={(pid, tid) => {
                    app.setActiveProjectID(pid)
                    app.selectTask(tid)
                    setView("detail")
                  }}
                />
              </div>
            </Match>
            <Match when={view() === "detail"}>
              <div class="kb-scroll kb-narrow-page">
                <DetailView
                  task={selectedTask()}
                  onBack={() => setView("board")}
                  onEdit={(task) => setTaskModal({ projectID: task.projectID, task })}
                  onArchive={(task) => void app.archiveTask(task)}
                  onDelete={(task) => void removeTask(task)}
                />
              </div>
            </Match>
            <Match when={view() === "archive"}>
              <div class="kb-scroll kb-narrow-page">
                <ArchiveView projectID={projectID()} query={query()} tagIDs={selectedTagIDs()} />
              </div>
            </Match>
            <Match when={view() === "help"}>
              <div class="kb-scroll kb-narrow-page">
                <HelpView
                  onStartTour={() => setShowTour(true)}
                  onOpenServer={() => setShowServer(true)}
                />
              </div>
            </Match>
          </Switch>
        </Show>
      </main>

      <Show when={taskModal()}>
        {(modal) => (
          <TaskDialog
            initialProjectID={modal().projectID}
            initialCategoryID={modal().categoryID}
            task={modal().task}
            onOpenTags={(pid) => setTagsProjectID(pid)}
            onClose={() => setTaskModal(undefined)}
          />
        )}
      </Show>
      <Show when={showProjects()}>
        <ProjectManagerDialog onClose={() => setShowProjects(false)} />
      </Show>
      <Show when={showColumns() && projectID()}>
        <ColumnsDialog
          projectID={projectID()}
          projectName={project()?.name}
          onClose={() => setShowColumns(false)}
        />
      </Show>
      <Show when={tagsProjectID()}>
        {(pid) => (
          <TagsDialog
            projectID={pid()}
            projectName={app.projects().find((p) => p.id === pid())?.name}
            onClose={() => setTagsProjectID(undefined)}
          />
        )}
      </Show>
      <Show when={showSettings()}>
        <SettingsDialog onClose={() => setShowSettings(false)} />
      </Show>
      <Show when={showServer()}>
        <ServerDialog onClose={() => setShowServer(false)} />
      </Show>
      <Show when={showSummary() && projectID()}>
        <ClientSummaryDialog
          projectID={projectID()}
          tagIDs={selectedTagIDs()}
          onClose={() => setShowSummary(false)}
        />
      </Show>
      <Show when={showMetrics() && projectID() && !isSimple()}>
        <MetricsDialog
          projectID={projectID()}
          onClose={() => setShowMetrics(false)}
        />
      </Show>
      <Show when={showWave() && projectID() && !isSimple()}>
        <RunWaveDialog projectID={projectID()} onClose={() => setShowWave(false)} />
      </Show>
      <Show when={showGitHubImport() && projectID() && !isSimple() && project()?.isGitRepo}>
        <GitHubImportDialog
          projectID={projectID()}
          onClose={() => setShowGitHubImport(false)}
        />
      </Show>
      <Show when={showTour()}>
        <OnboardingTour
          onClose={() => setShowTour(false)}
          onComplete={() => {
            setShowTour(false)
            setTourBannerDismissed(true)
            void app.updatePrefs({ tourCompleted: true })
          }}
        />
      </Show>
      <Show when={view() === "board" && selectedTaskIDs().length > 0}>
        <div class="kb-bulk-bar" role="toolbar" aria-label={app.t("bulk.selected", { count: selectedTaskIDs().length })}>
          <span class="kb-bulk-count" data-bulk-count="true">
            {app.t("bulk.selected", { count: selectedTaskIDs().length })}
          </span>

          <select
            class="kb-select kb-bulk-select"
            aria-label={app.t("bulk.moveTo")}
            data-bulk-action="move"
            value=""
            onChange={(event) => {
              const target = event.currentTarget.value
              event.currentTarget.value = ""
              if (target) void bulkMoveTo(target)
            }}
          >
            <option value="">{app.t("bulk.moveTo")}</option>
            <For each={categories(board(), projectID())}>
              {(col) => <option value={col.id}>{col.name}</option>}
            </For>
          </select>

          <Show when={projectTags().length > 0}>
            <select
              class="kb-select kb-bulk-select"
              aria-label={app.t("bulk.addTag")}
              data-bulk-action="add-tag"
              value=""
              onChange={(event) => {
                const tagID = event.currentTarget.value
                event.currentTarget.value = ""
                if (tagID) void bulkAddTagAction(tagID)
              }}
            >
              <option value="">{app.t("bulk.addTag")}</option>
              <For each={projectTags()}>
                {(tag) => <option value={tag.id}>{tag.name}</option>}
              </For>
            </select>
          </Show>

          <Show when={removableTagIDs().length > 0}>
            <select
              class="kb-select kb-bulk-select"
              aria-label={app.t("bulk.removeTag")}
              data-bulk-action="remove-tag"
              value=""
              onChange={(event) => {
                const tagID = event.currentTarget.value
                event.currentTarget.value = ""
                if (tagID) void bulkRemoveTagAction(tagID)
              }}
            >
              <option value="">{app.t("bulk.removeTag")}</option>
              <For each={removableTagIDs()}>
                {(tag) => <option value={tag.id}>{tag.name}</option>}
              </For>
            </select>
          </Show>

          <Button
            variant="neutral"
            size="small"
            icon="archive"
            data-bulk-action="archive"
            onClick={() => void bulkArchiveSelected()}
          >
            {app.t("bulk.archive")}
          </Button>

          <Button
            variant="ghost"
            size="small"
            data-bulk-action="clear"
            onClick={() => setSelectedTaskIDs([])}
          >
            {app.t("bulk.clear")}
          </Button>
        </div>
      </Show>

      <Show when={showPalette()}>
        <CommandPalette commands={commands()} onClose={() => setShowPalette(false)} />
      </Show>
    </div>
  )
}

function RunWaveDialog(props: { projectID: string; onClose(): void }) {
  const app = useApp()
  const [harnesses, setHarnesses] = createSignal<HarnessInfo[]>([])
  const [harnessesLoading, setHarnessesLoading] = createSignal(true)
  const [harnessesError, setHarnessesError] = createSignal<string | undefined>()
  const [harnessId, setHarnessId] = createSignal("")
  const [model, setModel] = createSignal("")
  const [mode, setMode] = createSignal<DispatchMode>("headless")
  const [limit, setLimit] = createSignal(1)
  const [createWorktrees, setCreateWorktrees] = createSignal(true)
  const [preview, setPreview] = createSignal<DispatchWaveItem[]>([])
  const [previewLoading, setPreviewLoading] = createSignal(false)
  const [previewError, setPreviewError] = createSignal<string | undefined>()
  const [submitting, setSubmitting] = createSignal(false)
  let previewSeq = 0

  const board = () => app.board(props.projectID)
  const detected = () => harnesses().filter((harness) => harness.detected)
  const selectedHarness = () => harnesses().find((harness) => harness.id === harnessId())

  const chooseHarness = (id: string) => {
    const harness = harnesses().find((item) => item.id === id)
    setHarnessId(id)
    if (!harness?.capabilities.headless) setMode("terminal")
    if (harness?.capabilities.supportsModel === false) setModel("")
  }

  createEffect(
    on(
      () => props.projectID,
      () => {
        let cancelled = false
        setHarnessesLoading(true)
        setHarnessesError(undefined)
        void app
          .fetchHarnesses(props.projectID)
          .then((list) => {
            if (cancelled) return
            setHarnesses(list)
            const available = list.filter((item) => item.detected)
            const preferred = app.prefs().defaultHarness
            const chosen = available.find((item) => item.id === preferred) ?? available[0]
            if (chosen) {
              setHarnessId(chosen.id)
              setMode(chosen.capabilities.headless ? "headless" : "terminal")
              const preferredModel = app.prefs().defaultModel
              if (chosen.capabilities.supportsModel !== false && preferredModel) setModel(preferredModel)
            }
          })
          .catch((error) => {
            if (!cancelled) setHarnessesError(error instanceof Error ? error.message : String(error))
          })
          .finally(() => {
            if (!cancelled) setHarnessesLoading(false)
          })
        onCleanup(() => {
          cancelled = true
        })
      },
    ),
  )

  createEffect(() => {
    const id = harnessId()
    const currentLimit = limit()
    const currentMode = mode()
    const worktrees = createWorktrees()
    const currentModel = model().trim()
    const seq = ++previewSeq
    if (!id) {
      setPreview([])
      setPreviewError(undefined)
      setPreviewLoading(false)
      return
    }
    setPreviewLoading(true)
    setPreviewError(undefined)
    void api
      .dispatchWave(props.projectID, {
        harnessId: id,
        mode: currentMode,
        limit: currentLimit,
        ...(currentModel ? { model: currentModel } : {}),
        createWorktrees: worktrees,
        dryRun: true,
      })
      .then((result) => {
        if (seq !== previewSeq) return
        setPreview(result.results)
      })
      .catch((error) => {
        if (seq !== previewSeq) return
        setPreview([])
        setPreviewError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        if (seq === previewSeq) setPreviewLoading(false)
      })
  })

  const modelSuggestions = () => {
    const values = new Set<string>()
    const harness = selectedHarness()
    for (const option of harness?.models ?? []) {
      if (option.model) values.add(option.model)
    }
    for (const profile of harness?.profiles ?? []) {
      if (profile.model) values.add(profile.model)
    }
    const preferred = app.prefs().defaultModel
    if (preferred) values.add(preferred)
    return [...values]
  }

  const columnName = (categoryID: string | undefined) => {
    if (!categoryID) return ""
    return categories(board(), props.projectID).find((category) => category.id === categoryID)?.name ?? categoryID
  }

  const taskFor = (taskID: string) => board().tasks.find((task) => task.id === taskID)

  const submit = async () => {
    const id = harnessId()
    if (!id || submitting()) return
    setSubmitting(true)
    try {
      const result = await app.dispatchWave(props.projectID, {
        harnessId: id,
        mode: mode(),
        limit: limit(),
        ...(model().trim() && selectedHarness()?.capabilities.supportsModel !== false
          ? { model: model().trim() }
          : {}),
        createWorktrees: createWorktrees(),
        dryRun: false,
      })
      if (result) props.onClose()
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog
      title={app.t("wave.title")}
      description={app.t("wave.description")}
      size="large"
      onClose={props.onClose}
      footer={
        <>
          <Button variant="ghost" onClick={props.onClose} disabled={submitting()}>
            {app.t("action.cancel")}
          </Button>
          <Button
            variant="contrast"
            icon="terminal"
            busy={submitting()}
            disabled={!harnessId() || detected().length === 0 || harnessesLoading()}
            data-action="dispatch-wave-submit"
            onClick={() => void submit()}
          >
            {app.t("wave.submit")}
          </Button>
        </>
      }
    >
      <div class="kb-form" data-wave-dialog="true">
        <Show when={harnessesError()}>
          <div class="kb-error" role="alert">
            {harnessesError()}
          </div>
        </Show>
        <Show when={!harnessesError() && harnessesLoading()}>
          <div class="kb-wave-loading">
            <Loader size="small" />
            <span class="kb-note">{app.t("dispatch.loading")}</span>
          </div>
        </Show>
        <Show when={!harnessesError() && !harnessesLoading() && detected().length === 0}>
          <div class="kb-error" role="alert">
            {app.t("dispatch.empty")}
          </div>
        </Show>
        <Show when={!harnessesError() && !harnessesLoading() && detected().length > 0}>
          <div class="kb-field">
            <span class="kb-field-label">{app.t("wave.harness")}</span>
            <select
              class="kb-select"
              aria-label={app.t("wave.harness")}
              data-wave-field="harness"
              value={harnessId()}
              onChange={(event) => chooseHarness(event.currentTarget.value)}
            >
              <For each={detected()}>
                {(harness) => <option value={harness.id}>{harness.name}</option>}
              </For>
            </select>
          </div>

          <div class="kb-two-col">
            <label class="kb-field">
              <span class="kb-field-label">{app.t("wave.model")}</span>
              <input
                type="text"
                class="kb-input"
                aria-label={app.t("wave.model")}
                data-wave-field="model"
                list="kb-wave-model-options"
                placeholder={
                  selectedHarness()?.capabilities.supportsModel === false
                    ? app.t("wave.model.unsupported")
                    : app.t("wave.model.placeholder")
                }
                value={model()}
                disabled={selectedHarness()?.capabilities.supportsModel === false}
                onInput={(event) => setModel(event.currentTarget.value)}
              />
              <datalist id="kb-wave-model-options">
                <For each={modelSuggestions()}>{(option) => <option value={option} />}</For>
              </datalist>
            </label>

            <div class="kb-field">
              <span class="kb-field-label">{app.t("wave.mode")}</span>
              <div class="kb-ctx-mode-toggle kb-wave-mode" role="group" aria-label={app.t("wave.mode")}>
                <button
                  type="button"
                  class="kb-ctx-mode-btn"
                  data-active={mode() === "headless" ? "true" : undefined}
                  aria-pressed={mode() === "headless"}
                  disabled={!selectedHarness()?.capabilities.headless}
                  onClick={() => setMode("headless")}
                >
                  {app.t("dispatch.mode.headless")}
                </button>
                <button
                  type="button"
                  class="kb-ctx-mode-btn"
                  data-active={mode() === "terminal" ? "true" : undefined}
                  aria-pressed={mode() === "terminal"}
                  onClick={() => setMode("terminal")}
                >
                  {app.t("dispatch.mode.terminal")}
                </button>
              </div>
            </div>
          </div>

          <div class="kb-two-col">
            <label class="kb-field">
              <span class="kb-field-label">{app.t("wave.limit")}</span>
              <select
                class="kb-select"
                aria-label={app.t("wave.limit")}
                data-wave-field="limit"
                value={String(limit())}
                onChange={(event) => setLimit(Number(event.currentTarget.value) || 1)}
              >
                <For each={[1, 2, 3, 4, 5]}>{(value) => <option value={String(value)}>{value}</option>}</For>
              </select>
            </label>

            <div class="kb-field">
              <span class="kb-field-label">{app.t("wave.createWorktrees")}</span>
              <div class="kb-switch-row">
                <span class="kb-switch-description">{app.t("wave.createWorktrees.hint")}</span>
                <Toggle
                  label={app.t("wave.createWorktrees")}
                  checked={createWorktrees()}
                  onChange={setCreateWorktrees}
                />
              </div>
            </div>
          </div>

          <div class="kb-wave-preview" data-wave-preview="true">
            <div class="kb-section-head">
              <span class="kb-section-title">{app.t("wave.preview.title")}</span>
              <span class="kb-note">{app.t("wave.preview.count", { count: preview().length })}</span>
            </div>
            <Show when={previewLoading()}>
              <div class="kb-wave-loading">
                <Loader size="small" />
                <span class="kb-note">{app.t("wave.preview.loading")}</span>
              </div>
            </Show>
            <Show when={!previewLoading() && previewError()}>
              <div class="kb-error" role="alert">
                {previewError()}
              </div>
            </Show>
            <Show when={!previewLoading() && !previewError() && preview().length === 0}>
              <div class="kb-wave-empty">{app.t("wave.preview.empty")}</div>
            </Show>
            <Show when={!previewLoading() && !previewError() && preview().length > 0}>
              <div class="kb-wave-list">
                <For each={preview()}>
                  {(item) => {
                    const task = () => taskFor(item.taskId)
                    return (
                      <div class="kb-wave-item" data-wave-task={item.taskId}>
                        <span class="kb-wave-item-title">{item.title ?? task()?.title ?? item.taskId}</span>
                        <span class="kb-wave-item-meta">
                          {columnName(task()?.categoryID)}
                          <Show when={createWorktrees() && task() && !task()?.worktreePath}>
                            <span class="kb-badge">{app.t("wave.preview.worktree")}</span>
                          </Show>
                        </span>
                      </div>
                    )
                  }}
                </For>
              </div>
            </Show>
          </div>
        </Show>
      </div>
    </Dialog>
  )
}
