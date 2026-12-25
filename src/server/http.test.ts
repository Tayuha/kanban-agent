import { execFile } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { request as httpRequest } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { afterEach, describe, expect, it } from "vitest"
import { createTask, defaultBoard } from "../shared/board.ts"
import { startKanbanServer, type KanbanServer } from "./http.ts"

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []
const servers: KanbanServer[] = []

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
        cost: 0.25,
      }),
    })
    expect(evtRes.status).toBe(200)

    const stream = await readUntil("event: live.updated")
    expect(stream).toContain("event: board.changed")
    expect(stream).toContain("event: live.updated")

    const liveRes = await fetch(`${server.url}/api/live?projectId=${project.id}`, { headers: authHeaders })
    const liveData = (await liveRes.json()) as { tasks: Record<string, { status: string; harness?: string; cost: number }> }
    expect(liveData.tasks.task_http_1?.status).toBe("running")
    expect(liveData.tasks.task_http_1?.harness).toBe("codex")
    expect(liveData.tasks.task_http_1?.cost).toBe(0.25)

    sseAbort.abort()
  })
})
