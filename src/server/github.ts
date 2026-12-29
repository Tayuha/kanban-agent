import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { categories, createTask, slugify, tagsOf } from "../shared/board.ts"
import { safeExternalUrl } from "../shared/handoff.ts"
import type { Board, Task } from "../shared/types.ts"
import { isGitRepo } from "./git.ts"

const execFileAsync = promisify(execFile)
const GH_TIMEOUT_MS = 15_000
const GH_MAX_BUFFER = 2 * 1024 * 1024
const DEFAULT_ISSUE_LIMIT = 30
const MAX_ISSUE_LIMIT = 100

export type GitHubIssueState = "open" | "closed" | "all"

export type GitHubIssue = {
  number: number
  title: string
  url: string
  labels: string[]
  state: string
  assignees: string[]
}

export type GitHubAuthStatus = {
  available: boolean
  authenticated: boolean
  message?: string
}

export type GitHubErrorCode =
  | "gh_not_installed"
  | "gh_unauthenticated"
  | "gh_failed"
  | "invalid_output"

export class GitHubError extends Error {
  readonly code: GitHubErrorCode
  constructor(code: GitHubErrorCode, message: string) {
    super(message)
    this.name = "GitHubError"
    this.code = code
  }
}

export type GhExecResult = { stdout: string; stderr: string }

/** Injectable `gh` runner used by tests; production always calls `execFile("gh", ...)`. */
export type GhRunner = (args: string[], cwd: string) => Promise<GhExecResult>

export async function runGh(args: string[], cwd: string): Promise<GhExecResult> {
  const result = await execFileAsync("gh", args, {
    cwd,
    timeout: GH_TIMEOUT_MS,
    maxBuffer: GH_MAX_BUFFER,
    env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
  })
  return {
    stdout: String(result.stdout ?? ""),
    stderr: String(result.stderr ?? ""),
  }
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === "string" ? code : undefined
}

function errorDetail(error: unknown): string {
  if (typeof error !== "object" || error === null) return String(error)
  const record = error as { stderr?: unknown; stdout?: unknown; message?: unknown }
  const stderr = typeof record.stderr === "string" ? record.stderr.trim() : ""
  const stdout = typeof record.stdout === "string" ? record.stdout.trim() : ""
  if (stderr) return stderr
  if (stdout) return stdout
  if (typeof record.message === "string" && record.message.trim()) return record.message.trim()
  return "gh command failed"
}

export function normalizeIssueLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_ISSUE_LIMIT
  return Math.min(MAX_ISSUE_LIMIT, Math.max(1, Math.floor(value)))
}

export function normalizeIssueState(value: unknown): GitHubIssueState | undefined {
  return value === "open" || value === "closed" || value === "all" ? value : undefined
}

function normalizeLabel(raw: unknown): string | undefined {
  if (typeof raw === "string") return raw.trim() || undefined
  if (typeof raw === "object" && raw !== null) {
    const name = (raw as { name?: unknown }).name
    if (typeof name === "string" && name.trim()) return name.trim()
  }
  return undefined
}

function normalizeAssignee(raw: unknown): string | undefined {
  if (typeof raw === "string") return raw.trim() || undefined
  if (typeof raw === "object" && raw !== null) {
    const login = (raw as { login?: unknown }).login
    if (typeof login === "string" && login.trim()) return login.trim()
  }
  return undefined
}

/** Pure parser for `gh issue list --json number,title,url,labels,state,assignees`. */
export function parseGitHubIssues(raw: string): GitHubIssue[] {
  const trimmed = raw.trim()
  if (!trimmed) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new GitHubError("invalid_output", "GitHub CLI returned invalid JSON for issue list.")
  }
  if (!Array.isArray(parsed)) {
    throw new GitHubError("invalid_output", "GitHub CLI issue list response was not an array.")
  }
  const issues: GitHubIssue[] = []
  const seen = new Set<number>()
  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null) continue
    const record = entry as Record<string, unknown>
    const number = typeof record.number === "number" && Number.isInteger(record.number) && record.number > 0
      ? record.number
      : undefined
    const title = typeof record.title === "string" ? record.title.trim() : ""
    const url = safeExternalUrl(typeof record.url === "string" ? record.url : undefined)
    if (number === undefined || !title || !url || seen.has(number)) continue
    const labels = Array.isArray(record.labels)
      ? record.labels.map(normalizeLabel).filter((label): label is string => Boolean(label))
      : []
    const assignees = Array.isArray(record.assignees)
      ? record.assignees.map(normalizeAssignee).filter((login): login is string => Boolean(login))
      : []
    seen.add(number)
    issues.push({
      number,
      title,
      url,
      labels,
      state: typeof record.state === "string" ? record.state : "OPEN",
      assignees,
    })
  }
  return issues
}

