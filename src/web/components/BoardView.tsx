import { For, Show, createEffect, createSignal, on, onCleanup } from "solid-js"
import { applyAutomations } from "../../shared/automations.ts"
import {
  COLORS,
  blockingTasks,
  categories,
  deleteCategory,
  dueDateState,
  hasManagedWorktree,
  moveCategory,
  moveTask,
  sortTagsByRole,
  tagsOf,
  taskTags,
  tasksFor,
  updateCategory,
} from "../../shared/board.ts"
import { supportedEffortsForModel } from "../../shared/effort.ts"
import { baseName, daysInStage, formatCost } from "../../shared/format.ts"
import {
  hasQuickFilters,
  statusLabelKey,
  visibleTasks,
  type TaskFilterOptions,
} from "../../shared/select.ts"
import { normalizeTodos } from "../../shared/todo.ts"
import type {
  Board,
  BoardGroupBy,
  LiveTask,
  ReasoningEffort,
  Task,
  TaskStatus,
  TodoSummary,
} from "../../shared/types.ts"
import type { DispatchMode, HarnessAgentOption, HarnessInfo } from "../api-client.ts"
import { useApp } from "../context.tsx"
import { Icon } from "../ui/icons.tsx"
import { Button, Menu } from "../ui/primitives.tsx"
import { Empty, Progress, StatusDot } from "./common.tsx"
import { RejectTaskDialog } from "./Dialogs.tsx"

type BoardViewProps = {
  projectID: string
  query: string
  selectedID: string | undefined
  tagIDs: readonly string[]
  quickFilters?: TaskFilterOptions
  groupBy?: BoardGroupBy
  selectedIDs?: readonly string[]
  editingTitleID?: string
  editingTitle?: string
  onTitleInput?(value: string): void
  onStartTitleEdit?(task: Task): void
  onCommitTitleEdit?(task: Task): void
  onCancelTitleEdit?(): void
  onToggleSelectBulk?(taskID: string): void
  onToggleTag(tagID: string, options?: { multi?: boolean }): void
  onSelect(taskID: string | undefined): void
  onNewTask(categoryID: string): void
  onEdit(task: Task): void
  onOpenDetail(task: Task): void
}

const NO_LANE_ID = "__none__"

type Swimlane = {
  id: string
  label: string
  color?: string
  tasksByCategory: Record<string, Task[]>
  total: number
}

