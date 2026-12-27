import { For, Show, createMemo } from "solid-js"
import { formatCost, formatDuration } from "../../shared/format.ts"
import { summarizeModelMetrics } from "../../shared/metrics.ts"
import { useApp } from "../context.tsx"
import { Button, Dialog } from "../ui/primitives.tsx"

export function MetricsDialog(props: { projectID: string; onClose(): void }) {
  const app = useApp()

  const report = createMemo(() => summarizeModelMetrics(app.board(props.projectID), props.projectID))
  const avgDurationMs = () => {
    const r = report()
    return r.totalRuns > 0 ? r.totalDurationMs / r.totalRuns : 0
  }

  return (
    <Dialog
      title={app.t("metrics.title")}
      description={app.t("metrics.description")}
      size="large"
      onClose={props.onClose}
      footer={
        <Button variant="contrast" onClick={props.onClose}>
          {app.t("action.close")}
        </Button>
      }
    >
      <div class="kb-metrics" data-metrics-dialog="true">
        <Show
          when={report().totalRuns > 0}
          fallback={
            <div class="kb-metrics-empty" data-metrics-empty="true">
              <span class="kb-note">{app.t("metrics.empty")}</span>
            </div>
          }
        >
          <div class="kb-metrics-kpis">
            <div class="kb-metrics-kpi" data-kpi="totalRuns">
              <span class="kb-metrics-kpi-label">{app.t("metrics.totalRuns")}</span>
              <span class="kb-metrics-kpi-value">{report().totalRuns}</span>
            </div>
            <div class="kb-metrics-kpi" data-kpi="totalCost">
              <span class="kb-metrics-kpi-label">{app.t("metrics.totalCost")}</span>
              <span class="kb-metrics-kpi-value">{formatCost(report().totalCost)}</span>
            </div>
            <div class="kb-metrics-kpi" data-kpi="avgDuration">
              <span class="kb-metrics-kpi-label">{app.t("metrics.avgDuration")}</span>
              <span class="kb-metrics-kpi-value">{formatDuration(avgDurationMs())}</span>
            </div>
          </div>

          <div class="kb-metrics-table-wrap">
            <table class="kb-metrics-table">
              <thead>
                <tr>
                  <th>{app.t("metrics.col.harness")}</th>
                  <th>{app.t("metrics.col.model")}</th>
                  <th class="kb-metrics-num">{app.t("metrics.col.runs")}</th>
                  <th class="kb-metrics-num">{app.t("metrics.col.avgDuration")}</th>
                  <th class="kb-metrics-num">{app.t("metrics.col.totalCost")}</th>
                  <th class="kb-metrics-num">{app.t("metrics.col.avgCost")}</th>
                </tr>
              </thead>
              <tbody>
                <For each={report().rows}>
                  {(row) => (
                    <tr data-metric-row={row.key}>
                      <td>
                        <span class="kb-badge" data-badge="harness">{row.harness}</span>
                      </td>
                      <td>
                        <span class="kb-badge kb-badge-model" data-badge="model">{row.model}</span>
                      </td>
                      <td class="kb-metrics-num">{row.runs}</td>
                      <td class="kb-metrics-num">{formatDuration(row.avgDurationMs)}</td>
                      <td class="kb-metrics-num">{formatCost(row.totalCost)}</td>
                      <td class="kb-metrics-num">{formatCost(row.avgCost)}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
        </Show>
      </div>
    </Dialog>
  )
}
