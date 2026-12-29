import { execFile } from "node:child_process"
import { existsSync, realpathSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join, resolve } from "node:path"
import { promisify } from "node:util"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
import {
  createWorktree,
  getVcsChanges,
  GitError,
  isGitRepo,
  listBranches,
  listWorktrees,
  removeWorktree,
} from "./git.ts"

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []
let originalGitCeiling: string | undefined

function withTmpdirCeiling(existing?: string): string {
  const dirs = new Set<string>(existing ? existing.split(delimiter).filter(Boolean) : [])
  const tempRoot = tmpdir()
  dirs.add(resolve(tempRoot))
  try {
    dirs.add(realpathSync(tempRoot))
  } catch {
    // Ignore realpath failures on virtual temp directories
  }
  return [...dirs].join(delimiter)
}

beforeAll(() => {
  originalGitCeiling = process.env.GIT_CEILING_DIRECTORIES
  // Prevent parent .git repositories above the OS temp directory (e.g. ~/.git) from matching temp dirs
  process.env.GIT_CEILING_DIRECTORIES = withTmpdirCeiling(originalGitCeiling)
})

afterAll(() => {
  if (originalGitCeiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES
  else process.env.GIT_CEILING_DIRECTORIES = originalGitCeiling
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function initRepo(): Promise<string> {
  const repo = await makeTempDir("ka-git-repo-")
  await execFileAsync("git", ["init", "-b", "main"], { cwd: repo })
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: repo })
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd: repo })
  await writeFile(join(repo, "README.md"), "hello\n", "utf8")
  await execFileAsync("git", ["add", "README.md"], { cwd: repo })
  await execFileAsync("git", ["commit", "-m", "initial"], { cwd: repo })
  return repo
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe("git service", () => {
  it("handles non-git directories gracefully", async () => {
    const dir = await makeTempDir("ka-nongit-")
    expect(await isGitRepo(dir)).toBe(false)
    expect(await listBranches(dir)).toEqual({ isRepo: false, branches: [] })
    expect(await getVcsChanges(dir)).toBeUndefined()
    await expect(
      createWorktree(dir, { branch: "feature/x", mode: "branch", dataDir: dir }),
    ).rejects.toMatchObject({ code: "not_git" })
  })

  it("creates a real branch worktree, protects dirty removal, supports force removal, and preserves branch", async () => {
    const repo = await initRepo()
    const dataDir = await makeTempDir("ka-data-")

    const branches = await listBranches(repo)
    expect(branches.isRepo).toBe(true)
    expect(branches.base).toBe("main")
    expect(branches.branches).toContain("main")

    const created = await createWorktree(repo, {
      branch: "feature/test-branch",
      baseBranch: "main",
      mode: "branch",
      dataDir,
    })
    expect(created.mode).toBe("branch")
    expect(existsSync(created.worktreePath)).toBe(true)

    const trees = await listWorktrees(repo)
    expect(trees.some((t) => !t.isMain && t.branch === "feature/test-branch")).toBe(true)

    // Duplicate branch creation fails unless attachExisting is true
    await expect(
      createWorktree(repo, { branch: "feature/test-branch", mode: "branch", dataDir }),
    ).rejects.toMatchObject({ code: "branch_exists" })

    // Dirty worktree refuses safe remove
    await writeFile(join(created.worktreePath, "README.md"), "modified line\n", "utf8")
    await writeFile(join(created.worktreePath, "untracked.txt"), "new\n", "utf8")

    const changes = await getVcsChanges(created.worktreePath)
    expect(changes?.branch).toBe("feature/test-branch")
    expect(changes?.files.some((f) => f.file === "README.md" && f.status === "modified")).toBe(true)
    expect(changes?.files.some((f) => f.file === "untracked.txt" && f.status === "untracked")).toBe(true)
    expect((changes?.additions ?? 0) >= 1).toBe(true)

    let caught: unknown
    try {
      await removeWorktree(repo, created.worktreePath, false)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(GitError)
    expect((caught as GitError).code).toBe("dirty")
    expect(existsSync(created.worktreePath)).toBe(true)

    // Force remove deletes worktree while preserving branch
    await removeWorktree(repo, created.worktreePath, true)
    expect(existsSync(created.worktreePath)).toBe(false)

    const { stdout } = await execFileAsync("git", ["branch", "--list", "feature/test-branch"], { cwd: repo })
    expect(stdout.trim()).toContain("feature/test-branch")

    // Refuses removing the main repo path
    await expect(removeWorktree(repo, repo, true)).rejects.toMatchObject({ code: "not_worktree" })
  })

  it("supports detached worktrees and attaching an existing branch", async () => {
    const repo = await initRepo()
    const dataDir = await makeTempDir("ka-data-")

    const detached = await createWorktree(repo, {
      branch: "feature/detached-demo",
      baseBranch: "main",
      mode: "detached",
      dataDir,
    })
    expect(detached.mode).toBe("detached")
    const trees = await listWorktrees(repo)
    expect(trees.some((t) => !t.isMain && t.detached)).toBe(true)
    await removeWorktree(repo, detached.worktreePath, false)

    await execFileAsync("git", ["branch", "feature/existing"], { cwd: repo })
    const attached = await createWorktree(repo, {
      branch: "feature/existing",
      mode: "branch",
      dataDir,
      attachExisting: true,
    })
    expect(existsSync(attached.worktreePath)).toBe(true)
    await removeWorktree(repo, attached.worktreePath, false)
  })
})