export function BoardView(props: BoardViewProps) {
  const app = useApp()
  const board = () => app.board(props.projectID)
  const prefs = () => app.prefs()
  const compact = () => prefs().density === "compact"
  const isSimple = () => app.kanbanMode(props.projectID) === "simple"
  const [dragging, setDragging] = createSignal<string | undefined>()
  const [over, setOver] = createSignal<string | undefined>()
  const [collapsedLanes, setCollapsedLanes] = createSignal<Record<string, boolean>>({})
  const [rejectingTask, setRejectingTask] = createSignal<Task | undefined>()

  const groupBy = (): BoardGroupBy => props.groupBy ?? prefs().groupBy ?? "none"
  const bulkMode = () => (props.selectedIDs?.length ?? 0) > 0
  const isBulkSelected = (taskID: string) => Boolean(props.selectedIDs?.includes(taskID))

  createEffect(
    on(
      () => `${props.projectID}|${groupBy()}`,
      () => setCollapsedLanes({}),
    ),
  )

  const toggleLane = (laneID: string) => {
    setCollapsedLanes((prev) => ({ ...prev, [laneID]: !prev[laneID] }))
  }

  type ContextMenuState = {
    task: Task
    x: number
    y: number
  }
  const [ctxMenu, setCtxMenu] = createSignal<ContextMenuState | undefined>()
  const [ctxSub, setCtxSub] = createSignal<"harness" | "move" | undefined>()
  const [ctxHarnessId, setCtxHarnessId] = createSignal<string | undefined>()
  const [ctxMode, setCtxMode] = createSignal<DispatchMode>("terminal")
  const [harnesses, setHarnesses] = createSignal<HarnessInfo[]>([])
  const [harnessesLoading, setHarnessesLoading] = createSignal(false)
  const [harnessesError, setHarnessesError] = createSignal<string | undefined>()
  const [ctxPos, setCtxPos] = createSignal<{ left: number; top: number; flipX: boolean; flipDeep: boolean }>({
    left: 0,
    top: 0,
    flipX: false,
    flipDeep: false,
  })
  type EffortFlyoutState = {
    harness: HarnessInfo
    option: HarnessAgentOption
    anchor: { left: number; right: number; top: number }
    left: number
    top: number
    flipX: boolean
  }
  const [effortFlyout, setEffortFlyout] = createSignal<EffortFlyoutState | undefined>()
  const HOVER_INTENT_MS = 120
  let harnessCloseTimer: ReturnType<typeof setTimeout> | undefined
  let effortCloseTimer: ReturnType<typeof setTimeout> | undefined
  let ctxMenuRef: HTMLDivElement | undefined
  let effortFlyoutRef: HTMLDivElement | undefined

  const cancelHarnessClose = () => {
    if (harnessCloseTimer === undefined) return
    clearTimeout(harnessCloseTimer)
    harnessCloseTimer = undefined
  }
  const cancelEffortClose = () => {
    if (effortCloseTimer === undefined) return
    clearTimeout(effortCloseTimer)
    effortCloseTimer = undefined
  }
  const clearHoverTimers = () => {
    cancelHarnessClose()
    cancelEffortClose()
  }
  const scheduleHarnessClose = () => {
    cancelHarnessClose()
    harnessCloseTimer = setTimeout(() => {
      harnessCloseTimer = undefined
      setCtxHarnessId(undefined)
      setEffortFlyout(undefined)
    }, HOVER_INTENT_MS)
  }
  const scheduleEffortClose = () => {
    cancelEffortClose()
    effortCloseTimer = setTimeout(() => {
      effortCloseTimer = undefined
      setEffortFlyout(undefined)
    }, HOVER_INTENT_MS)
  }

  const closeCtxMenu = () => {
    clearHoverTimers()
    setCtxMenu(undefined)
    setCtxSub(undefined)
    setCtxHarnessId(undefined)
    setEffortFlyout(undefined)
  }

  const loadHarnesses = async () => {
    setHarnessesLoading(true)
    setHarnessesError(undefined)
    try {
      const list = await app.fetchHarnesses(props.projectID)
      setHarnesses(list)
    } catch (error) {
      setHarnessesError(error instanceof Error ? error.message : String(error))
    } finally {
      setHarnessesLoading(false)
    }
  }

  const openCtxMenu = (event: MouseEvent, task: Task) => {
    event.preventDefault()
    event.stopPropagation()
    props.onSelect(task.id)
    const menuWidth = 228
    const approxHeight = 290
    const vw = window.innerWidth
    const vh = window.innerHeight
    const left = Math.max(8, Math.min(event.clientX, vw - menuWidth - 8))
    const top = Math.max(8, Math.min(event.clientY, vh - approxHeight - 8))
    const flipX = left + menuWidth + 240 > vw
    const flipDeep = left + menuWidth + 540 > vw
    setCtxPos({ left, top, flipX, flipDeep })
    clearHoverTimers()
    setCtxSub(undefined)
    setCtxHarnessId(undefined)
    setEffortFlyout(undefined)
    setCtxMenu({ task, x: event.clientX, y: event.clientY })
    if (!isTaskRunning(task)) void loadHarnesses()
  }

  createEffect(() => {
    const state = ctxMenu()
    if (!state) return
    queueMicrotask(() => {
      if (!ctxMenuRef) return
      const rect = ctxMenuRef.getBoundingClientRect()
      const vw = window.innerWidth
      const vh = window.innerHeight
      const left = Math.max(8, Math.min(state.x, vw - rect.width - 8))
      const top = Math.max(8, Math.min(state.y, vh - rect.height - 8))
      const flipX = left + rect.width + 250 > vw
      const flipDeep = left + rect.width + 540 > vw
      setCtxPos({ left, top, flipX, flipDeep })
    })
    const onPointerDown = (event: MouseEvent) => {
      if (ctxMenuRef && !ctxMenuRef.contains(event.target as Node)) closeCtxMenu()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation()
        event.preventDefault()
        closeCtxMenu()
      }
    }
    const onResize = () => closeCtxMenu()
    document.addEventListener("mousedown", onPointerDown, true)
    document.addEventListener("keydown", onKey, true)
    window.addEventListener("resize", onResize)
    onCleanup(() => {
      clearHoverTimers()
      document.removeEventListener("mousedown", onPointerDown, true)
      document.removeEventListener("keydown", onKey, true)
      window.removeEventListener("resize", onResize)
    })
  })

  createEffect(() => {
    const current = ctxMenu()
    if (current && (ctxSub() !== "harness" || isTaskRunning(current.task))) {
      cancelHarnessClose()
      cancelEffortClose()
      setCtxHarnessId(undefined)
      setEffortFlyout(undefined)
    }
  })

  const confirmIfBlocked = async (task: Task): Promise<{ ok: boolean; allowBlocked: boolean }> => {
    const blockers = blockingTasks(board(), task)
    if (blockers.length === 0) return { ok: true, allowBlocked: false }
    const names = blockers.map((item) => item.title).join(", ")
    const ok = await app.confirm({
      title: app.t("dispatch.blocked.confirmTitle"),
      description: app.t("dispatch.blocked.confirmBody", { blockers: names }),
      confirmLabel: app.t("dispatch.blocked.confirmAction"),
      danger: true,
    })
    return { ok, allowBlocked: ok }
  }

  const dispatchWith = async (
    task: Task,
    harness: HarnessInfo,
    opts?: {
      model?: string
      effort?: ReasoningEffort
      agent?: string
      profileId?: string
      mode?: DispatchMode
    },
  ) => {
    const chosenMode: DispatchMode = harness.capabilities.headless
      ? (opts?.mode ?? ctxMode())
      : "terminal"
    closeCtxMenu()
    const check = await confirmIfBlocked(task)
    if (!check.ok) return
    void app.dispatchTask(task, {
      harnessId: harness.id,
      mode: chosenMode,
      ...(check.allowBlocked ? { allowBlocked: true } : {}),
      ...(opts?.model ? { model: opts.model } : {}),
      ...(opts?.effort ? { effort: opts.effort } : {}),
      ...(opts?.agent ? { agent: opts.agent } : {}),
      ...(opts?.profileId ? { profileId: opts.profileId } : {}),
    })
  }

  const promptOtherModel = async (task: Task, harness: HarnessInfo) => {
    const chosenMode = harness.capabilities.headless ? ctxMode() : "terminal"
    closeCtxMenu()
    const check = await confirmIfBlocked(task)
    if (!check.ok) return
    const customModel = await app.prompt({
      title: app.t("dispatch.otherModel.prompt", { harness: harness.name }),
      value: task.model ?? "",
      submitLabel: app.t("dispatch.menu"),
    })
    if (!customModel?.trim()) return
    void app.dispatchTask(task, {
      harnessId: harness.id,
      mode: chosenMode,
      model: customModel.trim(),
      ...(check.allowBlocked ? { allowBlocked: true } : {}),
    })
  }

  const moveCardToColumn = (task: Task, categoryID: string) => {
    if (task.categoryID === categoryID) {
      closeCtxMenu()
      return
    }
    const current = board()
    let next = moveTask(
      current,
      task.id,
      categoryID,
      tasksFor(current, props.projectID, categoryID, false).length,
    )
    let automationApplied = false
    const auto = applyAutomations(next, {
      kind: "moved_to_category",
      taskID: task.id,
      toCategoryID: categoryID,
    })
    if (auto.appliedRuleIDs.length > 0) {
      next = auto.board
      automationApplied = true
    }
    closeCtxMenu()
    void app.saveBoard(props.projectID, next).then((ok) => {
      if (ok && automationApplied) {
        app.toast("success", app.t("toast.automationApplied"))
      }
    })
  }

  const detectedHarnesses = () => harnesses().filter((item) => item.detected)
  const activeHarness = () => detectedHarnesses().find((item) => item.id === ctxHarnessId())

  const supportedEffortsFor = (
    harness: HarnessInfo | undefined,
    modelId: string | undefined,
    explicit?: readonly ReasoningEffort[],
  ): ReasoningEffort[] => {
    if (explicit && explicit.length > 0) return [...explicit]
    if (!harness || !modelId) return []
    return (
      supportedEffortsForModel(harness.id, modelId, {
        discoveredOpenCode: prefs().discoveredOpenCode,
      }) ?? []
    )
  }
  const optionEfforts = (harness: HarnessInfo, option: HarnessAgentOption): ReasoningEffort[] =>
    supportedEffortsFor(
      harness,
      option.model ?? (option.kind === "model" ? option.id : undefined),
      option.supportedEfforts,
    )

  const EFFORT_FLYOUT_WIDTH = 196
  const EFFORT_FLYOUT_GAP = 6

  const openEffortFlyout = (
    event: MouseEvent,
    harness: HarnessInfo,
    option: HarnessAgentOption,
  ) => {
    const efforts = optionEfforts(harness, option)
    if (efforts.length === 0) {
      scheduleEffortClose()
      return
    }
    cancelEffortClose()
    cancelHarnessClose()
    const target = event.currentTarget as HTMLElement | null
    if (!target) return
    const rect = target.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const estimatedHeight = Math.min(efforts.length + 1, 6) * 30 + 34
    const flipX = rect.right + EFFORT_FLYOUT_GAP + EFFORT_FLYOUT_WIDTH > vw - 8
    let left = flipX
      ? rect.left - EFFORT_FLYOUT_GAP - EFFORT_FLYOUT_WIDTH
      : rect.right + EFFORT_FLYOUT_GAP
    left = Math.max(8, Math.min(left, vw - EFFORT_FLYOUT_WIDTH - 8))
    const top = Math.max(8, Math.min(rect.top - 5, vh - estimatedHeight - 8))
    setEffortFlyout({
      harness,
      option,
      anchor: { left: rect.left, right: rect.right, top: rect.top },
      left,
      top,
      flipX,
    })
  }

  createEffect(() => {
    const state = effortFlyout()
    if (!state) return
    queueMicrotask(() => {
      if (!effortFlyoutRef) return
      const current = effortFlyout()
      if (!current) return
      const rect = effortFlyoutRef.getBoundingClientRect()
      const vw = window.innerWidth
      const vh = window.innerHeight
      const flipX = current.anchor.right + EFFORT_FLYOUT_GAP + rect.width > vw - 8
      let left = flipX
        ? current.anchor.left - EFFORT_FLYOUT_GAP - rect.width
        : current.anchor.right + EFFORT_FLYOUT_GAP
      left = Math.max(8, Math.min(left, vw - rect.width - 8))
      const top = Math.max(8, Math.min(current.anchor.top - 5, vh - rect.height - 8))
      if (
        Math.abs(left - current.left) > 0.5 ||
        Math.abs(top - current.top) > 0.5 ||
        flipX !== current.flipX
      ) {
        setEffortFlyout({ ...current, left, top, flipX })
      }
    })
  })

  const dispatchOption = (
    task: Task,
    harness: HarnessInfo,
    option: HarnessAgentOption,
    effort?: ReasoningEffort,
  ) => {
    const chosenEffort = effort ?? option.effort
    void dispatchWith(task, harness, {
      ...(option.profileId ? { profileId: option.profileId } : {}),
      ...(option.agent ? { agent: option.agent } : {}),
      ...(option.model ? { model: option.model } : {}),
      ...(chosenEffort ? { effort: chosenEffort } : {}),
    })
  }

  const save = (next: Board) => void app.saveBoard(props.projectID, next)
  const liveOf = (task: Task): LiveTask | undefined => app.live(props.projectID)?.tasks[task.id]
  const isTaskRunning = (task: Task): boolean =>
    liveOf(task)?.status === "running" ||
    app.taskLogs(props.projectID, task.id)?.lastRun?.state === "running"
  const runningMetaOf = (task: Task): string => {
    const live = liveOf(task)
    const lastRun = app.taskLogs(props.projectID, task.id)?.lastRun
    const harness = live?.harness?.trim() || lastRun?.harnessId?.trim() || task.harness?.trim() || ""
    const model = live?.model?.trim() || lastRun?.model?.trim() || task.model?.trim() || ""
    return [harness, model].filter(Boolean).join(" · ")
  }
  const columns = () => categories(board(), props.projectID)
  const defaultCategory = () => {
    const list = columns()
    const preferred = prefs().defaultCategoryID
    return list.find((category) => category.id === preferred)?.id ?? list[0]?.id ?? "todo"
  }
  const colorOf = (task: Task): string =>
    columns().find((category) => category.id === task.categoryID)?.color ?? COLORS[0]!

  const visibleFor = (categoryID: string): Task[] =>
    visibleTasks(
      board(),
      props.projectID,
      categoryID,
      props.query,
      props.tagIDs,
      undefined,
      props.quickFilters,
    )

  const hasMatches = () => columns().some((category) => visibleFor(category.id).length > 0)

  const swimlanes = (): Swimlane[] => {
    const mode = groupBy()
    if (mode === "none") return []
    const cols = columns()
    const buckets = new Map<string, Swimlane>()
    const ensureLane = (id: string, label: string, color?: string): Swimlane => {
      let lane = buckets.get(id)
      if (!lane) {
        lane = { id, label, color, tasksByCategory: {}, total: 0 }
        buckets.set(id, lane)
      }
      return lane
    }

    if (mode === "primaryTag") {
      const primaries = tagsOf(board(), props.projectID).filter((tag) => tag.role === "primary")
      const primaryByID = new Map(primaries.map((tag) => [tag.id, tag]))
      const primaryOrder = new Map(primaries.map((tag, index) => [tag.id, index]))

      for (const category of cols) {
        for (const task of visibleFor(category.id)) {
          const matchedPrimary = (task.tagIDs ?? [])
            .map((id) => primaryByID.get(id))
            .filter((tag): tag is NonNullable<typeof tag> => Boolean(tag))
            .sort((a, b) => (primaryOrder.get(a.id) ?? 0) - (primaryOrder.get(b.id) ?? 0))[0]
          const lane = matchedPrimary
            ? ensureLane(matchedPrimary.id, matchedPrimary.name, matchedPrimary.color)
            : ensureLane(NO_LANE_ID, app.t("swimlanes.noPrimaryTag"))
          ;(lane.tasksByCategory[category.id] ??= []).push(task)
          lane.total += 1
        }
      }

      return [...buckets.values()].sort((a, b) => {
        if (a.id === NO_LANE_ID) return 1
        if (b.id === NO_LANE_ID) return -1
        return (primaryOrder.get(a.id) ?? 0) - (primaryOrder.get(b.id) ?? 0)
      })
    }

    for (const category of cols) {
      for (const task of visibleFor(category.id)) {
        const assignee = task.assignee?.trim() ?? ""
        const lane = assignee
          ? ensureLane(assignee.toLowerCase(), assignee)
          : ensureLane(NO_LANE_ID, app.t("swimlanes.unassigned"))
        ;(lane.tasksByCategory[category.id] ??= []).push(task)
        lane.total += 1
      }
    }

    return [...buckets.values()].sort((a, b) => {
      if (a.id === NO_LANE_ID) return 1
      if (b.id === NO_LANE_ID) return -1
      return a.label.localeCompare(b.label)
    })
  }

  const anyFilterActive = () =>
    Boolean(props.query.trim()) || props.tagIDs.length > 0 || hasQuickFilters(props.quickFilters)

  const emptyTitle = () => {
    if (props.query.trim()) return app.t("board.empty.search")
    if (hasQuickFilters(props.quickFilters)) return app.t("board.empty.filters")
    if (props.tagIDs.length > 0) return app.t("board.empty.tags")
    return app.t("board.empty.title")
  }
  const emptyBody = () => {
    if (anyFilterActive()) return undefined
    return isSimple() ? app.t("board.empty.body.simple") : app.t("board.empty.body")
  }

  const drop = (event: DragEvent, categoryID: string, index?: number) => {
    event.preventDefault()
    event.stopPropagation()
    const id = event.dataTransfer?.getData("text/plain") || dragging()
    setOver(undefined)
    setDragging(undefined)
    if (!id) return
    const current = board()
    const prevTask = current.tasks.find((item) => item.id === id)
    let next = moveTask(
      current,
      id,
      categoryID,
      index ?? tasksFor(current, props.projectID, categoryID, false).length,
    )
    let automationApplied = false
    if (prevTask && prevTask.categoryID !== categoryID) {
      const auto = applyAutomations(next, {
        kind: "moved_to_category",
        taskID: id,
        toCategoryID: categoryID,
      })
      if (auto.appliedRuleIDs.length > 0) {
        next = auto.board
        automationApplied = true
      }
    }
    void app.saveBoard(props.projectID, next).then((ok) => {
      if (ok && automationApplied) {
        app.toast("success", app.t("toast.automationApplied"))
      }
    })
  }

  const renameColumn = async (categoryID: string, current: string) => {
    const name = await app.prompt({
      title: app.t("column.rename"),
      value: current,
      submitLabel: app.t("action.save"),
    })
    if (name) save(updateCategory(board(), props.projectID, categoryID, { name }))
  }

  const recolorColumn = async (categoryID: string) => {
    const color = await app.select<string>({
      title: app.t("column.color"),
      options: COLORS.map((value) => ({ title: value, value })),
    })
    if (color) save(updateCategory(board(), props.projectID, categoryID, { color }))
  }

  const removeColumn = async (categoryID: string, name: string) => {
    if (columns().length <= 1) {
      app.toast("error", app.t("columns.title"), app.t("column.last"))
      return
    }
    const ok = await app.confirm({
      title: app.t("column.delete.title"),
      description: `${name}. ${app.t("column.delete.description")}`,
      confirmLabel: app.t("action.delete"),
      danger: true,
    })
    if (ok) save(deleteCategory(board(), props.projectID, categoryID))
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

  const columnHeaderMenu = (category: { id: string; name: string; color: string; wipLimit?: number }) => {
    const index = () => columns().findIndex((item) => item.id === category.id)
    return (
      <Menu
        label={category.name}
        items={[
          { label: app.t("column.rename"), icon: "edit", onSelect: () => void renameColumn(category.id, category.name) },
          { label: app.t("column.color"), icon: "palette", onSelect: () => void recolorColumn(category.id) },
          {
            label: app.t("action.moveUp"),
            icon: "arrow-up",
            disabled: index() === 0,
            onSelect: () => save(moveCategory(board(), props.projectID, category.id, -1)),
          },
          {
            label: app.t("action.moveDown"),
            icon: "arrow-down",
            disabled: index() === columns().length - 1,
            onSelect: () => save(moveCategory(board(), props.projectID, category.id, 1)),
          },
          { type: "separator" },
          {
            label: app.t("column.delete"),
            icon: "trash",
            danger: true,
            disabled: columns().length <= 1,
            onSelect: () => void removeColumn(category.id, category.name),
          },
        ]}
      />
    )
  }

  const renderCard = (task: Task, categoryID: string) => {
    const live = () => liveOf(task)
    const status = (): TaskStatus => live()?.status ?? "none"
    const running = () => isTaskRunning(task)
    const runningMeta = () => runningMetaOf(task)
    const harnessLabel = () => live()?.harness ?? task.harness
    const modelLabel = () => live()?.model ?? task.model
    const cardTodos = (): TodoSummary | undefined => {
      const manual = normalizeTodos(task.manualTodos)
      const liveTodos = live()?.todos && live()!.todos!.total > 0 ? live()!.todos : undefined
      if (isSimple()) return manual ?? liveTodos
      return liveTodos ?? manual
    }
    const blockers = () => blockingTasks(board(), task)
    const stageAge = () => daysInStage(task)
    const claim = () => app.claimFor(props.projectID, task.id)
    const showFoot = () =>
      !isSimple() ||
      Boolean(claim()) ||
      Boolean(task.revision) ||
      Boolean(task.dueDate) ||
      blockers().length > 0 ||
      Boolean(task.approvalStatus) ||
      Boolean(task.assignee) ||
      stageAge() >= 1 ||
      Boolean(cardTodos() && cardTodos()!.total > 0) ||
      status() !== "none" ||
      (live()?.runningSubagents ?? 0) > 0
    return (
      <div
        class="kb-card"
        style={{ "--kb-accent": colorOf(task) }}
        title={compact() ? (isSimple() || !task.branch ? task.title : `${task.title}\n${task.branch}`) : undefined}
        draggable={props.editingTitleID === task.id ? false : true}
        data-task-id={task.id}
        data-selected={props.selectedID === task.id ? "true" : undefined}
        data-bulk-selected={isBulkSelected(task.id) ? "true" : undefined}
        data-dragging={dragging() === task.id ? "true" : undefined}
        role="button"
        tabIndex={0}
        aria-pressed={props.selectedID === task.id}
        onDragStart={(event) => {
          setDragging(task.id)
          event.dataTransfer?.setData("text/plain", task.id)
          if (event.dataTransfer) event.dataTransfer.effectAllowed = "move"
        }}
        onDragEnd={() => {
          setDragging(undefined)
          setOver(undefined)
        }}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          const full = tasksFor(board(), props.projectID, categoryID, false)
          const at = full.findIndex((item) => item.id === task.id)
          drop(event, categoryID, at < 0 ? full.length : at)
        }}
        onClick={() => props.onSelect(task.id)}
        onContextMenu={(event) => openCtxMenu(event, task)}
        onDblClick={() => {
          props.onSelect(task.id)
          if (isSimple()) props.onOpenDetail(task)
          else void app.runHandoff(task)
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key === "Enter") {
            event.preventDefault()
            props.onSelect(task.id)
            if (isSimple()) props.onOpenDetail(task)
            else void app.runHandoff(task)
          }
          if (event.key === " ") {
            event.preventDefault()
            props.onSelect(task.id)
          }
        }}
      >
        <Show when={!isSimple() || status() !== "none"}>
          <span class="kb-card-status">
            <StatusDot
              status={status()}
              label={app.t(statusLabelKey(status()))}
            />
          </span>
        </Show>
        <div class="kb-card-head">
          <Show when={props.onToggleSelectBulk}>
            <input
              type="checkbox"
              class="kb-card-check"
              draggable={false}
              checked={isBulkSelected(task.id)}
              aria-label={app.t("bulk.select", { title: task.title })}
              data-bulk-check={task.id}
              onDragStart={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              onChange={() => props.onToggleSelectBulk?.(task.id)}
            />
          </Show>
          <Show
            when={props.editingTitleID === task.id}
            fallback={
              <span
                class="kb-card-title"
                title={app.t("card.renameHint")}
                onDblClick={(event) => {
                  event.stopPropagation()
                  props.onStartTitleEdit?.(task)
                }}
              >
                {task.title}
              </span>
            }
          >
            <input
              class="kb-card-title kb-card-title-input"
              type="text"
              data-inline-title={task.id}
              aria-label={app.t("card.renameLabel")}
              draggable={false}
              value={props.editingTitle ?? ""}
              ref={(el) =>
                queueMicrotask(() => {
                  if (document.activeElement !== el) {
                    el.focus()
                    el.select()
                  }
                })
              }
              onClick={(event) => event.stopPropagation()}
              onDblClick={(event) => event.stopPropagation()}
              onInput={(event) => props.onTitleInput?.(event.currentTarget.value)}
              onKeyDown={(event) => {
                event.stopPropagation()
                if (event.key === "Enter") {
                  event.preventDefault()
                  props.onCommitTitleEdit?.(task)
                } else if (event.key === "Escape") {
                  event.preventDefault()
                  props.onCancelTitleEdit?.()
                }
              }}
              onBlur={() => props.onCommitTitleEdit?.(task)}
            />
          </Show>
          <span
            class="kb-card-menu"
            draggable={false}
            onDragStart={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            <Menu
              label={task.title}
              items={[
                { label: app.t("action.copyBrief"), icon: "file-text" as const, onSelect: () => void app.copyBrief(task) },
                ...(isSimple()
                  ? [{ type: "separator" as const }]
                  : [
                      { label: app.t("action.copyCommand"), icon: "terminal" as const, onSelect: () => void app.copyCommand(task) },
                      ...(app.prefs().executionProfiles ?? []).map((profile) => ({
                        label: `${app.t("action.copyWithProfile")}: ${profile.name}`,
                        icon: "terminal" as const,
                        onSelect: () => void app.copyWithProfile(task, profile),
                      })),
                      { label: app.t("action.openEditor"), icon: "external" as const, onSelect: () => app.openEditor(task) },
                      ...(task.prompt
                        ? [{ label: app.t("action.copyPrompt"), icon: "prompt" as const, onSelect: () => void app.copyPrompt(task) }]
                        : []),
                      { type: "separator" as const },
                    ]),
                { label: app.t("view.detail"), icon: "expand", onSelect: () => props.onOpenDetail(task) },
                { label: app.t("action.edit"), icon: "edit", onSelect: () => props.onEdit(task) },
                { label: app.t("template.saveFromTask"), icon: "copy", onSelect: () => void app.saveTaskTemplate(task) },
                { label: app.t("action.archive"), icon: "archive", onSelect: () => void app.archiveTask(task) },
                { type: "separator" },
                { label: app.t("action.delete"), icon: "trash", danger: true, onSelect: () => void removeTask(task) },
              ]}
            />
          </span>
        </div>

        <Show when={running()}>
          <div class="kb-card-running" data-running="true" role="status">
            <span class="kb-card-running-dot" aria-hidden="true" />
            <span class="kb-card-running-label">{app.t("card.running")}</span>
            <Show when={runningMeta()}>
              <span class="kb-card-running-meta">{runningMeta()}</span>
            </Show>
          </div>
        </Show>

        <Show when={taskTags(board(), task).length > 0}>
          <div class="kb-card-tags">
            <For each={sortTagsByRole(taskTags(board(), task)).slice(0, 3)}>
              {(tag) => (
                <button
                  type="button"
                  class="kb-tag"
                  style={{ "--kb-tag": tag.color }}
                  draggable={false}
                  data-role={tag.role === "primary" ? "primary" : "auxiliary"}
                  data-active={props.tagIDs.includes(tag.id) ? "true" : undefined}
                  aria-pressed={props.tagIDs.includes(tag.id)}
                  onDragStart={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation()
                    props.onToggleTag(tag.id, { multi: event.ctrlKey || event.metaKey })
                  }}
                >
                  {tag.name}
                </button>
              )}
            </For>
            <Show when={taskTags(board(), task).length > 3}>
              <span class="kb-tag kb-tag-more">+{taskTags(board(), task).length - 3}</span>
            </Show>
          </div>
        </Show>

        <Show when={!isSimple() && task.branch}>
          <div class="kb-card-line">
            <Icon name="branch" size="small" />
            <span class="kb-card-branch" title={task.branch}>
              {task.branch}
            </span>
            <Show when={task.worktreeMode === "detached"}>
              <span class="kb-badge">{app.t("card.detached")}</span>
            </Show>
          </div>
        </Show>

        <Show when={!isSimple() && hasManagedWorktree(task)}>
          <div class="kb-card-line">
            <Icon name="worktree" size="small" />
            <span title={task.worktreePath}>{baseName(task.worktreePath)}</span>
          </div>
        </Show>

        <Show when={task.directory}>
          <div class="kb-card-line">
            <Icon name="folder" size="small" />
            <span title={task.directory}>{baseName(task.directory)}</span>
          </div>
        </Show>

        <Show when={showFoot()}>
          <div class="kb-card-foot">
            <Show when={!isSimple() || status() !== "none"}>
              <StatusDot
                status={status()}
                label={app.t(statusLabelKey(status()))}
              />
            </Show>
            <Show when={!isSimple() && harnessLabel()}>
              <span class="kb-badge" data-badge="harness">{harnessLabel()}</span>
            </Show>
            <Show when={!isSimple() && modelLabel()}>
              <span class="kb-badge kb-badge-model" data-badge="model">{modelLabel()}</span>
            </Show>
            <Show when={!isSimple() && task.effort}>
              <span class="kb-badge kb-badge-effort" data-badge="effort">{task.effort}</span>
            </Show>
            <Show when={claim()}>
              {(activeClaim) => (
                <span class="kb-badge kb-badge-claim" data-badge="claim">
                  {app.t("card.claimed", { owner: activeClaim().owner })}
                </span>
              )}
            </Show>
            <Show when={task.revision}>
              <span class="kb-badge kb-badge-rev" data-badge="revision">{task.revision}</span>
            </Show>
            <Show when={blockers().length > 0}>
              <span class="kb-badge kb-badge-blocked" data-badge="blocked">
                {app.t("card.blocked", { count: blockers().length })}
              </span>
            </Show>
            <Show when={task.approvalStatus}>
              {(approval) => (
                <span
                  class="kb-badge kb-badge-approval"
                  data-badge="approval"
                  data-approval={approval()}
                >
                  {app.t(`approval.${approval()}`)}
                </span>
              )}
            </Show>
            <Show when={task.assignee}>
              {(assignee) => (
                <span class="kb-badge kb-badge-assignee" data-badge="assignee">
                  {assignee()}
                </span>
              )}
            </Show>
            <Show when={stageAge() >= 1}>
              <span class="kb-badge kb-badge-age" data-badge="stageAge">
                {app.t("card.stageAge", { days: stageAge() })}
              </span>
            </Show>
            <Show when={task.dueDate}>
              {(due) => {
                const state = () => dueDateState(due())
                return (
                  <span
                    class="kb-badge kb-badge-due"
                    data-badge="dueDate"
                    data-due={state()}
                    title={
                      state()
                        ? app.t(
                            state() === "overdue"
                              ? "due.overdue"
                              : state() === "soon"
                                ? "due.soon"
                                : "due.onTrack",
                          )
                        : undefined
                    }
                  >
                    {due()}
                  </span>
                )
              }}
            </Show>
            <Show when={cardTodos() && cardTodos()!.total > 0}>
              <Progress todos={cardTodos()} />
            </Show>
            <Show when={(live()?.runningSubagents ?? 0) > 0}>
              <span class="kb-tone-warning">
                {app.t("card.runningSubagents", { count: live()!.runningSubagents })}
              </span>
            </Show>
            <Show when={!isSimple()}>
              <span class="kb-foot-grow" />
              <Show when={(live()?.cost ?? 0) > 0}>
                <span>{formatCost(live()!.cost)}</span>
              </Show>
            </Show>
          </div>
        </Show>
      </div>
    )
  }

  return (
    <>
      <Show
        when={hasMatches()}
        fallback={
          <Empty title={emptyTitle()} body={emptyBody()}>
            <Show when={!anyFilterActive()}>
              <div>
                <Button variant="contrast" size="small" icon="plus" onClick={() => props.onNewTask(defaultCategory())}>
                  {app.t("action.newTask")}
                </Button>
              </div>
            </Show>
          </Empty>
        }
      >
      <Show
        when={groupBy() !== "none"}
        fallback={
          <div
            class="kb-board"
            data-align={prefs().alignment}
            data-density={compact() ? "compact" : "comfortable"}
            data-bulk-mode={bulkMode() ? "true" : undefined}
            style={{ "--kb-col-width": `${prefs().columnWidth}px` }}
            role="list"
            aria-label={app.t("panel.title")}
          >
            <For each={columns()}>
              {(category) => {
                const tasks = () => visibleFor(category.id)
                const wipExceeded = () => category.wipLimit !== undefined && tasks().length > category.wipLimit
                return (
                  <section
                    class="kb-col"
                    style={{ "--kb-accent": category.color }}
                    data-over={over() === category.id ? "true" : undefined}
                    data-wip-exceeded={wipExceeded() ? "true" : undefined}
                    data-column-id={category.id}
                    role="listitem"
                    onDragOver={(event) => {
                      event.preventDefault()
                      if (event.dataTransfer) event.dataTransfer.dropEffect = "move"
                      setOver(category.id)
                    }}
                    onDragLeave={() => {
                      if (over() === category.id) setOver(undefined)
                    }}
                    onDrop={(event) => drop(event, category.id)}
                  >
                    <header class="kb-col-head">
                      <span class="kb-col-dot" aria-hidden="true" />
                      <span class="kb-col-title" title={category.name}>
                        {category.name}
                      </span>
                      <span
                        class="kb-col-count"
                        data-wip-exceeded={wipExceeded() ? "true" : undefined}
                        title={
                          wipExceeded()
                            ? app.t("column.wipExceeded", { count: tasks().length, limit: category.wipLimit! })
                            : undefined
                        }
                      >
                        {category.wipLimit !== undefined ? `${tasks().length}/${category.wipLimit}` : tasks().length}
                      </span>
                      {columnHeaderMenu(category)}
                      <button
                        type="button"
                        class="kb-col-add"
                        aria-label={app.t("column.add", { column: category.name })}
                        title={app.t("action.newTask")}
                        onClick={() => props.onNewTask(category.id)}
                      >
                        +
                      </button>
                    </header>

                    <div class="kb-col-body">
                      <For each={tasks()}>
                        {(task) => renderCard(task, category.id)}
                      </For>

                      <Show when={tasks().length === 0}>
                        <div class="kb-col-empty">{app.t("column.empty")}</div>
                      </Show>
                    </div>
                  </section>
                )
              }}
            </For>
          </div>
        }
      >
        <div
          class="kb-swimlanes"
          data-align={prefs().alignment}
          data-density={compact() ? "compact" : "comfortable"}
          data-bulk-mode={bulkMode() ? "true" : undefined}
          data-group-by={groupBy()}
          style={{
            "--kb-col-width": `${prefs().columnWidth}px`,
            "--kb-col-count": String(columns().length),
          }}
          role="region"
          aria-label={app.t("panel.title")}
        >
          <div class="kb-swimlane-cols-head" role="row">
            <For each={columns()}>
              {(category) => {
                const count = () => visibleFor(category.id).length
                const wipExceeded = () => category.wipLimit !== undefined && count() > category.wipLimit
                return (
                  <header
                    class="kb-col-head kb-swimlane-col-head"
                    style={{ "--kb-accent": category.color }}
                    data-column-id={category.id}
                    data-wip-exceeded={wipExceeded() ? "true" : undefined}
                  >
                    <span class="kb-col-dot" aria-hidden="true" />
                    <span class="kb-col-title" title={category.name}>
                      {category.name}
                    </span>
                    <span
                      class="kb-col-count"
                      data-wip-exceeded={wipExceeded() ? "true" : undefined}
                      title={
                        wipExceeded()
                          ? app.t("column.wipExceeded", { count: count(), limit: category.wipLimit! })
                          : undefined
                      }
                    >
                      {category.wipLimit !== undefined ? `${count()}/${category.wipLimit}` : count()}
                    </span>
                    {columnHeaderMenu(category)}
                    <button
                      type="button"
                      class="kb-col-add"
                      aria-label={app.t("column.add", { column: category.name })}
                      title={app.t("action.newTask")}
                      onClick={() => props.onNewTask(category.id)}
                    >
                      +
                    </button>
                  </header>
                )
              }}
            </For>
          </div>

          <For each={swimlanes()}>
            {(lane) => {
              const collapsed = () => Boolean(collapsedLanes()[lane.id])
              return (
                <section class="kb-swimlane" data-lane-id={lane.id} data-collapsed={collapsed() ? "true" : undefined}>
                  <button
                    type="button"
                    class="kb-swimlane-head"
                    aria-expanded={!collapsed()}
                    aria-label={app.t("swimlanes.toggle", { name: lane.label })}
                    onClick={() => toggleLane(lane.id)}
                  >
                    <span class="kb-swimlane-chevron" aria-hidden="true">
                      {collapsed() ? "▸" : "▾"}
                    </span>
                    <Show when={lane.color}>
                      <span
                        class="kb-swimlane-dot"
                        style={{ background: lane.color }}
                        aria-hidden="true"
                      />
                    </Show>
                    <span class="kb-swimlane-title">{lane.label}</span>
                    <span class="kb-col-count">{lane.total}</span>
                  </button>

                  <Show when={!collapsed()}>
                    <div class="kb-swimlane-row">
                      <For each={columns()}>
                        {(category) => {
                          const cellKey = `${lane.id}::${category.id}`
                          const tasks = () => lane.tasksByCategory[category.id] ?? []
                          return (
                            <div
                              class="kb-swimlane-cell"
                              style={{ "--kb-accent": category.color }}
                              data-column-id={category.id}
                              data-lane-id={lane.id}
                              data-over={over() === cellKey ? "true" : undefined}
                              onDragOver={(event) => {
                                event.preventDefault()
                                if (event.dataTransfer) event.dataTransfer.dropEffect = "move"
                                setOver(cellKey)
                              }}
                              onDragLeave={() => {
                                if (over() === cellKey) setOver(undefined)
                              }}
                              onDrop={(event) => drop(event, category.id)}
                            >
                              <For each={tasks()}>
                                {(task) => renderCard(task, category.id)}
                              </For>
                              <Show when={tasks().length === 0}>
                                <div class="kb-col-empty kb-swimlane-empty">{app.t("column.empty")}</div>
                              </Show>
                            </div>
                          )
                        }}
                      </For>
                    </div>
                  </Show>
                </section>
              )
            }}
          </For>
        </div>
      </Show>

      <Show when={ctxMenu()}>
        {(state) => {
          const task = () => state().task
          const ctxBlockers = () => blockingTasks(board(), task())
          const ctxRunning = () => isTaskRunning(task())
          const ctxRunningMeta = () => runningMetaOf(task())
          return (
            <div
              ref={ctxMenuRef}
              class="kb-ctx-menu"
              role="menu"
              aria-label={task().title}
              data-flip-x={ctxPos().flipX ? "true" : undefined}
              data-flip-deep={ctxPos().flipDeep ? "true" : undefined}
              style={{
                left: `${ctxPos().left}px`,
                top: `${ctxPos().top}px`,
              }}
              onClick={(event) => event.stopPropagation()}
              onContextMenu={(event) => event.preventDefault()}
            >
              <Show when={ctxRunning()}>
                <div class="kb-ctx-running" role="status">
                  <span class="kb-card-running-dot" aria-hidden="true" />
                  <div class="kb-ctx-running-copy">
                    <span class="kb-ctx-running-title">{app.t("card.running")}</span>
                    <Show when={ctxRunningMeta()}>
                      <span class="kb-ctx-running-meta">{ctxRunningMeta()}</span>
                    </Show>
                  </div>
                </div>
                <button
                  type="button"
                  role="menuitem"
                  class="kb-menu-item kb-ctx-stop"
                  data-action="stop-execution"
                  data-danger="true"
                  onMouseEnter={() => setCtxSub(undefined)}
                  onClick={() => {
                    const current = task()
                    closeCtxMenu()
                    void app.stopTask(current)
                  }}
                >
                  <Icon name="stop" size="small" />
                  <span>{app.t("action.stopExecution")}</span>
                </button>
                <div class="kb-menu-sep" role="separator" />
              </Show>

              <Show when={!ctxRunning()}>
              <div class="kb-ctx-sub-wrap" onMouseEnter={() => setCtxSub("harness")}>
                <button
                  type="button"
                  role="menuitem"
                  class="kb-menu-item kb-ctx-trigger"
                  aria-haspopup="menu"
                  aria-expanded={ctxSub() === "harness"}
                  data-active={ctxSub() === "harness" ? "true" : undefined}
                  onClick={() => setCtxSub((prev) => (prev === "harness" ? undefined : "harness"))}
                >
                  <Icon name="terminal" size="small" />
                  <span class="kb-ctx-label">{app.t("dispatch.menu")}</span>
                  <Show when={ctxBlockers().length > 0}>
                    <span class="kb-badge kb-badge-blocked">
                      {app.t("card.blocked", { count: ctxBlockers().length })}
                    </span>
                  </Show>
                  <span class="kb-ctx-caret" aria-hidden="true">▸</span>
                </button>

                <Show when={ctxSub() === "harness"}>
                  <div
                    class="kb-ctx-sub"
                    role="menu"
                    aria-label={app.t("dispatch.menu")}
                    onMouseEnter={() => cancelHarnessClose()}
                    onMouseLeave={() => scheduleHarnessClose()}
                  >
                    <Show when={ctxBlockers().length > 0}>
                      <div class="kb-ctx-blocked-banner" role="alert">
                        {app.t("dispatch.blocked.banner", {
                          blockers: ctxBlockers().map((item) => item.title).join(", "),
                        })}
                      </div>
                    </Show>
                    <div class="kb-ctx-mode-row">
                      <span class="kb-ctx-mode-label">{app.t("dispatch.mode.label")}</span>
                      <div class="kb-ctx-mode-toggle" role="group" aria-label={app.t("dispatch.mode.label")}>
                        <button
                          type="button"
                          class="kb-ctx-mode-btn"
                          data-active={ctxMode() === "terminal" ? "true" : undefined}
                          aria-pressed={ctxMode() === "terminal"}
                          onClick={() => setCtxMode("terminal")}
                        >
                          {app.t("dispatch.mode.terminal")}
                        </button>
                        <button
                          type="button"
                          class="kb-ctx-mode-btn"
                          data-active={ctxMode() === "headless" ? "true" : undefined}
                          aria-pressed={ctxMode() === "headless"}
                          onClick={() => setCtxMode("headless")}
                        >
                          {app.t("dispatch.mode.headless")}
                        </button>
                      </div>
                    </div>

                    <div class="kb-menu-sep" role="separator" />

                    <Show when={harnessesLoading()}>
                      <div class="kb-ctx-empty">{app.t("dispatch.loading")}</div>
                    </Show>

                    <Show when={!harnessesLoading() && harnessesError()}>
                      <div class="kb-ctx-empty kb-tone-danger">{harnessesError()}</div>
                    </Show>

                    <Show when={!harnessesLoading() && !harnessesError() && detectedHarnesses().length === 0}>
                      <div class="kb-ctx-empty">{app.t("dispatch.empty")}</div>
                    </Show>

                    <Show when={!harnessesLoading() && !harnessesError() && detectedHarnesses().length > 0}>
                      <For each={detectedHarnesses()}>
                        {(harness) => (
                          <div
                            class="kb-ctx-harness-row"
                            onMouseEnter={() => {
                              cancelHarnessClose()
                              if (ctxHarnessId() !== harness.id) setEffortFlyout(undefined)
                              setCtxHarnessId(harness.id)
                            }}
                          >
                            <button
                              type="button"
                              role="menuitem"
                              class="kb-menu-item kb-ctx-trigger"
                              data-active={ctxHarnessId() === harness.id ? "true" : undefined}
                              aria-haspopup="menu"
                              aria-expanded={ctxHarnessId() === harness.id}
                              onClick={() => {
                                cancelHarnessClose()
                                if (ctxHarnessId() !== harness.id) setEffortFlyout(undefined)
                                setCtxHarnessId(harness.id)
                              }}
                            >
                              <span
                                class="kb-ctx-status-dot"
                                data-status={harness.status}
                                title={app.t(`dispatch.status.${harness.status}`)}
                                aria-hidden="true"
                              />
                              <span class="kb-ctx-label">{harness.name}</span>
                              <span class="kb-ctx-caret" aria-hidden="true">▸</span>
                            </button>
                          </div>
                        )}
                      </For>
                    </Show>

                    <Show when={activeHarness()}>
                      {(harness) => (
                        <div
                          class="kb-ctx-sub kb-ctx-sub-deep"
                          role="menu"
                          aria-label={harness().name}
                          onMouseEnter={() => {
                            cancelHarnessClose()
                            cancelEffortClose()
                          }}
                          onMouseLeave={() => scheduleEffortClose()}
                        >
                          <div
                            class="kb-ctx-sub-deep-scroll"
                            onScroll={() => {
                              cancelEffortClose()
                              setEffortFlyout(undefined)
                            }}
                          >
                          <div class="kb-ctx-sub-header">
                            <span>{harness().name}</span>
                            <span class="kb-badge" data-status={harness().status}>
                              {app.t(`dispatch.status.${harness().status}`)}
                            </span>
                          </div>

                          <Show when={harness().profiles.length > 0}>
                            <div class="kb-ctx-group-label">{app.t("dispatch.group.profiles")}</div>
                            <For each={harness().profiles}>
                              {(opt) => (
                                <button
                                  type="button"
                                  role="menuitem"
                                  class="kb-menu-item kb-ctx-option"
                                  title={opt.description}
                                  data-effort-open={
                                    effortFlyout()?.harness.id === harness().id &&
                                    effortFlyout()?.option === opt
                                      ? "true"
                                      : undefined
                                  }
                                  onMouseEnter={(event) =>
                                    openEffortFlyout(event, harness(), opt)
                                  }
                                  onMouseLeave={() => scheduleEffortClose()}
                                  onClick={() => dispatchOption(task(), harness(), opt)}
                                >
                                  <span class="kb-ctx-label">{opt.label}</span>
                                  <Show when={opt.model}>
                                    <span class="kb-ctx-meta">{opt.model}</span>
                                  </Show>
                                  <Show when={optionEfforts(harness(), opt).length > 0}>
                                    <span class="kb-ctx-caret" aria-hidden="true">▸</span>
                                  </Show>
                                </button>
                              )}
                            </For>
                            <div class="kb-menu-sep" role="separator" />
                          </Show>

                          <Show when={harness().agents.length > 0}>
                            <div class="kb-ctx-group-label">{app.t("dispatch.group.agents")}</div>
                            <For each={harness().agents}>
                              {(opt) => (
                                <button
                                  type="button"
                                  role="menuitem"
                                  class="kb-menu-item kb-ctx-option"
                                  title={opt.description}
                                  data-effort-open={
                                    effortFlyout()?.harness.id === harness().id &&
                                    effortFlyout()?.option === opt
                                      ? "true"
                                      : undefined
                                  }
                                  onMouseEnter={(event) =>
                                    openEffortFlyout(event, harness(), opt)
                                  }
                                  onMouseLeave={() => scheduleEffortClose()}
                                  onClick={() => dispatchOption(task(), harness(), opt)}
                                >
                                  <span class="kb-ctx-label">{opt.label}</span>
                                  <Show when={opt.model}>
                                    <span class="kb-ctx-meta">{opt.model}</span>
                                  </Show>
                                  <Show when={optionEfforts(harness(), opt).length > 0}>
                                    <span class="kb-ctx-caret" aria-hidden="true">▸</span>
                                  </Show>
                                </button>
                              )}
                            </For>
                            <div class="kb-menu-sep" role="separator" />
                          </Show>

                          <Show when={harness().models.length > 0}>
                            <div class="kb-ctx-group-label">{app.t("dispatch.group.models")}</div>
                            <For each={harness().models}>
                              {(opt) => (
                                <button
                                  type="button"
                                  role="menuitem"
                                  class="kb-menu-item kb-ctx-option"
                                  title={opt.description}
                                  data-model={opt.model}
                                  data-effort-open={
                                    effortFlyout()?.harness.id === harness().id &&
                                    effortFlyout()?.option === opt
                                      ? "true"
                                      : undefined
                                  }
                                  onMouseEnter={(event) =>
                                    openEffortFlyout(event, harness(), opt)
                                  }
                                  onMouseLeave={() => scheduleEffortClose()}
                                  onClick={() => dispatchOption(task(), harness(), opt)}
                                >
                                  <span class="kb-ctx-label">{opt.label}</span>
                                  <Show when={opt.source === "preset"}>
                                    <span class="kb-ctx-meta">preset</span>
                                  </Show>
                                  <Show when={optionEfforts(harness(), opt).length > 0}>
                                    <span class="kb-ctx-caret" aria-hidden="true">▸</span>
                                  </Show>
                                </button>
                              )}
                            </For>
                            <div class="kb-menu-sep" role="separator" />
                          </Show>

                          <button
                            type="button"
                            role="menuitem"
                            class="kb-menu-item"
                            onClick={() => dispatchWith(task(), harness())}
                          >
                            <Icon name={harness().capabilities.headless ? "terminal" : "folder"} size="small" />
                            <span>
                              {harness().capabilities.headless
                                ? app.t("dispatch.default")
                                : app.t("dispatch.openFolder")}
                            </span>
                          </button>

                          <Show when={harness().capabilities.supportsModel}>
                            <button
                              type="button"
                              role="menuitem"
                              class="kb-menu-item"
                              onClick={() => void promptOtherModel(task(), harness())}
                            >
                              <Icon name="edit" size="small" />
                              <span>{app.t("dispatch.otherModel")}</span>
                            </button>
                          </Show>
                          </div>
                        </div>
                      )}
                    </Show>
                  </div>
                </Show>
              </div>
              </Show>

              <Show when={!ctxRunning()}>
                <div class="kb-menu-sep" role="separator" />
              </Show>

              <div class="kb-ctx-sub-wrap" onMouseEnter={() => setCtxSub("move")}>
                <button
                  type="button"
                  role="menuitem"
                  class="kb-menu-item kb-ctx-trigger"
                  aria-haspopup="menu"
                  aria-expanded={ctxSub() === "move"}
                  data-active={ctxSub() === "move" ? "true" : undefined}
                  onClick={() => setCtxSub((prev) => (prev === "move" ? undefined : "move"))}
                >
                  <Icon name="arrow-left" size="small" />
                  <span class="kb-ctx-label">{app.t("dispatch.moveToColumn")}</span>
                  <span class="kb-ctx-caret" aria-hidden="true">▸</span>
                </button>

                <Show when={ctxSub() === "move"}>
                  <div class="kb-ctx-sub" role="menu" aria-label={app.t("dispatch.moveToColumn")}>
                    <For each={columns()}>
                      {(col) => (
                        <button
                          type="button"
                          role="menuitem"
                          class="kb-menu-item"
                          disabled={col.id === task().categoryID}
                          onClick={() => moveCardToColumn(task(), col.id)}
                        >
                          <span
                            class="kb-col-dot"
                            style={{ background: col.color }}
                            aria-hidden="true"
                          />
                          <span class="kb-ctx-label">{col.name}</span>
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
              </div>

              <button
                type="button"
                role="menuitem"
                class="kb-menu-item"
                data-action="qa-reject"
                onMouseEnter={() => setCtxSub(undefined)}
                onClick={() => {
                  const current = task()
                  closeCtxMenu()
                  setRejectingTask(current)
                }}
              >
                <Icon name="undo" size="small" />
                <span>{app.t("qa.reject.button")}</span>
              </button>

              <button
                type="button"
                role="menuitem"
                class="kb-menu-item"
                onMouseEnter={() => setCtxSub(undefined)}
                onClick={() => {
                  const current = task()
                  closeCtxMenu()
                  void app.copyBrief(current)
                }}
              >
                <Icon name="file-text" size="small" />
                <span>{app.t("action.copyBrief")}</span>
              </button>

              <button
                type="button"
                role="menuitem"
                class="kb-menu-item"
                onMouseEnter={() => setCtxSub(undefined)}
                onClick={() => {
                  const current = task()
                  closeCtxMenu()
                  props.onOpenDetail(current)
                }}
              >
                <Icon name="expand" size="small" />
                <span>{app.t("view.detail")}</span>
              </button>

              <button
                type="button"
                role="menuitem"
                class="kb-menu-item"
                onMouseEnter={() => setCtxSub(undefined)}
                onClick={() => {
                  const current = task()
                  closeCtxMenu()
                  props.onEdit(current)
                }}
              >
                <Icon name="edit" size="small" />
                <span>{app.t("action.edit")}</span>
              </button>

              <button
                type="button"
                role="menuitem"
                class="kb-menu-item"
                onMouseEnter={() => setCtxSub(undefined)}
                onClick={() => {
                  const current = task()
                  closeCtxMenu()
                  void app.archiveTask(current)
                }}
              >
                <Icon name="archive" size="small" />
                <span>{app.t("action.archive")}</span>
              </button>

              <div class="kb-menu-sep" role="separator" />

              <button
                type="button"
                role="menuitem"
                class="kb-menu-item"
                data-danger="true"
                onMouseEnter={() => setCtxSub(undefined)}
                onClick={() => {
                  const current = task()
                  closeCtxMenu()
                  void removeTask(current)
                }}
              >
                <Icon name="trash" size="small" />
                <span>{app.t("action.delete")}</span>
              </button>

              <Show when={effortFlyout()}>
                {(flyout) => (
                  <div
                    ref={effortFlyoutRef}
                    class="kb-ctx-effort-flyout"
                    role="menu"
                    aria-label={app.t("dispatch.group.effort")}
                    data-flip-x={flyout().flipX ? "true" : undefined}
                    style={{
                      left: `${flyout().left}px`,
                      top: `${flyout().top}px`,
                    }}
                    onMouseEnter={() => {
                      cancelEffortClose()
                      cancelHarnessClose()
                    }}
                    onMouseLeave={() => scheduleEffortClose()}
                    onClick={(event) => event.stopPropagation()}
                    onContextMenu={(event) => event.preventDefault()}
                  >
                    <div class="kb-ctx-group-label">{app.t("dispatch.group.effort")}</div>
                    <button
                      type="button"
                      role="menuitem"
                      class="kb-menu-item"
                      data-effort-default="true"
                      onClick={() =>
                        dispatchOption(task(), flyout().harness, flyout().option)
                      }
                    >
                      <span class="kb-ctx-label">{app.t("effort.default")}</span>
                    </button>
                    <For each={optionEfforts(flyout().harness, flyout().option)}>
                      {(effort) => (
                        <button
                          type="button"
                          role="menuitem"
                          class="kb-menu-item"
                          data-effort={effort}
                          onClick={() =>
                            dispatchOption(task(), flyout().harness, flyout().option, effort)
                          }
                        >
                          <span class="kb-ctx-label">{app.t(`effort.${effort}`)}</span>
                        </button>
                      )}
                    </For>
                  </div>
                )}
              </Show>
            </div>
          )
        }}
      </Show>
      </Show>
      <Show when={rejectingTask()}>
        {(task) => <RejectTaskDialog task={task()} onClose={() => setRejectingTask(undefined)} />}
      </Show>
    </>
  )
}
