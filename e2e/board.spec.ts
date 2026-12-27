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

test("simplified engineering mode: non-Git folder, PT-BR, checklist, detail drawer, lossless mode switch, ColumnsDialog preset", async ({
  page,
}) => {
  const configDir = await mkdtemp(join(tmpdir(), "ka-e2e-simple-cfg-"))
  const dataDir = await mkdtemp(join(tmpdir(), "ka-e2e-simple-data-"))
  const engFolder = await mkdtemp(join(tmpdir(), "ka-e2e-eng-"))
  const defaultFolder = await mkdtemp(join(tmpdir(), "ka-e2e-default-"))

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

    // 2. Register a plain (non-Git) folder in Simplified mode with Engineering & Architecture preset
    await page.getByRole("button", { name: "Adicionar projeto" }).click()
    const projectsDialog = page.getByRole("dialog", { name: "Projetos" })
    await projectsDialog.getByLabel("Caminho da pasta local").fill(engFolder)
    await projectsDialog.getByLabel("Tipo de Kanban").selectOption("simple")
    await expect(projectsDialog.getByLabel("Modelo de etapas")).toBeVisible()
    await projectsDialog.getByLabel("Modelo de etapas").selectOption("engineering")
    await projectsDialog.getByRole("button", { name: "Adicionar projeto" }).click()
    await expect(projectsDialog.getByText("Pasta", { exact: true })).toBeVisible()
    await expect(projectsDialog.locator('.kb-badge[data-mode="simple"]')).toHaveText("Simplificado")
    await projectsDialog.getByRole("button", { name: "Fechar" }).first().click()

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

    // 3. Create a card WITHOUT any Git branch, with initial step-by-step checklist items
    await page.getByRole("button", { name: "Nova tarefa" }).first().click()
    const taskDialog = page.getByRole("dialog", { name: "Nova tarefa" })
    await expect(taskDialog.getByLabel("Nome da branch")).toHaveCount(0)
    await expect(taskDialog.getByLabel("Harness / agente")).toHaveCount(0)
    await expect(taskDialog.getByLabel("Modelo")).toHaveCount(0)
    await expect(taskDialog.getByLabel("Prompt")).toHaveCount(0)
    await expect(taskDialog.getByLabel("Criar uma worktree git")).toHaveCount(0)

    await taskDialog.getByLabel("Título").fill("Revisão da planta baixa — 2º pavimento")
    await taskDialog.getByLabel("Notas").fill("Conferir cotas estruturais e eixos hidráulicos.")
    await taskDialog.getByLabel("Checklist passo a passo").fill("Validar eixos estruturais")
    await taskDialog.getByRole("button", { name: "Adicionar etapa" }).click()
    await taskDialog.getByLabel("Checklist passo a passo").fill("Compatibilizar prumada hidráulica")
    await taskDialog.getByRole("button", { name: "Adicionar etapa" }).click()
    await expect(taskDialog).toContainText("Validar eixos estruturais")
    await expect(taskDialog).toContainText("Compatibilizar prumada hidráulica")
    await taskDialog.getByRole("button", { name: "Criar tarefa" }).click()

    // Verify all 5 Engineering & Architecture stage columns render in PT-BR
    const expectedStages = [
      "Briefing / Levantamento",
      "Estudo Preliminar",
      "Anteprojeto",
      "Projeto Executivo",
      "Aprovação / Entrega",
    ]
    for (const stage of expectedStages) {
      await expect(page.locator(".kb-col-title", { hasText: stage })).toBeVisible()
    }

    const card = page.locator(".kb-card", { hasText: "Revisão da planta baixa — 2º pavimento" })
    await expect(card).toBeVisible()
    await expect(card).toContainText("0/2")
    await expect(card.locator(".kb-card-branch")).toHaveCount(0)
    await expect(card.locator(".kb-card-status")).toHaveCount(0)
    await expect(card.locator(".kb-badge")).toHaveCount(0)
    await expect(card).not.toContainText("$")

    const engBoardPath = join(engFolder, "kanban-board.json")
    const engBoardInitial = JSON.parse(await readFile(engBoardPath, "utf8")) as {
      mode?: string
      categories: { id: string; name: string }[]
      tasks: { branch: string; manualTodos?: { content: string; completed: boolean }[] }[]
    }
    expect(engBoardInitial.mode).toBe("simple")
    expect(engBoardInitial.categories.map((c) => c.id)).toEqual([
      "briefing",
      "estudo-preliminar",
      "anteprojeto",
      "projeto-executivo",
      "entrega",
    ])
    expect(engBoardInitial.tasks).toHaveLength(1)
    expect(engBoardInitial.tasks[0]!.branch).toBe("")
    expect(engBoardInitial.tasks[0]!.manualTodos).toHaveLength(2)

    // 4. Open card DetailView by double-clicking, verify no Git chrome, check off checklist item & persist
    await card.dblclick()
    const drawer = page.locator("aside.kb-drawer")
    await expect(drawer).toBeVisible()
    await expect(drawer.getByText("Checklist passo a passo")).toBeVisible()
    await expect(drawer.getByText("0 de 2 concluídos")).toBeVisible()
    await expect(drawer.getByText("Branch", { exact: true })).toHaveCount(0)
    await expect(drawer.getByText("Command", { exact: true })).toHaveCount(0)
    await expect(drawer.getByText("Prompt", { exact: true })).toHaveCount(0)
    await expect(drawer.getByText("Alterações", { exact: true })).toHaveCount(0)
    await expect(drawer.getByRole("button", { name: "Copiar comando" })).toHaveCount(0)
    await expect(drawer.getByRole("button", { name: "Abrir no editor" })).toHaveCount(0)

    await drawer.getByRole("checkbox", { name: "Validar eixos estruturais" }).check()
    await expect(drawer.getByText("1 de 2 concluídos")).toBeVisible()
    await expect(card).toContainText("1/2")

    await expect
      .poll(async () => {
        const json = JSON.parse(await readFile(engBoardPath, "utf8")) as {
          tasks: { manualTodos?: { completed: boolean }[] }[]
        }
        return json.tasks[0]?.manualTodos?.map((item) => item.completed)
      })
      .toEqual([true, false])

    // Reload and verify checklist completion, PT-BR, and Simplified Engineering board persist
    await page.reload({ waitUntil: "networkidle" })
    await expect(page.locator(".kb-col-title")).toHaveCount(5)
    const reloadedCard = page.locator(".kb-card", { hasText: "Revisão da planta baixa — 2º pavimento" })
    await expect(reloadedCard).toBeVisible()
    await expect(reloadedCard).toContainText("1/2")
    await expect(modeSwitch.locator('[data-mode-option="simple"]')).toHaveAttribute("aria-pressed", "true")

    await maybeScreenshot(page, "simplified-engineering-ptbr.png")

    // 5. Lossless mode switching: Simplified -> Full -> Simplified via topbar .kb-mode-switch
    await modeSwitch.locator('[data-mode-option="full"]').click()
    await expect(modeSwitch.locator('[data-mode-option="full"]')).toHaveAttribute("aria-pressed", "true")
    await expect(reloadedCard).toBeVisible()
    await expect(reloadedCard).toContainText("1/2")

    await reloadedCard.click()
    const fullDrawer = page.locator("aside.kb-drawer")
    await expect(fullDrawer).toBeVisible()
    await expect(fullDrawer.getByText("Branch", { exact: true })).toBeVisible()
    await expect(fullDrawer.getByText("Command", { exact: true })).toBeVisible()
    await expect(fullDrawer.getByText("Alterações", { exact: true })).toBeVisible()
    await expect(fullDrawer.getByRole("button", { name: "Copiar comando" }).first()).toBeVisible()

    await modeSwitch.locator('[data-mode-option="simple"]').click()
    await expect(modeSwitch.locator('[data-mode-option="simple"]')).toHaveAttribute("aria-pressed", "true")
    await expect(reloadedCard).toBeVisible()
    await expect(reloadedCard).toContainText("1/2")
    await expect(fullDrawer.getByText("Branch", { exact: true })).toHaveCount(0)
    await expect(fullDrawer.getByText("Command", { exact: true })).toHaveCount(0)
    await expect(fullDrawer.getByText("Alterações", { exact: true })).toHaveCount(0)

    await expect
      .poll(async () => {
        const json = JSON.parse(await readFile(engBoardPath, "utf8")) as {
          mode?: string
          tasks: { title: string; manualTodos?: { completed: boolean }[] }[]
        }
        return {
          mode: json.mode,
          title: json.tasks[0]?.title,
          completed: json.tasks[0]?.manualTodos?.map((item) => item.completed),
        }
      })
      .toEqual({
        mode: "simple",
        title: "Revisão da planta baixa — 2º pavimento",
        completed: [true, false],
      })

    // 6. Apply Engineering preset from ColumnsDialog without losing existing cards
    await page.getByRole("button", { name: "Projetos" }).click()
    const projectsDialog2 = page.getByRole("dialog", { name: "Projetos" })
    await projectsDialog2.getByLabel("Caminho da pasta local").fill(defaultFolder)
    await projectsDialog2.getByLabel("Tipo de Kanban").selectOption("simple")
    await projectsDialog2.getByLabel("Modelo de etapas").selectOption("default")
    await projectsDialog2.getByRole("button", { name: "Adicionar projeto" }).click()
    await projectsDialog2.locator(`[title="${defaultFolder}"]`).waitFor({ state: "visible" })
    await projectsDialog2.getByRole("button", { name: "Fechar" }).first().click()

    await page.getByRole("button", { name: "Nova tarefa" }).first().click()
    const defaultTaskDialog = page.getByRole("dialog", { name: "Nova tarefa" })
    await defaultTaskDialog.getByLabel("Título").fill("Estudo de viabilidade")
    await defaultTaskDialog.getByLabel("Coluna").selectOption("in-progress")
    await defaultTaskDialog.getByRole("button", { name: "Criar tarefa" }).click()
    await expect(page.locator(".kb-col-title")).toHaveCount(3)
    await expect(page.locator('[data-column-id="in-progress"] .kb-card', { hasText: "Estudo de viabilidade" })).toBeVisible()

    await page.getByRole("button", { name: "Colunas", exact: true }).click()
    const columnsDialog = page.getByRole("dialog", { name: "Colunas" })
    await columnsDialog.getByRole("button", { name: "Aplicar etapas de Engenharia / Arquitetura" }).click()
    const confirmPreset = page.getByRole("dialog", { name: "Aplicar etapas de Engenharia / Arquitetura?" })
    await expect(confirmPreset).toBeVisible()
    await confirmPreset.getByRole("button", { name: "Salvar" }).click()
    await columnsDialog.getByRole("button", { name: "Fechar" }).first().click()

    for (const stage of expectedStages) {
      await expect(page.locator(".kb-col-title", { hasText: stage })).toBeVisible()
    }
    await expect(page.locator('[data-column-id="briefing"] .kb-card', { hasText: "Estudo de viabilidade" })).toBeVisible()

    const defaultBoardPath = join(defaultFolder, "kanban-board.json")
    await expect
      .poll(async () => {
        const json = JSON.parse(await readFile(defaultBoardPath, "utf8")) as {
          categories: { id: string }[]
          tasks: { title: string; categoryID: string }[]
        }
        return {
          cols: json.categories.map((c) => c.id),
          task: json.tasks.map((t) => ({ title: t.title, categoryID: t.categoryID })),
        }
      })
      .toEqual({
        cols: ["briefing", "estudo-preliminar", "anteprojeto", "projeto-executivo", "entrega"],
        task: [{ title: "Estudo de viabilidade", categoryID: "briefing" }],
      })

    expect(consoleErrors).toEqual([])
    expect(pageErrors).toEqual([])
  } finally {
    server.proc.kill("SIGTERM")
    await new Promise((r) => setTimeout(r, 300))
    await rm(configDir, { recursive: true, force: true }).catch(() => undefined)
    await rm(dataDir, { recursive: true, force: true }).catch(() => undefined)
    await rm(engFolder, { recursive: true, force: true }).catch(() => undefined)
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
    await taskDialog1.getByLabel("Coluna").selectOption("briefing")
    await taskDialog1.getByLabel("Checklist passo a passo").fill("Conferir curvas de nível")
    await taskDialog1.getByRole("button", { name: "Adicionar etapa" }).click()
    await taskDialog1.getByRole("button", { name: "Criar tarefa" }).click()

    await page.getByRole("button", { name: "Nova tarefa" }).first().click()
    const taskDialog2 = page.getByRole("dialog", { name: "Nova tarefa" })
    await taskDialog2.getByLabel("Título").fill("Compatibilização estrutural")
    await taskDialog2.getByLabel("Coluna").selectOption("anteprojeto")
    await taskDialog2.getByLabel("Checklist passo a passo").fill("Validar pilares e vigas")
    await taskDialog2.getByRole("button", { name: "Adicionar etapa" }).click()
    await taskDialog2.getByRole("button", { name: "Criar tarefa" }).click()

    await expect(page.locator(".kb-col-title")).toHaveCount(5)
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
    await expect(page.locator(".kb-col-title")).toHaveCount(5)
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
    await expect(page.locator(".kb-col-title")).toHaveCount(5)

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
