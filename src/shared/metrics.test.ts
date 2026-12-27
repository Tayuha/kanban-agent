import { describe, expect, it } from "vitest"
import { appendTaskRun, archiveTask, createTask, defaultBoard } from "./board.ts"
import { summarizeModelMetrics } from "./metrics.ts"
import type { TaskRunRecord } from "./types.ts"

const PROJECT = "proj_metrics"
const OTHER = "proj_other"

function makeRun(overrides: Partial<TaskRunRecord> = {}): TaskRunRecord {
  return {
    id: overrides.id ?? "run_1",
    harness: overrides.harness,
    model: overrides.model,
    startedAt: overrides.startedAt ?? 1000,
    finishedAt: overrides.finishedAt ?? 4000,
    durationMs: overrides.durationMs ?? 3000,
    cost: overrides.cost ?? 0.1,
    outcome: overrides.outcome ?? "idle",
  }
}

describe("summarizeModelMetrics", () => {
  it("returns an empty report when no runs exist", () => {
    const board = createTask(defaultBoard(), {
      id: "t1",
      title: "No runs",
      branch: "feature/no-runs",
      projectID: PROJECT,
      projectRoot: "/repo",
      projectName: "repo",
      categoryID: "todo",
    })

    expect(summarizeModelMetrics(board, PROJECT)).toEqual({
      totalRuns: 0,
      totalCost: 0,
      totalDurationMs: 0,
      rows: [],
    })
  })

  it("aggregates runs across active and archived tasks of one project only", () => {
    let board = createTask(defaultBoard(), {
      id: "t1",
      title: "Active",
      branch: "feature/a",
      projectID: PROJECT,
      projectRoot: "/repo",
      projectName: "repo",
      categoryID: "in-progress",
    })
    board = createTask(board, {
      id: "t2",
      title: "Archived",
      branch: "feature/b",
      projectID: PROJECT,
      projectRoot: "/repo",
      projectName: "repo",
      categoryID: "done",
    })
    board = createTask(board, {
      id: "t_other",
      title: "Other project",
      branch: "feature/c",
      projectID: OTHER,
      projectRoot: "/other",
      projectName: "other",
      categoryID: "todo",
    })

    board = appendTaskRun(board, "t1", makeRun({ id: "r1", harness: "claude-code", model: "opus", durationMs: 2000, cost: 0.4, outcome: "idle" }))
    board = appendTaskRun(board, "t1", makeRun({ id: "r2", harness: "claude-code", model: "opus", durationMs: 6000, cost: 0.6, outcome: "expired" }))
    board = appendTaskRun(board, "t2", makeRun({ id: "r3", harness: "codex", model: "qwen", durationMs: 4000, cost: 0.5, outcome: "idle" }))
    board = appendTaskRun(board, "t2", makeRun({ id: "r4", durationMs: 1000, cost: 0.2, outcome: "idle" }))
    board = archiveTask(board, "t2")
    board = appendTaskRun(board, "t_other", makeRun({ id: "r5", harness: "antigravity", model: "helium", durationMs: 9000, cost: 9.9, outcome: "idle" }))

    const report = summarizeModelMetrics(board, PROJECT)
    expect(report.totalRuns).toBe(4)
    expect(report.totalDurationMs).toBe(13000)
    expect(report.totalCost).toBeCloseTo(1.7, 10)

    expect(report.rows).toHaveLength(3)
    expect(report.rows[0]).toMatchObject({
      key: "claude-code::opus",
      harness: "claude-code",
      model: "opus",
      runs: 2,
      totalDurationMs: 8000,
      avgDurationMs: 4000,
      expiredRuns: 1,
    })
    expect(report.rows[0]!.totalCost).toBeCloseTo(1.0, 10)
    expect(report.rows[0]!.avgCost).toBeCloseTo(0.5, 10)

    // Tie on runs (1 each) breaks by totalCost desc
    expect(report.rows[1]).toMatchObject({
      key: "codex::qwen",
      harness: "codex",
      model: "qwen",
      runs: 1,
      totalDurationMs: 4000,
      avgDurationMs: 4000,
      expiredRuns: 0,
    })
    expect(report.rows[1]!.totalCost).toBeCloseTo(0.5, 10)

    expect(report.rows[2]).toMatchObject({
      key: "unknown::unknown",
      harness: "unknown",
      model: "unknown",
      runs: 1,
      totalDurationMs: 1000,
      avgDurationMs: 1000,
      expiredRuns: 0,
    })
    expect(report.rows[2]!.totalCost).toBeCloseTo(0.2, 10)
  })
})
