import { describe, expect, it } from "vitest"
import { createTask, defaultBoard } from "../shared/board.ts"
import type { Board, RegisteredProject } from "../shared/types.ts"
import { LiveAggregator, type TaskCompletedEvent } from "./live.ts"

describe("LiveAggregator", () => {
  it("matches by cwd, tracks todos/cost/subagents, expires TTL, and fires completion once", () => {
    const completedEvents: TaskCompletedEvent[] = []
    const live = new LiveAggregator({
      defaultTtlMs: 1000,
      sweepIntervalMs: 0,
      onCompleted: (event) => completedEvents.push(event),
    })

    const project: RegisteredProject = {
      id: "proj_1",
      name: "demo",
      root: "/repo",
      isGitRepo: true,
      hasBoardFile: true,
      addedAt: 1,
    }
    const board = createTask(defaultBoard(), {
      id: "task_1",
      title: "Build UI",
      branch: "feature/ui",
      projectID: project.id,
      projectRoot: project.root,
      projectName: project.name,
      worktreePath: "/worktrees/ui",
      categoryID: "in-progress",
      manualTodos: [{ content: "Fallback todo", status: "pending", completed: false }],
      now: 1,
    })
    const boards = new Map<string, Board>([[project.id, board]])

    // Before live report, manualTodos show through.
    expect(live.snapshot(board, 10).tasks.task_1?.todos?.items[0]?.content).toBe("Fallback todo")

    const ingest1 = live.ingest(
      {
        cwd: "/worktrees/ui/",
        status: "running",
        harness: "claude-code",
        model: "claude-opus-5-6",
        sessionId: "ses_1",
        cost: 0.42,
        todos: [{ content: "Implement", status: "in_progress" }],
        subagents: [{ id: "sub_1", title: "Tests", status: "running", cost: 0.1 }],
      },
      [project],
      boards,
      100,
    )
    expect(ingest1.matched).toBe(true)
    expect(ingest1.taskID).toBe("task_1")
    expect(ingest1.record?.harness).toBe("claude-code")
    expect(ingest1.record?.model).toBe("claude-opus-5-6")

    const snap1 = live.snapshot(board, 150)
    expect(snap1.tasks.task_1?.status).toBe("running")
    expect(snap1.tasks.task_1?.cost).toBe(0.42)
    expect(snap1.tasks.task_1?.harness).toBe("claude-code")
    expect(snap1.tasks.task_1?.model).toBe("claude-opus-5-6")
    expect(snap1.tasks.task_1?.runningSubagents).toBe(1)
    expect(snap1.tasks.task_1?.todos?.items[0]?.content).toBe("Implement")

    // TTL expiry transitions running -> idle and emits completion with expired run record.
    const expired = live.sweepExpired(2000)
    expect(expired).toEqual(["task_1"])
    expect(completedEvents).toHaveLength(1)
    expect(completedEvents[0]).toMatchObject({
      projectID: "proj_1",
      taskID: "task_1",
      harness: "claude-code",
      model: "claude-opus-5-6",
      allTodosDone: false,
      run: {
        harness: "claude-code",
        model: "claude-opus-5-6",
        startedAt: 100,
        finishedAt: 2000,
        durationMs: 1900,
        cost: 0.42,
        outcome: "expired",
      },
    })
    expect(live.snapshot(board, 2000).tasks.task_1?.status).toBe("idle")

    // Second sweep does not duplicate completion.
    expect(live.sweepExpired(3000)).toEqual([])
    expect(completedEvents).toHaveLength(1)

    // New running episode resets startedAt and emits idle run with allTodosDone = true.
    live.ingest(
      {
        taskId: "task_1",
        status: "running",
        harness: "codex",
        model: "qwen-4",
        cost: 0.5,
        todos: [
          { content: "Implement", status: "completed" },
          { content: "Verify", status: "in_progress" },
        ],
      },
      [project],
      boards,
      5000,
    )
    // Heartbeat update within the same episode keeps startedAt = 5000
    live.ingest(
      {
        taskId: "task_1",
        status: "running",
        cost: 0.75,
        todos: [
          { content: "Implement", status: "completed" },
          { content: "Verify", status: "completed" },
        ],
      },
      [project],
      boards,
      6500,
    )
    live.ingest(
      {
        taskId: "task_1",
        status: "idle",
        cost: 0.85,
      },
      [project],
      boards,
      8000,
    )
    expect(completedEvents).toHaveLength(2)
    expect(completedEvents[1]).toMatchObject({
      harness: "codex",
      model: "qwen-4",
      allTodosDone: true,
      run: {
        harness: "codex",
        model: "qwen-4",
        startedAt: 5000,
        finishedAt: 8000,
        durationMs: 3000,
        cost: 0.85,
        outcome: "idle",
      },
    })
    live.dispose()
  })
})
