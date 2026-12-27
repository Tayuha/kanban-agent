import { For, Show, createEffect, createSignal, on } from "solid-js"
import type { OverviewSnapshot } from "../../shared/types.ts"
import { api } from "../api-client.ts"
import { useApp } from "../context.tsx"
import { Button } from "../ui/primitives.tsx"
import { StatusDot } from "./common.tsx"

export function OverviewView(props: {
  onOpenProject(projectID: string): void
  onOpenTask(projectID: string, taskID: string): void
}) {
  const app = useApp()
  const [snapshot, setSnapshot] = createSignal<OverviewSnapshot | undefined>()
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>()
  let request = 0

  const load = async () => {
    const token = ++request
    setLoading(true)
    setError(undefined)
    try {
      const data = await api.getOverview()
      if (token !== request) return
      setSnapshot(data)
    } catch (err) {
      if (token !== request) return
      setError(err instanceof Error ? err.message : app.t("toast.error"))
    } finally {
      if (token === request) setLoading(false)
    }
  }

  createEffect(
    on(
      () => app.projects().length,
      () => {
        void load()
      },
    ),
  )

  return (
    <div class="kb-overview" data-overview-view="true">
      <div class="kb-overview-head">
        <div class="kb-overview-head-copy">
          <h2 class="kb-overview-title">{app.t("overview.title")}</h2>
          <p class="kb-note kb-overview-desc">{app.t("overview.description")}</p>
        </div>
        <Button
          variant="neutral"
          size="small"
          icon="refresh"
          busy={loading()}
          data-action="refresh-overview"
          onClick={() => void load()}
        >
          {app.t("action.refresh")}
        </Button>
      </div>

      <Show when={error()}>
        {(msg) => (
          <div class="kb-error" role="alert">
            {msg()}
          </div>
        )}
      </Show>

      <section class="kb-overview-section">
        <h3 class="kb-section-title">{app.t("overview.section.projects")}</h3>
        <Show
          when={(snapshot()?.projects.length ?? 0) > 0}
          fallback={
            <Show when={!loading()}>
              <p class="kb-note kb-overview-empty">{app.t("overview.empty")}</p>
            </Show>
          }
        >
          <div class="kb-overview-grid" data-overview-projects="true">
            <For each={snapshot()?.projects ?? []}>
              {(row) => (
                <button
                  type="button"
                  class="kb-overview-card"
                  data-project-id={row.project.id}
                  data-mode={row.mode}
                  onClick={() => props.onOpenProject(row.project.id)}
                >
                  <div class="kb-overview-card-head">
                    <span class="kb-overview-card-title" title={row.project.root}>
                      {row.project.name}
                    </span>
                    <span class="kb-badge kb-overview-mode" data-mode={row.mode}>
                      {app.t(row.mode === "simple" ? "mode.simple.short" : "mode.full.short")}
                    </span>
                  </div>

                  <div class="kb-overview-card-stats">
                    <span class="kb-overview-stat">
                      <strong>{row.pendingTasks}</strong> {app.t("summary.kpi.pending").toLowerCase()}
                    </span>
                    <span class="kb-overview-stat-sep" aria-hidden="true">·</span>
                    <span class="kb-overview-stat">
                      <strong>{row.completedStageTasks}</strong> {app.t("summary.kpi.completed").toLowerCase()}
                    </span>
                  </div>

                  <div class="kb-overview-progress">
                    <div class="kb-overview-bar" aria-hidden="true">
                      <div
                        class="kb-overview-bar-fill"
                        style={{ width: `${Math.max(0, Math.min(100, row.checklistPercent))}%` }}
                      />
                    </div>
                    <span class="kb-overview-progress-label kb-mono">{row.checklistPercent}%</span>
                  </div>

                  <Show when={row.runningAgents > 0 || row.overdueCount > 0 || row.blockedCount > 0}>
                    <div class="kb-overview-chips">
                      <Show when={row.runningAgents > 0}>
                        <span class="kb-chip kb-overview-chip" data-tone="warning">
                          <StatusDot status="running" />
                          <span>{app.t("overview.running", { count: row.runningAgents })}</span>
                        </span>
                      </Show>
                      <Show when={row.overdueCount > 0}>
                        <span class="kb-badge kb-badge-due" data-due="overdue">
                          {app.t("overview.overdue", { count: row.overdueCount })}
                        </span>
                      </Show>
                      <Show when={row.blockedCount > 0}>
                        <span class="kb-badge kb-badge-blocked">
                          {app.t("overview.blocked", { count: row.blockedCount })}
                        </span>
                      </Show>
                    </div>
                  </Show>
                </button>
              )}
            </For>
          </div>
        </Show>
      </section>

      <section class="kb-overview-section">
        <h3 class="kb-section-title">{app.t("overview.section.attention")}</h3>
        <Show
          when={(snapshot()?.attentionTasks.length ?? 0) > 0}
          fallback={
            <Show when={!loading()}>
              <div class="kb-overview-attention-empty" data-overview-attention="true">
                <span class="kb-note">{app.t("overview.attention.empty")}</span>
              </div>
            </Show>
          }
        >
          <div class="kb-overview-attention" data-overview-attention="true">
            <For each={snapshot()?.attentionTasks ?? []}>
              {(item) => (
                <button
                  type="button"
                  class="kb-overview-attention-item"
                  data-project-id={item.projectID}
                  data-task-id={item.taskID}
                  onClick={() => props.onOpenTask(item.projectID, item.taskID)}
                >
                  <div class="kb-overview-attention-main">
                    <span class="kb-overview-attention-project">{item.projectName}</span>
                    <span class="kb-overview-attention-title">{item.title}</span>
                    <span class="kb-overview-attention-stage">{item.stageName}</span>
                  </div>
                  <div class="kb-overview-attention-badges">
                    <Show when={item.revision}>
                      <span class="kb-badge kb-badge-rev" data-badge="revision">
                        {item.revision}
                      </span>
                    </Show>
                    <Show when={item.assignee}>
                      <span class="kb-badge kb-badge-assignee" data-badge="assignee">
                        {item.assignee}
                      </span>
                    </Show>
                    <Show when={item.dueDate}>
                      {(due) => (
                        <span
                          class="kb-badge kb-badge-due"
                          data-badge="dueDate"
                          data-due={item.dueState}
                        >
                          {due()}
                        </span>
                      )}
                    </Show>
                    <Show when={item.blockedCount > 0}>
                      <span class="kb-badge kb-badge-blocked" data-badge="blocked">
                        {app.t("card.blocked", { count: item.blockedCount })}
                      </span>
                    </Show>
                    <Show when={item.running}>
                      <span class="kb-chip kb-overview-chip" data-tone="warning" data-badge="running">
                        <StatusDot status="running" />
                        <span>{app.t("status.running")}</span>
                      </span>
                    </Show>
                  </div>
                </button>
              )}
            </For>
          </div>
        </Show>
      </section>
    </div>
  )
}
