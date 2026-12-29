import { readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import { defaultBoard, isBoardLike, normalizeBoard, slugify } from "../shared/board.ts"
import {
  remapImportedBoard,
  type ImportMode,
  type RemapImportedBoardResult,
} from "../shared/boards.ts"
import type { Board, RegisteredProject } from "../shared/types.ts"
import {
  MAX_BOARD_BYTES,
  readBoardFile,
  scopeProjectBoard,
  writeBoardFile,
} from "./board-file.ts"

export type SyncErrorCode =
  | "sync_not_configured"
  | "sync_dir_invalid"
  | "sync_file_not_found"
  | "sync_file_invalid"
  | "sync_write_failed"
  | "board_invalid"
  | "board_unreadable"
  | "invalid_mode"
  | "backup_failed"
  | "write_failed"

export class SyncError extends Error {
  readonly code: SyncErrorCode
  readonly status: number

  constructor(message: string, code: SyncErrorCode, status: number) {
    super(message)
    this.name = "SyncError"
    this.code = code
    this.status = status
  }
}

export type SyncPushResult = {
  ok: true
  projectID: string
  syncDir: string
  fileName: string
  path: string
  bytes: number
  tasks: number
  updatedAt: number
}

export type SyncPullResult = {
  ok: true
  projectID: string
  mode: ImportMode
  syncDir: string
  fileName: string
  sourcePath: string
  path: string
  backupPath: string
  board: Board
  remappedFrom: RemapImportedBoardResult["remappedFrom"]
  stats: RemapImportedBoardResult["stats"]
  updatedAt: number
}

/** Deterministic file name shared by push/pull on every OS. */
export function syncBoardFileName(project: Pick<RegisteredProject, "id" | "name">): string {
  const slug = slugify(project.name) || slugify(project.id) || "project"
  return `${slug}-board.json`
}

async function resolveSyncDirectory(syncDir: string | undefined): Promise<string> {
  const trimmed = syncDir?.trim()
  if (!trimmed) {
    throw new SyncError(
      "Sync folder is not configured. Set syncDir in Settings or update Prefs first.",
      "sync_not_configured",
      400,
    )
  }
  if (!isAbsolute(trimmed)) {
    throw new SyncError("Sync folder must be an absolute path.", "sync_dir_invalid", 400)
  }
  const info = await stat(trimmed).catch(() => undefined)
  if (!info?.isDirectory()) {
    throw new SyncError(`Sync folder does not exist or is not a directory: ${trimmed}`, "sync_dir_invalid", 400)
  }
  return trimmed
}

async function readLocalBoard(project: RegisteredProject): Promise<{ board: Board; exists: boolean }> {
  const result = await readBoardFile(project.root)
  if (!result.ok) {
    if (result.code === "not_found") {
      return { board: defaultBoard(), exists: false }
    }
    throw new SyncError(
      result.message,
      result.code === "invalid" ? "board_invalid" : "board_unreadable",
      result.code === "invalid" ? 422 : 500,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(result.json)
  } catch {
    throw new SyncError("kanban-board.json contains invalid JSON.", "board_invalid", 422)
  }
  if (!isBoardLike(parsed)) {
    throw new SyncError(
      "kanban-board.json does not have a valid board shape.",
      "board_invalid",
      422,
    )
  }
  return { board: scopeProjectBoard(parsed, project), exists: true }
}

async function writeSyncFile(path: string, json: string): Promise<void> {
  if (Buffer.byteLength(json, "utf8") > MAX_BOARD_BYTES) {
    throw new SyncError("Board snapshot exceeds the 5 MB sync limit.", "sync_write_failed", 400)
  }
  const temporary = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`
  try {
    await writeFile(temporary, json, "utf8")
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    const message = error instanceof Error ? error.message : String(error)
    throw new SyncError(`Could not write synced board: ${message}`, "sync_write_failed", 500)
  }
}

/** Writes a project's current board atomically to `<syncDir>/<slug>-board.json`. */
export async function pushBoardToSync(
  project: RegisteredProject,
  syncDir: string | undefined,
): Promise<SyncPushResult> {
  const directory = await resolveSyncDirectory(syncDir)
  const local = await readLocalBoard(project)
  const json = JSON.stringify(local.board, null, 2) + "\n"
  const fileName = syncBoardFileName(project)
  const path = join(directory, fileName)
  await writeSyncFile(path, json)
  return {
    ok: true,
    projectID: project.id,
    syncDir: directory,
    fileName,
    path,
    bytes: Buffer.byteLength(json, "utf8"),
    tasks: local.board.tasks.length,
    updatedAt: Date.now(),
  }
}

/**
 * Reads `<syncDir>/<slug>-board.json`, backs up the local board, remaps paths/IDs
 * across OSes/projects, and applies it with merge or replace semantics.
 */
export async function pullBoardFromSync(
  project: RegisteredProject,
  syncDir: string | undefined,
  mode: ImportMode = "merge",
): Promise<SyncPullResult> {
  if (mode !== "merge" && mode !== "replace") {
    throw new SyncError("mode must be 'merge' or 'replace'.", "invalid_mode", 400)
  }
  const directory = await resolveSyncDirectory(syncDir)
  const fileName = syncBoardFileName(project)
  const sourcePath = join(directory, fileName)

  const info = await stat(sourcePath).catch(() => undefined)
  if (!info?.isFile()) {
    throw new SyncError(`Synced board not found: ${sourcePath}`, "sync_file_not_found", 404)
  }
  if (info.size > MAX_BOARD_BYTES) {
    throw new SyncError("Synced board exceeds the 5 MB board limit.", "sync_file_invalid", 422)
  }

  let raw: string
  try {
    raw = await readFile(sourcePath, "utf8")
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new SyncError(`Could not read synced board: ${message}`, "sync_file_invalid", 500)
  }
  if (Buffer.byteLength(raw, "utf8") > MAX_BOARD_BYTES) {
    throw new SyncError("Synced board exceeds the 5 MB board limit.", "sync_file_invalid", 422)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new SyncError("Synced board contains invalid JSON.", "sync_file_invalid", 422)
  }
  if (!isBoardLike(parsed)) {
    throw new SyncError(
      "Synced file is not a valid kanban board snapshot.",
      "sync_file_invalid",
      422,
    )
  }

  const local = await readLocalBoard(project)
  const remapped = remapImportedBoard(
    normalizeBoard(parsed),
    { id: project.id, root: project.root, name: project.name },
    { mode, currentBoard: local.board },
  )

  const backup = await writeBoardFile(
    project.root,
    JSON.stringify(local.board, null, 2) + "\n",
    "backup",
  )
  if (!backup.ok) {
    throw new SyncError(`Could not create local backup: ${backup.message}`, "backup_failed", 500)
  }

  const written = await writeBoardFile(
    project.root,
    JSON.stringify(remapped.board, null, 2) + "\n",
    "board",
  )
  if (!written.ok) {
    throw new SyncError(
      written.message,
      written.code === "invalid" ? "board_invalid" : "write_failed",
      written.code === "invalid" ? 400 : 500,
    )
  }

  return {
    ok: true,
    projectID: project.id,
    mode,
    syncDir: directory,
    fileName,
    sourcePath,
    path: written.path,
    backupPath: backup.path,
    board: remapped.board,
    remappedFrom: remapped.remappedFrom,
    stats: remapped.stats,
    updatedAt: Date.now(),
  }
}
