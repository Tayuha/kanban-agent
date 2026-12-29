import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, open, realpath, stat } from "node:fs/promises"
import { isAbsolute, join, relative, resolve } from "node:path"
import { promisify } from "node:util"
import { slugify, validateBranch } from "../shared/board.ts"
import { baseName } from "../shared/projects.ts"
import { normalizePath } from "../shared/status.ts"
import type { VcsDiff, VcsFile, VcsSummary, WorktreeMode } from "../shared/types.ts"

const execFileAsync = promisify(execFile)
const GIT_TIMEOUT_MS = 15_000
const GIT_MAX_BUFFER = 4 * 1024 * 1024
const DEFAULT_DIFF_MAX_BYTES = 200_000
const MAX_DIFF_LIMIT_BYTES = 5 * 1024 * 1024

export type GitErrorCode =
  | "not_git"
  | "invalid_branch"
  | "invalid_base"
  | "invalid_path"
  | "branch_exists"
  | "not_worktree"
  | "dirty"
  | "git_failed"

export class GitError extends Error {
  readonly code: GitErrorCode
  constructor(code: GitErrorCode, message: string) {
    super(message)
    this.name = "GitError"
    this.code = code
  }
}

export type BranchList = {
  isRepo: boolean
  branches: string[]
  base?: string
  current?: string
}

export type WorktreeEntry = {
  path: string
  head?: string
  branch?: string
  detached: boolean
  isMain: boolean
}

export type CreateWorktreeOptions = {
  branch: string
  baseBranch?: string
  mode: WorktreeMode
  dataDir: string
  worktreeBaseDir?: string
  attachExisting?: boolean
}

export type CreateWorktreeResult = {
  worktreePath: string
  branch: string
  mode: WorktreeMode
  baseBranch?: string
}

type GitExecResult = { stdout: string; stderr: string }

async function runGit(cwd: string, args: string[]): Promise<GitExecResult> {
  try {
    const result = await execFileAsync("git", args, {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    })
    return {
      stdout: String(result.stdout ?? ""),
      stderr: String(result.stderr ?? ""),
    }
  } catch (error) {
    const err = error as { stderr?: string; stdout?: string; message?: string }
    const detail = (err.stderr || err.stdout || err.message || "git command failed").trim()
    throw new GitError("git_failed", detail)
  }
}

export async function isGitRepo(directory: string): Promise<boolean> {
  try {
    const { stdout } = await runGit(directory, ["rev-parse", "--is-inside-work-tree"])
    return stdout.trim() === "true"
  } catch {
    return false
  }
}

function sanitizeRefName(ref: string): string {
  const trimmed = ref.trim()
  if (!trimmed || trimmed.startsWith("-") || /[\x00-\x1f\x7f\s]/.test(trimmed)) {
    throw new GitError("invalid_base", `Invalid base ref: ${ref}`)
  }
  return trimmed
}

function sanitizeBranchDirName(branch: string): string {
  const cleaned = branch
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
  return cleaned || "task"
}

function isContainedIn(child: string, parent: string): boolean {
  const rel = relative(parent, child)
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)
}

export async function listBranches(repoRoot: string): Promise<BranchList> {
  if (!(await isGitRepo(repoRoot))) {
    return { isRepo: false, branches: [] }
  }

  let current: string | undefined
  try {
    const res = await runGit(repoRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"])
    current = res.stdout.trim() || undefined
  } catch {
    current = undefined
  }

  let base: string | undefined
  try {
    const res = await runGit(repoRoot, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])
    const raw = res.stdout.trim()
    base = raw.startsWith("origin/") ? raw.slice("origin/".length) : raw || undefined
  } catch {
    base = undefined
  }

  let branches: string[] = []
  try {
    const res = await runGit(repoRoot, ["for-each-ref", "--format=%(refname:short)", "--count=200", "refs/heads"])
    branches = res.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
  } catch {
    branches = current ? [current] : []
  }

  if (!base) {
    if (branches.includes("main")) base = "main"
    else if (branches.includes("master")) base = "master"
    else base = current ?? branches[0]
  }
  if (base && !branches.includes(base)) branches.unshift(base)
  if (current && !branches.includes(current)) branches.unshift(current)

  return { isRepo: true, branches, base, current }
}

