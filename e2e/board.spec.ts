import { execFile, spawn, type ChildProcess } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { expect, test } from "@playwright/test"

const execFileAsync = promisify(execFile)
const screenshotDir = process.env.KANBAN_E2E_SCREENSHOT_DIR

async function maybeScreenshot(page: import("@playwright/test").Page, filename: string): Promise<void> {
  if (!screenshotDir) return
  await mkdir(screenshotDir, { recursive: true })
  // Dismiss transient toasts so screenshots show the unobstructed board/drawer
  const closeToasts = page.locator('.kb-toast button[aria-label="Dismiss"]')
  for (let i = 0; i < 10 && (await closeToasts.count()) > 0; i++) {
    await closeToasts.first().click({ timeout: 1500 }).catch(() => undefined)
  }
  await page.screenshot({ path: join(screenshotDir, filename), fullPage: false })
}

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
    await page.emulateMedia({ colorScheme: "light" })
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

    // Create task with real git branch worktree, separate harness and AI model
    await page.getByRole("button", { name: "New task" }).first().click()
    await page.getByLabel("Title").fill("E2E feature card")
    await page.getByLabel("Branch name").fill("feature/e2e-test")
    await page.getByLabel("Harness / agent").fill("claude-code")
    await page.getByLabel("Model", { exact: true }).fill("gemini-helium-high")
    await page.getByLabel("Prompt").fill("Build the E2E test flow")
    await page.getByRole("button", { name: "Create task" }).click()

    const card = page.locator(".kb-card", { hasText: "E2E feature card" })
    await expect(card).toBeVisible()
    await expect(card).toContainText("feature/e2e-test")
    await expect(card.locator('[data-badge="harness"]')).toHaveText("claude-code")
    await expect(card.locator('[data-badge="model"]')).toHaveText("gemini-helium-high")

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

    // Select card, verify separate Harness & Model rows in DetailView, then move via Shift+ArrowRight
    await card.click()
    const detailDrawer = page.locator("aside.kb-drawer")
    await expect(detailDrawer).toBeVisible()
    await expect(detailDrawer.locator("dt", { hasText: /^Harness$/ })).toBeVisible()
    await expect(detailDrawer.locator('[data-detail="harness"]')).toHaveText("claude-code")
    await expect(detailDrawer.locator("dt", { hasText: /^Model$/ })).toBeVisible()
    await expect(detailDrawer.locator('[data-detail="model"]')).toHaveText("gemini-helium-high")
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
        model: "claude-opus-5-6",
        cost: 0.35,
        todos: [{ content: "Verify live SSE", status: "completed" }],
      }),
    })
    expect(runRes.status).toBe(200)
    await expect(card.locator('[data-badge="harness"]')).toHaveText("codex")
    await expect(card.locator('[data-badge="model"]')).toHaveText("claude-opus-5-6")
    await expect(card).toContainText("$0.35")
    await expect(card).toContainText("1/1")
    await expect(card.locator('.kb-card-foot .kb-dot[data-status="running"]')).toBeVisible()

    // Verify simple mode hides both harness & model badges/rows cleanly, and switching back restores them
    const modeSwitch = page.locator(".kb-mode-switch")
    await modeSwitch.locator('[data-mode-option="simple"]').click()
    await expect(modeSwitch.locator('[data-mode-option="simple"]')).toHaveAttribute("aria-pressed", "true")
    await expect(card.locator('[data-badge="harness"]')).toHaveCount(0)
    await expect(card.locator('[data-badge="model"]')).toHaveCount(0)
    await card.click()
    await expect(detailDrawer).toBeVisible()
    await expect(detailDrawer.locator('[data-detail="harness"]')).toHaveCount(0)
    await expect(detailDrawer.locator('[data-detail="model"]')).toHaveCount(0)
    await expect(detailDrawer.locator("dt", { hasText: /^Harness$/ })).toHaveCount(0)
    await expect(detailDrawer.locator("dt", { hasText: /^Model$/ })).toHaveCount(0)

    await modeSwitch.locator('[data-mode-option="full"]').click()
    await expect(modeSwitch.locator('[data-mode-option="full"]')).toHaveAttribute("aria-pressed", "true")
    await expect(card.locator('[data-badge="harness"]')).toHaveText("codex")
    await expect(card.locator('[data-badge="model"]')).toHaveText("claude-opus-5-6")
    await expect(detailDrawer.locator('[data-detail="harness"]')).toHaveText("codex")
    await expect(detailDrawer.locator('[data-detail="model"]')).toHaveText("claude-opus-5-6")
    await maybeScreenshot(page, "full-git-board.png")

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


