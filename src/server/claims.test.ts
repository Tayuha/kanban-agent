import { describe, expect, it, vi } from "vitest"
import { addTag, createTask, defaultBoard, tagsOf } from "../shared/board.ts"
import { ClaimManager, DEFAULT_CLAIM_TTL_MS } from "./claims.ts"

describe("ClaimManager", () => {
  it("skips archived, blocked, and already claimed tasks while respecting column/task ordering", () => {
    let board = addTag(defaultBoard(), "p1", "backend", "#5b8def")
    const backendTag = tagsOf(board, "p1")[0]!.id

    board = createTask(board, {
      id: "t_archived",
      title: "Archived",
      branch: "b0",
      projectID: "p1",
      projectRoot: "/p1",
      projectName: "P1",
      categoryID: "todo",
      now: 1,
    })
    board = {
      ...board,
      tasks: board.tasks.map((t) => (t.id === "t_archived" ? { ...t, archived: true } : t)),
    }
    board = createTask(board, {
      id: "t_blocker",
      title: "Blocker",
      branch: "b1",
      projectID: "p1",
      projectRoot: "/p1",
      projectName: "P1",
      categoryID: "in-progress",
      now: 2,
    })
    board = createTask(board, {
      id: "t_blocked",
      title: "Blocked in todo",
      branch: "b2",
      projectID: "p1",
      projectRoot: "/p1",
      projectName: "P1",
      categoryID: "todo",
      blockedBy: ["t_blocker"],
      now: 3,
    })
    board = createTask(board, {
      id: "t_ready_1",
      title: "Ready 1",
      branch: "b3",
      projectID: "p1",
      projectRoot: "/p1",
      projectName: "P1",
      categoryID: "todo",
      tagIDs: [backendTag],
      now: 4,
    })
    board = createTask(board, {
      id: "t_ready_2",
      title: "Ready 2",
      branch: "b4",
      projectID: "p1",
      projectRoot: "/p1",
      projectName: "P1",
      categoryID: "todo",
      now: 5,
    })

    const onChange = vi.fn()
    const manager = new ClaimManager({ sweepIntervalMs: 0, onChange })

    // First claim skips archived and blocked todo task, picks t_ready_1
    const first = manager.claimNext(board, "p1", {
      owner: "worker-a",
      harness: "claude-code",
      model: "claude-opus-5-6",
      now: 1000,
    })
    expect(first?.task.id).toBe("t_ready_1")
    expect(first?.claim).toEqual({
      taskID: "t_ready_1",
      projectID: "p1",
      owner: "worker-a",
      harness: "claude-code",
      model: "claude-opus-5-6",
      claimedAt: 1000,
      expiresAt: 1000 + DEFAULT_CLAIM_TTL_MS,
    })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenLastCalledWith("p1")

    // Tag filter with no remaining eligible tasks returns undefined
    const filteredEmpty = manager.claimNext(board, "p1", {
      owner: "worker-b",
      tagIDs: [backendTag],
      now: 1100,
    })
    expect(filteredEmpty).toBeUndefined()

    // Second claim skips t_ready_1 (already claimed) and picks t_ready_2
    const second = manager.claimNext(board, "p1", {
      owner: "worker-b",
      categoryID: "todo",
      now: 1200,
    })
    expect(second?.task.id).toBe("t_ready_2")

    // Third claim moves to in-progress column and picks t_blocker
    const third = manager.claimNext(board, "p1", {
      owner: "worker-c",
      now: 1300,
    })
    expect(third?.task.id).toBe("t_blocker")

    // Queue exhausted
    expect(manager.claimNext(board, "p1", { owner: "worker-d", now: 1400 })).toBeUndefined()
    expect(manager.list("p1", 1500)).toHaveLength(3)

    // Wrong owner cannot release
    expect(manager.release("t_ready_1", "worker-b", 1500)).toBe(false)
    expect(manager.get("t_ready_1", 1500)?.owner).toBe("worker-a")

    // Matching owner releases successfully
    expect(manager.release("t_ready_1", "worker-a", 1500)).toBe(true)
    expect(manager.get("t_ready_1", 1500)).toBeUndefined()
    expect(manager.list("p1", 1500)).toHaveLength(2)

    // Releasing without owner also works
    expect(manager.release("t_ready_2", undefined, 1500)).toBe(true)
    expect(manager.release("t_ready_2", undefined, 1500)).toBe(false)

    manager.dispose()
  })

  it("expires claims after TTL and makes tasks claimable again", () => {
    let board = createTask(defaultBoard(), {
      id: "t_1",
      title: "Task 1",
      branch: "b1",
      projectID: "p1",
      projectRoot: "/p1",
      projectName: "P1",
      categoryID: "todo",
      now: 1,
    })

    const onChange = vi.fn()
    const manager = new ClaimManager({ sweepIntervalMs: 0, onChange })

    const claimed = manager.claimNext(board, "p1", {
      owner: "worker-a",
      ttlMs: 5000,
      now: 1000,
    })
    expect(claimed?.claim.expiresAt).toBe(6000)
    expect(manager.get("t_1", 5999)?.owner).toBe("worker-a")

    // Expired at now = 6000
    expect(manager.sweepExpired(6000)).toEqual(["t_1"])
    expect(manager.get("t_1", 6000)).toBeUndefined()
    expect(onChange).toHaveBeenCalledTimes(2)

    // Task can be claimed again by another worker
    const reclaimed = manager.claimNext(board, "p1", {
      owner: "worker-b",
      ttlMs: 5000,
      now: 6000,
    })
    expect(reclaimed?.task.id).toBe("t_1")
    expect(reclaimed?.claim.owner).toBe("worker-b")

    manager.dispose()
  })
})