export async function listWorktrees(repoRoot: string): Promise<WorktreeEntry[]> {
  if (!(await isGitRepo(repoRoot))) return []
  const { stdout } = await runGit(repoRoot, ["worktree", "list", "--porcelain"])
  const entries: WorktreeEntry[] = []
  let current: Partial<WorktreeEntry> | undefined

  const flush = () => {
    if (!current?.path) return
    entries.push({
      path: current.path,
      head: current.head,
      branch: current.branch,
      detached: Boolean(current.detached),
      isMain: entries.length === 0,
    })
    current = undefined
  }

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    if (!line) {
      flush()
      continue
    }
    if (line.startsWith("worktree ")) {
      flush()
      current = { path: line.slice("worktree ".length), detached: false }
    } else if (current && line.startsWith("HEAD ")) {
      current.head = line.slice("HEAD ".length)
    } else if (current && line.startsWith("branch ")) {
      const ref = line.slice("branch ".length)
      current.branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref
    } else if (current && line === "detached") {
      current.detached = true
    }
  }
  flush()
  return entries
}

async function branchExists(repoRoot: string, branch: string): Promise<boolean> {
  try {
    await runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])
    return true
  } catch {
    return false
  }
}

async function verifyCommitRef(repoRoot: string, ref: string): Promise<void> {
  const safeRef = sanitizeRefName(ref)
  try {
    await runGit(repoRoot, ["rev-parse", "--verify", "--end-of-options", `${safeRef}^{commit}`])
  } catch {
    throw new GitError("invalid_base", `Base ref does not resolve to a commit: ${safeRef}`)
  }
}

export async function createWorktree(
  repoRoot: string,
  options: CreateWorktreeOptions,
): Promise<CreateWorktreeResult> {
  if (!(await isGitRepo(repoRoot))) {
    throw new GitError("not_git", "The project directory is not a git repository.")
  }

  const branch = options.branch.trim()
  const branchProblem = validateBranch(branch)
  if (branchProblem) {
    throw new GitError("invalid_branch", `Invalid git branch name (${branchProblem}): ${branch}`)
  }

  const baseBranch = options.baseBranch?.trim() || undefined
  if (baseBranch) {
    await verifyCommitRef(repoRoot, baseBranch)
  }

  const repoHash = createHash("sha256").update(normalizePath(repoRoot)).digest("hex").slice(0, 8)
  const repoSlug = slugify(baseName(repoRoot)) || "repo"
  const baseDir = resolve(
    options.worktreeBaseDir?.trim()
      ? join(options.worktreeBaseDir.trim(), `${repoSlug}-${repoHash}`)
      : join(options.dataDir, "worktrees", `${repoSlug}-${repoHash}`),
  )
  await mkdir(baseDir, { recursive: true })
  const canonicalBaseDir = await realpath(baseDir)

  const dirLeaf = sanitizeBranchDirName(branch)
  let target = resolve(canonicalBaseDir, dirLeaf)
  let attempt = 2
  while (existsSync(target) && attempt < 100) {
    target = resolve(canonicalBaseDir, `${dirLeaf}-${attempt}`)
    attempt += 1
  }
  if (!isContainedIn(target, canonicalBaseDir)) {
    throw new GitError("git_failed", "Resolved worktree target escaped the configured worktree base directory.")
  }

  if (options.mode === "detached") {
    const startPoint = baseBranch ?? "HEAD"
    await runGit(repoRoot, ["worktree", "add", "--detach", "--", target, startPoint])
    return {
      worktreePath: await realpath(target).catch(() => target),
      branch,
      mode: "detached",
      baseBranch,
    }
  }

  const exists = await branchExists(repoRoot, branch)
  if (exists && !options.attachExisting) {
    throw new GitError(
      "branch_exists",
      `Branch "${branch}" already exists. Choose a different branch name, attach the existing branch, or use detached mode.`,
    )
  }

  if (exists && options.attachExisting) {
    await runGit(repoRoot, ["worktree", "add", "--", target, branch])
  } else {
    const args = ["worktree", "add", "-b", branch, "--", target]
    if (baseBranch) args.push(baseBranch)
    await runGit(repoRoot, args)
  }

  return {
    worktreePath: await realpath(target).catch(() => target),
    branch,
    mode: "branch",
    baseBranch,
  }
}

