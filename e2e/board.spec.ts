import { execFile, spawn, type ChildProcess } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { expect, test } from "@playwright/test"

const execFileAsync = promisify(execFile)

async function startServerProcess(configDir: string, dataDir: string): Promise<{
  proc: ChildProcess
  url: string
  authUrl: string
  token: string
}> {
  const proc = spawn(process.execPath, ["dist/server/cli.js", "serve", "--port", "0", "--no-open"], {
    env: {
      ...process.env,
      KANBAN_AGENT_CONFIG_DIR: configDir,
      KANBAN_AGENT_DATA_DIR: dataDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  })

  let output = ""
  const authUrl = await new Promise<string>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      rejectPromise(new Error(`Timed out waiting for server startup. Output:\n${output}`))
    }, 10_000)

    const onData = (chunk: Buffer) => {
      output += chunk.toString("utf8")
      const match = /Open in browser:\s*(http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+)/.exec(output)
      if (match?.[1]) {
        clearTimeout(timer)
        resolvePromise(match[1])
      }
    }
    proc.stdout.on("data", onData)
    proc.stderr.on("data", onData)
    proc.once("exit", (code) => {
      clearTimeout(timer)
      rejectPromise(new Error(`Server exited early with code ${code}. Output:\n${output}`))
    })
  })

  const parsed = new URL(authUrl)
  const token = parsed.searchParams.get("token") ?? ""
  return { proc, url: parsed.origin, authUrl, token }
}

