/** Pure multi-model / harness execution metrics aggregation (zero runtime deps). */

import type { Board } from "./types.ts"

export type ModelMetricRow = {
  key: string
  harness: string
  model: string
  runs: number
  totalDurationMs: number
  avgDurationMs: number
  totalCost: number
  avgCost: number
  expiredRuns: number
}

export type ModelMetricsReport = {
  totalRuns: number
  totalCost: number
  totalDurationMs: number
  rows: ModelMetricRow[]
}

/**
 * Aggregates `task.runs` across all tasks belonging to `projectID`,
 * grouped by `(harness || "unknown", model || "unknown")`,
 * sorted by `runs` desc then `totalCost` desc.
 */
export function summarizeModelMetrics(board: Board, projectID: string): ModelMetricsReport {
  const groups = new Map<
    string,
    {
      key: string
      harness: string
      model: string
      runs: number
      totalDurationMs: number
      totalCost: number
      expiredRuns: number
    }
  >()

  let totalRuns = 0
  let totalCost = 0
  let totalDurationMs = 0

  for (const task of board.tasks) {
    if (task.projectID !== projectID) continue
    if (!task.runs || task.runs.length === 0) continue

    for (const run of task.runs) {
      const harness = run.harness?.trim() || "unknown"
      const model = run.model?.trim() || "unknown"
      const key = `${harness}::${model}`

      let group = groups.get(key)
      if (!group) {
        group = {
          key,
          harness,
          model,
          runs: 0,
          totalDurationMs: 0,
          totalCost: 0,
          expiredRuns: 0,
        }
        groups.set(key, group)
      }

      group.runs += 1
      group.totalDurationMs += run.durationMs
      group.totalCost += run.cost
      if (run.outcome === "expired") group.expiredRuns += 1

      totalRuns += 1
      totalCost += run.cost
      totalDurationMs += run.durationMs
    }
  }

  const rows: ModelMetricRow[] = [...groups.values()]
    .map((group) => ({
      key: group.key,
      harness: group.harness,
      model: group.model,
      runs: group.runs,
      totalDurationMs: group.totalDurationMs,
      avgDurationMs: group.runs > 0 ? group.totalDurationMs / group.runs : 0,
      totalCost: group.totalCost,
      avgCost: group.runs > 0 ? group.totalCost / group.runs : 0,
      expiredRuns: group.expiredRuns,
    }))
    .sort((a, b) => {
      if (b.runs !== a.runs) return b.runs - a.runs
      if (b.totalCost !== a.totalCost) return b.totalCost - a.totalCost
      return a.key.localeCompare(b.key)
    })

  return {
    totalRuns,
    totalCost,
    totalDurationMs,
    rows,
  }
}
