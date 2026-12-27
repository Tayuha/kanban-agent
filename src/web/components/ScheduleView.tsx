import { For, Show, createMemo, createSignal } from "solid-js"
import {
  VALID_APPROVAL_STATUSES,
  blockingTasks,
  categories,
  dueDateState,
} from "../../shared/board.ts"
import { daysInStage } from "../../shared/format.ts"
import { matchesQuery, matchesTags } from "../../shared/select.ts"
import type { ApprovalStatus, Category, Task } from "../../shared/types.ts"
import { useApp } from "../context.tsx"
import { Select } from "../ui/primitives.tsx"

type SortKey = "dueDate" | "stage" | "assignee" | "age"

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

  const checklistProgress = (task: Task): { done: number; total: number } => {
    const items = task.manualTodos ?? []
    const done = items.filter((item) => item.completed || item.status === "completed").length
    return { done, total: items.length }
  }

  return (
    <div class="kb-schedule" data-schedule-view="true">
      <div class="kb-schedule-head">
        <h2 class="kb-section-title kb-schedule-title">{app.t("schedule.title")}</h2>
        <div class="kb-schedule-controls">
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
      </Show>
    </div>
  )
}
