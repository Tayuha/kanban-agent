import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { createTask, defaultBoard } from "../shared/board.ts"
import type { Board, RegisteredProject } from "../shared/types.ts"
import { LiveAggregator, LIVE_STATE_FILE, liveStatePath, type TaskCompletedEvent } from "./live.ts"

async function makeTempDataDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "ka-live-"))
}

function fixtureProject(): { project: RegisteredProject; board: Board } {
  const project: RegisteredProject = {
    id: "proj_live",
    name: "live-demo",
    root: "/repo/live",
    isGitRepo: true,
    hasBoardFile: true,
    addedAt: 1,
  }
  let board = defaultBoard()
  for (const id of ["task_alive", "task_dead", "task_expired", "task_external"]) {
    board = createTask(board, {
      id,
      title: id,
      branch: `feature/${id}`,
      projectID: project.id,
      projectRoot: project.root,
      projectName: project.name,
      categoryID: "in-progress",
      now: 1,
    })
  }
  return { project, board }
}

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

  it("persists running sessions atomically to live-state.json (0600) and clears them on idle", async () => {
    const dataDir = await makeTempDataDir()
    const live = new LiveAggregator({
      dataDir,
      defaultTtlMs: 1000,
      sweepIntervalMs: 0,
      pidPollIntervalMs: 0,
    })
    try {
      const { project, board } = fixtureProject()
      const boards = new Map<string, Board>([[project.id, board]])
      live.ingest(
        {
          taskId: "task_alive",
          status: "running",
          harness: "opencode",
          model: "deepseek-v4.1-flash",
          effort: "high",
          sessionId: "ses_live_1",
          sessionTitle: "Persist live session",
          pid: 4242,
          cost: 0.5,
        },
        [project],
        boards,
        1000,
      )
      await live.flush()

      const statePath = liveStatePath(dataDir)
      const persisted = JSON.parse(await readFile(statePath, "utf8")) as {
        version: number
        entries: Array<Record<string, unknown>>
      }
      expect(persisted.version).toBe(1)
      expect(persisted.entries).toHaveLength(1)
      expect(persisted.entries[0]).toMatchObject({
        taskID: "task_alive",
        projectID: project.id,
        status: "running",
        harness: "opencode",
        model: "deepseek-v4.1-flash",
        effort: "high",
        sessionID: "ses_live_1",
        sessionTitle: "Persist live session",
        pid: 4242,
        startedAt: 1000,
        updatedAt: 1000,
        expiresAt: 2000,
      })

      const files = await readdir(dataDir)
      expect(files).toEqual([LIVE_STATE_FILE])
      if (process.platform !== "win32") {
        const info = await stat(statePath)
        expect(info.mode & 0o777).toBe(0o600)
      }

      live.ingest(
        { taskId: "task_alive", status: "idle", cost: 0.75 },
        [project],
        boards,
        1500,
      )
      await live.flush()
      const afterIdle = JSON.parse(await readFile(statePath, "utf8")) as { entries: unknown[] }
      expect(afterIdle.entries).toEqual([])
    } finally {
      live.dispose()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it("rehydrates active entries on startup, discarding expired and dead-PID records", async () => {
    const dataDir = await makeTempDataDir()
    const statePath = liveStatePath(dataDir)
    await writeFile(
      statePath,
      JSON.stringify({
        version: 1,
        entries: [
          {
            taskID: "task_alive",
            projectID: "proj_live",
            status: "running",
            harness: "opencode",
            model: "model-a",
            pid: 111,
            startedAt: 500,
            updatedAt: 1000,
            expiresAt: 5000,
          },
          {
            taskID: "task_dead",
            projectID: "proj_live",
            status: "running",
            harness: "codex",
            pid: 222,
            startedAt: 500,
            updatedAt: 1000,
            expiresAt: 5000,
          },
          {
            taskID: "task_expired",
            projectID: "proj_live",
            status: "running",
            pid: 333,
            startedAt: 500,
            updatedAt: 1000,
            expiresAt: 1500,
          },
          {
            taskID: "task_external",
            projectID: "proj_live",
            status: "running",
            sessionID: "ses_ext",
            startedAt: 900,
            updatedAt: 1000,
            expiresAt: 3000,
          },
        ],
      }),
      "utf8",
    )

    const checkedPids: number[] = []
    const live = new LiveAggregator({
      dataDir,
      defaultTtlMs: 1000,
      sweepIntervalMs: 0,
      pidPollIntervalMs: 0,
      isPidAlive: (pid) => {
        checkedPids.push(pid)
        return pid === 111
      },
    })
    try {
      const { board } = fixtureProject()
      const result = await live.rehydrate(2000)
      expect(result.hydrated).toEqual(["task_alive", "task_external"])
      expect(result.idled).toEqual(["task_dead"])
      expect(result.expired).toEqual(["task_expired"])
      expect(checkedPids).toEqual([111, 222])

      const snapshot = live.snapshot(board, 2000)
      expect(snapshot.tasks.task_alive?.status).toBe("running")
      expect(snapshot.tasks.task_alive?.harness).toBe("opencode")
      expect(snapshot.tasks.task_external?.status).toBe("running")
      expect(snapshot.tasks.task_external?.sessionID).toBe("ses_ext")
      expect(snapshot.tasks.task_dead?.status).toBe("idle")
      expect(snapshot.tasks.task_expired?.status).toBe("none")

      const persisted = JSON.parse(await readFile(statePath, "utf8")) as {
        entries: Array<{ taskID: string; expiresAt?: number }>
      }
      expect(persisted.entries.map((entry) => entry.taskID)).toEqual(["task_alive", "task_external"])
      expect(persisted.entries[0]?.expiresAt).toBe(5000)
    } finally {
      live.dispose()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it("monitors rehydrated PIDs and transitions to idle when the process exits", async () => {
    const dataDir = await makeTempDataDir()
    const statePath = liveStatePath(dataDir)
    await writeFile(
      statePath,
      JSON.stringify({
        version: 1,
        entries: [
          {
            taskID: "task_alive",
            projectID: "proj_live",
            status: "running",
            pid: 555,
            startedAt: 1000,
            updatedAt: 1000,
            expiresAt: 9000,
          },
        ],
      }),
      "utf8",
    )

    let alive = true
    const completed: TaskCompletedEvent[] = []
    const live = new LiveAggregator({
      dataDir,
      defaultTtlMs: 1000,
      sweepIntervalMs: 0,
      pidPollIntervalMs: 0,
      isPidAlive: () => alive,
      onCompleted: (event) => completed.push(event),
    })
    try {
      const { board } = fixtureProject()
      const result = await live.rehydrate(1000)
      expect(result.hydrated).toEqual(["task_alive"])
      expect(live.snapshot(board, 1000).tasks.task_alive?.status).toBe("running")

      expect(live.pollPidWatch(1500)).toEqual([])

      alive = false
      expect(live.pollPidWatch(2000)).toEqual(["task_alive"])
      expect(live.snapshot(board, 2000).tasks.task_alive?.status).toBe("idle")
      expect(completed).toHaveLength(1)
      expect(completed[0]).toMatchObject({
        taskID: "task_alive",
        run: { outcome: "idle", startedAt: 1000, finishedAt: 2000 },
      })

      await live.flush()
      const persisted = JSON.parse(await readFile(statePath, "utf8")) as { entries: unknown[] }
      expect(persisted.entries).toEqual([])
    } finally {
      live.dispose()
      await rm(dataDir, { recursive: true, force: true })
    }
  })

  it("tolerates missing or corrupt live-state.json without throwing", async () => {
    const dataDir = await makeTempDataDir()
    const statePath = liveStatePath(dataDir)
    const live = new LiveAggregator({ dataDir, sweepIntervalMs: 0, pidPollIntervalMs: 0 })
    try {
      expect(await live.rehydrate(1000)).toEqual({ hydrated: [], idled: [], expired: [] })

      await writeFile(statePath, "{not valid json", "utf8")
      expect(await live.rehydrate(1000)).toEqual({ hydrated: [], idled: [], expired: [] })
    } finally {
      live.dispose()
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})
