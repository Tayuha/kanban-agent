import { For, Show, createMemo, createSignal } from "solid-js"
import {
  buildClientSummary,
  renderClientSummaryMarkdown,
  summaryFileName,
} from "../../shared/summary.ts"
import { useApp } from "../context.tsx"
import { Button, Dialog } from "../ui/primitives.tsx"

function isItemDone(item: { completed?: boolean; status?: string }): boolean {
  return item.completed === true || item.status === "completed"
}

export function ClientSummaryDialog(props: {
  projectID: string
  tagIDs: readonly string[]
  onClose(): void
}) {
  const app = useApp()
  const [tab, setTab] = createSignal<"preview" | "markdown">("preview")
  const [includeChecklist, setIncludeChecklist] = createSignal(true)
  const [includeNotes, setIncludeNotes] = createSignal(true)
  const [includeEmpty, setIncludeEmpty] = createSignal(true)

  const projectName = () =>
    app.projects().find((p) => p.id === props.projectID)?.name ??
    app.activeProject()?.name ??
    props.projectID

  const report = createMemo(() =>
    buildClientSummary(app.board(props.projectID), props.projectID, {
      projectName: projectName(),
      mode: app.kanbanMode(props.projectID),
      locale: app.locale(),
      includeEmptyStages: includeEmpty(),
      includeNotes: includeNotes(),
      includeChecklistItems: includeChecklist(),
      tagIDs: props.tagIDs,
    }),
  )

  const markdown = createMemo(() =>
    renderClientSummaryMarkdown(report(), {
      includeEmptyStages: includeEmpty(),
      includeNotes: includeNotes(),
      includeChecklistItems: includeChecklist(),
    }),
  )

  const downloadMarkdown = () => {
    const current = report()
    const fileName = summaryFileName(current.projectName, current.generatedDate, current.locale)
    const blob = new Blob([markdown()], { type: "text/markdown;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = fileName
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    app.toast("success", app.t("summary.toast.downloaded"), fileName)
  }

  return (
    <Dialog
      title={app.t("summary.title")}
      description={app.t("summary.description")}
      size="x-large"
      onClose={props.onClose}
      footer={
        <div class="kb-form-footer kb-summary-footer">
          <Button
            variant="neutral"
            icon="copy"
            data-action="copy-summary-md"
            onClick={() => void app.copy(markdown(), "summary.toast.copied")}
          >
            {app.t("summary.copyMarkdown")}
          </Button>
          <Button
            variant="neutral"
            icon="download"
            data-action="download-summary-md"
            onClick={downloadMarkdown}
          >
            {app.t("summary.downloadMarkdown")}
          </Button>
          <Button
            variant="neutral"
            data-action="print-summary"
            onClick={() => window.print()}
          >
            {app.t("summary.print")}
          </Button>
          <span class="kb-summary-footer-grow" />
          <Button variant="contrast" onClick={props.onClose}>
            {app.t("action.close")}
          </Button>
        </div>
      }
    >
      <div class="kb-form">
        <div class="kb-summary-toolbar">
          <div class="kb-switch kb-server-tabs" role="tablist" aria-label={app.t("summary.title")}>
            <button
              type="button"
              role="tab"
              data-summary-tab="preview"
              data-active={tab() === "preview" ? "true" : undefined}
              aria-selected={tab() === "preview"}
              onClick={() => setTab("preview")}
            >
              {app.t("summary.tab.preview")}
            </button>
            <button
              type="button"
              role="tab"
              data-summary-tab="markdown"
              data-active={tab() === "markdown" ? "true" : undefined}
              aria-selected={tab() === "markdown"}
              onClick={() => setTab("markdown")}
            >
              {app.t("summary.tab.markdown")}
            </button>
          </div>

          <div class="kb-summary-options" role="group" aria-label={app.t("summary.section.overview")}>
            <label class="kb-summary-toggle">
              <input
                type="checkbox"
                data-summary-option="checklist"
                checked={includeChecklist()}
                onChange={(e) => setIncludeChecklist(e.currentTarget.checked)}
              />
              <span>{app.t("summary.options.includeChecklist")}</span>
            </label>
            <label class="kb-summary-toggle">
              <input
                type="checkbox"
                data-summary-option="notes"
                checked={includeNotes()}
                onChange={(e) => setIncludeNotes(e.currentTarget.checked)}
              />
              <span>{app.t("summary.options.includeNotes")}</span>
            </label>
            <label class="kb-summary-toggle">
              <input
                type="checkbox"
                data-summary-option="empty"
                checked={includeEmpty()}
                onChange={(e) => setIncludeEmpty(e.currentTarget.checked)}
              />
              <span>{app.t("summary.options.includeEmpty")}</span>
            </label>
          </div>
        </div>

        <Show when={tab() === "preview"}>
          <div class="kb-summary-printable" data-summary-preview="true" role="tabpanel">
            <header class="kb-summary-head">
              <div class="kb-summary-head-main">
                <h3 class="kb-summary-project">{report().projectName}</h3>
                <div class="kb-summary-meta">
                  <span>{app.t("summary.generatedAt", { date: report().generatedDate })}</span>
                  <Show when={report().activeTagNames.length > 0}>
                    <span class="kb-chip">
                      {app.t("summary.activeFilter", { tags: report().activeTagNames.join(", ") })}
                    </span>
                  </Show>
                </div>
              </div>
            </header>

            <section class="kb-summary-kpis" aria-label={app.t("summary.section.overview")}>
              <div class="kb-summary-kpi">
                <span class="kb-summary-kpi-label">{app.t("summary.kpi.total")}</span>
                <strong class="kb-summary-kpi-value">{report().totalTasks}</strong>
              </div>
              <div class="kb-summary-kpi" data-tone="success">
                <span class="kb-summary-kpi-label">{app.t("summary.kpi.completed")}</span>
                <strong class="kb-summary-kpi-value">{report().completedStageTasks}</strong>
              </div>
              <div class="kb-summary-kpi">
                <span class="kb-summary-kpi-label">{app.t("summary.kpi.pending")}</span>
                <strong class="kb-summary-kpi-value">{report().pendingTasks}</strong>
              </div>
              <div class="kb-summary-kpi">
                <span class="kb-summary-kpi-label">{app.t("summary.kpi.checklist")}</span>
                <strong class="kb-summary-kpi-value">
                  {report().checklistDone}/{report().checklistTotal} · {report().checklistPercent}%
                </strong>
              </div>
              <Show when={report().overdueCount > 0}>
                <div class="kb-summary-kpi" data-tone="danger">
                  <span class="kb-summary-kpi-label">{app.t("summary.kpi.overdue")}</span>
                  <strong class="kb-summary-kpi-value">{report().overdueCount}</strong>
                </div>
              </Show>
              <Show when={report().soonCount > 0}>
                <div class="kb-summary-kpi" data-tone="warning">
                  <span class="kb-summary-kpi-label">{app.t("summary.kpi.soon")}</span>
                  <strong class="kb-summary-kpi-value">{report().soonCount}</strong>
                </div>
              </Show>
              <Show when={report().blockedCount > 0}>
                <div class="kb-summary-kpi" data-kpi="blocked" data-tone="danger">
                  <span class="kb-summary-kpi-label">{app.t("summary.kpi.blocked")}</span>
                  <strong class="kb-summary-kpi-value">{report().blockedCount}</strong>
                </div>
              </Show>
            </section>

            <Show when={report().disciplines.length > 0}>
              <section class="kb-summary-section" data-summary-disciplines="true">
                <h4 class="kb-summary-section-title">{app.t("summary.section.disciplines")}</h4>
                <div class="kb-summary-table-wrap">
                  <table class="kb-summary-table">
                    <thead>
                      <tr>
                        <th>{app.t("summary.col.discipline")}</th>
                        <th class="kb-summary-num">{app.t("summary.col.tasks")}</th>
                        <th class="kb-summary-num">{app.t("summary.col.final")}</th>
                        <th class="kb-summary-num">{app.t("summary.col.checklist")}</th>
                        <th>{app.t("summary.col.progress")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <For each={report().disciplines}>
                        {(discipline) => (
                          <tr>
                            <td>
                              <span class="kb-summary-disc-name">
                                <span
                                  class="kb-col-dot"
                                  style={{ background: discipline.color }}
                                  aria-hidden="true"
                                />
                                <span>{discipline.name}</span>
                              </span>
                            </td>
                            <td class="kb-summary-num">{discipline.totalTasks}</td>
                            <td class="kb-summary-num">{discipline.completedStageTasks}</td>
                            <td class="kb-summary-num">
                              {discipline.checklistDone}/{discipline.checklistTotal}
                            </td>
                            <td>
                              <div class="kb-summary-bar-cell">
                                <div class="kb-summary-bar" aria-hidden="true">
                                  <span
                                    class="kb-summary-bar-fill"
                                    style={{
                                      width: `${discipline.checklistPercent}%`,
                                      background: discipline.color,
                                    }}
                                  />
                                </div>
                                <span class="kb-summary-pct">{discipline.checklistPercent}%</span>
                              </div>
                            </td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                </div>
              </section>
            </Show>

            <section class="kb-summary-section" data-summary-stages="true">
              <h4 class="kb-summary-section-title">{app.t("summary.section.stages")}</h4>
              <Show
                when={report().stages.length > 0}
                fallback={<p class="kb-note kb-summary-empty">{app.t("summary.noTasks")}</p>}
              >
                <div class="kb-summary-stages">
                  <For each={report().stages}>
                    {(stage) => (
                      <article
                        class="kb-summary-stage"
                        data-empty={stage.tasks.length === 0 ? "true" : undefined}
                      >
                        <header class="kb-summary-stage-head">
                          <span
                            class="kb-col-dot"
                            style={{ background: stage.color }}
                            aria-hidden="true"
                          />
                          <h5 class="kb-summary-stage-title">{stage.name}</h5>
                          <Show when={stage.tasks.length === 0}>
                            <span class="kb-summary-stage-empty-inline">
                              {app.t("summary.stage.empty")}
                            </span>
                          </Show>
                          <span class="kb-summary-stage-count">{stage.totalTasks}</span>
                          <Show when={stage.checklistTotal > 0}>
                            <span class="kb-summary-stage-progress">
                              {stage.checklistDone}/{stage.checklistTotal} · {stage.checklistPercent}%
                            </span>
                          </Show>
                        </header>

                        <Show when={stage.tasks.length > 0}>
                          <div class="kb-summary-task-list">
                            <For each={stage.tasks}>
                              {(task) => (
                                <div class="kb-summary-task">
                                  <div class="kb-summary-task-head">
                                    <span class="kb-summary-task-title">{task.title}</span>
                                    <div class="kb-summary-task-badges">
                                      <Show when={task.revision}>
                                        <span class="kb-badge kb-badge-rev">{task.revision}</span>
                                      </Show>
                                      <Show when={!stage.isFinal && task.blockedByCount > 0}>
                                        <span class="kb-badge kb-badge-blocked" data-badge="blocked">
                                          {app.t("card.blocked", { count: task.blockedByCount })}
                                        </span>
                                      </Show>
                                      <Show when={task.approvalStatus}>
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
                                      <Show when={task.assignee}>
                                        {(assignee) => (
                                          <span class="kb-badge kb-badge-assignee" data-badge="assignee">
                                            {assignee()}
                                          </span>
                                        )}
                                      </Show>
                                      <Show when={task.dueDate}>
                                        <span
                                          class="kb-badge kb-badge-due"
                                          data-due={stage.isFinal ? "ok" : task.dueState}
                                        >
                                          {task.dueDate}
                                        </span>
                                      </Show>
                                      <Show when={task.checklistTotal > 0}>
                                        <span class="kb-badge kb-summary-count-badge">
                                          {task.checklistDone}/{task.checklistTotal}
                                        </span>
                                      </Show>
                                    </div>
                                  </div>

                                  <Show
                                    when={
                                      task.tags.length > 0 ||
                                      (report().mode === "full" &&
                                        (task.branch || task.harness || task.model))
                                    }
                                  >
                                    <div class="kb-summary-task-meta">
                                      <For each={task.tags}>
                                        {(tag) => (
                                          <span class="kb-tag" style={{ "--kb-tag": tag.color }}>
                                            {tag.name}
                                          </span>
                                        )}
                                      </For>
                                      <Show when={report().mode === "full" && task.branch}>
                                        <span class="kb-summary-tech kb-mono">{task.branch}</span>
                                      </Show>
                                      <Show when={report().mode === "full" && task.harness}>
                                        <span class="kb-badge">{task.harness}</span>
                                      </Show>
                                      <Show when={report().mode === "full" && task.model}>
                                        <span class="kb-badge kb-badge-model">{task.model}</span>
                                      </Show>
                                    </div>
                                  </Show>

                                  <Show when={includeChecklist() && task.checklistItems.length > 0}>
                                    <ul class="kb-summary-checklist">
                                      <For each={task.checklistItems}>
                                        {(item) => {
                                          const done = () => isItemDone(item)
                                          return (
                                            <li data-done={done() ? "true" : undefined}>
                                              <span class="kb-summary-check-mark" aria-hidden="true">
                                                {done() ? "✓" : "○"}
                                              </span>
                                              <span>{item.content}</span>
                                            </li>
                                          )
                                        }}
                                      </For>
                                    </ul>
                                  </Show>

                                  <Show when={includeNotes() && task.notes?.trim()}>
                                    <p class="kb-summary-notes kb-preserve">{task.notes!.trim()}</p>
                                  </Show>
                                </div>
                              )}
                            </For>
                          </div>
                        </Show>
                      </article>
                    )}
                  </For>
                </div>
              </Show>
            </section>
          </div>
        </Show>

        <Show when={tab() === "markdown"}>
          <div role="tabpanel" data-summary-markdown="true">
            <pre class="kb-code-block kb-summary-md-pre">{markdown()}</pre>
          </div>
        </Show>
      </div>
    </Dialog>
  )
}
