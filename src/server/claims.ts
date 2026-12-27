import { blockingTasks, categoryPosition } from "../shared/board.ts"
import { matchesTags } from "../shared/select.ts"
import type { Board, Task, TaskClaim } from "../shared/types.ts"

export const DEFAULT_CLAIM_TTL_MS = 15 * 60 * 1000

export type ClaimNextOptions = {
  categoryID?: string
  tagIDs?: readonly string[]
  owner: string
  harness?: string
  model?: string
  ttlMs?: number
  now?: number
}

export type ClaimManagerOptions = {
  defaultTtlMs?: number
  sweepIntervalMs?: number
  onChange?: (projectID: string) => void
}

/**
 * In-memory task claim queue with TTL locks so multiple coding agents or models
 * can pull eligible, unblocked cards without colliding.
 */
export class ClaimManager {
  private readonly claims = new Map<string, TaskClaim>()
  private readonly defaultTtlMs: number
  private readonly onChange?: (projectID: string) => void
  private sweepTimer?: ReturnType<typeof setInterval>

  constructor(options: ClaimManagerOptions = {}) {
    this.defaultTtlMs = options.defaultTtlMs ?? DEFAULT_CLAIM_TTL_MS
    this.onChange = options.onChange
    const sweepMs = options.sweepIntervalMs ?? 30_000
    if (sweepMs > 0) {
      this.sweepTimer = setInterval(() => this.sweepExpired(), sweepMs)
      this.sweepTimer.unref?.()
    }
  }

  sweepExpired(now = Date.now()): string[] {
    const expiredIDs: string[] = []
    const affectedProjects = new Set<string>()
    for (const [taskID, claim] of this.claims) {
      if (claim.expiresAt > now) continue
      this.claims.delete(taskID)
      expiredIDs.push(taskID)
      affectedProjects.add(claim.projectID)
    }
    for (const projectID of affectedProjects) {
      this.onChange?.(projectID)
    }
    return expiredIDs
  }

  list(projectID?: string, now = Date.now()): TaskClaim[] {
    this.sweepExpired(now)
    const result: TaskClaim[] = []
    for (const claim of this.claims.values()) {
      if (projectID && claim.projectID !== projectID) continue
      result.push({ ...claim })
    }
    return result.sort((a, b) => a.claimedAt - b.claimedAt || a.taskID.localeCompare(b.taskID))
  }

  get(taskID: string, now = Date.now()): TaskClaim | undefined {
    this.sweepExpired(now)
    const found = this.claims.get(taskID)
    return found ? { ...found } : undefined
  }

  claimNext(
    board: Board,
    projectID: string,
    options: ClaimNextOptions,
  ): { task: Task; claim: TaskClaim } | undefined {
    const now = options.now ?? Date.now()
    this.sweepExpired(now)

    const colOrder = (categoryID: string): number => {
      const pos = categoryPosition(board, projectID, categoryID)
      return pos < 0 ? Number.MAX_SAFE_INTEGER : pos
    }

    const candidates = board.tasks
      .filter((task) => {
        if (task.projectID !== projectID || task.archived) return false
        if (options.categoryID && task.categoryID !== options.categoryID) return false
        if (!matchesTags(task, options.tagIDs ?? [])) return false
        if (this.claims.has(task.id)) return false
        if (blockingTasks(board, task).length > 0) return false
        return true
      })
      .sort(
        (a, b) =>
          colOrder(a.categoryID) - colOrder(b.categoryID) ||
          a.position - b.position ||
          a.createdAt - b.createdAt,
      )

    const selected = candidates[0]
    if (!selected) return undefined

    const ttlMs =
      typeof options.ttlMs === "number" && Number.isFinite(options.ttlMs) && options.ttlMs > 0
        ? options.ttlMs
        : this.defaultTtlMs
    const owner = options.owner.trim() || "agent"
    const claim: TaskClaim = {
      taskID: selected.id,
      projectID,
      owner,
      ...(options.harness?.trim() ? { harness: options.harness.trim() } : {}),
      ...(options.model?.trim() ? { model: options.model.trim() } : {}),
      claimedAt: now,
      expiresAt: now + ttlMs,
    }
    this.claims.set(selected.id, claim)
    this.onChange?.(projectID)
    return { task: selected, claim: { ...claim } }
  }

  release(taskID: string, owner?: string, now = Date.now()): boolean {
    const existing = this.claims.get(taskID)
    if (!existing) return false
    if (existing.expiresAt <= now) {
      this.claims.delete(taskID)
      this.onChange?.(existing.projectID)
      return false
    }
    const expectedOwner = owner?.trim()
    if (expectedOwner && existing.owner !== expectedOwner) {
      return false
    }
    this.claims.delete(taskID)
    this.onChange?.(existing.projectID)
    return true
  }

  dispose(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = undefined
    }
  }
}