export async function removeWorktree(
  repoRoot: string,
  worktreePath: string,
  force = false,
): Promise<void> {
  if (!(await isGitRepo(repoRoot))) {
    throw new GitError("not_git", "The project directory is not a git repository.")
  }

  const worktrees = await listWorktrees(repoRoot)
  const resolvedCandidate = await realpath(worktreePath).catch(() => resolve(worktreePath))
  const normalizedCandidate = normalizePath(resolvedCandidate)

  const matched = worktrees.find((entry) => {
    if (entry.isMain) return false
    return normalizePath(entry.path) === normalizedCandidate
  })

  if (!matched) {
    throw new GitError(
      "not_worktree",
      `Refusing to remove "${worktreePath}" because it is not a linked git worktree of this repository.`,
    )
  }

  const args = force
    ? ["worktree", "remove", "--force", "--", matched.path]
    : ["worktree", "remove", "--", matched.path]

  try {
    await runGit(repoRoot, args)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!force && /modified|untracked|contains|dirty|changes|locked|use --force/i.test(message)) {
      throw new GitError("dirty", message)
    }
    throw error
  }
}

function parseNumstatZ(output: string): Map<string, { additions: number; deletions: number }> {
  const map = new Map<string, { additions: number; deletions: number }>()
  const tokens = output.split("\0")
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (!token) continue
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(token)
    if (!match) continue
    const additions = match[1] === "-" ? 0 : Number(match[1])
    const deletions = match[2] === "-" ? 0 : Number(match[2])
    let filePath = match[3] ?? ""
    // Rename entry with -z has empty path after second tab followed by old\0new\0
    if (filePath === "" && i + 2 < tokens.length) {
      i += 2
      filePath = tokens[i] ?? ""
    }
    if (!filePath) continue
    const prev = map.get(filePath) ?? { additions: 0, deletions: 0 }
    map.set(filePath, {
      additions: prev.additions + additions,
      deletions: prev.deletions + deletions,
    })
  }
  return map
}

function parseNameStatusZ(stdout: string): Map<string, VcsFile["status"]> {
  const map = new Map<string, VcsFile["status"]>()
  const tokens = stdout.split("\0")
  for (let i = 0; i < tokens.length; i += 1) {
    const code = tokens[i]
    if (!code) continue
    const letter = code[0]
    let filePath = ""
    if ((letter === "R" || letter === "C") && i + 2 < tokens.length) {
      filePath = tokens[i + 2] ?? ""
      i += 2
    } else if (i + 1 < tokens.length) {
      filePath = tokens[i + 1] ?? ""
      i += 1
    }
    if (!filePath) continue
    let status: VcsFile["status"] = "modified"
    if (letter === "A") status = "added"
    else if (letter === "D") status = "deleted"
    map.set(filePath, status)
  }
  return map
}

async function refExists(directory: string, ref: string): Promise<boolean> {
  if (!ref || ref.startsWith("-") || /\s/.test(ref)) return false
  try {
    await runGit(directory, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])
    return true
  } catch {
    return false
  }
}