/** Detects whether the `gh` CLI is installed and authenticated, never throwing. */
export async function checkGitHubAuth(
  projectRoot: string,
  options: { run?: GhRunner } = {},
): Promise<GitHubAuthStatus> {
  if (!(await isGitRepo(projectRoot))) {
    return { available: false, authenticated: false, message: "Project is not a git repository." }
  }
  const run = options.run ?? runGh
  try {
    await run(["auth", "status"], projectRoot)
    return { available: true, authenticated: true }
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return {
        available: false,
        authenticated: false,
        message: "GitHub CLI (gh) is not installed or not on PATH.",
      }
    }
    const detail = errorDetail(error)
    return {
      available: true,
      authenticated: false,
      message: detail || "Not authenticated with GitHub CLI. Run `gh auth login`.",
    }
  }
}

export async function listGitHubIssues(
  projectRoot: string,
  options: { limit?: number; state?: GitHubIssueState; run?: GhRunner } = {},
): Promise<GitHubIssue[]> {
  if (!(await isGitRepo(projectRoot))) {
    throw new GitHubError("gh_failed", "Project is not a git repository.")
  }
  const limit = normalizeIssueLimit(options.limit)
  const state = normalizeIssueState(options.state)
  const args = [
    "issue",
    "list",
    "--json",
    "number,title,url,labels,state,assignees",
    "--limit",
    String(limit),
  ]
  if (state) args.push("--state", state)
  const run = options.run ?? runGh
  try {
    const result = await run(args, projectRoot)
    return parseGitHubIssues(result.stdout)
  } catch (error) {
    if (error instanceof GitHubError) throw error
    if (errorCode(error) === "ENOENT") {
      throw new GitHubError("gh_not_installed", "GitHub CLI (gh) is not installed or not on PATH.")
    }
    const detail = errorDetail(error)
    if (/auth|login|not logged in|GH_TOKEN|authenticate/i.test(detail)) {
      throw new GitHubError("gh_unauthenticated", detail)
    }
    throw new GitHubError("gh_failed", detail)
  }
}

export function issueBranchName(issue: Pick<GitHubIssue, "number" | "title">): string {
  return `issue/${issue.number}-${slugify(issue.title) || "issue"}`
}

export function resolveBacklogCategory(board: Board, projectID: string): string | undefined {
  const columns = categories(board, projectID)
  const backlog = columns.find(
    (category) =>
      category.id.toLowerCase() === "backlog" ||
      category.name.trim().toLowerCase() === "backlog",
  )
  return (backlog ?? columns[0])?.id
}

function normalizeIssueUrl(url: string | undefined): string | undefined {
  const safe = safeExternalUrl(url)
  if (!safe) return undefined
  return safe.replace(/\/+$/, "")
}

export type GitHubImportProject = {
  id: string
  root: string
  name: string
}

export type GitHubImportResult = {
  board: Board
  imported: Task[]
  skipped: number
}

/**
 * Pure board transformation that imports GitHub issues into the backlog while
 * skipping any issue whose URL is already linked on an existing card.
 */
export function importGitHubIssues(
  board: Board,
  issues: readonly GitHubIssue[],
  project: GitHubImportProject,
  options: { categoryID?: string; now?: number } = {},
): GitHubImportResult {
  const categoryID = options.categoryID ?? resolveBacklogCategory(board, project.id)
  if (!categoryID) return { board, imported: [], skipped: issues.length }

  const knownUrls = new Set<string>()
  for (const task of board.tasks) {
    const url = normalizeIssueUrl(task.externalUrl)
    if (url) knownUrls.add(url)
  }
  const tagsByLabel = new Map<string, string>()
  for (const tag of tagsOf(board, project.id)) {
    tagsByLabel.set(tag.name.trim().toLowerCase(), tag.id)
  }

  let nextBoard = board
  const imported: Task[] = []
  let skipped = 0
  const baseNow = options.now ?? Date.now()

  for (const issue of issues) {
    const url = normalizeIssueUrl(issue.url)
    if (!url || knownUrls.has(url)) {
      skipped += 1
      continue
    }
    const tagIDs = [...new Set(issue.labels.map((label) => tagsByLabel.get(label.toLowerCase())).filter(
      (tagID): tagID is string => Boolean(tagID),
    ))]
    const assignee = issue.assignees[0]
    const notesLines = [`Imported from GitHub issue #${issue.number}.`, url]
    if (issue.labels.length > 0) notesLines.push(`Labels: ${issue.labels.join(", ")}`)
    if (issue.assignees.length > 0) notesLines.push(`Assignees: ${issue.assignees.join(", ")}`)
    const beforeIDs = new Set(nextBoard.tasks.map((task) => task.id))
    nextBoard = createTask(nextBoard, {
      title: `#${issue.number} ${issue.title}`,
      branch: issueBranchName(issue),
      projectID: project.id,
      projectRoot: project.root,
      projectName: project.name,
      categoryID,
      externalUrl: url,
      notes: notesLines.join("\n"),
      ...(assignee ? { assignee } : {}),
      ...(tagIDs.length > 0 ? { tagIDs } : {}),
      now: baseNow + imported.length,
    })
    const created = nextBoard.tasks.find((task) => !beforeIDs.has(task.id))
    if (created) imported.push(created)
    knownUrls.add(url)
  }

  return { board: nextBoard, imported, skipped }
}