test("simplified architecture & engineering v1.1: non-Git folders, PT-BR, NBR 16636-2 preset, stage checklists, revision, dueDate, lossless mode switch, ColumnsDialog preset", async ({
  page,
}) => {
  const configDir = await mkdtemp(join(tmpdir(), "ka-e2e-simple-cfg-"))
  const dataDir = await mkdtemp(join(tmpdir(), "ka-e2e-simple-data-"))
  const archFolder = await mkdtemp(join(tmpdir(), "ka-e2e-arch-"))
  const defaultFolder = await mkdtemp(join(tmpdir(), "ka-e2e-default-"))

  const formatLocalIso = (daysFromNow: number): string => {
    const d = new Date()
    d.setDate(d.getDate() + daysFromNow)
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, "0")
    const day = String(d.getDate()).padStart(2, "0")
    return `${y}-${m}-${day}`
  }
  const soonDueDate = formatLocalIso(2)

  const server = await startServerProcess(configDir, dataDir)
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text())
  })
  page.on("pageerror", (error) => pageErrors.push(error.message))

  try {
    await page.emulateMedia({ colorScheme: "light" })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(server.authUrl, { waitUntil: "networkidle" })
    expect(page.url()).toBe(`${server.url}/`)
    await expect(page.getByText("Kanban Agent").first()).toBeVisible()
    await expect(page.getByText("Live")).toBeVisible()

    // 1. Switch language to Português (BR) in Settings and verify PT-BR labels render cleanly
    await page.getByRole("button", { name: "Settings" }).click()
    const settingsDialog = page.getByRole("dialog", { name: "Settings" })
    await settingsDialog.getByLabel("Language").selectOption("pt-BR")
    const settingsPt = page.getByRole("dialog", { name: "Configurações" })
    await expect(settingsPt).toBeVisible()
    await expect(settingsPt.getByLabel("Idioma")).toHaveValue("pt-BR")
    await expect(settingsPt.getByLabel("Modo padrão do Kanban")).toBeVisible()
    await expect(settingsPt.getByText("Quadro", { exact: true })).toBeVisible()
    await expect(settingsPt.getByText("Notificações", { exact: true })).toBeVisible()
    await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe("pt-BR")
    await settingsPt.getByRole("button", { name: "Fechar" }).first().click()

    await expect(page.getByText("Ao vivo")).toBeVisible()
    await expect(page.getByRole("button", { name: "Adicionar projeto" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Nova tarefa" }).first()).toBeVisible()

    // Dismiss the non-blocking first-visit tour banner for unobstructed workspace views
    const dismissBanner = page.locator('[data-tour-banner="true"]').getByRole("button", { name: "Agora não" })
    if ((await dismissBanner.count()) > 0) {
      await dismissBanner.click()
    }

    // 2. Register a plain (non-Git) folder in Simplified mode with Architecture (NBR 16636-2) preset
    await page.getByRole("button", { name: "Adicionar projeto" }).click()
    const projectsDialog = page.getByRole("dialog", { name: "Projetos" })
    await projectsDialog.getByLabel("Caminho da pasta local").fill(archFolder)
    await projectsDialog.getByLabel("Tipo de Kanban").selectOption("simple")
    await expect(projectsDialog.getByLabel("Modelo de etapas")).toBeVisible()
    await projectsDialog.getByLabel("Modelo de etapas").selectOption("architecture")
    await projectsDialog.getByRole("button", { name: "Adicionar projeto" }).click()
    await expect(projectsDialog.getByText("Pasta", { exact: true })).toBeVisible()
    await expect(projectsDialog.locator('.kb-badge[data-mode="simple"]')).toHaveText("Simplificado")
    await projectsDialog.getByRole("button", { name: "Fechar" }).first().click()

    // Verify automatic Architecture discipline tags render in the subbar immediately
    const tagsFilter = page.locator(".kb-tags-filter")
    await expect(tagsFilter).toBeVisible()
    for (const tag of ["Interiores", "Legal / Prefeitura", "Compatibilização", "RRT Emitida"]) {
      await expect(tagsFilter.getByRole("button", { name: tag, exact: true })).toBeVisible()
    }

    // Verify topbar segmented mode selector (.kb-mode-switch) in PT-BR
    const modeSwitch = page.locator(".kb-mode-switch")
    await expect(modeSwitch).toBeVisible()
    await expect(modeSwitch).toHaveAttribute("aria-label", "Tipo de Kanban")
    await expect(modeSwitch.locator('[data-mode-option="full"]')).toHaveText("Completo (Git)")
    await expect(modeSwitch.locator('[data-mode-option="full"]')).toHaveAttribute("aria-pressed", "false")
    await expect(modeSwitch.locator('[data-mode-option="simple"]')).toHaveText("Simplificado")
    await expect(modeSwitch.locator('[data-mode-option="simple"]')).toHaveAttribute("aria-pressed", "true")

    // Verify Settings hides Worktrees & Agents sections in Simplified mode
    await page.getByRole("button", { name: "Configurações" }).click()
    const settingsSimple = page.getByRole("dialog", { name: "Configurações" })
    await expect(settingsSimple.getByLabel("Modo do projeto ativo")).toHaveValue("simple")
    await expect(settingsSimple.getByText("Worktrees e Handoff")).toHaveCount(0)
    await expect(settingsSimple.getByText("Integração com Agentes (MCP e CLI)")).toHaveCount(0)
    await settingsSimple.getByRole("button", { name: "Fechar" }).first().click()

    // 3. Create a card in TaskDialog (Simple mode) with revision, dueDate, directory, and 1-click stage checklist template
    await page.getByRole("button", { name: "Nova tarefa" }).first().click()
    const taskDialog = page.getByRole("dialog", { name: "Nova tarefa" })
    await expect(taskDialog.getByLabel("Nome da branch")).toHaveCount(0)
    await expect(taskDialog.getByLabel("Harness / agente")).toHaveCount(0)
    await expect(taskDialog.getByLabel("Modelo")).toHaveCount(0)
    await expect(taskDialog.getByLabel("Prompt")).toHaveCount(0)
    await expect(taskDialog.getByLabel("Criar uma worktree git")).toHaveCount(0)

    await taskDialog.getByLabel("Título").fill("Projeto Legal — Casa Jardins")
    await taskDialog.getByLabel("Coluna").selectOption("projeto-legal")
    await taskDialog.locator('[data-field="revision"]').fill("R01")
    await taskDialog.locator('[data-field="dueDate"]').fill(soonDueDate)
    await taskDialog.locator('[data-field="directory"]').fill("/projetos/casa-jardins/04_legal")
    await taskDialog.getByLabel("Notas").fill("Protocolo municipal com quadro de áreas NBR 6492.")
    await taskDialog.getByRole("button", { name: "Legal / Prefeitura", exact: true }).click()

    // Click 1-click "Carregar checklist modelo" and verify template steps appear before submit
    await taskDialog.locator('[data-action="load-checklist-template"]').click()
    await expect(taskDialog).toContainText("Formatar pranchas no padrão da Prefeitura / Condomínio (NBR 6492:2021)")
    await expect(taskDialog).toContainText("Emitir e vincular RRT de projeto legal (CAU)")
    await taskDialog.getByRole("button", { name: "Criar tarefa" }).click()

    // Verify all 6 Architecture (NBR 16636-2) columns render in PT-BR
    const expectedArchStages = [
      "Briefing / Levantamento",
      "Estudo Preliminar (EP)",
      "Anteprojeto (AP)",
      "Projeto Legal / Aprovações",
      "Projeto Executivo (PE)",
      "Entregue / As Built",
    ]
    await expect(page.locator(".kb-col-title")).toHaveCount(6)
    for (const stage of expectedArchStages) {
      await expect(page.locator(".kb-col-title", { hasText: stage })).toBeVisible()
    }

    const card = page.locator(".kb-card", { hasText: "Projeto Legal — Casa Jardins" })
    await expect(card).toBeVisible()
    await expect(card.locator('[data-badge="revision"]')).toHaveText("R01")
    await expect(card.locator('[data-badge="dueDate"]')).toHaveText(soonDueDate)
    await expect(card.locator('[data-badge="dueDate"]')).toHaveAttribute("data-due", "soon")
    await expect(card).toContainText("0/5")
    await expect(card).toContainText("04_legal")
    await expect(card.locator(".kb-card-branch")).toHaveCount(0)
    await expect(card.locator(".kb-card-status")).toHaveCount(0)
    await expect(card.locator('[data-badge="harness"]')).toHaveCount(0)
    await expect(card.locator('[data-badge="model"]')).toHaveCount(0)
    await expect(card).not.toContainText("$")

    // Verify searching "R01" in the board search box matches the card
    const searchInput = page.locator(".kb-subbar-search input")
    await searchInput.fill("R01")
    await expect(card).toBeVisible()
    await searchInput.fill("R99-inexistente")
    await expect(card).toHaveCount(0)
    await searchInput.fill("")
    await expect(card).toBeVisible()

    const archBoardPath = join(archFolder, "kanban-board.json")
    const archBoardInitial = JSON.parse(await readFile(archBoardPath, "utf8")) as {
      mode?: string
      categories: { id: string; name: string }[]
      tagsByProject?: Record<string, { id: string; name: string }[]>
      tasks: {
        branch: string
        revision?: string
        dueDate?: string
        directory?: string
        manualTodos?: { content: string; completed: boolean }[]
      }[]
    }
    expect(archBoardInitial.mode).toBe("simple")
    expect(archBoardInitial.categories.map((c) => c.id)).toEqual([
      "briefing",
      "estudo-preliminar",
      "anteprojeto",
      "projeto-legal",
      "projeto-executivo",
      "entrega",
    ])
    expect(archBoardInitial.tasks).toHaveLength(1)
    expect(archBoardInitial.tasks[0]!.branch).toBe("")
    expect(archBoardInitial.tasks[0]!.revision).toBe("R01")
    expect(archBoardInitial.tasks[0]!.dueDate).toBe(soonDueDate)
    expect(archBoardInitial.tasks[0]!.directory).toBe("/projetos/casa-jardins/04_legal")
    expect(archBoardInitial.tasks[0]!.manualTodos).toHaveLength(5)

    // 4. Open card DetailView by double-clicking title, verify v1.1 fields & no Git chrome, check off item & verify idempotent template load
    await card.locator(".kb-card-title").dblclick()
    const drawer = page.locator("aside.kb-drawer")
    await expect(drawer).toBeVisible()
    await expect(drawer.locator('[data-detail="revision"]')).toHaveText("R01")
    await expect(drawer.locator('[data-detail="dueDate"]')).toContainText(soonDueDate)
    await expect(drawer.getByText("Pasta de arquivos (CAD/BIM/PDF)")).toBeVisible()
    await expect(drawer).toContainText("/projetos/casa-jardins/04_legal")
    await expect(drawer.getByText("Checklist passo a passo")).toBeVisible()
    await expect(drawer.getByText("0 de 5 concluídos")).toBeVisible()
    await expect(drawer.getByText("Branch", { exact: true })).toHaveCount(0)
    await expect(drawer.getByText("Command", { exact: true })).toHaveCount(0)
    await expect(drawer.getByText("Prompt", { exact: true })).toHaveCount(0)
    await expect(drawer.getByText("Alterações", { exact: true })).toHaveCount(0)
    await expect(drawer.getByRole("button", { name: "Copiar comando" })).toHaveCount(0)
    await expect(drawer.getByRole("button", { name: "Abrir no editor" })).toHaveCount(0)

    await drawer
      .getByRole("checkbox", { name: "Formatar pranchas no padrão da Prefeitura / Condomínio (NBR 6492:2021)" })
      .check()
    await expect(drawer.getByText("1 de 5 concluídos")).toBeVisible()
    await expect(card).toContainText("1/5")

    // Clicking "Carregar checklist modelo" when already loaded shows no-duplicates toast without duplicating items
    await drawer.locator('[data-action="load-checklist-template"]').click()
    await expect(page.locator(".kb-toast", { hasText: "Todas as etapas modelo já estão no checklist." })).toBeVisible()
    await expect(drawer.getByText("1 de 5 concluídos")).toBeVisible()

    await expect
      .poll(async () => {
        const json = JSON.parse(await readFile(archBoardPath, "utf8")) as {
          tasks: { manualTodos?: { completed: boolean }[] }[]
        }
        return json.tasks[0]?.manualTodos?.map((item) => item.completed)
      })
      .toEqual([true, false, false, false, false])

    // Reload and verify checklist completion, revision, dueDate, PT-BR, and 6-column Architecture board persist
    await page.reload({ waitUntil: "networkidle" })
    await expect(page.locator(".kb-col-title")).toHaveCount(6)
    const reloadedCard = page.locator(".kb-card", { hasText: "Projeto Legal — Casa Jardins" })
    await expect(reloadedCard).toBeVisible()
    await expect(reloadedCard.locator('[data-badge="revision"]')).toHaveText("R01")
    await expect(reloadedCard.locator('[data-badge="dueDate"]')).toHaveText(soonDueDate)
    await expect(reloadedCard).toContainText("1/5")
    await expect(modeSwitch.locator('[data-mode-option="simple"]')).toHaveAttribute("aria-pressed", "true")

    // Re-open DetailView drawer for the Architecture NBR 16636-2 screenshot
    await reloadedCard.locator(".kb-card-title").click()
    const archDrawer = page.locator("aside.kb-drawer")
    await expect(archDrawer).toBeVisible()
    await expect(archDrawer.locator('[data-detail="revision"]')).toHaveText("R01")
    await reloadedCard.scrollIntoViewIfNeeded()
    await page.waitForTimeout(150)
    await maybeScreenshot(page, "arch-nbr16636-board-ptbr.png")

    // 4b. Open Client Meeting Summary dialog in PT-BR and verify preview, disciplines table, stages, Markdown, options, and copy
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.url })
    await page.locator('[data-action="client-summary"]').click()
    const summaryDialog = page.getByRole("dialog", { name: "Resumo do Projeto para Reunião" })
    await expect(summaryDialog).toBeVisible()

    const summaryPreview = summaryDialog.locator('[data-summary-preview="true"]')
    await expect(summaryPreview).toBeVisible()
    await expect(summaryPreview.locator(".kb-summary-kpi")).toHaveCount(5) // total, final, pending, checklist, soon
    await expect(summaryPreview).toContainText("1/5 · 20%")

    const disciplinesSection = summaryPreview.locator('[data-summary-disciplines="true"]')
    await expect(disciplinesSection).toBeVisible()
    await expect(disciplinesSection).toContainText("Legal / Prefeitura")
    await expect(disciplinesSection).toContainText("1/5")
    await expect(disciplinesSection).toContainText("20%")

    const stagesSection = summaryPreview.locator('[data-summary-stages="true"]')
    await expect(stagesSection).toBeVisible()
    await expect(stagesSection).toContainText("Projeto Legal / Aprovações")
    await expect(stagesSection).toContainText("Projeto Legal — Casa Jardins")
    await expect(stagesSection).toContainText("R01")
    await expect(stagesSection).toContainText(
      "Formatar pranchas no padrão da Prefeitura / Condomínio (NBR 6492:2021)",
    )
    await expect(stagesSection).toContainText("Emitir e vincular RRT de projeto legal (CAU)")
    // Simple mode should contain zero Git/agent metadata in summary preview
    await expect(summaryPreview.locator(".kb-summary-tech")).toHaveCount(0)

    await page.waitForTimeout(150)
    await maybeScreenshot(page, "client-summary-ptbr.png")

    // Switch to Markdown tab and verify rendered output + option toggles
    await summaryDialog.locator('[data-summary-tab="markdown"]').click()
    const summaryMarkdown = summaryDialog.locator('[data-summary-markdown="true"]')
    await expect(summaryMarkdown).toBeVisible()
    await expect(summaryMarkdown).toContainText("Resumo para Reunião com Cliente")
    await expect(summaryMarkdown).toContainText("Legal / Prefeitura")
    await expect(summaryMarkdown).toContainText("R01")
    await expect(summaryMarkdown).toContainText("- [x]")

    // Toggle checklist off/on
    await summaryDialog.locator('[data-summary-option="checklist"]').uncheck()
    await expect(summaryMarkdown).not.toContainText("- [x]")
    await summaryDialog.locator('[data-summary-option="checklist"]').check()
    await expect(summaryMarkdown).toContainText("- [x]")

    // Toggle empty stages off/on
    await expect(summaryMarkdown).toContainText("Briefing / Levantamento (0)")
    await summaryDialog.locator('[data-summary-option="empty"]').uncheck()
    await expect(summaryMarkdown).not.toContainText("Briefing / Levantamento (0)")
    await summaryDialog.locator('[data-summary-option="empty"]').check()
    await expect(summaryMarkdown).toContainText("Briefing / Levantamento (0)")

    // Toggle notes off/on
    await expect(summaryMarkdown).toContainText("Protocolo municipal com quadro de áreas NBR 6492.")
    await summaryDialog.locator('[data-summary-option="notes"]').uncheck()
    await expect(summaryMarkdown).not.toContainText("Protocolo municipal com quadro de áreas NBR 6492.")
    await summaryDialog.locator('[data-summary-option="notes"]').check()
    await expect(summaryMarkdown).toContainText("Protocolo municipal com quadro de áreas NBR 6492.")

    // Copy Markdown button triggers copied toast
    await summaryDialog.locator('[data-action="copy-summary-md"]').click()
    await expect(page.locator(".kb-toast", { hasText: "Resumo em Markdown copiado." })).toBeVisible()

    await summaryDialog.getByRole("button", { name: "Fechar" }).first().click()
    await expect(summaryDialog).toHaveCount(0)

    // 5. Lossless mode switching: Simplified -> Full -> Simplified via topbar .kb-mode-switch
    await modeSwitch.locator('[data-mode-option="full"]').click()
    await expect(modeSwitch.locator('[data-mode-option="full"]')).toHaveAttribute("aria-pressed", "true")
    await expect(reloadedCard).toBeVisible()
    await expect(reloadedCard).toContainText("1/5")
    await expect(archDrawer.getByText("Branch", { exact: true })).toBeVisible()
    await expect(archDrawer.getByText("Command", { exact: true })).toBeVisible()
    await expect(archDrawer.getByText("Alterações", { exact: true })).toBeVisible()
    await expect(archDrawer.getByRole("button", { name: "Copiar comando" }).first()).toBeVisible()

    await modeSwitch.locator('[data-mode-option="simple"]').click()
    await expect(modeSwitch.locator('[data-mode-option="simple"]')).toHaveAttribute("aria-pressed", "true")
    await expect(reloadedCard).toBeVisible()
    await expect(reloadedCard).toContainText("1/5")
    await expect(archDrawer.getByText("Branch", { exact: true })).toHaveCount(0)
    await expect(archDrawer.getByText("Command", { exact: true })).toHaveCount(0)
    await expect(archDrawer.getByText("Alterações", { exact: true })).toHaveCount(0)

    await expect
      .poll(async () => {
        const json = JSON.parse(await readFile(archBoardPath, "utf8")) as {
          mode?: string
          tasks: { title: string; revision?: string; manualTodos?: { completed: boolean }[] }[]
        }
        return {
          mode: json.mode,
          title: json.tasks[0]?.title,
          revision: json.tasks[0]?.revision,
          completed: json.tasks[0]?.manualTodos?.map((item) => item.completed),
        }
      })
      .toEqual({
        mode: "simple",
        title: "Projeto Legal — Casa Jardins",
        revision: "R01",
        completed: [true, false, false, false, false],
      })

    // 6. Apply Engineering & Complementares preset from ColumnsDialog on a board with an existing card and custom tag
    await page.getByRole("button", { name: "Projetos" }).click()
    const projectsDialog2 = page.getByRole("dialog", { name: "Projetos" })
    await projectsDialog2.getByLabel("Caminho da pasta local").fill(defaultFolder)
    await projectsDialog2.getByLabel("Tipo de Kanban").selectOption("simple")
    await projectsDialog2.getByLabel("Modelo de etapas").selectOption("default")
    await projectsDialog2.getByRole("button", { name: "Adicionar projeto" }).click()
    await projectsDialog2.locator(`[title="${defaultFolder}"]`).waitFor({ state: "visible" })
    await projectsDialog2.getByRole("button", { name: "Fechar" }).first().click()

    // Create a custom user tag that MUST survive preset application
    await page.getByRole("button", { name: "Tags", exact: true }).click()
    const tagsDialog = page.getByRole("dialog", { name: "Tags" })
    await tagsDialog.getByRole("button", { name: "Adicionar tag" }).click()
    const customTagInput = tagsDialog.getByLabel("Nome da tag 1")
    await customTagInput.fill("Cliente VIP")
    await tagsDialog.getByRole("button", { name: "Fechar" }).first().click()
    await expect(page.locator(".kb-tags-filter").getByRole("button", { name: "Cliente VIP", exact: true })).toBeVisible()

    // Create an existing card in column "in-progress"
    await page.getByRole("button", { name: "Nova tarefa" }).first().click()
    const defaultTaskDialog = page.getByRole("dialog", { name: "Nova tarefa" })
    await defaultTaskDialog.getByLabel("Título").fill("Cálculo de fundações — Bloco A")
    await defaultTaskDialog.getByLabel("Coluna").selectOption("in-progress")
    await defaultTaskDialog.locator('[data-field="revision"]').fill("R00")
    await defaultTaskDialog.getByRole("button", { name: "Cliente VIP", exact: true }).click()
    await defaultTaskDialog.getByRole("button", { name: "Criar tarefa" }).click()
    await expect(page.locator(".kb-col-title")).toHaveCount(3)
    await expect(
      page.locator('[data-column-id="in-progress"] .kb-card', { hasText: "Cálculo de fundações — Bloco A" }),
    ).toBeVisible()

    // Apply Engineering & Complementares preset via [data-columns-preset="true"] Select + [data-action="apply-preset"]
    await page.getByRole("button", { name: "Colunas", exact: true }).click()
    const columnsDialog = page.getByRole("dialog", { name: "Colunas" })
    const presetBar = columnsDialog.locator('[data-columns-preset="true"]')
    await expect(presetBar).toBeVisible()
    await presetBar.locator("select").selectOption("engineering")
    await presetBar.locator('[data-action="apply-preset"]').click()
    const confirmPreset = page.getByRole("dialog", { name: "Aplicar etapas de Engenharia / Arquitetura?" })
    await expect(confirmPreset).toBeVisible()
    await confirmPreset.getByRole("button", { name: "Salvar" }).click()
    await expect(page.locator(".kb-toast", { hasText: "Etapas de Engenharia & Complementares aplicadas." })).toBeVisible()
    await columnsDialog.getByRole("button", { name: "Fechar" }).first().click()

    const expectedEngStages = [
      "Dados de Entrada / Briefing",
      "Pré-dimensionamento",
      "Modelagem & Cálculo",
      "Compatibilização (BIM)",
      "Pranchas & Memoriais",
      "ART / Entrega",
    ]
    await expect(page.locator(".kb-col-title")).toHaveCount(6)
    for (const stage of expectedEngStages) {
      await expect(page.locator(".kb-col-title", { hasText: stage })).toBeVisible()
    }

    // Verify existing card was safely re-homed to first engineering column ("dados-entrada")
    await expect(
      page.locator('[data-column-id="dados-entrada"] .kb-card', { hasText: "Cálculo de fundações — Bloco A" }),
    ).toBeVisible()

    // Verify engineering discipline tags were merged WITHOUT removing existing custom user tag
    const engTagsFilter = page.locator(".kb-tags-filter")
    for (const tag of ["Cliente VIP", "Estrutural", "Hidrossanitário", "Elétrico / SPDA", "PPCI / Incêndio"]) {
      await expect(engTagsFilter.getByRole("button", { name: tag, exact: true })).toBeVisible()
    }

    const defaultBoardPath = join(defaultFolder, "kanban-board.json")
    await expect
      .poll(async () => {
        const json = JSON.parse(await readFile(defaultBoardPath, "utf8")) as {
          categories: { id: string }[]
          tagsByProject?: Record<string, { name: string }[]>
          tasks: { title: string; categoryID: string }[]
        }
        const projectTags = Object.values(json.tagsByProject ?? {})[0]?.map((t) => t.name) ?? []
        return {
          cols: json.categories.map((c) => c.id),
          hasCustomTag: projectTags.includes("Cliente VIP"),
          hasStructuralTag: projectTags.includes("Estrutural"),
          task: json.tasks.map((t) => ({ title: t.title, categoryID: t.categoryID })),
        }
      })
      .toEqual({
        cols: [
          "dados-entrada",
          "pre-dimensionamento",
          "modelagem-calculo",
          "compatibilizacao",
          "pranchas-memoriais",
          "art-entrega",
        ],
        hasCustomTag: true,
        hasStructuralTag: true,
        task: [{ title: "Cálculo de fundações — Bloco A", categoryID: "dados-entrada" }],
      })

    await page.waitForTimeout(150)
    await maybeScreenshot(page, "eng-preset-board-ptbr.png")

    expect(consoleErrors).toEqual([])
    expect(pageErrors).toEqual([])
  } finally {
    server.proc.kill("SIGTERM")
    await new Promise((r) => setTimeout(r, 300))
    await rm(configDir, { recursive: true, force: true }).catch(() => undefined)
    await rm(dataDir, { recursive: true, force: true }).catch(() => undefined)
    await rm(archFolder, { recursive: true, force: true }).catch(() => undefined)
    await rm(defaultFolder, { recursive: true, force: true }).catch(() => undefined)
  }
})

