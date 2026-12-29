import { For, Show, createMemo, createSignal } from "solid-js"
import {
  VALID_APPROVAL_STATUSES,
  blockingTasks,
  categories,
  dueDateState,
  tagRole,
  taskTags,
} from "../../shared/board.ts"
import { daysInStage } from "../../shared/format.ts"
import {
  buildScheduleTimeline,
  startOfScheduleDay,
  timelinePercent,
  timelinePointPercent,
  type TimelineGranularity,
} from "../../shared/schedule.ts"
import { matchesQuery, matchesTags } from "../../shared/select.ts"
import type { ApprovalStatus, Category, Task } from "../../shared/types.ts"
import { useApp } from "../context.tsx"
import { Select } from "../ui/primitives.tsx"

type SortKey = "dueDate" | "stage" | "assignee" | "age"
type ScheduleMode = "list" | "timeline"

/** Kept in sync with `--kb-gantt-row-height` in style.css for SVG dependency arrows. */
const GANTT_ROW_HEIGHT = 46

export function ScheduleView(props: {
  projectID: string
  query: string
  tagIDs: readonly string[]
  onOpenDetail(task: Task): void
}) {
  const app = useApp()
  const [assigneeFilter, setAssigneeFilter] = createSignal("")
  const [approvalFilter, setApprovalFilter] = createSignal<ApprovalStatus | "">("")
  const [sortBy, setSortBy] = createSignal<SortKey>("dueDate")
  const [viewMode, setViewMode] = createSignal<ScheduleMode>("list")
  const [timelineScale, setTimelineScale] = createSignal<TimelineGranularity>("week")

  const board = () => app.board(props.projectID)
  const cols = createMemo(() => categories(board(), props.projectID))
  const colIndexByID = createMemo(() => new Map(cols().map((col, idx) => [col.id, idx])))
  const colByID = createMemo(() => new Map<string, Category>(cols().map((col) => [col.id, col])))
  const finalCategoryID = createMemo(() => (cols().length > 1 ? cols()[cols().length - 1]!.id : undefined))

  const activeTasks = createMemo(() =>
    board().tasks.filter((task) => task.projectID === props.projectID && !task.archived),
  )

  const assigneeOptions = createMemo(() => {
    const unique = new Set<string>()
    for (const task of activeTasks()) {
      const value = task.assignee?.trim()
      if (value) unique.add(value)
    }
    return [...unique]
      .sort((a, b) => a.localeCompare(b, app.locale()))
      .map((value) => ({ value, label: value }))
  })

  const filteredAndSorted = createMemo(() => {
    const assignee = assigneeFilter()
    const approval = approvalFilter()
    const sort = sortBy()
    const idxMap = colIndexByID()
    const locale = app.locale()

    const list = activeTasks().filter((task) => {
      if (!matchesQuery(task, props.query)) return false
      if (!matchesTags(task, props.tagIDs)) return false
      if (assignee && (task.assignee?.trim() ?? "") !== assignee) return false
      if (approval && task.approvalStatus !== approval) return false
      return true
    })

    const cmpDue = (a: Task, b: Task): number => {
      if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate)
      if (a.dueDate) return -1
      if (b.dueDate) return 1
      return 0
    }
    const cmpStage = (a: Task, b: Task): number =>
      (idxMap.get(a.categoryID) ?? 999) - (idxMap.get(b.categoryID) ?? 999)

    return list.sort((a, b) => {
      if (sort === "stage") {
        return cmpStage(a, b) || cmpDue(a, b) || a.position - b.position || a.createdAt - b.createdAt
      }
      if (sort === "assignee") {
        const aName = a.assignee?.trim()
        const bName = b.assignee?.trim()
        if (aName && bName) {
          const byName = aName.localeCompare(bName, locale)
          if (byName !== 0) return byName
        } else if (aName) {
          return -1
        } else if (bName) {
          return 1
        }
        return cmpDue(a, b) || cmpStage(a, b) || a.createdAt - b.createdAt
      }
      if (sort === "age") {
        const byAge = daysInStage(b) - daysInStage(a)
        if (byAge !== 0) return byAge
        return cmpDue(a, b) || cmpStage(a, b) || a.createdAt - b.createdAt
      }
      // Default: dueDate (overdue/soonest first, no-due-date last)
      return cmpDue(a, b) || cmpStage(a, b) || a.position - b.position || a.createdAt - b.createdAt
    })
  })

  const completedTaskIDs = createMemo(() => {
    const finalID = finalCategoryID()
    const ids = new Set<string>()
    if (!finalID) return ids
    for (const task of activeTasks()) {
      if (task.categoryID === finalID) ids.add(task.id)
    }
    return ids
  })

  const timeline = createMemo(() =>
    buildScheduleTimeline(filteredAndSorted(), {
      granularity: timelineScale(),
      completedTaskIDs: completedTaskIDs(),
    }),
  )
  const barByTaskID = createMemo(() => new Map(timeline().bars.map((bar) => [bar.taskID, bar])))
  const rowIndexByTaskID = createMemo(
    () => new Map(filteredAndSorted().map((task, index) => [task.id, index] as const)),
  )
  const bodyHeight = () => filteredAndSorted().length * GANTT_ROW_HEIGHT
  const todayDay = startOfScheduleDay(Date.now())
  const todayPercent = createMemo(() => timelinePointPercent(todayDay, timeline().window))

  const dependencyEdges = createMemo(() => {
    const bars = barByTaskID()
    const rows = rowIndexByTaskID()
    const result: { fromTaskID: string; toTaskID: string; path: string; arrow: string }[] = []
    for (const edge of timeline().edges) {
      const fromBar = bars.get(edge.fromTaskID)
      const toBar = bars.get(edge.toTaskID)
      const fromRow = rows.get(edge.fromTaskID)
      const toRow = rows.get(edge.toTaskID)
      if (!fromBar || !toBar || fromRow === undefined || toRow === undefined) continue
      const fromX = (fromBar.leftPercent + fromBar.widthPercent) * 10
      const toX = toBar.leftPercent * 10
      const fromY = fromRow * GANTT_ROW_HEIGHT + GANTT_ROW_HEIGHT / 2
      const toY = toRow * GANTT_ROW_HEIGHT + GANTT_ROW_HEIGHT / 2
      const control1X = Math.min(1000, fromX + 28)
      const control2X = Math.max(0, toX - 28)
      const path =
        `M ${fromX.toFixed(2)} ${fromY.toFixed(2)} ` +
        `C ${control1X.toFixed(2)} ${fromY.toFixed(2)}, ` +
        `${control2X.toFixed(2)} ${toY.toFixed(2)}, ` +
        `${toX.toFixed(2)} ${toY.toFixed(2)}`
      const arrow =
        `${toX.toFixed(2)},${toY.toFixed(2)} ` +
        `${(toX - 8).toFixed(2)},${(toY - 4).toFixed(2)} ` +
        `${(toX - 8).toFixed(2)},${(toY + 4).toFixed(2)}`
      result.push({ ...edge, path, arrow })
    }
    return result
  })

  const checklistProgress = (task: Task): { done: number; total: number } => {
    const items = task.manualTodos ?? []
    const done = items.filter((item) => item.completed || item.status === "completed").length
    return { done, total: items.length }
  }

  const formatColumnLabel = (start: number, granularity: TimelineGranularity): string => {
    const locale = app.locale()
    if (granularity === "month") {
      return new Intl.DateTimeFormat(locale, {
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      }).format(new Date(start))
    }
    return new Intl.DateTimeFormat(locale, {
      day: "2-digit",
      month: "short",
      timeZone: "UTC",
    }).format(new Date(start))
  }

  const taskBarColor = (task: Task): string => {
    const primaryTag = taskTags(board(), task).find((tag) => tagRole(tag) === "primary")
    if (primaryTag) return primaryTag.color
    return colByID().get(task.categoryID)?.color ?? "#7a8699"
  }

  const barTitle = (task: Task, overdue: boolean): string => {
    const due = task.dueDate
      ? `${app.t("schedule.col.due")}: ${task.dueDate}`
      : app.t("schedule.noDueDate")
    return `${task.title} — ${due}${overdue ? ` (${app.t("schedule.overdue")})` : ""}`
  }

  return (
    <div class="kb-schedule" data-schedule-view="true">
      <div class="kb-schedule-head">
        <div class="kb-schedule-head-main">
          <h2 class="kb-section-title kb-schedule-title">{app.t("schedule.title")}</h2>
          <div
            class="kb-schedule-view-toggle"
            role="group"
            aria-label={app.t("schedule.view.label")}
          >
            <button
              type="button"
              class="kb-schedule-view-btn"
              data-view="list"
              aria-pressed={viewMode() === "list"}
              onClick={() => setViewMode("list")}
            >
              {app.t("schedule.view.list")}
            </button>
            <button
              type="button"
              class="kb-schedule-view-btn"
              data-view="timeline"
              aria-pressed={viewMode() === "timeline"}
              onClick={() => setViewMode("timeline")}
            >
              {app.t("schedule.view.timeline")}
            </button>
          </div>
        </div>
        <div class="kb-schedule-controls">
          <Show when={viewMode() === "timeline"}>
            <label class="kb-schedule-control">
              <span class="kb-schedule-control-label">{app.t("schedule.scale.label")}</span>
              <Select<TimelineGranularity>
                label={app.t("schedule.scale.label")}
                data-field="schedule-scale"
                options={[
                  { value: "week", label: app.t("schedule.scale.week") },
                  { value: "month", label: app.t("schedule.scale.month") },
                ]}
                value={timelineScale()}
                onChange={setTimelineScale}
              />
            </label>
          </Show>
          <label class="kb-schedule-control">
            <span class="kb-schedule-control-label">{app.t("schedule.filter.assignee")}</span>
            <Select<string>
              label={app.t("schedule.filter.assignee")}
              data-field="schedule-assignee"
              options={[
                { value: "", label: app.t("schedule.filter.allAssignees") },
                ...assigneeOptions(),
              ]}
              value={assigneeFilter()}
              onChange={setAssigneeFilter}
            />
          </label>
          <label class="kb-schedule-control">
            <span class="kb-schedule-control-label">{app.t("schedule.filter.approval")}</span>
            <Select<ApprovalStatus | "">
              label={app.t("schedule.filter.approval")}
              data-field="schedule-approval"
              options={[
                { value: "", label: app.t("schedule.filter.allApprovals") },
                ...VALID_APPROVAL_STATUSES.map((status) => ({
                  value: status,
                  label: app.t(`approval.${status}`),
                })),
              ]}
              value={approvalFilter()}
              onChange={setApprovalFilter}
            />
          </label>
          <label class="kb-schedule-control">
            <span class="kb-schedule-control-label">{app.t("schedule.sort.label")}</span>
            <Select<SortKey>
              label={app.t("schedule.sort.label")}
              data-field="schedule-sort"
              options={[
                { value: "dueDate", label: app.t("schedule.sort.dueDate") },
                { value: "stage", label: app.t("schedule.sort.stage") },
                { value: "assignee", label: app.t("schedule.sort.assignee") },
                { value: "age", label: app.t("schedule.sort.age") },
              ]}
              value={sortBy()}
              onChange={setSortBy}
            />
          </label>
        </div>
      </div>

      <Show
        when={filteredAndSorted().length > 0}
        fallback={<p class="kb-note kb-schedule-empty">{app.t("schedule.empty")}</p>}
      >
        <Show
          when={viewMode() === "timeline"}
          fallback={
            <div class="kb-schedule-table-wrap">
              <table class="kb-schedule-table">
                <thead>
                  <tr>
                    <th>{app.t("schedule.col.task")}</th>
                    <th>{app.t("schedule.col.stage")}</th>
                    <th>{app.t("schedule.col.assignee")}</th>
                    <th>{app.t("schedule.col.approval")}</th>
                    <th>{app.t("schedule.col.due")}</th>
                    <th class="kb-schedule-num">{app.t("schedule.col.age")}</th>
                    <th class="kb-schedule-num">{app.t("schedule.col.checklist")}</th>
                  </tr>
                </thead>
                <tbody>
                  <For each={filteredAndSorted()}>
                    {(task) => {
                      const stage = () => colByID().get(task.categoryID)
                      const isFinal = () => finalCategoryID() !== undefined && task.categoryID === finalCategoryID()
                      const blockers = () => blockingTasks(board(), task)
                      const age = () => daysInStage(task)
                      const checklist = () => checklistProgress(task)
                      const dueState = () => (isFinal() ? "ok" : dueDateState(task.dueDate))
                      return (
                        <tr
                          class="kb-schedule-row"
                          data-task-id={task.id}
                          tabIndex={0}
                          onClick={() => props.onOpenDetail(task)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault()
                              props.onOpenDetail(task)
                            }
                          }}
                        >
                          <td>
                            <div class="kb-schedule-task-cell">
                              <span class="kb-schedule-task-title">{task.title}</span>
                              <Show when={task.revision}>
                                <span class="kb-badge kb-badge-rev" data-badge="revision">
                                  {task.revision}
                                </span>
                              </Show>
                              <Show when={blockers().length > 0}>
                                <span class="kb-badge kb-badge-blocked" data-badge="blocked">
                                  {app.t("card.blocked", { count: blockers().length })}
                                </span>
                              </Show>
                            </div>
                          </td>
                          <td>
                            <span class="kb-schedule-stage">
                              <span
                                class="kb-col-dot"
                                style={{ background: stage()?.color ?? "#7a8699" }}
                                aria-hidden="true"
                              />
                              <span>{stage()?.name ?? task.categoryID}</span>
                            </span>
                          </td>
                          <td>
                            <Show
                              when={task.assignee}
                              fallback={<span class="kb-schedule-muted">{app.t("schedule.unassigned")}</span>}
                            >
                              {(name) => <span>{name()}</span>}
                            </Show>
                          </td>
                          <td>
                            <Show
                              when={task.approvalStatus}
                              fallback={<span class="kb-schedule-muted">—</span>}
                            >
                              {(status) => (
                                <span
                                  class="kb-badge kb-badge-approval"
                                  data-badge="approval"
                                  data-approval={status()}
                                >
                                  {app.t(`approval.${status()}`)}
                                </span>
                              )}
                            </Show>
                          </td>
                          <td>
                            <Show
                              when={task.dueDate}
                              fallback={<span class="kb-schedule-muted">{app.t("schedule.noDueDate")}</span>}
                            >
                              {(due) => (
                                <span
                                  class="kb-badge kb-badge-due"
                                  data-badge="dueDate"
                                  data-due={dueState()}
                                >
                                  {due()}
                                </span>
                              )}
                            </Show>
                          </td>
                          <td class="kb-schedule-num">
                            <span class="kb-mono">
                              {age() === 0
                                ? app.t("detail.stageAge.today")
                                : app.t("card.stageAge", { days: age() })}
                            </span>
                          </td>
                          <td class="kb-schedule-num">
                            <Show
                              when={checklist().total > 0}
                              fallback={<span class="kb-schedule-muted">—</span>}
                            >
                              <span class="kb-mono">
                                {checklist().done}/{checklist().total}
                              </span>
                            </Show>
                          </td>
                        </tr>
                      )
                    }}
                  </For>
                </tbody>
              </table>
            </div>
          }
        >
          <div class="kb-gantt" data-gantt-view="true">
            <div class="kb-gantt-scroll">
              <div class="kb-gantt-board">
                <div class="kb-gantt-header">
                  <div class="kb-gantt-corner">{app.t("schedule.col.task")}</div>
                  <div class="kb-gantt-columns">
                    <For each={timeline().window.columns}>
                      {(column) => {
                        const percent = () => timelinePercent(column, timeline().window)
                        return (
                          <div
                            class="kb-gantt-col-head"
                            style={{
                              left: `${percent().leftPercent}%`,
                              width: `${percent().widthPercent}%`,
                            }}
                          >
                            <span>
                              {formatColumnLabel(column.start, timeline().window.granularity)}
                            </span>
                          </div>
                        )
                      }}
                    </For>
                    <Show when={todayPercent() !== null}>
                      <span
                        class="kb-gantt-today-head"
                        style={{ left: `${todayPercent() ?? 0}%` }}
                      >
                        {app.t("schedule.today")}
                      </span>
                    </Show>
                  </div>
                </div>
                <div class="kb-gantt-body" style={{ height: `${bodyHeight()}px` }}>
                  <For each={filteredAndSorted()}>
                    {(task) => {
                      const bar = () => barByTaskID().get(task.id)!
                      const stage = () => colByID().get(task.categoryID)
                      const blockers = () => blockingTasks(board(), task)
                      const overdue = () => bar().overdue
                      const barColor = () => taskBarColor(task)
                      return (
                        <div
                          class="kb-gantt-row"
                          data-task-id={task.id}
                          data-overdue={overdue() ? "true" : undefined}
                        >
                          <button
                            type="button"
                            class="kb-gantt-label"
                            title={task.title}
                            onClick={() => props.onOpenDetail(task)}
                          >
                            <span class="kb-gantt-label-main">
                              <span class="kb-gantt-label-title">{task.title}</span>
                              <Show when={task.revision}>
                                <span class="kb-badge kb-badge-rev" data-badge="revision">
                                  {task.revision}
                                </span>
                              </Show>
                              <Show when={blockers().length > 0}>
                                <span
                                  class="kb-badge kb-badge-blocked"
                                  data-badge="blocked"
                                  title={app.t("schedule.dependsOn", {
                                    tasks: blockers()
                                      .map((blocker) => blocker.title)
                                      .join(", "),
                                  })}
                                >
                                  {app.t("card.blocked", { count: blockers().length })}
                                </span>
                              </Show>
                              <Show when={overdue()}>
                                <span
                                  class="kb-badge kb-badge-due"
                                  data-badge="overdue"
                                  data-due="overdue"
                                >
                                  {app.t("schedule.overdue")}
                                </span>
                              </Show>
                            </span>
                            <span class="kb-gantt-label-meta">
                              <span class="kb-schedule-stage">
                                <span
                                  class="kb-col-dot"
                                  style={{ background: stage()?.color ?? "#7a8699" }}
                                  aria-hidden="true"
                                />
                                <span>{stage()?.name ?? task.categoryID}</span>
                              </span>
                              <span class="kb-schedule-muted">
                                {task.dueDate
                                  ? `${app.t("schedule.col.due")}: ${task.dueDate}`
                                  : app.t("schedule.noDueDate")}
                              </span>
                            </span>
                          </button>
                          <div class="kb-gantt-track">
                            <For each={timeline().window.columns}>
                              {(column) => {
                                const percent = () => timelinePercent(column, timeline().window)
                                return (
                                  <span
                                    class="kb-gantt-grid-cell"
                                    style={{
                                      left: `${percent().leftPercent}%`,
                                      width: `${percent().widthPercent}%`,
                                    }}
                                    aria-hidden="true"
                                  />
                                )
                              }}
                            </For>
                            <Show when={todayPercent() !== null}>
                              <span
                                class="kb-gantt-today-line"
                                style={{ left: `${todayPercent() ?? 0}%` }}
                                aria-hidden="true"
                              />
                            </Show>
                            <button
                              type="button"
                              class="kb-gantt-bar"
                              data-task-id={task.id}
                              data-overdue={overdue() ? "true" : undefined}
                              style={{
                                left: `${bar().leftPercent}%`,
                                width: `${bar().widthPercent}%`,
                                background: barColor(),
                              }}
                              title={barTitle(task, overdue())}
                              onClick={() => props.onOpenDetail(task)}
                            >
                              <span class="kb-gantt-bar-label">{task.title}</span>
                            </button>
                          </div>
                        </div>
                      )
                    }}
                  </For>
                  <svg
                    class="kb-gantt-arrows"
                    viewBox={`0 0 1000 ${bodyHeight()}`}
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    <For each={dependencyEdges()}>
                      {(edge) => (
                        <>
                          <path class="kb-gantt-arrow-line" d={edge.path} />
                          <polygon class="kb-gantt-arrow-head" points={edge.arrow} />
                        </>
                      )}
                    </For>
                  </svg>
                </div>
              </div>
            </div>
            <p class="kb-schedule-muted kb-gantt-hint">{app.t("schedule.timeline.hint")}</p>
          </div>
        </Show>
      </Show>
    </div>
  )
}