export async function getVcsChanges(
  directory: string,
  options?: { branch?: string; baseBranch?: string },
): Promise<VcsSummary | undefined> {
  if (!directory || !(await isGitRepo(directory))) return undefined
  try {
    const [statusRes, unstagedRes, stagedRes, branchRes, baseRes] = await Promise.all([
      runGit(directory, ["status", "--porcelain=v1", "-z", "-uall"]),
      runGit(directory, ["diff", "--numstat", "-z"]),
      runGit(directory, ["diff", "--cached", "--numstat", "-z"]),
      runGit(directory, ["branch", "--show-current"]).catch(() => ({ stdout: "", stderr: "" })),
      runGit(directory, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]).catch(() => ({
        stdout: "",
        stderr: "",
      })),
    ])

    const currentBranch = branchRes.stdout.trim() || undefined
    const rawBase = baseRes.stdout.trim()
    const detectedBase = rawBase.startsWith("origin/") ? rawBase.slice("origin/".length) : rawBase || undefined
    const requestedBranch = options?.branch?.trim() || undefined
    const effectiveBase = options?.baseBranch?.trim() || detectedBase || "main"

    const hasRequestedBranch =
      requestedBranch && requestedBranch !== effectiveBase
        ? (await refExists(directory, requestedBranch)) && (await refExists(directory, effectiveBase))
        : false

    // Include working-tree changes only when viewing the same branch (or when no specific branch was requested).
    const includeWorkingTree = !requestedBranch || !hasRequestedBranch || currentBranch === requestedBranch

    const filesByPath = new Map<string, VcsFile>()

    if (hasRequestedBranch && requestedBranch) {
      const range = `${effectiveBase}...${requestedBranch}`
      const [committedStatsRes, committedStatusRes] = await Promise.all([
        runGit(directory, ["diff", "--numstat", "-z", range, "--"]).catch(() => ({ stdout: "", stderr: "" })),
        runGit(directory, ["diff", "--name-status", "-z", range, "--"]).catch(() => ({ stdout: "", stderr: "" })),
      ])
      const committedStats = parseNumstatZ(committedStatsRes.stdout)
      const committedStatuses = parseNameStatusZ(committedStatusRes.stdout)
      const allPaths = new Set([...committedStatuses.keys(), ...committedStats.keys()])
      for (const filePath of allPaths) {
        const delta = committedStats.get(filePath) ?? { additions: 0, deletions: 0 }
        filesByPath.set(filePath, {
          file: filePath,
          status: committedStatuses.get(filePath) ?? "modified",
          additions: delta.additions,
          deletions: delta.deletions,
        })
      }
    }

    if (includeWorkingTree) {
      const stats = new Map<string, { additions: number; deletions: number }>()
      for (const source of [parseNumstatZ(unstagedRes.stdout), parseNumstatZ(stagedRes.stdout)]) {
        for (const [file, delta] of source) {
          const prev = stats.get(file) ?? { additions: 0, deletions: 0 }
          stats.set(file, {
            additions: prev.additions + delta.additions,
            deletions: prev.deletions + delta.deletions,
          })
        }
      }

      const tokens = statusRes.stdout.split("\0")
      for (let i = 0; i < tokens.length; i += 1) {
        const entry = tokens[i]
        if (!entry || entry.length < 4) continue
        const xy = entry.slice(0, 2)
        const filePath = entry.slice(3)
        if ((xy[0] === "R" || xy[0] === "C") && i + 1 < tokens.length) {
          i += 1
        }
        if (!filePath) continue
        let status: VcsFile["status"] = "modified"
        if (xy === "??") status = "untracked"
        else if (xy.includes("A")) status = "added"
        else if (xy.includes("D")) status = "deleted"
        const delta = stats.get(filePath) ?? { additions: 0, deletions: 0 }
        const existing = filesByPath.get(filePath)
        filesByPath.set(filePath, {
          file: filePath,
          status: existing ? existing.status : status,
          additions: (existing?.additions ?? 0) + delta.additions,
          deletions: (existing?.deletions ?? 0) + delta.deletions,
        })
      }
    }

    const files = [...filesByPath.values()]
    return {
      branch: hasRequestedBranch ? requestedBranch : currentBranch,
      base: effectiveBase || detectedBase,
      files,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    }
  } catch {
    return undefined
  }
}

export type GetVcsDiffOptions = {
  file?: string
  maxBytes?: number
}

function sanitizeDiffPath(file: string): string {
  const trimmed = file.trim()
  if (!trimmed || trimmed.length > 2048 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new GitError("invalid_path", "Invalid file path.")
  }
  if (isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith("\\\\") || trimmed.startsWith("//")) {
    throw new GitError("invalid_path", "File path must be relative to the repository root.")
  }
  const normalized = trimmed.replace(/\\/g, "/")
  const segments = normalized.split("/")
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new GitError("invalid_path", "File path escapes the repository root.")
  }
  return normalized
}

function truncateUtf8(text: string, maxBytes: number): { diff: string; truncated: boolean } {
  const buffer = Buffer.from(text, "utf8")
  if (buffer.length <= maxBytes) return { diff: text, truncated: false }
  let end = maxBytes
  while (end > 0 && (buffer[end]! & 0xc0) === 0x80) end -= 1
  return { diff: buffer.subarray(0, end).toString("utf8"), truncated: true }
}

function looksBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 8000))
  return sample.includes(0)
}