test("phase 2: first-visit tour banner, 6-step guided onboarding tour, reopen flows, and server quick-start dialog (PT-BR)", async ({
  page,
}) => {
  const configDir = await mkdtemp(join(tmpdir(), "ka-e2e-p2-cfg-"))
  const dataDir = await mkdtemp(join(tmpdir(), "ka-e2e-p2-data-"))
  const engFolder = await mkdtemp(join(tmpdir(), "ka-e2e-p2-eng-"))

  const server = await startServerProcess(configDir, dataDir)
  const serverPort = new URL(server.url).port
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text())
  })
  page.on("pageerror", (error) => pageErrors.push(error.message))

  try {
    await page.emulateMedia({ colorScheme: "light" })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(server.authUrl, { waitUntil: "networkidle" })
    expect(page.url()).toBe(`${server.url}/`)

    // 1. Fresh config shows non-blocking first-visit tour banner
    const tourBanner = page.locator('[data-tour-banner="true"]')
    await expect(tourBanner).toBeVisible()

    // Switch language to PT-BR while banner stays non-blocking
    await page.getByRole("button", { name: "Settings" }).click()
    const settingsDialog = page.getByRole("dialog", { name: "Settings" })
    await settingsDialog.getByLabel("Language").selectOption("pt-BR")
    const settingsPt = page.getByRole("dialog", { name: "Configurações" })
    await expect(settingsPt).toBeVisible()
    await settingsPt.getByRole("button", { name: "Fechar" }).first().click()
    await expect(tourBanner).toBeVisible()
    await expect(tourBanner).toContainText("Iniciar tour (6 passos)")

    // Register a non-Git Engineering folder with 2 sample cards so the board behind the spotlight is populated
    await page.getByRole("button", { name: "Adicionar projeto" }).click()
    const projectsDialog = page.getByRole("dialog", { name: "Projetos" })
    await projectsDialog.getByLabel("Caminho da pasta local").fill(engFolder)
    await projectsDialog.getByLabel("Tipo de Kanban").selectOption("simple")
    await projectsDialog.getByLabel("Modelo de etapas").selectOption("engineering")
    await projectsDialog.getByRole("button", { name: "Adicionar projeto" }).click()
    await expect(projectsDialog.getByText("Pasta", { exact: true })).toBeVisible()
    await projectsDialog.getByRole("button", { name: "Fechar" }).first().click()

    await page.getByRole("button", { name: "Nova tarefa" }).first().click()
    const taskDialog1 = page.getByRole("dialog", { name: "Nova tarefa" })
    await taskDialog1.getByLabel("Título").fill("Levantamento topográfico")
    await taskDialog1.getByLabel("Coluna").selectOption("dados-entrada")
    await taskDialog1.getByLabel("Checklist passo a passo").fill("Conferir curvas de nível")
    await taskDialog1.getByRole("button", { name: "Adicionar etapa" }).click()
    await taskDialog1.getByRole("button", { name: "Criar tarefa" }).click()

    await page.getByRole("button", { name: "Nova tarefa" }).first().click()
    const taskDialog2 = page.getByRole("dialog", { name: "Nova tarefa" })
    await taskDialog2.getByLabel("Título").fill("Compatibilização estrutural")
    await taskDialog2.getByLabel("Coluna").selectOption("compatibilizacao")
    await taskDialog2.getByLabel("Checklist passo a passo").fill("Validar pilares e vigas")
    await taskDialog2.getByRole("button", { name: "Adicionar etapa" }).click()
    await taskDialog2.getByRole("button", { name: "Criar tarefa" }).click()

    await expect(page.locator(".kb-col-title")).toHaveCount(6)
    await expect(tourBanner).toBeVisible()

    // 2. Start tour from the banner and walk through all 6 steps
    await tourBanner.getByRole("button", { name: "Iniciar tour (6 passos)" }).click()
    const tourDialog = page.locator('[data-tour-dialog="true"]')
    const spotlight = page.locator(".kb-tour-spotlight")
    await expect(tourDialog).toBeVisible()
    await expect(tourBanner).toHaveCount(0)

    const expectedSteps: { id: string; counter: string }[] = [
      { id: "server", counter: "Passo 1 de 6" },
      { id: "projects", counter: "Passo 2 de 6" },
      { id: "mode", counter: "Passo 3 de 6" },
      { id: "columns", counter: "Passo 4 de 6" },
      { id: "new-task", counter: "Passo 5 de 6" },
      { id: "settings", counter: "Passo 6 de 6" },
    ]

    for (let i = 0; i < expectedSteps.length; i++) {
      const step = expectedSteps[i]!
      await expect(tourDialog).toHaveAttribute("data-tour-step", step.id)
      await expect(tourDialog).toContainText(step.counter)
      await expect(spotlight).toBeVisible()

      if (i === 0) {
        await expect(tourDialog.getByRole("button", { name: "Anterior" })).toBeDisabled()
      } else {
        await expect(tourDialog.getByRole("button", { name: "Anterior" })).toBeEnabled()
      }

      if (step.id === "columns") {
        await expect(tourDialog).toContainText(/colunas/i)
        await expect(tourDialog).toContainText(/etapas/i)
        await expect(tourDialog).toContainText(/Engenharia/i)
        await page.waitForTimeout(250)
        await maybeScreenshot(page, "tour-step-columns-ptbr.png")
      }

      if (i < expectedSteps.length - 1) {
        await tourDialog.getByRole("button", { name: "Próximo" }).click()
      }
    }

    // Verify Back navigation from step 6 -> step 5 and Next back to step 6
    await tourDialog.getByRole("button", { name: "Anterior" }).click()
    await expect(tourDialog).toHaveAttribute("data-tour-step", "new-task")
    await expect(tourDialog).toContainText("Passo 5 de 6")
    await tourDialog.getByRole("button", { name: "Próximo" }).click()
    await expect(tourDialog).toHaveAttribute("data-tour-step", "settings")
    await expect(tourDialog).toContainText("Passo 6 de 6")

    // Finish tour and confirm tourCompleted persists across reload
    await tourDialog.getByRole("button", { name: "Concluir tour" }).click()
    await expect(tourDialog).toHaveCount(0)
    await expect(tourBanner).toHaveCount(0)

    await expect
      .poll(async () => {
        const res = await fetch(`${server.url}/api/prefs`, {
          headers: { Authorization: `Bearer ${server.token}` },
        })
        const json = (await res.json()) as { tourCompleted?: boolean }
        return json.tourCompleted
      })
      .toBe(true)

    await page.reload({ waitUntil: "networkidle" })
    await expect(page.locator(".kb-col-title")).toHaveCount(6)
    await expect(tourBanner).toHaveCount(0)

    // 3. Reopen tour via topbar Tour button and close via Escape
    await page.locator('[data-action="tour"]').click()
    await expect(tourDialog).toBeVisible()
    await expect(tourDialog).toHaveAttribute("data-tour-step", "server")
    await page.keyboard.press("Escape")
    await expect(tourDialog).toHaveCount(0)

    // Reopen tour via Help view and close via Skip
    await page.getByRole("button", { name: "Ajuda" }).click()
    await page.getByRole("button", { name: "Iniciar tour guiado" }).click()
    await expect(tourDialog).toBeVisible()
    await tourDialog.getByRole("button", { name: "Pular tour" }).click()
    await expect(tourDialog).toHaveCount(0)

    // Return to Board view before opening Server Quick-Start Dialog
    await page.getByRole("button", { name: "Quadro", exact: true }).click()
    await expect(page.locator(".kb-col-title")).toHaveCount(6)

    // 4. Open Server Quick-Start Dialog by clicking topbar server status pill
    await page.locator('[data-tour="server"]').click()
    const serverDialog = page.getByRole("dialog", { name: "Servidor e Início Rápido" })
    await expect(serverDialog).toBeVisible()

    // Direct use tab
    const directTab = serverDialog.locator('[data-server-tab="direct"]')
    await expect(directTab).toHaveAttribute("aria-selected", "true")
    await expect(serverDialog).toContainText(server.url)
    await expect(serverDialog.locator("dt", { hasText: "Porta" })).toBeVisible()
    await expect(serverDialog.getByText(serverPort, { exact: true })).toBeVisible()
    await expect(serverDialog.locator("dt", { hasText: "PID" })).toBeVisible()
    await expect(serverDialog).toContainText("kanban-agent open")
    await expect(serverDialog).toContainText("scripts/open-kanban.sh")

    // Click Reconnect / check server and verify connected toast + online status
    await serverDialog.getByRole("button", { name: "Reconectar / verificar servidor" }).click()
    await expect(page.locator(".kb-toast", { hasText: "Conectado ao servidor local." })).toBeVisible()
    await expect(serverDialog.locator('.kb-conn[data-state="connected"]')).toBeVisible()

    // Switch to Agents / Claude Code tab
    const agentsTab = serverDialog.locator('[data-server-tab="agents"]')
    await agentsTab.click()
    await expect(agentsTab).toHaveAttribute("aria-selected", "true")
    await expect(serverDialog).toContainText("claude mcp add kanban-agent -- kanban-agent mcp")
    await expect(serverDialog).toContainText('"mcpServers"')
    await expect(serverDialog).toContainText('"kanban-agent"')
    await expect(serverDialog).toContainText('"args"')

    const skillSection = serverDialog.locator('[data-server-skill="true"]')
    await expect(skillSection).toBeVisible()
    await expect(skillSection).toContainText("Skill opcional para agentes")
    await expect(skillSection).toContainText("kanban-agent skill install --target claude")
    await expect(skillSection).toContainText("kanban-agent skill install --target project")
    await expect(skillSection).toContainText("kanban-agent skill print")

    await maybeScreenshot(page, "server-dialog-agents-ptbr.png")

    await serverDialog.getByRole("button", { name: "Fechar" }).first().click()
    await expect(serverDialog).toHaveCount(0)

    expect(consoleErrors).toEqual([])
    expect(pageErrors).toEqual([])
  } finally {
    server.proc.kill("SIGTERM")
    await new Promise((r) => setTimeout(r, 300))
    await rm(configDir, { recursive: true, force: true }).catch(() => undefined)
    await rm(dataDir, { recursive: true, force: true }).catch(() => undefined)
    await rm(engFolder, { recursive: true, force: true }).catch(() => undefined)
  }
})

