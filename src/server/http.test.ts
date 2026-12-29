import { execFile, type ChildProcess } from "node:child_process"
import { EventEmitter } from "node:events"
import { existsSync, realpathSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { request as httpRequest } from "node:http"
import { tmpdir } from "node:os"
import { delimiter, join, resolve } from "node:path"
import { promisify } from "node:util"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { addAutomation, createTask, defaultBoard, tagsOf, updateCategory } from "../shared/board.ts"
import { startKanbanServer, type KanbanServer } from "./http.ts"

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []
const servers: KanbanServer[] = []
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

async function rawGet(url: string, headers: Record<string, string>) {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>(
    (resolvePromise, rejectPromise) => {
      const target = new URL(url)
      const req = httpRequest(
        {
          hostname: target.hostname,
          port: target.port,
          path: target.pathname + target.search,
          method: "GET",
          headers,
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
          res.on("end", () =>
            resolvePromise({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          )
        },
      )
      req.on("error", rejectPromise)
      req.end()
    },
  )
}

afterEach(async () => {
  while (servers.length > 0) await servers.pop()!.close()
  while (tempDirs.length > 0) await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined)
})

describe("HTTP + SSE server", () => {
  it("enforces token auth, Host allowlist, Origin allowlist, and exchanges cookie on /?token=", async () => {
    const configDir = await makeTempDir("ka-cfg-")
    const dataDir = await makeTempDir("ka-data-")
    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: false })
    servers.push(server)

    // Unauthenticated API request rejected
    const unauth = await fetch(`${server.url}/api/health`)
    expect(unauth.status).toBe(401)

    // Bad Host header rejected (DNS rebinding guard)
    const badHost = await rawGet(`${server.url}/api/health`, {
      Host: "evil.example.com",
      Authorization: `Bearer ${server.token}`,
    })
    expect(badHost.status).toBe(403)

    // Cross-origin request rejected (CSRF guard)
    const badOrigin = await rawGet(`${server.url}/api/health`, {
      Host: `127.0.0.1:${server.port}`,
      Origin: "https://evil.example.com",
      Authorization: `Bearer ${server.token}`,
    })
    expect(badOrigin.status).toBe(403)

    // Mismatched loopback port rejected
    const badPortOrigin = await rawGet(`${server.url}/api/health`, {
      Host: `127.0.0.1:${server.port}`,
      Origin: "http://localhost:9999",
      Authorization: `Bearer ${server.token}`,
    })
    expect(badPortOrigin.status).toBe(403)

    // Same-port loopback alias allowed (localhost <-> 127.0.0.1)
    const loopbackAlias = await rawGet(`${server.url}/api/health`, {
      Host: `127.0.0.1:${server.port}`,
      Origin: `http://localhost:${server.port}`,
      Authorization: `Bearer ${server.token}`,
    })
    expect(loopbackAlias.status).toBe(200)

    // Cookie exchange strips token via 302 redirect
    const exchange = await rawGet(server.authUrl, {
      Host: `127.0.0.1:${server.port}`,
    })
    expect(exchange.status).toBe(302)
    expect(exchange.headers.location).toBe("/")
    const setCookie = String(exchange.headers["set-cookie"] ?? "")
    expect(setCookie).toContain("kanban_token=")
    expect(setCookie).toContain("HttpOnly")
    expect(setCookie).toContain("SameSite=Strict")

    const cookiePair = setCookie.split(";")[0]!
    const authed = await rawGet(`${server.url}/api/health`, {
      Host: `127.0.0.1:${server.port}`,
      Cookie: cookiePair,
    })
    expect(authed.status).toBe(200)
    const health = JSON.parse(authed.body) as Record<string, unknown>
    expect(health.ok).toBe(true)
    expect(health.url).toBe(server.url)
    expect(health.port).toBe(server.port)
    expect(health.pid).toBe(process.pid)
    expect("token" in health).toBe(false)
    expect(authed.body).not.toContain(server.token)
  })

  it("handles project registration, ETag conflict protection, agent events, and SSE broadcast", async () => {
    const configDir = await makeTempDir("ka-cfg-")
    const dataDir = await makeTempDir("ka-data-")
    const repo = await makeTempDir("ka-repo-")
    await execFileAsync("git", ["init", "-b", "main"], { cwd: repo })
    await execFileAsync("git", ["config", "user.email", "t@example.com"], { cwd: repo })
    await execFileAsync("git", ["config", "user.name", "Test"], { cwd: repo })
    await writeFile(join(repo, "README.md"), "hi\n", "utf8")
    await execFileAsync("git", ["add", "README.md"], { cwd: repo })
    await execFileAsync("git", ["commit", "-m", "init"], { cwd: repo })

    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: false })
    servers.push(server)
    const authHeaders = {
      Authorization: `Bearer ${server.token}`,
      "Content-Type": "application/json",
    }

    // Subscribe to SSE before triggering updates
    const sseAbort = new AbortController()
    const sseRes = await fetch(`${server.url}/api/events`, {
      headers: { Authorization: `Bearer ${server.token}` },
      signal: sseAbort.signal,
    })
    expect(sseRes.status).toBe(200)
    const reader = sseRes.body!.getReader()
    const decoder = new TextDecoder()
    let sseBuffer = ""
    const readUntil = async (needle: string) => {
      const deadline = Date.now() + 3000
      while (!sseBuffer.includes(needle) && Date.now() < deadline) {
        const { value, done } = await reader.read()
        if (done) break
        sseBuffer += decoder.decode(value, { stream: true })
      }
      return sseBuffer
    }

    // Register project
    const addRes = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: repo }),
    })
    expect(addRes.status).toBe(201)
    const { project } = (await addRes.json()) as { project: { id: string; root: string; name: string } }

    // Initial board
    const getRes = await fetch(`${server.url}/api/projects/${project.id}/board`, { headers: authHeaders })
    expect(getRes.status).toBe(200)
    const initial = (await getRes.json()) as { board: ReturnType<typeof defaultBoard>; etag: string }

    // Save a task
    const nextBoard = createTask(initial.board, {
      id: "task_http_1",
      title: "HTTP task",
      branch: "feature/http-1",
      projectID: project.id,
      projectRoot: project.root,
      projectName: project.name,
      categoryID: "todo",
      now: 1,
    })
    const putRes = await fetch(`${server.url}/api/projects/${project.id}/board`, {
      method: "PUT",
      headers: { ...authHeaders, "If-Match": initial.etag },
      body: JSON.stringify({ board: nextBoard }),
    })
    expect(putRes.status).toBe(200)
    const saved = (await putRes.json()) as { etag: string }
    expect(saved.etag).not.toBe(initial.etag)

    // Stale ETag returns 409 Conflict
    const conflictRes = await fetch(`${server.url}/api/projects/${project.id}/board`, {
      method: "PUT",
      headers: { ...authHeaders, "If-Match": "stale-etag" },
      body: JSON.stringify({ board: initial.board }),
    })
    expect(conflictRes.status).toBe(409)

    // Agent event broadcasts live.updated via SSE
    const evtRes = await fetch(`${server.url}/api/agent/events`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        taskId: "task_http_1",
        status: "running",
        harness: "codex",
        model: "qwen-4",
        cost: 0.25,
      }),
    })
    expect(evtRes.status).toBe(200)

    const stream = await readUntil("event: live.updated")
    expect(stream).toContain("event: board.changed")
    expect(stream).toContain("event: live.updated")

    const liveRes = await fetch(`${server.url}/api/live?projectId=${project.id}`, { headers: authHeaders })
    const liveData = (await liveRes.json()) as {
      tasks: Record<string, { status: string; harness?: string; model?: string; cost: number }>
    }
    expect(liveData.tasks.task_http_1?.status).toBe("running")
    expect(liveData.tasks.task_http_1?.harness).toBe("codex")
    expect(liveData.tasks.task_http_1?.model).toBe("qwen-4")
    expect(liveData.tasks.task_http_1?.cost).toBe(0.25)

    sseAbort.abort()
  })

  it("persists defaultKanbanMode, locale, and tourCompleted prefs via PUT /api/prefs", async () => {
    const configDir = await makeTempDir("ka-cfg-")
    const dataDir = await makeTempDir("ka-data-")
    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: false })
    servers.push(server)
    const authHeaders = {
      Authorization: `Bearer ${server.token}`,
      "Content-Type": "application/json",
    }

    const initialRes = await fetch(`${server.url}/api/prefs`, { headers: authHeaders })
    const initial = (await initialRes.json()) as { tourCompleted: boolean }
    expect(initial.tourCompleted).toBe(false)

    const putRes = await fetch(`${server.url}/api/prefs`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        defaultKanbanMode: "simple",
        locale: "pt-BR",
        tourCompleted: true,
        defaultHarness: "  antigravity  ",
        defaultModel: "  gemini-helium-high  ",
      }),
    })
    expect(putRes.status).toBe(200)
    const updated = (await putRes.json()) as {
      defaultKanbanMode: string
      locale: string
      tourCompleted: boolean
      defaultHarness: string
      defaultModel: string
    }
    expect(updated.defaultKanbanMode).toBe("simple")
    expect(updated.locale).toBe("pt-BR")
    expect(updated.tourCompleted).toBe(true)
    expect(updated.defaultHarness).toBe("antigravity")
    expect(updated.defaultModel).toBe("gemini-helium-high")

    // Invalid values fall back to persisted valid values
    const badRes = await fetch(`${server.url}/api/prefs`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        defaultKanbanMode: "invalid",
        locale: "xx-YY",
        tourCompleted: "yes",
        defaultModel: 42,
      }),
    })
    expect(badRes.status).toBe(200)
    const afterBad = (await badRes.json()) as {
      defaultKanbanMode: string
      locale: string
      tourCompleted: boolean
      defaultModel: string
    }
    expect(afterBad.defaultKanbanMode).toBe("simple")
    expect(afterBad.locale).toBe("pt-BR")
    expect(afterBad.tourCompleted).toBe(true)
    expect(afterBad.defaultModel).toBe("gemini-helium-high")

    const getRes = await fetch(`${server.url}/api/prefs`, { headers: authHeaders })
    const fetched = (await getRes.json()) as {
      defaultKanbanMode: string
      locale: string
      tourCompleted: boolean
      defaultHarness: string
      defaultModel: string
    }
    expect(fetched.defaultKanbanMode).toBe("simple")
    expect(fetched.locale).toBe("pt-BR")
    expect(fetched.tourCompleted).toBe(true)
    expect(fetched.defaultHarness).toBe("antigravity")
    expect(fetched.defaultModel).toBe("gemini-helium-high")
  })

  it("initializes engineering preset on POST /api/projects without overwriting existing boards", async () => {
    const configDir = await makeTempDir("ka-cfg-")
    const dataDir = await makeTempDir("ka-data-")
    const folder = await makeTempDir("ka-eng-")
    const existingDir = await makeTempDir("ka-existing-")
    const existingBoard = {
      ...defaultBoard(),
      categories: [{ id: "custom-col", name: "Custom", color: "#5b8def", position: 0 }],
      tasks: [],
    }
    await writeFile(join(existingDir, "kanban-board.json"), JSON.stringify(existingBoard, null, 2) + "\n", "utf8")

    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: false })
    servers.push(server)
    const authHeaders = {
      Authorization: `Bearer ${server.token}`,
      "Content-Type": "application/json",
    }

    // Set PT-BR locale so preset names are localized
    await fetch(`${server.url}/api/prefs`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ locale: "pt-BR" }),
    })

    // Reject invalid kanbanMode / preset
    const badMode = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: folder, kanbanMode: "turbo" }),
    })
    expect(badMode.status).toBe(400)

    const badPreset = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: folder, kanbanMode: "simple", preset: "unknown" }),
    })
    expect(badPreset.status).toBe(400)

    // Valid simple + engineering preset initializes kanban-board.json
    const addRes = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: folder, name: "Casa Verde", kanbanMode: "simple", preset: "engineering" }),
    })
    expect(addRes.status).toBe(201)
    const added = (await addRes.json()) as {
      project: { id: string; root: string; kanbanMode: string; hasBoardFile: boolean }
    }
    expect(added.project.kanbanMode).toBe("simple")
    expect(added.project.hasBoardFile).toBe(true)

    const boardRes = await fetch(`${server.url}/api/projects/${added.project.id}/board`, { headers: authHeaders })
    expect(boardRes.status).toBe(200)
    const loaded = (await boardRes.json()) as {
      board: ReturnType<typeof defaultBoard>
      exists: boolean
    }
    expect(loaded.exists).toBe(true)
    expect(loaded.board.mode).toBe("simple")
    expect(loaded.board.categories.map((c) => c.id)).toEqual([
      "dados-entrada",
      "pre-dimensionamento",
      "modelagem-calculo",
      "compatibilizacao",
      "pranchas-memoriais",
      "art-entrega",
    ])
    expect(loaded.board.categories[0]?.name).toBe("Dados de Entrada / Briefing")
    expect(tagsOf(loaded.board, added.project.id).some((tag) => tag.id === "tag_eng_estrutural")).toBe(true)

    // Architecture preset returns 6 columns + initial tags even on an empty board
    const archDir = await makeTempDir("ka-arch-")
    const archRes = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: archDir, name: "Casa Azul", kanbanMode: "simple", preset: "architecture" }),
    })
    expect(archRes.status).toBe(201)
    const archAdded = (await archRes.json()) as { project: { id: string } }
    const archBoardRes = await fetch(`${server.url}/api/projects/${archAdded.project.id}/board`, {
      headers: authHeaders,
    })
    const archLoaded = (await archBoardRes.json()) as {
      board: ReturnType<typeof defaultBoard>
    }
    expect(archLoaded.board.categories).toHaveLength(6)
    expect(archLoaded.board.categories.map((c) => c.id)).toEqual([
      "briefing",
      "estudo-preliminar",
      "anteprojeto",
      "projeto-legal",
      "projeto-executivo",
      "entrega",
    ])
    expect(tagsOf(archLoaded.board, archAdded.project.id).some((tag) => tag.id === "tag_arch_interiores")).toBe(true)
    expect(archLoaded.board.tasks).toEqual([])

    // Existing kanban-board.json must NOT be overwritten
    const addExisting = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: existingDir, kanbanMode: "simple", preset: "engineering" }),
    })
    expect(addExisting.status).toBe(201)
    const diskRaw = JSON.parse(await readFile(join(existingDir, "kanban-board.json"), "utf8")) as {
      categories: { id: string }[]
    }
    expect(diskRaw.categories.map((c) => c.id)).toEqual(["custom-col"])
  })

  it("supports PATCH /api/projects/:id to switch kanbanMode and preserves board.mode on PUT/GET", async () => {
    const configDir = await makeTempDir("ka-cfg-")
    const dataDir = await makeTempDir("ka-data-")
    const folder = await makeTempDir("ka-patch-")
    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: false })
    servers.push(server)
    const authHeaders = {
      Authorization: `Bearer ${server.token}`,
      "Content-Type": "application/json",
    }

    // Non-git folder defaults to simple
    const addRes = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: folder }),
    })
    const { project } = (await addRes.json()) as { project: { id: string; root: string; name: string; kanbanMode: string } }
    expect(project.kanbanMode).toBe("simple")

    // Reject invalid mode with 400
    const badPatch = await fetch(`${server.url}/api/projects/${project.id}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ kanbanMode: "invalid" }),
    })
    expect(badPatch.status).toBe(400)

    // Unknown project returns 404
    const missingPatch = await fetch(`${server.url}/api/projects/proj_missing`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ kanbanMode: "full" }),
    })
    expect(missingPatch.status).toBe(404)

    // Switch simple -> full -> simple
    const toFull = await fetch(`${server.url}/api/projects/${project.id}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ kanbanMode: "full", name: "Renamed" }),
    })
    expect(toFull.status).toBe(200)
    const fullData = (await toFull.json()) as { project: { name: string; kanbanMode: string } }
    expect(fullData.project.name).toBe("Renamed")
    expect(fullData.project.kanbanMode).toBe("full")

    const toSimple = await fetch(`${server.url}/api/projects/${project.id}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ kanbanMode: "simple" }),
    })
    expect(toSimple.status).toBe(200)
    const simpleData = (await toSimple.json()) as { project: { kanbanMode: string } }
    expect(simpleData.project.kanbanMode).toBe("simple")

    // PUT /board preserves board.mode end-to-end
    const putBoard = await fetch(`${server.url}/api/projects/${project.id}/board`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ board: { ...defaultBoard(), mode: "simple" } }),
    })
    expect(putBoard.status).toBe(200)
    const saved = (await putBoard.json()) as { board: { mode?: string } }
    expect(saved.board.mode).toBe("simple")

    const getBoard = await fetch(`${server.url}/api/projects/${project.id}/board`, { headers: authHeaders })
    const loaded = (await getBoard.json()) as { board: { mode?: string } }
    expect(loaded.board.mode).toBe("simple")
  })

  it("persists and sanitizes executionProfiles in PUT /api/prefs with a 30-profile cap", async () => {
    const configDir = await makeTempDir("ka-cfg-")
    const dataDir = await makeTempDir("ka-data-")
    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: false })
    servers.push(server)
    const authHeaders = {
      Authorization: `Bearer ${server.token}`,
      "Content-Type": "application/json",
    }

    const putRes = await fetch(`${server.url}/api/prefs`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        executionProfiles: [
          {
            id: "  prof_1  ",
            name: "  Antigravity Helium  ",
            harness: "  antigravity  ",
            model: "  gemini-helium-high  ",
            commandTemplate: "  agy --model {{model}} {{prompt}}  ",
            editor: "cursor",
          },
          { id: "prof_1", name: "Duplicate", harness: "dup" },
          { id: "", name: "Missing id", harness: "codex" },
          { id: "prof_bad_editor", name: "Bad editor", harness: "codex", editor: "vim" },
        ],
      }),
    })
    expect(putRes.status).toBe(200)
    const updated = (await putRes.json()) as {
      executionProfiles?: Array<Record<string, unknown>>
    }
    expect(updated.executionProfiles).toEqual([
      {
        id: "prof_1",
        name: "Antigravity Helium",
        harness: "antigravity",
        model: "gemini-helium-high",
        commandTemplate: "agy --model {{model}} {{prompt}}",
        editor: "cursor",
      },
      {
        id: "prof_bad_editor",
        name: "Bad editor",
        harness: "codex",
      },
    ])

    // Cap at 30 profiles
    const manyProfiles = Array.from({ length: 35 }, (_, i) => ({
      id: `p_${i}`,
      name: `Profile ${i}`,
      harness: "claude-code",
    }))
    const capRes = await fetch(`${server.url}/api/prefs`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ executionProfiles: manyProfiles }),
    })
    const capped = (await capRes.json()) as { executionProfiles?: unknown[] }
    expect(capped.executionProfiles).toHaveLength(30)

    // Empty array clears executionProfiles
    const clearRes = await fetch(`${server.url}/api/prefs`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ executionProfiles: [] }),
    })
    const cleared = (await clearRes.json()) as { executionProfiles?: unknown[] }
    expect(cleared.executionProfiles).toBeUndefined()
  })

  it("supports HTTP claim queue routes and broadcasts claims.updated over SSE", async () => {
    const configDir = await makeTempDir("ka-cfg-")
    const dataDir = await makeTempDir("ka-data-")
    const folder = await makeTempDir("ka-claims-")
    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: false })
    servers.push(server)
    const authHeaders = {
      Authorization: `Bearer ${server.token}`,
      "Content-Type": "application/json",
    }

    const addRes = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: folder, kanbanMode: "simple" }),
    })
    const { project } = (await addRes.json()) as { project: { id: string; root: string; name: string } }

    let board = createTask(defaultBoard(), {
      id: "task_c1",
      title: "Claimable task",
      branch: "",
      allowEmptyBranch: true,
      projectID: project.id,
      projectRoot: project.root,
      projectName: project.name,
      categoryID: "todo",
      now: 1,
    })
    board = createTask(board, {
      id: "task_c2",
      title: "Blocked task",
      branch: "",
      allowEmptyBranch: true,
      projectID: project.id,
      projectRoot: project.root,
      projectName: project.name,
      categoryID: "todo",
      blockedBy: ["task_c1"],
      now: 2,
    })
    await fetch(`${server.url}/api/projects/${project.id}/board`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ board }),
    })

    const sseAbort = new AbortController()
    const sseRes = await fetch(`${server.url}/api/events`, {
      headers: { Authorization: `Bearer ${server.token}` },
      signal: sseAbort.signal,
    })
    const reader = sseRes.body!.getReader()
    const decoder = new TextDecoder()
    let sseBuffer = ""
    const readUntil = async (needle: string) => {
      const deadline = Date.now() + 3000
      while (!sseBuffer.includes(needle) && Date.now() < deadline) {
        const { value, done } = await reader.read()
        if (done) break
        sseBuffer += decoder.decode(value, { stream: true })
      }
      return sseBuffer
    }

    const claim1Res = await fetch(`${server.url}/api/projects/${project.id}/claims/next`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ owner: "agent-1", harness: "codex", model: "qwen-4", ttlMs: 60_000 }),
    })
    expect(claim1Res.status).toBe(200)
    const claim1 = (await claim1Res.json()) as {
      claimed: boolean
      task: { id: string } | null
      claim: { taskID: string; owner: string; harness?: string; model?: string } | null
    }
    expect(claim1.claimed).toBe(true)
    expect(claim1.task?.id).toBe("task_c1")
    expect(claim1.claim?.owner).toBe("agent-1")

    // Next claim returns unclaimed because task_c2 is blocked by task_c1
    const claim2Res = await fetch(`${server.url}/api/projects/${project.id}/claims/next`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ owner: "agent-2" }),
    })
    expect(await claim2Res.json()).toEqual({ claimed: false, task: null, claim: null })

    // GET /claims lists active lock
    const listRes = await fetch(`${server.url}/api/projects/${project.id}/claims`, { headers: authHeaders })
    const listed = (await listRes.json()) as { claims: Array<{ taskID: string }> }
    expect(listed.claims.map((c) => c.taskID)).toEqual(["task_c1"])

    // Wrong owner cannot release
    const badRelease = await fetch(`${server.url}/api/projects/${project.id}/claims/task_c1/release`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ owner: "agent-2" }),
    })
    expect(await badRelease.json()).toEqual({ released: false })

    // Correct owner releases
    const goodRelease = await fetch(`${server.url}/api/projects/${project.id}/claims/task_c1/release`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ owner: "agent-1" }),
    })
    expect(await goodRelease.json()).toEqual({ released: true })

    const stream = await readUntil("event: claims.updated")
    expect(stream).toContain("event: claims.updated")
    expect(stream).toContain("task_c1")

    sseAbort.abort()
  })

  it("persists TaskRunRecord and applies agent_idle_all_todos_done automation on running -> idle", async () => {
    const configDir = await makeTempDir("ka-cfg-")
    const dataDir = await makeTempDir("ka-data-")
    const folder = await makeTempDir("ka-auto-")
    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: false })
    servers.push(server)
    const authHeaders = {
      Authorization: `Bearer ${server.token}`,
      "Content-Type": "application/json",
    }

    const addRes = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: folder, kanbanMode: "full" }),
    })
    const { project } = (await addRes.json()) as { project: { id: string; root: string; name: string } }

    let board = createTask(defaultBoard(), {
      id: "task_auto_1",
      title: "Auto complete me",
      branch: "feature/auto-1",
      projectID: project.id,
      projectRoot: project.root,
      projectName: project.name,
      categoryID: "in-progress",
      now: 1,
    })
    board = addAutomation(board, {
      id: "rule_done",
      enabled: true,
      trigger: "agent_idle_all_todos_done",
      fromCategoryID: "in-progress",
      toCategoryID: "done",
    })
    const putRes = await fetch(`${server.url}/api/projects/${project.id}/board`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ board }),
    })
    expect(putRes.status).toBe(200)

    const sseAbort = new AbortController()
    const sseRes = await fetch(`${server.url}/api/events`, {
      headers: { Authorization: `Bearer ${server.token}` },
      signal: sseAbort.signal,
    })
    const reader = sseRes.body!.getReader()
    const decoder = new TextDecoder()
    let sseBuffer = ""
    const readUntil = async (needle: string) => {
      const deadline = Date.now() + 3000
      while (!sseBuffer.includes(needle) && Date.now() < deadline) {
        const { value, done } = await reader.read()
        if (done) break
        sseBuffer += decoder.decode(value, { stream: true })
      }
      return sseBuffer
    }

    // Start running with partial todos
    const runRes = await fetch(`${server.url}/api/agent/events`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        taskId: "task_auto_1",
        status: "running",
        harness: "claude-code",
        model: "claude-opus-5-6",
        cost: 0.2,
        todos: [
          { content: "Write code", status: "completed" },
          { content: "Run tests", status: "in_progress" },
        ],
      }),
    })
    expect(runRes.status).toBe(200)

    // Finish running -> idle with 100% todos done
    const idleRes = await fetch(`${server.url}/api/agent/events`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        taskId: "task_auto_1",
        status: "idle",
        cost: 0.45,
        todos: [
          { content: "Write code", status: "completed" },
          { content: "Run tests", status: "completed" },
        ],
      }),
    })
    expect(idleRes.status).toBe(200)

    // Board persisted on disk has run record + moved to "done"
    const boardRes = await fetch(`${server.url}/api/projects/${project.id}/board`, { headers: authHeaders })
    expect(boardRes.status).toBe(200)
    const { board: updated } = (await boardRes.json()) as {
      board: {
        tasks: Array<{
          id: string
          categoryID: string
          runs?: Array<{ harness?: string; model?: string; cost: number; outcome: string; durationMs: number }>
        }>
      }
    }
    const task = updated.tasks.find((t) => t.id === "task_auto_1")!
    expect(task.categoryID).toBe("done")
    expect(task.runs).toHaveLength(1)
    expect(task.runs![0]).toMatchObject({
      harness: "claude-code",
      model: "claude-opus-5-6",
      cost: 0.45,
      outcome: "idle",
    })
    expect(task.runs![0]!.durationMs).toBeGreaterThanOrEqual(0)

    // SSE broadcast includes source: "automation"
    const stream = await readUntil('"source":"automation"')
    expect(stream).toContain("event: board.changed")
    expect(stream).toContain('"source":"automation"')
    expect(stream).toContain('"rule_done"')

    sseAbort.abort()
  })

  it("aggregates multiple projects in GET /api/overview including overdue, soon, blocked, running, checklists, and unreadable boards", async () => {
    const configDir = await makeTempDir("ka-cfg-")
    const dataDir = await makeTempDir("ka-data-")
    const dirA = await makeTempDir("ka-ov-a-")
    const dirB = await makeTempDir("ka-ov-b-")
    const dirBad = await makeTempDir("ka-ov-bad-")

    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: false })
    servers.push(server)
    const authHeaders = {
      Authorization: `Bearer ${server.token}`,
      "Content-Type": "application/json",
    }

    // Requires auth
    const unauth = await fetch(`${server.url}/api/overview`)
    expect(unauth.status).toBe(401)

    // Allows persisting prefs.view = "overview"
    const prefRes = await fetch(`${server.url}/api/prefs`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ view: "overview" }),
    })
    expect(prefRes.status).toBe(200)
    expect(((await prefRes.json()) as { view: string }).view).toBe("overview")

    // Register 3 projects
    const addA = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: dirA, name: "Alpha", kanbanMode: "simple" }),
    })
    const { project: projA } = (await addA.json()) as { project: { id: string; root: string; name: string } }

    const addB = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: dirB, name: "Beta", kanbanMode: "full" }),
    })
    const { project: projB } = (await addB.json()) as { project: { id: string; root: string; name: string } }

    const addBad = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: dirBad, name: "Corrupt", kanbanMode: "simple" }),
    })
    const { project: projBad } = (await addBad.json()) as { project: { id: string; root: string; name: string } }

    const isoOffset = (days: number) => {
      const d = new Date()
      d.setDate(d.getDate() + days)
      const y = String(d.getFullYear()).padStart(4, "0")
      const m = String(d.getMonth() + 1).padStart(2, "0")
      const day = String(d.getDate()).padStart(2, "0")
      return `${y}-${m}-${day}`
    }

    // Alpha: 1 overdue, 1 soon + blocked, 1 done (archived excluded, done overdue not counted as overdue)
    let boardA = createTask(defaultBoard(), {
      id: "a_overdue",
      title: "Overdue permit",
      branch: "",
      allowEmptyBranch: true,
      projectID: projA.id,
      projectRoot: projA.root,
      projectName: projA.name,
      categoryID: "todo",
      dueDate: isoOffset(-3),
      revision: "R01",
      assignee: "Ana",
      manualTodos: [
        { content: "Draft", status: "completed", completed: true },
        { content: "Sign", status: "pending", completed: false },
      ],
      now: 1,
    })
    boardA = createTask(boardA, {
      id: "a_blocked",
      title: "Blocked sheet",
      branch: "",
      allowEmptyBranch: true,
      projectID: projA.id,
      projectRoot: projA.root,
      projectName: projA.name,
      categoryID: "in-progress",
      dueDate: isoOffset(2),
      blockedBy: ["a_overdue"],
      manualTodos: [{ content: "Plot", status: "completed", completed: true }],
      now: 2,
    })
    boardA = createTask(boardA, {
      id: "a_done",
      title: "Completed item",
      branch: "",
      allowEmptyBranch: true,
      projectID: projA.id,
      projectRoot: projA.root,
      projectName: projA.name,
      categoryID: "done",
      dueDate: isoOffset(-5),
      manualTodos: [{ content: "Archive", status: "completed", completed: true }],
      now: 3,
    })
    boardA = {
      ...boardA,
      tasks: [
        ...boardA.tasks,
        {
          id: "a_arch",
          title: "Archived overdue",
          branch: "",
          projectID: projA.id,
          projectRoot: projA.root,
          projectName: projA.name,
          categoryID: "todo",
          position: 1,
          dueDate: isoOffset(-10),
          createdAt: 4,
          updatedAt: 4,
          archived: true,
        },
      ],
    }
    await fetch(`${server.url}/api/projects/${projA.id}/board`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ board: boardA }),
    })

    // Beta: 1 running task (no due date)
    const boardB = createTask(defaultBoard(), {
      id: "b_running",
      title: "Running agent task",
      branch: "feature/run",
      projectID: projB.id,
      projectRoot: projB.root,
      projectName: projB.name,
      categoryID: "in-progress",
      now: 1,
    })
    await fetch(`${server.url}/api/projects/${projB.id}/board`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ board: boardB }),
    })
    await fetch(`${server.url}/api/agent/events`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ taskId: "b_running", status: "running", harness: "codex" }),
    })

    // Corrupt board file should degrade gracefully to empty defaultBoard
    await writeFile(join(dirBad, "kanban-board.json"), "{ invalid json", "utf8")

    const ovRes = await fetch(`${server.url}/api/overview`, { headers: authHeaders })
    expect(ovRes.status).toBe(200)
    const overview = (await ovRes.json()) as {
      projects: Array<{
        project: { id: string; name: string }
        mode: string
        totalTasks: number
        completedStageTasks: number
        pendingTasks: number
        overdueCount: number
        soonCount: number
        blockedCount: number
        runningAgents: number
        checklistDone: number
        checklistTotal: number
        checklistPercent: number
      }>
      attentionTasks: Array<{
        projectID: string
        taskID: string
        stageName: string
        dueState?: string
        blockedCount: number
        running: boolean
        revision?: string
        assignee?: string
      }>
      updatedAt: number
    }

    expect(typeof overview.updatedAt).toBe("number")
    expect(overview.projects).toHaveLength(3)

    const rowA = overview.projects.find((r) => r.project.id === projA.id)!
    expect(rowA).toMatchObject({
      mode: "simple",
      totalTasks: 3,
      completedStageTasks: 1,
      pendingTasks: 2,
      overdueCount: 1,
      soonCount: 1,
      blockedCount: 1,
      runningAgents: 0,
      checklistDone: 3,
      checklistTotal: 4,
      checklistPercent: 75,
    })

    const rowB = overview.projects.find((r) => r.project.id === projB.id)!
    expect(rowB).toMatchObject({
      mode: "full",
      totalTasks: 1,
      completedStageTasks: 0,
      pendingTasks: 1,
      overdueCount: 0,
      soonCount: 0,
      blockedCount: 0,
      runningAgents: 1,
      checklistDone: 0,
      checklistTotal: 0,
      checklistPercent: 0,
    })

    const rowBad = overview.projects.find((r) => r.project.id === projBad.id)!
    expect(rowBad).toMatchObject({
      mode: "simple",
      totalTasks: 0,
      completedStageTasks: 0,
      pendingTasks: 0,
      overdueCount: 0,
      soonCount: 0,
      blockedCount: 0,
      runningAgents: 0,
      checklistPercent: 0,
    })

    // Attention tasks sorted: running first, then overdue, then soon/blocked
    expect(overview.attentionTasks.map((t) => t.taskID)).toEqual(["b_running", "a_overdue", "a_blocked"])
    expect(overview.attentionTasks[0]).toMatchObject({ running: true, stageName: "In progress" })
    expect(overview.attentionTasks[1]).toMatchObject({
      dueState: "overdue",
      revision: "R01",
      assignee: "Ana",
      stageName: "Todo",
    })
    expect(overview.attentionTasks[2]).toMatchObject({
      dueState: "soon",
      blockedCount: 1,
      stageName: "In progress",
    })
  })

  it("serves live task logs, broadcasts task.log/task.run_state SSE events, and stops active processes", async () => {
    const configDir = await makeTempDir("ka-cfg-")
    const dataDir = await makeTempDir("ka-data-")
    const folder = await makeTempDir("ka-logs-")
    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: false })
    servers.push(server)
    const authHeaders = {
      Authorization: `Bearer ${server.token}`,
      "Content-Type": "application/json",
    }

    const addRes = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: folder, kanbanMode: "full" }),
    })
    const { project } = (await addRes.json()) as { project: { id: string; root: string; name: string } }

    let board = createTask(defaultBoard(), {
      id: "task_logs_1",
      title: "Log task",
      branch: "feature/logs",
      projectID: project.id,
      projectRoot: project.root,
      projectName: project.name,
      categoryID: "todo",
      now: 1,
    })
    board = createTask(board, {
      id: "task_logs_2",
      title: "Second log task",
      branch: "feature/logs-2",
      projectID: project.id,
      projectRoot: project.root,
      projectName: project.name,
      categoryID: "todo",
      now: 2,
    })
    const saveRes = await fetch(`${server.url}/api/projects/${project.id}/board`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ board }),
    })
    expect(saveRes.status).toBe(200)

    // Requires auth; unknown project/task are 404
    const unauth = await fetch(`${server.url}/api/projects/${project.id}/tasks/task_logs_1/logs`)
    expect(unauth.status).toBe(401)
    const badProject = await fetch(`${server.url}/api/projects/missing/tasks/task_logs_1/logs`, { headers: authHeaders })
    expect(badProject.status).toBe(404)
    const badTask = await fetch(`${server.url}/api/projects/${project.id}/tasks/missing/logs`, { headers: authHeaders })
    expect(badTask.status).toBe(404)

    const initialRes = await fetch(`${server.url}/api/projects/${project.id}/tasks/task_logs_1/logs`, {
      headers: authHeaders,
    })
    expect(initialRes.status).toBe(200)
    expect(await initialRes.json()).toEqual({
      projectId: project.id,
      taskId: "task_logs_1",
      lines: [],
      lastRun: null,
      active: false,
    })

    const sseAbort = new AbortController()
    const sseRes = await fetch(`${server.url}/api/events`, {
      headers: { Authorization: `Bearer ${server.token}` },
      signal: sseAbort.signal,
    })
    const reader = sseRes.body!.getReader()
    const decoder = new TextDecoder()
    let sseBuffer = ""
    const readUntil = async (needle: string) => {
      const deadline = Date.now() + 3000
      while (!sseBuffer.includes(needle) && Date.now() < deadline) {
        const { value, done } = await reader.read()
        if (done) break
        sseBuffer += decoder.decode(value, { stream: true })
      }
      return sseBuffer
    }

    const makeChild = (pid: number) => {
      const child = new EventEmitter() as ChildProcess & EventEmitter
      Object.defineProperty(child, "pid", { value: pid, configurable: true })
      const stdout = new EventEmitter()
      const stderr = new EventEmitter()
      Object.defineProperty(child, "stdout", { value: stdout, configurable: true })
      Object.defineProperty(child, "stderr", { value: stderr, configurable: true })
      const kill = vi.fn(() => true)
      Object.defineProperty(child, "kill", { value: kill, configurable: true })
      child.unref = vi.fn() as unknown as ChildProcess["unref"]
      return { child, stdout, stderr, kill }
    }

    const run1 = makeChild(4321)
    server.taskProcesses.track({
      taskId: "task_logs_1",
      projectId: project.id,
      child: run1.child,
      harnessId: "claude",
      model: "sonnet",
      agent: "reviewer",
    })
    run1.stdout.emit("data", Buffer.from("first line\nsecond line\n"))
    run1.stderr.emit("data", Buffer.from("stderr line\n"))

    const logStream = await readUntil('"line":"second line"')
    expect(logStream).toContain("event: task.run_state")
    expect(logStream).toContain('"state":"running"')
    expect(logStream).toContain("event: task.log")
    expect(logStream).toContain('"stream":"stdout"')
    expect(logStream).toContain('"stream":"stderr"')

    const runningRes = await fetch(`${server.url}/api/projects/${project.id}/tasks/task_logs_1/logs`, {
      headers: authHeaders,
    })
    const running = (await runningRes.json()) as {
      lines: Array<{ stream: string; line: string; ts: number }>
      lastRun: {
        harnessId: string
        model?: string
        agent?: string
        state: string
        exitCode?: number | null
        startedAt: number
      }
      active: boolean
    }
    expect(running.active).toBe(true)
    expect(running.lines.map((line) => `${line.stream}:${line.line}`)).toEqual([
      "stdout:first line",
      "stdout:second line",
      "stderr:stderr line",
    ])
    expect(running.lastRun).toMatchObject({
      harnessId: "claude",
      model: "sonnet",
      agent: "reviewer",
      state: "running",
    })
    expect(typeof running.lastRun.startedAt).toBe("number")

    const stopRes = await fetch(`${server.url}/api/projects/${project.id}/tasks/task_logs_1/stop`, {
      method: "POST",
      headers: authHeaders,
    })
    expect(stopRes.status).toBe(200)
    expect(await stopRes.json()).toEqual({ ok: true, taskId: "task_logs_1", stopped: true })
    expect(run1.kill).toHaveBeenCalledWith("SIGTERM")

    run1.child.emit("exit", null)
    const cancelledStream = await readUntil('"state":"cancelled"')
    expect(cancelledStream).toContain("event: task.run_state")

    const cancelledRes = await fetch(`${server.url}/api/projects/${project.id}/tasks/task_logs_1/logs`, {
      headers: authHeaders,
    })
    const cancelled = (await cancelledRes.json()) as {
      lines: unknown[]
      lastRun: { state: string; exitCode?: number | null; finishedAt?: number }
      active: boolean
    }
    expect(cancelled.active).toBe(false)
    expect(cancelled.lines).toHaveLength(3)
    expect(cancelled.lastRun).toMatchObject({ state: "cancelled", exitCode: null })
    expect(typeof cancelled.lastRun.finishedAt).toBe("number")

    const stopAgainRes = await fetch(`${server.url}/api/projects/${project.id}/tasks/task_logs_1/stop`, {
      method: "POST",
      headers: authHeaders,
    })
    expect(await stopAgainRes.json()).toEqual({ ok: true, taskId: "task_logs_1", stopped: false })

    // A new run resets the buffer and records failed vs succeeded states.
    const run2 = makeChild(4322)
    server.taskProcesses.track({
      taskId: "task_logs_1",
      projectId: project.id,
      child: run2.child,
      harnessId: "codex",
      model: "o3",
    })
    run2.stdout.emit("data", Buffer.from("boom\n"))
    run2.child.emit("exit", 3)
    await readUntil('"state":"failed"')

    const failedRes = await fetch(`${server.url}/api/projects/${project.id}/tasks/task_logs_1/logs`, {
      headers: authHeaders,
    })
    const failed = (await failedRes.json()) as {
      lines: Array<{ line: string }>
      lastRun: { harnessId: string; model?: string; state: string; exitCode?: number | null }
    }
    expect(failed.lines.map((line) => line.line)).toEqual(["boom"])
    expect(failed.lastRun).toMatchObject({ harnessId: "codex", model: "o3", state: "failed", exitCode: 3 })

    const run3 = makeChild(4323)
    server.taskProcesses.track({
      taskId: "task_logs_2",
      projectId: project.id,
      child: run3.child,
      harnessId: "opencode",
    })
    run3.stdout.emit("data", Buffer.from("all good\n"))
    run3.child.emit("exit", 0)
    await readUntil('"state":"succeeded"')

    const succeededRes = await fetch(`${server.url}/api/projects/${project.id}/tasks/task_logs_2/logs`, {
      headers: authHeaders,
    })
    const succeeded = (await succeededRes.json()) as {
      lastRun: { harnessId: string; state: string; exitCode?: number | null }
    }
    expect(succeeded.lastRun).toMatchObject({ harnessId: "opencode", state: "succeeded", exitCode: 0 })

    sseAbort.abort()
  })

  it("persists and sanitizes groupBy preference via PUT /api/prefs", async () => {
    const configDir = await makeTempDir("ka-cfg-")
    const dataDir = await makeTempDir("ka-data-")
    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: false })
    servers.push(server)
    const authHeaders = {
      Authorization: `Bearer ${server.token}`,
      "Content-Type": "application/json",
    }

    const res1 = await fetch(`${server.url}/api/prefs`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ groupBy: "primaryTag" }),
    })
    expect(res1.status).toBe(200)
    expect(((await res1.json()) as { groupBy?: string }).groupBy).toBe("primaryTag")

    const resBad = await fetch(`${server.url}/api/prefs`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ groupBy: "invalid_mode" }),
    })
    expect(resBad.status).toBe(200)
    expect(((await resBad.json()) as { groupBy?: string }).groupBy).toBe("primaryTag")

    const res2 = await fetch(`${server.url}/api/prefs`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ groupBy: "assignee" }),
    })
    expect(res2.status).toBe(200)
    expect(((await res2.json()) as { groupBy?: string }).groupBy).toBe("assignee")

    const resClear = await fetch(`${server.url}/api/prefs`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ groupBy: "none" }),
    })
    expect(resClear.status).toBe(200)
    expect(((await resClear.json()) as { groupBy?: string }).groupBy).toBe("none")
  })

  it("previews dispatch-wave respecting blockedBy, active claims, limit, wipLimit, and dryRun", async () => {
    const configDir = await makeTempDir("ka-cfg-")
    const dataDir = await makeTempDir("ka-data-")
    const folder = await makeTempDir("ka-wave-")
    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: false })
    servers.push(server)
    const authHeaders = {
      Authorization: `Bearer ${server.token}`,
      "Content-Type": "application/json",
    }

    const addRes = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: folder, kanbanMode: "full" }),
    })
    const { project } = (await addRes.json()) as { project: { id: string; root: string; name: string } }

    let board = updateCategory(defaultBoard(), project.id, "in-progress", { wipLimit: 1 })
    board = createTask(board, {
      id: "wave_in_progress_1",
      title: "First in progress",
      branch: "feat/wave-1",
      projectID: project.id,
      projectRoot: project.root,
      projectName: project.name,
      categoryID: "in-progress",
      now: 1,
    })
    board = createTask(board, {
      id: "wave_in_progress_2",
      title: "Second in progress beyond WIP",
      branch: "feat/wave-2",
      projectID: project.id,
      projectRoot: project.root,
      projectName: project.name,
      categoryID: "in-progress",
      now: 2,
    })
    board = createTask(board, {
      id: "wave_blocked",
      title: "Blocked by first",
      branch: "feat/wave-blocked",
      projectID: project.id,
      projectRoot: project.root,
      projectName: project.name,
      categoryID: "in-progress",
      blockedBy: ["wave_in_progress_1"],
      now: 3,
    })
    board = createTask(board, {
      id: "wave_claimed",
      title: "Already claimed",
      branch: "feat/wave-claimed",
      projectID: project.id,
      projectRoot: project.root,
      projectName: project.name,
      categoryID: "todo",
      now: 4,
    })
    board = createTask(board, {
      id: "wave_ready",
      title: "Ready queued work",
      branch: "feat/wave-ready",
      projectID: project.id,
      projectRoot: project.root,
      projectName: project.name,
      categoryID: "todo",
      now: 5,
    })
    board = {
      ...board,
      tasks: [
        ...board.tasks,
        {
          id: "wave_archived",
          title: "Archived card",
          branch: "feat/wave-archived",
          projectID: project.id,
          projectRoot: project.root,
          projectName: project.name,
          categoryID: "todo",
          position: 99,
          createdAt: 6,
          updatedAt: 6,
          archived: true,
        },
      ],
    }
    board = createTask(board, {
      id: "wave_done",
      title: "Already done",
      branch: "feat/wave-done",
      projectID: project.id,
      projectRoot: project.root,
      projectName: project.name,
      categoryID: "done",
      now: 7,
    })
    const saveRes = await fetch(`${server.url}/api/projects/${project.id}/board`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ board }),
    })
    expect(saveRes.status).toBe(200)

    // Claim one todo card so the wave must skip it.
    const claimRes = await fetch(`${server.url}/api/projects/${project.id}/claims/next`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ owner: "agent-1", categoryId: "todo" }),
    })
    expect(claimRes.status).toBe(200)
    const claimed = (await claimRes.json()) as { task: { id: string } | null }
    expect(claimed.task?.id).toBe("wave_claimed")

    const waveUrl = `${server.url}/api/projects/${project.id}/dispatch-wave`
    const unauth = await fetch(waveUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ harnessId: "opencode", mode: "headless", limit: 5, dryRun: true }),
    })
    expect(unauth.status).toBe(401)

    const badHarness = await fetch(waveUrl, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ harnessId: "bash", mode: "headless", limit: 1, dryRun: true }),
    })
    expect(badHarness.status).toBe(400)

    const badLimit = await fetch(waveUrl, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ harnessId: "opencode", mode: "headless", limit: 6, dryRun: true }),
    })
    expect(badLimit.status).toBe(400)

    for (const harnessId of ["cursor", "antigravity"]) {
      const unsupportedMode = await fetch(waveUrl, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ harnessId, mode: "headless", limit: 1, dryRun: true }),
      })
      expect(unsupportedMode.status).toBe(400)
      expect((await unsupportedMode.json()) as { code?: string }).toMatchObject({ code: "unsupported_mode" })
    }

    const terminalPreview = await fetch(waveUrl, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ harnessId: "cursor", mode: "terminal", limit: 1, dryRun: true }),
    })
    expect(terminalPreview.status).toBe(200)

    const previewRes = await fetch(waveUrl, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        harnessId: "opencode",
        mode: "headless",
        limit: 5,
        createWorktrees: true,
        dryRun: true,
      }),
    })
    expect(previewRes.status).toBe(200)
    const preview = (await previewRes.json()) as {
      ok: boolean
      dryRun: boolean
      results: Array<{ taskId: string; started: boolean; worktreePath?: string }>
    }
    expect(preview.ok).toBe(true)
    expect(preview.dryRun).toBe(true)
    expect(preview.results.map((item) => item.taskId)).toEqual(["wave_ready", "wave_in_progress_1"])
    expect(preview.results.every((item) => item.started === false)).toBe(true)
    expect(preview.results.every((item) => item.worktreePath === undefined)).toBe(true)

    const limitedRes = await fetch(waveUrl, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ harnessId: "opencode", mode: "headless", limit: 1, dryRun: true }),
    })
    const limited = (await limitedRes.json()) as { results: Array<{ taskId: string }> }
    expect(limited.results.map((item) => item.taskId)).toEqual(["wave_ready"])

    const categoryRes = await fetch(waveUrl, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        harnessId: "opencode",
        mode: "headless",
        limit: 5,
        categoryId: "todo",
        dryRun: true,
      }),
    })
    const category = (await categoryRes.json()) as { results: Array<{ taskId: string }> }
    expect(category.results.map((item) => item.taskId)).toEqual(["wave_ready"])

    // Dry run must not mutate the persisted board.
    const boardRes = await fetch(`${server.url}/api/projects/${project.id}/board`, { headers: authHeaders })
    const afterBoard = (await boardRes.json()) as { board: typeof board }
    expect(afterBoard.board.tasks.find((task) => task.id === "wave_ready")?.worktreePath).toBeUndefined()
  })

  it("creates isolated worktrees for dispatch-wave only when not a dry run", async () => {
    const configDir = await makeTempDir("ka-cfg-")
    const dataDir = await makeTempDir("ka-data-")
    const repo = await makeTempDir("ka-wave-repo-")
    await execFileAsync("git", ["init", "-b", "main"], { cwd: repo })
    await execFileAsync("git", ["config", "user.email", "t@example.com"], { cwd: repo })
    await execFileAsync("git", ["config", "user.name", "Test"], { cwd: repo })
    await writeFile(join(repo, "README.md"), "wave worktree test\n", "utf8")
    await execFileAsync("git", ["add", "README.md"], { cwd: repo })
    await execFileAsync("git", ["commit", "-m", "init"], { cwd: repo })

    const binDir = await makeTempDir("ka-wave-bin-")
    if (process.platform === "win32") {
      const pkgDir = join(binDir, "node_modules", "opencode-fake")
      await mkdir(pkgDir, { recursive: true })
      await writeFile(join(pkgDir, "cli.js"), "process.exit(0)\n", "utf8")
      await writeFile(
        join(binDir, "opencode.cmd"),
        '@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\opencode-fake\\cli.js" %*\r\n',
        "utf8",
      )
    } else {
      await writeFile(join(binDir, "opencode"), "#!/bin/sh\nexit 0\n", { mode: 0o755 })
    }
    const originalPath = process.env.PATH
    const originalPathExt = process.env.PATHEXT
    process.env.PATH = `${binDir}${delimiter}${originalPath ?? ""}`
    if (process.platform === "win32") {
      process.env.PATHEXT = `${originalPathExt ?? ".CMD;.EXE"};.CMD;.EXE`
    }

    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: false })
    servers.push(server)
    try {
      const authHeaders = {
        Authorization: `Bearer ${server.token}`,
        "Content-Type": "application/json",
      }
      const addRes = await fetch(`${server.url}/api/projects`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ path: repo, kanbanMode: "full" }),
      })
      const { project } = (await addRes.json()) as { project: { id: string; root: string; name: string } }
      const board = createTask(defaultBoard(), {
        id: "wave_worktree_task",
        title: "Worktree task",
        branch: "feat/wave-worktree",
        projectID: project.id,
        projectRoot: project.root,
        projectName: project.name,
        categoryID: "todo",
        prompt: "Do wave task",
        now: 1,
      })
      const saveRes = await fetch(`${server.url}/api/projects/${project.id}/board`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({ board }),
      })
      expect(saveRes.status).toBe(200)

      const waveUrl = `${server.url}/api/projects/${project.id}/dispatch-wave`
      const dryRes = await fetch(waveUrl, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          harnessId: "opencode",
          mode: "headless",
          limit: 1,
          createWorktrees: true,
          dryRun: true,
        }),
      })
      expect(dryRes.status).toBe(200)
      const dry = (await dryRes.json()) as { results: Array<{ taskId: string; started: boolean }> }
      expect(dry.results).toEqual([
        { taskId: "wave_worktree_task", title: "Worktree task", started: false },
      ])

      const runRes = await fetch(waveUrl, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          harnessId: "opencode",
          mode: "headless",
          limit: 1,
          createWorktrees: true,
        }),
      })
      expect(runRes.status).toBe(200)
      const run = (await runRes.json()) as {
        ok: boolean
        results: Array<{ taskId: string; started: boolean; worktreePath?: string; error?: string }>
      }
      expect(run.ok).toBe(true)
      expect(run.results[0]).toMatchObject({ taskId: "wave_worktree_task", started: true })
      const worktreePath = run.results[0]?.worktreePath
      expect(worktreePath).toBeTruthy()
      expect(existsSync(worktreePath!)).toBe(true)

      const boardRes = await fetch(`${server.url}/api/projects/${project.id}/board`, { headers: authHeaders })
      const saved = (await boardRes.json()) as { board: typeof board }
      const savedTasks = saved.board.tasks as typeof board.tasks
      const updated = savedTasks.find((task) => task.id === "wave_worktree_task") as
        | (typeof savedTasks)[number] & { updatedAt?: number }
        | undefined
      expect(updated?.worktreePath).toBe(worktreePath)
      expect(updated?.updatedAt).toBeGreaterThan(1)
    } finally {
      if (originalPath === undefined) delete process.env.PATH
      else process.env.PATH = originalPath
      if (originalPathExt === undefined) delete process.env.PATHEXT
      else process.env.PATHEXT = originalPathExt
    }
  })
})