test("full browser workflow: project register, real worktree, move, SSE live agent, disk watch, delete", async ({
  page,
}) => {
  const configDir = await mkdtemp(join(tmpdir(), "ka-e2e-cfg-"))
  const dataDir = await mkdtemp(join(tmpdir(), "ka-e2e-data-"))
  const repo = await mkdtemp(join(tmpdir(), "ka-e2e-repo-"))

  await execFileAsync("git", ["init", "-b", "main"], { cwd: repo })
  await execFileAsync("git", ["config", "user.email", "e2e@example.com"], { cwd: repo })
  await execFileAsync("git", ["config", "user.name", "E2E"], { cwd: repo })
  await writeFile(join(repo, "README.md"), "# E2E Repo\n", "utf8")
  await execFileAsync("git", ["add", "README.md"], { cwd: repo })
  await execFileAsync("git", ["commit", "-m", "initial"], { cwd: repo })

  const server = await startServerProcess(configDir, dataDir)
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text())
  })
  page.on("pageerror", (error) => pageErrors.push(error.message))

  try {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(server.authUrl, { waitUntil: "networkidle" })
    // Token query param stripped after redirect
    expect(page.url()).toBe(`${server.url}/`)
    await expect(page.getByText("Kanban Agent").first()).toBeVisible()
    await expect(page.getByText("Live")).toBeVisible()

    // Register temp git repo via Project Manager UI
    await page.getByRole("button", { name: "Add project" }).click()
    await page.getByLabel("Local directory path").fill(repo)
    const projectsDialog = page.getByRole("dialog", { name: "Projects" })
    await projectsDialog.getByRole("button", { name: "Add project" }).click()
    await expect(projectsDialog.getByText("Git repo")).toBeVisible()
    await projectsDialog.getByRole("button", { name: "Close" }).first().click()

    // Create task with real git branch worktree
    await page.getByRole("button", { name: "New task" }).first().click()
    await page.getByLabel("Title").fill("E2E feature card")
    await page.getByLabel("Branch name").fill("feature/e2e-test")
    await page.getByLabel("Harness / agent").fill("claude")
    await page.getByLabel("Prompt").fill("Build the E2E test flow")
    await page.getByRole("button", { name: "Create task" }).click()

    const card = page.locator(".kb-card", { hasText: "E2E feature card" })
    await expect(card).toBeVisible()
    await expect(card).toContainText("feature/e2e-test")
    await expect(card).toContainText("claude")

    // Verify real git branch and worktree directory exist on disk
    const boardPath = join(repo, "kanban-board.json")
    const savedBoard = JSON.parse(await readFile(boardPath, "utf8")) as {
      tasks: { id: string; categoryID: string; worktreePath: string; title: string }[]
    }
    expect(savedBoard.tasks).toHaveLength(1)
    const createdTask = savedBoard.tasks[0]!
    expect(createdTask.worktreePath).toBeTruthy()
    expect(existsSync(createdTask.worktreePath)).toBe(true)

    const { stdout: branchList } = await execFileAsync("git", ["branch", "--list", "feature/e2e-test"], {
      cwd: repo,
    })
    expect(branchList.trim()).toContain("feature/e2e-test")

    // Select card & move to next column via Shift+ArrowRight
    await card.click()
    await expect(page.locator("aside.kb-drawer")).toBeVisible()
    await page.keyboard.press("Escape") // clear? wait Esc closes drawer first! Let's re-select card and press Shift+ArrowRight.
    await card.click()
    await page.locator(".kb-topbar").click({ position: { x: 20, y: 10 } })
    await card.focus()
    await page.keyboard.press("Shift+ArrowRight")

    await expect
      .poll(async () => {
        const json = JSON.parse(await readFile(boardPath, "utf8")) as { tasks: { categoryID: string }[] }
        return json.tasks[0]?.categoryID
      })
      .toBe("in-progress")

    // Post live agent running status via HTTP API and verify SSE updates card live
    const runRes = await fetch(`${server.url}/api/agent/events`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${server.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        taskId: createdTask.id,
        status: "running",
        harness: "codex",
        cost: 0.35,
        todos: [{ content: "Verify live SSE", status: "completed" }],
      }),
    })
    expect(runRes.status).toBe(200)
    await expect(card).toContainText("codex")
    await expect(card).toContainText("$0.35")
    await expect(card).toContainText("1/1")
    await expect(card.locator('.kb-card-foot .kb-dot[data-status="running"]')).toBeVisible()

    // Transition to idle
    const idleRes = await fetch(`${server.url}/api/agent/events`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${server.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ taskId: createdTask.id, status: "idle" }),
    })
    expect(idleRes.status).toBe(200)
    await expect(card.locator('.kb-card-foot .kb-dot[data-status="idle"]')).toBeVisible()

    // Edit kanban-board.json externally on disk and verify fs.watch -> SSE syncs automatically
    const diskBoard = JSON.parse(await readFile(boardPath, "utf8")) as {
      tasks: { title: string }[]
    }
    diskBoard.tasks[0]!.title = "Externally renamed card"
    await writeFile(boardPath, JSON.stringify(diskBoard, null, 2) + "\n", "utf8")
    const renamedCard = page.locator(".kb-card", { hasText: "Externally renamed card" })
    await expect(renamedCard).toBeVisible()

    // Delete task and remove worktree via drawer Delete button
    await renamedCard.click()
    await page.locator("aside.kb-drawer").getByRole("button", { name: "Delete" }).click()
    await page.getByRole("button", { name: /Delete task and remove worktree/i }).click()
    await expect(renamedCard).toHaveCount(0)
    expect(existsSync(createdTask.worktreePath)).toBe(false)

    // Verify git branch is preserved
    const { stdout: branchAfter } = await execFileAsync("git", ["branch", "--list", "feature/e2e-test"], {
      cwd: repo,
    })
    expect(branchAfter.trim()).toContain("feature/e2e-test")

    // Toggle theme cycle light <-> dark
    const beforeTheme = await page.evaluate(() => document.documentElement.dataset.theme)
    await page.getByRole("button", { name: "Cycle theme" }).click()
    const midTheme = await page.evaluate(() => document.documentElement.dataset.theme)
    await page.getByRole("button", { name: "Cycle theme" }).click()
    const nextTheme = await page.evaluate(() => document.documentElement.dataset.theme)
    expect(new Set([beforeTheme, midTheme, nextTheme]).size).toBeGreaterThanOrEqual(2)

    expect(consoleErrors).toEqual([])
    expect(pageErrors).toEqual([])
  } finally {
    server.proc.kill("SIGTERM")
    await new Promise((r) => setTimeout(r, 300))
    await rm(configDir, { recursive: true, force: true }).catch(() => undefined)
    await rm(dataDir, { recursive: true, force: true }).catch(() => undefined)
    await rm(repo, { recursive: true, force: true }).catch(() => undefined)
  }
})