test("v1.2: WIP limit warning, blockers DAG, assignee/approval badges, DetailView links, ClientSummary blocked KPI, and ScheduleView (PT-BR)", async ({
  page,
}) => {
  const configDir = await mkdtemp(join(tmpdir(), "ka-e2e-v12-cfg-"))
  const dataDir = await mkdtemp(join(tmpdir(), "ka-e2e-v12-data-"))
  const projFolder = await mkdtemp(join(tmpdir(), "ka-e2e-v12-proj-"))

  const formatLocalIso = (daysFromNow: number): string => {
    const d = new Date()
    d.setDate(d.getDate() + daysFromNow)
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, "0")
    const day = String(d.getDate()).padStart(2, "0")
    return `${y}-${m}-${day}`
  }
  const dueSoon = formatLocalIso(1)
  const dueLater = formatLocalIso(5)

  const server = await startServerProcess(configDir, dataDir)
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text())
  })
  page.on("pageerror", (error) => pageErrors.push(error.message))

  try {
    await page.emulateMedia({ colorScheme: "light" })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(server.authUrl, { waitUntil: "networkidle" })
    expect(page.url()).toBe(`${server.url}/`)

    // Switch language to PT-BR
    await page.getByRole("button", { name: "Settings" }).click()
    const settingsDialog = page.getByRole("dialog", { name: "Settings" })
    await settingsDialog.getByLabel("Language").selectOption("pt-BR")
    const settingsPt = page.getByRole("dialog", { name: "Configurações" })
    await expect(settingsPt).toBeVisible()
    await settingsPt.getByRole("button", { name: "Fechar" }).first().click()

    // Dismiss tour banner
    const dismissBanner = page.locator('[data-tour-banner="true"]').getByRole("button", { name: "Agora não" })
    if ((await dismissBanner.count()) > 0) {
      await dismissBanner.click()
    }

    // Register plain folder in Simple mode with default 3-column preset
    await page.getByRole("button", { name: "Adicionar projeto" }).click()
    const projectsDialog = page.getByRole("dialog", { name: "Projetos" })
    await projectsDialog.getByLabel("Caminho da pasta local").fill(projFolder)
    await projectsDialog.getByLabel("Tipo de Kanban").selectOption("simple")
    await projectsDialog.getByLabel("Modelo de etapas").selectOption("default")
    await projectsDialog.getByRole("button", { name: "Adicionar projeto" }).click()
    await expect(projectsDialog.getByText("Pasta", { exact: true })).toBeVisible()
    await projectsDialog.getByRole("button", { name: "Fechar" }).first().click()

    // 1. Set WIP limit = 1 on "in-progress" column via ColumnsDialog
    await page.getByRole("button", { name: "Colunas", exact: true }).click()
    const columnsDialog = page.getByRole("dialog", { name: "Colunas" })
    await columnsDialog.locator('[data-column-wip="in-progress"]').fill("1")
    await columnsDialog.getByRole("button", { name: "Fechar" }).first().click()

    // 2. Create Card A (blocking task) in "in-progress"
    await page.getByRole("button", { name: "Nova tarefa" }).first().click()
    const dialogA = page.getByRole("dialog", { name: "Nova tarefa" })
    await dialogA.getByLabel("Título").fill("Fundação Bloco A")
    await dialogA.getByLabel("Coluna").selectOption("in-progress")
    await dialogA.locator('[data-field="assignee"]').fill("Ana Silva")
    await dialogA.locator('[data-field="approvalStatus"]').selectOption("internal")
    await dialogA.locator('[data-field="dueDate"]').fill(dueLater)
    await dialogA.getByRole("button", { name: "Criar tarefa" }).click()

    const inProgressCol = page.locator('[data-column-id="in-progress"]')
    await expect(inProgressCol.locator(".kb-col-count")).toHaveText("1/1")
    await expect(inProgressCol).not.toHaveAttribute("data-wip-exceeded", "true")

    // 3. Create Card B in "in-progress" blocked by Card A, triggering WIP limit (2/1)
    await page.getByRole("button", { name: "Nova tarefa" }).first().click()
    const dialogB = page.getByRole("dialog", { name: "Nova tarefa" })
    await dialogB.getByLabel("Título").fill("Estrutura Bloco A")
    await dialogB.getByLabel("Coluna").selectOption("in-progress")
    await dialogB.locator('[data-field="assignee"]').fill("Carlos Lima")
    await dialogB.locator('[data-field="approvalStatus"]').selectOption("waiting_client")
    await dialogB.locator('[data-field="dueDate"]').fill(dueSoon)
    await dialogB.locator('[data-field="blockedBy"]').getByRole("button", { name: "Fundação Bloco A" }).click()
    await dialogB.getByRole("button", { name: "Criar tarefa" }).click()

    await expect(inProgressCol).toHaveAttribute("data-wip-exceeded", "true")
    await expect(inProgressCol.locator(".kb-col-count")).toHaveText("2/1")
    await expect(inProgressCol.locator(".kb-col-count")).toHaveAttribute("data-wip-exceeded", "true")

    const cardA = page.locator(".kb-card", { hasText: "Fundação Bloco A" })
    const cardB = page.locator(".kb-card", { hasText: "Estrutura Bloco A" })
    await expect(cardB.locator('[data-badge="blocked"]')).toHaveText("Bloqueado (1)")
    await expect(cardB.locator('[data-badge="approval"]')).toHaveAttribute("data-approval", "waiting_client")
    await expect(cardB.locator('[data-badge="approval"]')).toHaveText("Aguardando cliente")
    await expect(cardB.locator('[data-badge="assignee"]')).toHaveText("Carlos Lima")
    await expect(cardA.locator('[data-badge="blocked"]')).toHaveCount(0)

    // 4. Open DetailView for Card B and verify clickable Blocked by / Blocks links + metadata
    await cardB.locator(".kb-card-title").click()
    const drawer = page.locator("aside.kb-drawer")
    await expect(drawer).toBeVisible()
    await expect(drawer.locator('[data-detail="assignee"]')).toHaveText("Carlos Lima")
    await expect(drawer.locator('[data-detail="approval"]')).toContainText("Aguardando cliente")
    await expect(drawer.locator('[data-detail="stageAge"]')).toHaveText("Hoje")
    await expect(drawer.locator('[data-detail="blockedBy"]')).toContainText("Fundação Bloco A")

    // Click Card A inside Blocked by -> navigates to Card A which lists Card B under Blocks
    await drawer.locator('[data-detail="blockedBy"]').getByRole("button", { name: "Fundação Bloco A" }).click()
    await expect(drawer.locator(".kb-detail-title")).toHaveText("Fundação Bloco A")
    await expect(drawer.locator('[data-detail="blocks"]')).toContainText("Estrutura Bloco A")

    // 5. Client Summary shows blocked KPI and task badges
    await page.locator('[data-action="client-summary"]').click()
    const summaryDialog = page.getByRole("dialog", { name: "Resumo do Projeto para Reunião" })
    await expect(summaryDialog.locator('[data-kpi="blocked"]')).toBeVisible()
    await expect(summaryDialog.locator('[data-kpi="blocked"]')).toContainText("1")
    await expect(summaryDialog.locator('[data-summary-preview="true"]')).toContainText("Carlos Lima")
    await expect(summaryDialog.locator('[data-summary-preview="true"]')).toContainText("Aguardando cliente")
    await expect(summaryDialog.locator('[data-summary-preview="true"]')).toContainText("Bloqueado (1)")
    await summaryDialog.getByRole("button", { name: "Fechar" }).first().click()

    // 6. Switch to Prazos (ScheduleView) and verify sorting & filters
    await page.locator(".kb-subbar .kb-switch").getByRole("button", { name: "Prazos", exact: true }).click()
    const schedule = page.locator('[data-schedule-view="true"]')
    await expect(schedule).toBeVisible()
    const rows = schedule.locator("tbody tr")
    await expect(rows).toHaveCount(2)
    // Default sort is dueDate: Card B (dueSoon) before Card A (dueLater)
    await expect(rows.nth(0)).toContainText("Estrutura Bloco A")
    await expect(rows.nth(0).locator('[data-badge="blocked"]')).toHaveText("Bloqueado (1)")
    await expect(rows.nth(1)).toContainText("Fundação Bloco A")

    // Sort by assignee: Ana Silva before Carlos Lima
    await schedule.locator('[data-field="schedule-sort"]').selectOption("assignee")
    await expect(rows.nth(0)).toContainText("Fundação Bloco A")
    await expect(rows.nth(1)).toContainText("Estrutura Bloco A")

    // Filter by assignee
    await schedule.locator('[data-field="schedule-assignee"]').selectOption("Carlos Lima")
    await expect(rows).toHaveCount(1)
    await expect(rows.nth(0)).toContainText("Estrutura Bloco A")
    await schedule.locator('[data-field="schedule-assignee"]').selectOption("")
    await expect(rows).toHaveCount(2)

    // Filter by approval status
    await schedule.locator('[data-field="schedule-approval"]').selectOption("internal")
    await expect(rows).toHaveCount(1)
    await expect(rows.nth(0)).toContainText("Fundação Bloco A")
    await schedule.locator('[data-field="schedule-approval"]').selectOption("")
    await expect(rows).toHaveCount(2)

    // Clicking a row opens DetailView
    await rows.nth(0).click()
    await expect(page.locator(".kb-detail-title")).toHaveText("Fundação Bloco A")

    // 7. Moving the blocking task (Card A) to the final column ("done") clears blocked badge & WIP warning
    await page.getByRole("button", { name: "Editar" }).click()
    const editA = page.getByRole("dialog", { name: "Editar tarefa" })
    await editA.getByLabel("Coluna").selectOption("done")
    await editA.getByRole("button", { name: "Salvar" }).click()

    await page.locator(".kb-subbar .kb-switch").getByRole("button", { name: "Quadro", exact: true }).click()
    await expect(inProgressCol).not.toHaveAttribute("data-wip-exceeded", "true")
    await expect(inProgressCol.locator(".kb-col-count")).toHaveText("1/1")
    await expect(cardB.locator('[data-badge="blocked"]')).toHaveCount(0)

    expect(consoleErrors).toEqual([])
    expect(pageErrors).toEqual([])
  } finally {
    server.proc.kill("SIGTERM")
    await new Promise((r) => setTimeout(r, 300))
    await rm(configDir, { recursive: true, force: true }).catch(() => undefined)
    await rm(dataDir, { recursive: true, force: true }).catch(() => undefined)
    await rm(projFolder, { recursive: true, force: true }).catch(() => undefined)
  }
})

