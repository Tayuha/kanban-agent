import { For, Show, createSignal } from "solid-js"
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
  taskTags,
  tasksFor,
  updateCategory,
} from "../../shared/board.ts"
import { baseName, daysInStage, formatCost } from "../../shared/format.ts"
import { statusLabelKey, visibleTasks } from "../../shared/select.ts"
import { normalizeTodos } from "../../shared/todo.ts"
import type { Board, LiveTask, Task, TaskStatus, TodoSummary } from "../../shared/types.ts"
import { useApp } from "../context.tsx"
import { Icon } from "../ui/icons.tsx"
import { Button, Menu } from "../ui/primitives.tsx"
import { Empty, Progress, StatusDot } from "./common.tsx"

type BoardViewProps = {
  projectID: string
  query: string
  selectedID: string | undefined
  tagIDs: readonly string[]
  onToggleTag(tagID: string, options?: { multi?: boolean }): void
  onSelect(taskID: string | undefined): void
  onNewTask(categoryID: string): void
  onEdit(task: Task): void
  onOpenDetail(task: Task): void
}

export function BoardView(props: BoardViewProps) {
  const app = useApp()
  const board = () => app.board(props.projectID)
  const prefs = () => app.prefs()
  const compact = () => prefs().density === "compact"
  const isSimple = () => app.kanbanMode(props.projectID) === "simple"
  const [dragging, setDragging] = createSignal<string | undefined>()
  const [over, setOver] = createSignal<string | undefined>()

  const save = (next: Board) => void app.saveBoard(props.projectID, next)
  const liveOf = (task: Task): LiveTask | undefined => app.live(props.projectID)?.tasks[task.id]
  const columns = () => categories(board(), props.projectID)
  const defaultCategory = () => {
    const list = columns()
    const preferred = prefs().defaultCategoryID
    return list.find((category) => category.id === preferred)?.id ?? list[0]?.id ?? "todo"
  }
  const colorOf = (task: Task): string =>
    columns().find((category) => category.id === task.categoryID)?.color ?? COLORS[0]!

  const hasMatches = () =>
    columns().some(
      (category) =>
        visibleTasks(board(), props.projectID, category.id, props.query, props.tagIDs).length > 0,
    )

  const emptyTitle = () => {
    if (props.query.trim()) return app.t("board.empty.search")
    if (props.tagIDs.length > 0) return app.t("board.empty.tags")
    return app.t("board.empty.title")
  }
  const emptyBody = () => {
    if (props.query.trim() || props.tagIDs.length > 0) return undefined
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

  return (
    <Show
      when={hasMatches()}
      fallback={
        <Empty title={emptyTitle()} body={emptyBody()}>
          <Show when={!props.query.trim() && props.tagIDs.length === 0}>
            <div>
              <Button variant="contrast" size="small" icon="plus" onClick={() => props.onNewTask(defaultCategory())}>
                {app.t("action.newTask")}
              </Button>
            </div>
          </Show>
        </Empty>
      }
    >
      <div
        class="kb-board"
        data-align={prefs().alignment}
        data-density={compact() ? "compact" : "comfortable"}
        style={{ "--kb-col-width": `${prefs().columnWidth}px` }}
        role="list"
        aria-label={app.t("panel.title")}
      >
        <For each={columns()}>
          {(category) => {
            const tasks = () => visibleTasks(board(), props.projectID, category.id, props.query, props.tagIDs)
            const index = () => columns().findIndex((item) => item.id === category.id)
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
                    {(task) => {
                      const live = () => liveOf(task)
                      const status = (): TaskStatus => live()?.status ?? "none"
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
                          draggable={true}
                          data-task-id={task.id}
                          data-selected={props.selectedID === task.id ? "true" : undefined}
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
                            const full = tasksFor(board(), props.projectID, category.id, false)
                            const at = full.findIndex((item) => item.id === task.id)
                            drop(event, category.id, at < 0 ? full.length : at)
                          }}
                          onClick={() => props.onSelect(task.id)}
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
                            <span class="kb-card-title">{task.title}</span>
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
                    }}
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
    </Show>
  )
}
