import { execFile } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { afterEach, describe, expect, it } from "vitest"
import { defaultBoard } from "../shared/board.ts"
import type { Board } from "../shared/types.ts"
import {
  checkGitHubAuth,
  GitHubError,
  importGitHubIssues,
  issueBranchName,
  listGitHubIssues,
  parseGitHubIssues,
  type GhRunner,
  type GitHubIssue,
} from "./github.ts"

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function initRepo(): Promise<string> {
  const repo = await makeTempDir("ka-gh-repo-")
  await execFileAsync("git", ["init", "-b", "main"], { cwd: repo })
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: repo })
  await execFileAsync("git", ["config", "user.name", "Test User"], { cwd: repo })
  return repo
}

function enoent(): NodeJS.ErrnoException {
  return Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" })
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe("GitHub issue import", () => {
  it("parses gh issue list JSON safely and normalizes labels/assignees", () => {
    const issues = parseGitHubIssues(
      JSON.stringify([
        {
          number: 12,
          title: "Fix login redirect",
          url: "https://github.com/owner/repo/issues/12",
          labels: [{ name: "bug" }, { name: "  " }, "ux"],
          state: "OPEN",
          assignees: [{ login: "alice" }, { login: "" }],
        },
        {
          number: 12,
          title: "Duplicate number",
          url: "https://github.com/owner/repo/issues/12",
        },
        {
          number: 13,
          title: "Unsafe url",
          url: "javascript:alert(1)",
        },
        { number: 14, title: "Feature", url: "https://github.com/owner/repo/issues/14" },
      ]),
    )

    expect(issues).toHaveLength(2)
    expect(issues[0]).toEqual({
      number: 12,
      title: "Fix login redirect",
      url: "https://github.com/owner/repo/issues/12",
      labels: ["bug", "ux"],
      state: "OPEN",
      assignees: ["alice"],
    })
    expect(issues[1]).toMatchObject({ number: 14, labels: [], assignees: [] })
  })

  it("calls gh via execFile with the expected arguments and handles missing gh", async () => {
    const repo = await initRepo()
    const calls: { args: string[]; cwd: string }[] = []
    const run: GhRunner = async (args, cwd) => {
      calls.push({ args, cwd })
      return {
        stdout: JSON.stringify([
          {
            number: 7,
            title: "Add CSV export",
            url: "https://github.com/owner/repo/issues/7",
            labels: [{ name: "feature" }],
            state: "OPEN",
            assignees: [{ login: "bob" }],
          },
        ]),
        stderr: "",
      }
    }

    const issues = await listGitHubIssues(repo, { limit: 5, state: "all", run })
    expect(issues).toHaveLength(1)
    expect(issues[0]!.number).toBe(7)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.cwd).toBe(repo)
    expect(calls[0]!.args).toEqual([
      "issue",
      "list",
      "--json",
      "number,title,url,labels,state,assignees",
      "--limit",
      "5",
      "--state",
      "all",
    ])

    await expect(listGitHubIssues(repo, { run: async () => Promise.reject(enoent()) })).rejects.toMatchObject({
      code: "gh_not_installed",
    })

    const nongit = await makeTempDir("ka-gh-nongit-")
    await expect(listGitHubIssues(nongit)).rejects.toBeInstanceOf(GitHubError)
  })

  it("degrades gracefully when gh is unavailable or unauthenticated", async () => {
    const repo = await initRepo()

    expect(await checkGitHubAuth(repo, { run: async () => Promise.reject(enoent()) })).toEqual({
      available: false,
      authenticated: false,
      message: "GitHub CLI (gh) is not installed or not on PATH.",
    })

    expect(
      await checkGitHubAuth(repo, {
        run: async () => Promise.reject(new Error("You are not logged into any GitHub hosts.")),
      }),
    ).toMatchObject({ available: true, authenticated: false })

    expect(
      await checkGitHubAuth(repo, { run: async () => ({ stdout: "Logged in", stderr: "" }) }),
    ).toEqual({ available: true, authenticated: true })

    const nongit = await makeTempDir("ka-gh-nongit-")
    expect(await checkGitHubAuth(nongit)).toMatchObject({ available: false, authenticated: false })
  })

  it("suggests issue/<n>-<slug> branch names", () => {
    expect(issueBranchName({ number: 42, title: "Fix: Login Redirect!" })).toBe(
      "issue/42-fix-login-redirect",
    )
    expect(issueBranchName({ number: 9, title: "???" })).toBe("issue/9-issue")
  })

  it("imports issues into backlog, maps labels to tags, and skips duplicate externalUrl", () => {
    const base = defaultBoard()
    const board: Board = {
      ...base,
      tags: [{ id: "tag_bug", name: "Bug", color: "#d05c5c" }],
      categories: [
        { id: "backlog", name: "Backlog", color: "#5b8def", position: 0 },
        { id: "todo", name: "Todo", color: "#c47f2c", position: 1 },
        { id: "done", name: "Done", color: "#2f9e6e", position: 2 },
      ],
      tasks: [
        {
          id: "task_existing",
          title: "Existing issue card",
          projectID: "proj_1",
          projectRoot: "/repo",
          projectName: "Repo",
          branch: "issue/1-existing",
          categoryID: "backlog",
          position: 0,
          externalUrl: "https://github.com/owner/repo/issues/1",
          createdAt: 1,
          updatedAt: 1,
          archived: false,
        },
      ],
    }

    const issues: GitHubIssue[] = [
      {
        number: 1,
        title: "Already imported",
        url: "https://github.com/owner/repo/issues/1",
        labels: [],
        state: "OPEN",
        assignees: [],
      },
      {
        number: 2,
        title: "Fix Save Button",
        url: "https://github.com/owner/repo/issues/2",
        labels: ["bug", "unknown"],
        state: "OPEN",
        assignees: ["alice"],
      },
      {
        number: 2,
        title: "Duplicate in input",
        url: "https://github.com/owner/repo/issues/2",
        labels: [],
        state: "OPEN",
        assignees: [],
      },
    ]

    const result = importGitHubIssues(
      board,
      issues,
      { id: "proj_1", root: "/repo", name: "Repo" },
      { now: 1234 },
    )

    expect(result.imported).toHaveLength(1)
    expect(result.skipped).toBe(2)
    expect(result.board.tasks).toHaveLength(2)
    const created = result.imported[0]!
    expect(created).toMatchObject({
      title: "#2 Fix Save Button",
      branch: "issue/2-fix-save-button",
      categoryID: "backlog",
      externalUrl: "https://github.com/owner/repo/issues/2",
      assignee: "alice",
      tagIDs: ["tag_bug"],
      position: 1,
    })
    expect(created.notes).toContain("https://github.com/owner/repo/issues/2")
    expect(created.notes).toContain("Labels: bug, unknown")
  })
})