test("v1.3: execution profiles, portable brief copy, and live task claims over SSE", async ({
  page,
}) => {
  const configDir = await mkdtemp(join(tmpdir(), "ka-e2e-v13-cfg-"))
  const dataDir = await mkdtemp(join(tmpdir(), "ka-e2e-v13-data-"))
  const repo = await mkdtemp(join(tmpdir(), "ka-e2e-v13-repo-"))

  await execFileAsync("git", ["init", "-b", "main"], { cwd: repo })
  await execFileAsync("git", ["config", "user.email", "e2e@example.com"], { cwd: repo })
  await execFileAsync("git", ["config", "user.name", "E2E"], { cwd: repo })
  await writeFile(join(repo, "README.md"), "# v1.3 Repo\n", "utf8")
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
    await page.emulateMedia({ colorScheme: "light" })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(server.authUrl, { waitUntil: "networkidle" })
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.url })

    // Dismiss first-visit tour banner
    const dismissBanner = page.locator('[data-tour-banner="true"]').getByRole("button", { name: "Not now" })
    if ((await dismissBanner.count()) > 0) {
      await dismissBanner.click()
    }

    // Register git repo in full mode
    await page.getByRole("button", { name: "Add project" }).click()
    const projectsDialog = page.getByRole("dialog", { name: "Projects" })
    await projectsDialog.getByLabel("Local directory path").fill(repo)
    await projectsDialog.getByRole("button", { name: "Add project" }).click()
    await expect(projectsDialog.getByText("Git repo")).toBeVisible()
    await projectsDialog.getByRole("button", { name: "Close" }).first().click()

    // Create a task in "todo"
    await page.getByRole("button", { name: "New task" }).first().click()
    const taskDialog = page.getByRole("dialog", { name: "New task" })
    await taskDialog.getByLabel("Title").fill("Implement v1.3 queue UI")
    await taskDialog.getByLabel("Branch name").fill("feature/v13-queue")
    await taskDialog.getByLabel("Prompt").fill("Wire profiles, brief copy, and live claims.")
    await taskDialog.getByRole("button", { name: "Create task" }).click()

    const card = page.locator(".kb-card", { hasText: "Implement v1.3 queue UI" })
    await expect(card).toBeVisible()

    // 1. Add an Execution Profile in SettingsDialog and confirm persistence
    await page.getByRole("button", { name: "Settings" }).click()
    const settingsDialog = page.getByRole("dialog", { name: "Settings" })
    const profilesSection = settingsDialog.locator('[data-settings-profiles="true"]')
    await expect(profilesSection).toBeVisible()
    await profilesSection.locator('[data-field="profile-name"]').fill("Claude · Opus")
    await profilesSection.locator('[data-field="profile-harness"]').fill("claude-code")
    await profilesSection.locator('[data-field="profile-model"]').fill("claude-opus-5-6")
    await profilesSection.locator('[data-action="add-profile"]').click()
    await expect(profilesSection.locator(".kb-profile-row")).toHaveCount(1)
    await expect(profilesSection).toContainText("Claude · Opus")
    await expect(profilesSection).toContainText("claude-code · claude-opus-5-6")
    await settingsDialog.getByRole("button", { name: "Close" }).first().click()

    // Reload and verify Execution Profile persisted & renders in DetailView
    await page.reload({ waitUntil: "networkidle" })
    await expect(card).toBeVisible()
    await card.locator(".kb-card-title").click()
    const drawer = page.locator("aside.kb-drawer")
    await expect(drawer).toBeVisible()
    const profileBtn = drawer.locator("[data-profile-id]").first()
    await expect(profileBtn).toBeVisible()
    await expect(profileBtn).toHaveText("Claude · Opus")

    // Clicking profile button copies command and shows profile toast
    await profileBtn.click()
    await expect(page.locator(".kb-toast", { hasText: "Copied command for Claude · Opus." })).toBeVisible()

    // 2. Claim the task via authenticated API and verify live SSE update on card + DetailView
    const projRes = await fetch(`${server.url}/api/projects`, {
      headers: { Authorization: `Bearer ${server.token}` },
    })
    const { projects } = (await projRes.json()) as { projects: { id: string }[] }
    const projectID = projects[0]!.id

    const claimRes = await fetch(`${server.url}/api/projects/${encodeURIComponent(projectID)}/claims/next`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${server.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ owner: "claude-agent-1", harness: "claude-code", model: "claude-opus-5-6" }),
    })
    expect(claimRes.status).toBe(200)
    const claimData = (await claimRes.json()) as { claimed: boolean; claim: { owner: string } }
    expect(claimData.claimed).toBe(true)

    await expect(card.locator('[data-badge="claim"]')).toHaveText("Claimed by claude-agent-1")
    await expect(drawer.locator('[data-detail="claim"]')).toContainText("claude-agent-1")
    await expect(drawer.locator('[data-detail="claim"]')).toContainText(/expires in \d+m/)

    // Release the lock from DetailView and verify it clears live
    await drawer.locator('[data-action="release-claim"]').click()
    await expect(page.locator(".kb-toast", { hasText: "Claim lock released." })).toBeVisible()
    await expect(card.locator('[data-badge="claim"]')).toHaveCount(0)
    await expect(drawer.locator('[data-detail="claim"]')).toHaveCount(0)

    // 3. Copy portable brief in DetailView and verify toast confirmation
    await drawer.locator('[data-action="copy-brief"]').click()
    await expect(page.locator(".kb-toast", { hasText: "Task brief copied as Markdown." })).toBeVisible()

    // 4. Switch to simple mode: profiles hidden, Copy brief still available and works
    const modeSwitch = page.locator(".kb-mode-switch")
    await modeSwitch.locator('[data-mode-option="simple"]').click()
    await expect(drawer.locator("[data-profile-id]")).toHaveCount(0)
    await expect(drawer.locator('[data-action="copy-brief"]')).toBeVisible()
    await drawer.locator('[data-action="copy-brief"]').click()
    await expect(page.locator(".kb-toast", { hasText: "Task brief copied as Markdown." }).first()).toBeVisible()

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


