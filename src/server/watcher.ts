import { createHash } from "node:crypto"
import { watch, type FSWatcher } from "node:fs"
import { boardKey, isBoardLike, normalizeBoard } from "../shared/board.ts"
import { projectKey, scopeBoardToProject } from "../shared/boards.ts"
import type { Board, RegisteredProject } from "../shared/types.ts"
import { BOARD_FILE, readBoardFile } from "./board-file.ts"

export function boardEtag(board: Board): string {
  return createHash("sha256").update(boardKey(board)).digest("hex").slice(0, 16)
}

export function contentHash(json: string): string {
  return createHash("sha256").update(json).digest("hex")
}

export type BoardChangeEvent = {
  projectID: string
  board: Board
  etag: string
}

/**
 * Watches each registered project root for external edits to `kanban-board.json`.
 * Ignores writes performed by this server when their raw content hash matches.
 */
export class BoardWatcher {
  private readonly watchers = new Map<string, FSWatcher>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly lastWrittenHash = new Map<string, string>()
  private readonly lastEmittedEtag = new Map<string, string>()
  private readonly onChange: (event: BoardChangeEvent) => void
  private readonly debounceMs: number

  constructor(onChange: (event: BoardChangeEvent) => void, debounceMs = 150) {
    this.onChange = onChange
    this.debounceMs = debounceMs
  }

  markWritten(projectID: string, rawJson: string, etag: string): void {
    this.lastWrittenHash.set(projectID, contentHash(rawJson))
    this.lastEmittedEtag.set(projectID, etag)
  }

  sync(projects: readonly RegisteredProject[]): void {
    const active = new Map(projects.map((p) => [p.id, p]))
    for (const [id, watcher] of this.watchers) {
      if (!active.has(id)) {
        watcher.close()
        this.watchers.delete(id)
        const timer = this.timers.get(id)
        if (timer) clearTimeout(timer)
        this.timers.delete(id)
      }
    }
    for (const project of projects) {
      if (this.watchers.has(project.id)) continue
      this.watchProject(project)
    }
  }

  private watchProject(project: RegisteredProject): void {
    try {
      const watcher = watch(project.root, (_eventType, filename) => {
        if (filename && filename !== BOARD_FILE) return
        const existing = this.timers.get(project.id)
        if (existing) clearTimeout(existing)
        const timer = setTimeout(() => {
          this.timers.delete(project.id)
          void this.handleChange(project)
        }, this.debounceMs)
        timer.unref?.()
        this.timers.set(project.id, timer)
      })
      watcher.on("error", () => {
        this.watchers.delete(project.id)
      })
      this.watchers.set(project.id, watcher)
    } catch {
      // Directory may be temporarily unavailable; manual reload still works.
    }
  }

  private async handleChange(project: RegisteredProject): Promise<void> {
    const result = await readBoardFile(project.root)
    if (!result.ok) return
    const rawHash = contentHash(result.json)
    if (rawHash === this.lastWrittenHash.get(project.id)) return

    let parsed: unknown
    try {
      parsed = JSON.parse(result.json)
    } catch {
      return
    }
    if (!isBoardLike(parsed)) return
    const normalized = scopeBoardToProject(normalizeBoard(parsed), projectKey(project.root, project.id), project.id)
    const etag = boardEtag(normalized)
    if (etag === this.lastEmittedEtag.get(project.id)) return

    this.lastWrittenHash.set(project.id, rawHash)
    this.lastEmittedEtag.set(project.id, etag)
    this.onChange({ projectID: project.id, board: normalized, etag })
  }

  close(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    for (const watcher of this.watchers.values()) watcher.close()
    this.watchers.clear()
  }
}