async function buildUntrackedPreview(
  directory: string,
  file: string,
  limitBytes: number,
): Promise<{ text: string; truncated: boolean } | undefined> {
  const canonicalDir = await realpath(directory).catch(() => resolve(directory))
  const candidate = resolve(canonicalDir, file)
  if (!isContainedIn(candidate, canonicalDir)) {
    throw new GitError("invalid_path", "File path escapes the repository root.")
  }
  const canonicalTarget = await realpath(candidate).catch(() => undefined)
  if (!canonicalTarget) return undefined
  if (!isContainedIn(canonicalTarget, canonicalDir)) {
    throw new GitError("invalid_path", "File path escapes the repository root.")
  }
  const info = await stat(canonicalTarget)
  if (!info.isFile()) return undefined

  const readLimit = Math.max(1, limitBytes)
  const toRead = Math.min(info.size, readLimit + 1)
  const handle = await open(canonicalTarget, "r")
  let buffer: Buffer
  try {
    const raw = Buffer.alloc(toRead)
    const { bytesRead } = await handle.read(raw, 0, toRead, 0)
    buffer = raw.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }

  const truncated = info.size > readLimit || buffer.length > readLimit
  if (looksBinary(buffer)) {
    return {
      text: `diff --git a/${file} b/${file}\nnew file mode 100644\nBinary file not shown.\n`,
      truncated,
    }
  }

  const content = buffer.subarray(0, Math.min(buffer.length, readLimit)).toString("utf8")
  const lines = content.split(/\r?\n/)
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop()
  const hunk = lines.length > 0 ? `@@ -0,0 +1,${lines.length} @@` : "@@ -0,0 +0,0 @@"
  const header = `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n${hunk}\n`
  const body = lines.length > 0 ? `${lines.map((line) => `+${line}`).join("\n")}\n` : ""
  return { text: `${header}${body}`, truncated }
}

export async function getVcsDiff(directory: string, options: GetVcsDiffOptions = {}): Promise<VcsDiff> {
  if (!directory || !(await isGitRepo(directory))) {
    throw new GitError("not_git", "The target directory is not a git repository.")
  }

  const file = options.file !== undefined && options.file.trim() !== "" ? sanitizeDiffPath(options.file) : undefined
  const requestedMax = options.maxBytes
  const maxBytes =
    typeof requestedMax === "number" && Number.isFinite(requestedMax) && requestedMax > 0
      ? Math.min(Math.max(1, Math.floor(requestedMax)), MAX_DIFF_LIMIT_BYTES)
      : DEFAULT_DIFF_MAX_BYTES

  const { stdout } = await runGit(directory, ["diff", "--no-color", "--", ...(file ? [file] : [])])
  let raw = stdout
  let untracked = false
  let previewTruncated = false

  if (file) {
    if (!raw.trim()) {
      const listed = await runGit(directory, ["ls-files", "--others", "--exclude-standard", "--", file]).catch(() => ({
        stdout: "",
        stderr: "",
      }))
      if (listed.stdout.trim()) {
        untracked = true
        const preview = await buildUntrackedPreview(directory, file, maxBytes)
        if (preview) {
          raw = preview.text
          previewTruncated = preview.truncated
        }
      }
    }
  } else {
    const listed = await runGit(directory, ["ls-files", "--others", "--exclude-standard", "-z"]).catch(() => ({
      stdout: "",
      stderr: "",
    }))
    const untrackedFiles = listed.stdout
      .split("\0")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .slice(0, 100)
    if (untrackedFiles.length > 0) {
      const currentBytes = Buffer.byteLength(raw, "utf8")
      if (currentBytes < maxBytes) {
        let remaining = maxBytes - currentBytes
        let extra = ""
        for (const candidate of untrackedFiles) {
          if (remaining <= 0) break
          let safeFile: string
          try {
            safeFile = sanitizeDiffPath(candidate)
          } catch {
            continue
          }
          const preview = await buildUntrackedPreview(directory, safeFile, remaining).catch(() => undefined)
          if (!preview) continue
          untracked = true
          previewTruncated = previewTruncated || preview.truncated
          const bytes = Buffer.byteLength(preview.text, "utf8")
          if (bytes <= remaining) {
            extra += preview.text
            remaining -= bytes
          } else {
            extra += truncateUtf8(preview.text, remaining).diff
            previewTruncated = true
            remaining = 0
          }
        }
        raw += extra
      }
    }
  }

  const bounded = truncateUtf8(raw, maxBytes)
  const diff = bounded.diff
  return {
    ...(file ? { file } : {}),
    diff,
    truncated: bounded.truncated || previewTruncated,
    bytes: Buffer.byteLength(diff, "utf8"),
    maxBytes,
    ...(untracked ? { untracked: true } : {}),
  }
}