test("v1.4: declarative automation preset (checklist -> done), run history in DetailView, and Model Metrics dialog", async ({
  page,
}) => {
  const configDir = await mkdtemp(join(tmpdir(), "ka-e2e-v14-cfg-"))
  const dataDir = await mkdtemp(join(tmpdir(), "ka-e2e-v14-data-"))
  const repo = await mkdtemp(join(tmpdir(), "ka-e2e-v14-repo-"))

  await execFileAsync("git", ["init", "-b", "main"], { cwd: repo })
  await execFileAsync("git", ["config", "user.email", "e2e@example.com"], { cwd: repo })
  await execFileAsync("git", ["config", "user.name", "E2E"], { cwd: repo })
  await writeFile(join(repo, "README.md"), "# v1.4 Repo\n", "utf8")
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
    await page.emulateMedia({ colorScheme: "light" })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(server.authUrl, { waitUntil: "networkidle" })

    // Dismiss first-visit tour banner
    const dismissBanner = page.locator('[data-tour-banner="true"]').getByRole("button", { name: "Not now" })
    if ((await dismissBanner.count()) > 0) {
      await dismissBanner.click()
    }

    // Register git repo in full mode
    await page.getByRole("button", { name: "Add project" }).click()
    const projectsDialog = page.getByRole("dialog", { name: "Projects" })
    await projectsDialog.getByLabel("Local directory path").fill(repo)
    await projectsDialog.getByRole("button", { name: "Add project" }).click()
    await expect(projectsDialog.getByText("Git repo")).toBeVisible()
    await projectsDialog.getByRole("button", { name: "Close" }).first().click()

    // 1. Add the 1-click all_manual_todos_done automation preset in ColumnsDialog
    await page.getByRole("button", { name: "Columns", exact: true }).click()
    const columnsDialog = page.getByRole("dialog", { name: "Columns" })
    const automations = columnsDialog.locator('[data-columns-automations="true"]')
    await expect(automations).toBeVisible()
    await automations.locator('[data-action="preset-auto-checklist"]').click()
    await expect(automations.locator(".kb-automation-row")).toHaveCount(1)
    await expect(automations.locator(".kb-automation-row")).toContainText("All checklist items completed")
    await expect(automations.locator(".kb-automation-row")).toContainText("Any column → Done")
    await columnsDialog.getByRole("button", { name: "Close" }).first().click()

    // 2. Verify MetricsDialog initially shows empty state
    await page.locator('[data-action="metrics"]').click()
    const metricsEmptyDialog = page.locator('[data-metrics-dialog="true"]')
    await expect(metricsEmptyDialog).toBeVisible()
    await expect(metricsEmptyDialog.locator('[data-metrics-empty="true"]')).toBeVisible()
    await page.getByRole("dialog", { name: "Model & Harness Metrics" }).getByRole("button", { name: "Close" }).first().click()

    // 3. Create a task in "todo"
    await page.getByRole("button", { name: "New task" }).first().click()
    const taskDialog = page.getByRole("dialog", { name: "New task" })
    await taskDialog.getByLabel("Title").fill("Ship v1.4 metrics UI")
    await taskDialog.getByLabel("Branch name").fill("feature/v14-metrics-ui")
    await taskDialog.getByRole("button", { name: "Create task" }).click()

    const todoCol = page.locator('[data-column-id="todo"]')
    const doneCol = page.locator('[data-column-id="done"]')
    await expect(todoCol.locator(".kb-card", { hasText: "Ship v1.4 metrics UI" })).toBeVisible()

    // Add 1 manual checklist item in DetailView and check it off -> card auto-moves to "done"
    await todoCol.locator(".kb-card", { hasText: "Ship v1.4 metrics UI" }).locator(".kb-card-title").click()
    const drawer = page.locator("aside.kb-drawer")
    await expect(drawer).toBeVisible()
    await drawer.getByPlaceholder("Add checklist item…").fill("Verify metrics table")
    await drawer.getByRole("button", { name: "Add", exact: true }).click()
    await expect(drawer.getByRole("checkbox", { name: "Verify metrics table" })).toBeVisible()
    await drawer.getByRole("checkbox", { name: "Verify metrics table" }).check()

    await expect(page.locator(".kb-toast", { hasText: "Automation rule applied." })).toBeVisible()
    await expect(doneCol.locator(".kb-card", { hasText: "Ship v1.4 metrics UI" })).toBeVisible()
    await expect(todoCol.locator(".kb-card", { hasText: "Ship v1.4 metrics UI" })).toHaveCount(0)

    const boardPath = join(repo, "kanban-board.json")
    const savedBoard = JSON.parse(await readFile(boardPath, "utf8")) as {
      tasks: { id: string; categoryID: string }[]
    }
    const taskID = savedBoard.tasks[0]!.id
    expect(savedBoard.tasks[0]!.categoryID).toBe("done")

    // 4. Report running -> idle via POST /api/agent/events with cost/harness/model
    const runRes = await fetch(`${server.url}/api/agent/events`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${server.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        taskId: taskID,
        status: "running",
        harness: "claude-code",
        model: "claude-opus-5-6",
        cost: 0.42,
      }),
    })
    expect(runRes.status).toBe(200)

    await page.waitForTimeout(120)

    const idleRes = await fetch(`${server.url}/api/agent/events`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${server.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        taskId: taskID,
        status: "idle",
        harness: "claude-code",
        model: "claude-opus-5-6",
        cost: 0.42,
      }),
    })
    expect(idleRes.status).toBe(200)

    // Verify TaskRunRecord is visible in DetailView ([data-detail="runs"])
    const runsSection = drawer.locator('[data-detail="runs"]')
    await expect(runsSection).toBeVisible()
    await expect(runsSection.locator(".kb-run-row")).toHaveCount(1)
    await expect(runsSection).toContainText("claude-code")
    await expect(runsSection).toContainText("claude-opus-5-6")
    await expect(runsSection).toContainText("$0.42")
    await expect(runsSection).toContainText("Completed")

    // 5. Open MetricsDialog and verify KPIs & comparison row
    await page.locator('[data-action="metrics"]').click()
    const metricsDialog = page.locator('[data-metrics-dialog="true"]')
    await expect(metricsDialog).toBeVisible()
    await expect(metricsDialog.locator('[data-kpi="totalRuns"]')).toContainText("1")
    await expect(metricsDialog.locator('[data-kpi="totalCost"]')).toContainText("$0.42")
    const metricRow = metricsDialog.locator('[data-metric-row="claude-code::claude-opus-5-6"]')
    await expect(metricRow).toBeVisible()
    await expect(metricRow).toContainText("claude-code")
    await expect(metricRow).toContainText("claude-opus-5-6")
    await expect(metricRow).toContainText("$0.42")
    await page.getByRole("dialog", { name: "Model & Harness Metrics" }).getByRole("button", { name: "Close" }).first().click()

    // 6. Simple mode hides Metrics button and Run History, keeps Automations visible in ColumnsDialog
    const modeSwitch = page.locator(".kb-mode-switch")
    await modeSwitch.locator('[data-mode-option="simple"]').click()
    await expect(page.locator('[data-action="metrics"]')).toHaveCount(0)
    await expect(drawer.locator('[data-detail="runs"]')).toHaveCount(0)
    await page.getByRole("button", { name: "Columns", exact: true }).click()
    const simpleColsDialog = page.getByRole("dialog", { name: "Columns" })
    const simpleAutos = simpleColsDialog.locator('[data-columns-automations="true"]')
    await expect(simpleAutos).toBeVisible()
    await expect(simpleAutos.locator('[data-action="preset-auto-agent"]')).toHaveCount(0)
    await expect(simpleAutos.locator('[data-action="preset-auto-checklist"]')).toBeVisible()
    await simpleColsDialog.getByRole("button", { name: "Close" }).first().click()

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

test("v1.5: reusable task templates and multi-project OverviewView (PT-BR)", async ({
  page,
}) => {
  const configDir = await mkdtemp(join(tmpdir(), "ka-e2e-v15-cfg-"))
  const dataDir = await mkdtemp(join(tmpdir(), "ka-e2e-v15-data-"))
  const archFolder = await mkdtemp(join(tmpdir(), "ka-e2e-v15-arch-"))
  const gitRepo = await mkdtemp(join(tmpdir(), "ka-e2e-v15-git-"))

  await execFileAsync("git", ["init", "-b", "main"], { cwd: gitRepo })
  await execFileAsync("git", ["config", "user.email", "e2e@example.com"], { cwd: gitRepo })
  await execFileAsync("git", ["config", "user.name", "E2E"], { cwd: gitRepo })
  await writeFile(join(gitRepo, "README.md"), "# v1.5 Git Repo\n", "utf8")
  await execFileAsync("git", ["add", "README.md"], { cwd: gitRepo })
  await execFileAsync("git", ["commit", "-m", "initial"], { cwd: gitRepo })

  const formatLocalIso = (daysFromNow: number): string => {
    const d = new Date()
    d.setDate(d.getDate() + daysFromNow)
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, "0")
    const day = String(d.getDate()).padStart(2, "0")
    return `${y}-${m}-${day}`
  }
  const overdueDate = formatLocalIso(-3)

  const server = await startServerProcess(configDir, dataDir)
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text())
  })
  page.on("pageerror", (error) => pageErrors.push(error.message))

  try {
    await page.emulateMedia({ colorScheme: "light" })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(server.authUrl, { waitUntil: "networkidle" })

    // Switch language to Português (BR)
    await page.getByRole("button", { name: "Settings" }).click()
    const settingsDialog = page.getByRole("dialog", { name: "Settings" })
    await settingsDialog.getByLabel("Language").selectOption("pt-BR")
    const settingsPt = page.getByRole("dialog", { name: "Configurações" })
    await expect(settingsPt).toBeVisible()
    await settingsPt.getByRole("button", { name: "Fechar" }).first().click()

    // Dismiss first-visit tour banner
    const dismissBanner = page.locator('[data-tour-banner="true"]').getByRole("button", { name: "Agora não" })
    if ((await dismissBanner.count()) > 0) {
      await dismissBanner.click()
    }

    // 1. Register Simple Architecture project
    await page.getByRole("button", { name: "Adicionar projeto" }).click()
    const projectsDialog = page.getByRole("dialog", { name: "Projetos" })
    await projectsDialog.getByLabel("Caminho da pasta local").fill(archFolder)
    await projectsDialog.getByLabel("Nome de exibição (opcional)").fill("Residencial Jardins")
    await projectsDialog.getByLabel("Tipo de Kanban").selectOption("simple")
    await projectsDialog.getByLabel("Modelo de etapas").selectOption("architecture")
    await projectsDialog.getByRole("button", { name: "Adicionar projeto" }).click()
    await expect(projectsDialog.locator('.kb-badge[data-mode="simple"]')).toHaveText("Simplificado")
    await projectsDialog.getByRole("button", { name: "Fechar" }).first().click()

    // Create a source card with tags, revision R00, assignee, overdue date, notes, and checklist items
    await page.getByRole("button", { name: "Nova tarefa" }).first().click()
    const sourceDialog = page.getByRole("dialog", { name: "Nova tarefa" })
    await sourceDialog.getByLabel("Título").fill("Projeto Legal — Torre A")
    await sourceDialog.getByLabel("Coluna").selectOption("projeto-legal")
    await sourceDialog.locator('[data-field="revision"]').fill("R00")
    await sourceDialog.locator('[data-field="assignee"]').fill("Ana Silva")
    await sourceDialog.locator('[data-field="dueDate"]').fill(overdueDate)
    await sourceDialog.getByRole("button", { name: "Legal / Prefeitura", exact: true }).click()
    await sourceDialog.getByLabel("Notas").fill("Checklist padrão de protocolo municipal.")
    await sourceDialog.getByLabel("Checklist passo a passo").fill("Conferir quadro de áreas")
    await sourceDialog.getByRole("button", { name: "Adicionar etapa" }).click()
    await sourceDialog.getByLabel("Checklist passo a passo").fill("Emitir RRT municipal")
    await sourceDialog.getByRole("button", { name: "Adicionar etapa" }).click()
    await sourceDialog.getByRole("button", { name: "Criar tarefa" }).click()

    const cardA = page.locator(".kb-card", { hasText: "Projeto Legal — Torre A" })
    await expect(cardA).toBeVisible()
    await expect(cardA.locator('[data-badge="revision"]')).toHaveText("R00")
    await expect(cardA.locator('[data-badge="dueDate"]')).toHaveAttribute("data-due", "overdue")

    // Open DetailView, mark 1 checklist item done, and save card as a reusable template
    await cardA.locator(".kb-card-title").click()
    const drawer = page.locator("aside.kb-drawer")
    await expect(drawer).toBeVisible()
    await drawer.getByRole("checkbox", { name: "Conferir quadro de áreas" }).check()
    await expect(cardA).toContainText("1/2")

    await drawer.locator('[data-action="save-template"]').click()
    const promptDialog = page.getByRole("dialog", { name: "Nome do modelo de cartão" })
    await expect(promptDialog).toBeVisible()
    await promptDialog.getByLabel("Nome do modelo de cartão").fill("Modelo Protocolo Legal")
    await promptDialog.getByRole("button", { name: "Salvar" }).click()
    await expect(page.locator(".kb-toast", { hasText: "Modelo “Modelo Protocolo Legal” salvo." })).toBeVisible()

    // Open New Task dialog, select template, verify pre-filled fields & pending checklist items
    await page.getByRole("button", { name: "Nova tarefa" }).first().click()
    const tplDialog = page.getByRole("dialog", { name: "Nova tarefa" })
    const templateSelect = tplDialog.locator('[data-field="taskTemplate"]')
    await expect(templateSelect).toBeVisible()
    const templateOptionValue = await templateSelect.locator("option", { hasText: "Modelo Protocolo Legal" }).getAttribute("value")
    expect(templateOptionValue).toBeTruthy()
    await templateSelect.selectOption(templateOptionValue!)

    await expect(page.locator(".kb-toast", { hasText: "Modelo “Modelo Protocolo Legal” aplicado." })).toBeVisible()
    await expect(tplDialog.getByLabel("Coluna")).toHaveValue("projeto-legal")
    await expect(tplDialog.locator('[data-field="revision"]')).toHaveValue("R00")
    await expect(tplDialog.locator('[data-field="assignee"]')).toHaveValue("Ana Silva")
    await expect(tplDialog.getByLabel("Notas")).toHaveValue("Checklist padrão de protocolo municipal.")
    await expect(tplDialog.getByRole("button", { name: "Legal / Prefeitura", exact: true })).toHaveAttribute("aria-pressed", "true")
    await expect(tplDialog).toContainText("Conferir quadro de áreas")
    await expect(tplDialog).toContainText("Emitir RRT municipal")
    await expect(tplDialog.locator(".kb-todo")).toHaveCount(2)

    await tplDialog.getByLabel("Título").fill("Projeto Legal — Torre B")
    await tplDialog.getByRole("button", { name: "Criar tarefa" }).click()

    const cardB = page.locator(".kb-card", { hasText: "Projeto Legal — Torre B" })
    await expect(cardB).toBeVisible()
    await expect(cardB.locator('[data-badge="revision"]')).toHaveText("R00")
    await expect(cardB).toContainText("0/2")

    const archBoardPath = join(archFolder, "kanban-board.json")
    const archBoard = JSON.parse(await readFile(archBoardPath, "utf8")) as {
      taskTemplates?: { name: string }[]
      tasks: { title: string; manualTodos?: { completed: boolean; status: string }[] }[]
    }
    expect(archBoard.taskTemplates?.map((t) => t.name)).toEqual(["Modelo Protocolo Legal"])
    const createdCardB = archBoard.tasks.find((t) => t.title === "Projeto Legal — Torre B")
    expect(createdCardB?.manualTodos?.every((item) => item.completed === false && item.status === "pending")).toBe(true)

    // 2. Register Full Git project and report a running agent
    await page.getByRole("button", { name: "Projetos" }).click()
    const projectsDialog2 = page.getByRole("dialog", { name: "Projetos" })
    await projectsDialog2.getByLabel("Caminho da pasta local").fill(gitRepo)
    await projectsDialog2.getByLabel("Nome de exibição (opcional)").fill("App Backend")
    await projectsDialog2.getByLabel("Tipo de Kanban").selectOption("full")
    await projectsDialog2.getByRole("button", { name: "Adicionar projeto" }).click()
    await projectsDialog2.locator(`[title="${gitRepo}"]`).waitFor({ state: "visible" })
    await projectsDialog2.getByRole("button", { name: "Fechar" }).first().click()

    await page.getByRole("button", { name: "Nova tarefa" }).first().click()
    const gitTaskDialog = page.getByRole("dialog", { name: "Nova tarefa" })
    await gitTaskDialog.getByLabel("Título").fill("Implementar API v2")
    await gitTaskDialog.getByLabel("Nome da branch").fill("feature/api-v2")
    await gitTaskDialog.getByLabel("Criar uma worktree git").click()
    await gitTaskDialog.getByRole("button", { name: "Criar tarefa" }).click()
    await expect(page.locator(".kb-card", { hasText: "Implementar API v2" })).toBeVisible()

    const gitBoardPath = join(gitRepo, "kanban-board.json")
    const gitBoard = JSON.parse(await readFile(gitBoardPath, "utf8")) as {
      tasks: { id: string }[]
    }
    const gitTaskID = gitBoard.tasks[0]!.id

    const runRes = await fetch(`${server.url}/api/agent/events`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${server.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        taskId: gitTaskID,
        status: "running",
        harness: "claude-code",
        model: "claude-opus-5-6",
      }),
    })
    expect(runRes.status).toBe(200)

    // 3. Switch to Visão geral (OverviewView) and verify both projects + attention items
    await page.locator(".kb-subbar .kb-switch").getByRole("button", { name: "Visão geral", exact: true }).click()
    const overview = page.locator('[data-overview-view="true"]')
    await expect(overview).toBeVisible()

    const projectsGrid = overview.locator('[data-overview-projects="true"]')
    await expect(projectsGrid).toBeVisible()
    await expect(projectsGrid.locator(".kb-overview-card")).toHaveCount(2)
    const archProjCard = projectsGrid.locator(".kb-overview-card", { hasText: "Residencial Jardins" })
    const gitProjCard = projectsGrid.locator(".kb-overview-card", { hasText: "App Backend" })
    await expect(archProjCard).toContainText("Simplificado")
    await expect(archProjCard).toContainText("1 atrasada(s)")
    await expect(gitProjCard).toContainText("Completo (Git)")
    await expect(gitProjCard).toContainText("1 rodando")

    const attentionList = overview.locator('[data-overview-attention="true"]')
    await expect(attentionList).toBeVisible()
    const archAttention = attentionList.locator(".kb-overview-attention-item", { hasText: "Projeto Legal — Torre A" })
    const gitAttention = attentionList.locator(".kb-overview-attention-item", { hasText: "Implementar API v2" })
    await expect(archAttention).toBeVisible()
    await expect(archAttention).toContainText("Residencial Jardins")
    await expect(archAttention.locator('[data-badge="revision"]')).toHaveText("R00")
    await expect(archAttention.locator('[data-badge="dueDate"]')).toHaveAttribute("data-due", "overdue")
    await expect(gitAttention).toBeVisible()
    await expect(gitAttention).toContainText("App Backend")
    await expect(gitAttention.locator('[data-badge="running"]')).toContainText("Em execução")

    await page.waitForTimeout(150)
    // Dismiss any visible toast before capturing the screenshot
    const toastClose = page.locator(".kb-toast button")
    for (let i = 0; i < 10 && (await toastClose.count()) > 0; i++) {
      await toastClose.first().click({ timeout: 1000 }).catch(() => undefined)
    }
    await maybeScreenshot(page, "overview-multi-project-ptbr.png")

    // Clicking an attention item navigates cleanly into the other project's task detail
    await archAttention.click()
    await expect(page.locator(".kb-detail-title")).toHaveText("Projeto Legal — Torre A")
    await expect(page.locator('[data-detail="revision"]')).toHaveText("R00")

    expect(consoleErrors).toEqual([])
    expect(pageErrors).toEqual([])
  } finally {
    server.proc.kill("SIGTERM")
    await new Promise((r) => setTimeout(r, 300))
    await rm(configDir, { recursive: true, force: true }).catch(() => undefined)
    await rm(dataDir, { recursive: true, force: true }).catch(() => undefined)
    await rm(archFolder, { recursive: true, force: true }).catch(() => undefined)
    await rm(gitRepo, { recursive: true, force: true }).catch(() => undefined)
  }
})
