import { createServer, type Server } from "node:http"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { defaultBoard } from "../shared/board.ts"
import { sanitizePrefs } from "./registry.ts"
import { startKanbanServer, type KanbanServer } from "./http.ts"
import {
  buildWebhookBody,
  dispatchWebhookEvent,
  isAllowedWebhookUrl,
  MAX_WEBHOOKS,
  normalizeWebhookTarget,
  sanitizeWebhooks,
  sendWebhook,
  WEBHOOK_TIMEOUT_MS,
  type WebhookPayload,
} from "./webhooks.ts"
import type { WebhookTarget } from "../shared/types.ts"

const cleanup: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()!()
})

function target(overrides: Partial<WebhookTarget> = {}): WebhookTarget {
  return {
    id: "wh_1",
    name: "Local",
    url: "https://example.com/hook",
    kind: "generic",
    events: ["agent_idle", "moved_to_qa", "task_completed"],
    enabled: true,
    ...overrides,
  }
}

describe("webhook URL validation", () => {
  it("allows https and loopback http but blocks unsafe schemes, hosts, and credentials", () => {
    expect(isAllowedWebhookUrl("https://hooks.example.com/services/abc")).toBe(true)
    expect(isAllowedWebhookUrl("http://127.0.0.1:9999/hook")).toBe(true)
    expect(isAllowedWebhookUrl("http://127.0.0.1/hook")).toBe(true)

    expect(isAllowedWebhookUrl("http://example.com/hook")).toBe(false)
    expect(isAllowedWebhookUrl("http://localhost:9999/hook")).toBe(false)
    expect(isAllowedWebhookUrl("http://127.0.0.1.evil.com/hook")).toBe(false)
    expect(isAllowedWebhookUrl("file:///etc/passwd")).toBe(false)
    expect(isAllowedWebhookUrl("javascript:alert(1)")).toBe(false)
    expect(isAllowedWebhookUrl("ftp://example.com/hook")).toBe(false)
    expect(isAllowedWebhookUrl("https://user:pass@example.com/hook")).toBe(false)
    expect(isAllowedWebhookUrl("https://example.com/hook\n")).toBe(true)
    expect(isAllowedWebhookUrl("https://exa mple.com/hook")).toBe(false)
    expect(isAllowedWebhookUrl("not a url")).toBe(false)
    expect(isAllowedWebhookUrl("")).toBe(false)
    expect(isAllowedWebhookUrl(`https://example.com/${"a".repeat(2100)}`)).toBe(false)
    expect(isAllowedWebhookUrl(42)).toBe(false)
  })

  it("normalizes targets and sanitizes prefs with a 10-target cap and dedupe", () => {
    expect(
      normalizeWebhookTarget({
        id: "  wh_1  ",
        name: "  QA channel  ",
        url: "  https://example.com/hook  ",
        kind: "slack",
        events: ["moved_to_qa", "moved_to_qa", "bogus"],
        enabled: false,
      }),
    ).toEqual({
      id: "wh_1",
      name: "QA channel",
      url: "https://example.com/hook",
      kind: "slack",
      events: ["moved_to_qa"],
      enabled: false,
    })
    expect(normalizeWebhookTarget({ id: "wh", name: "Bad", url: "http://example.com", events: ["agent_idle"] })).toBeUndefined()
    expect(normalizeWebhookTarget({ id: "wh", name: "No events", url: "https://example.com", events: [] })).toBeUndefined()

    const many = Array.from({ length: 15 }, (_, i) => ({
      id: `wh_${i}`,
      name: `Hook ${i}`,
      url: `https://example.com/${i}`,
      kind: "generic",
      events: ["agent_idle"],
      enabled: true,
    }))
    const sanitized = sanitizeWebhooks([many[0], many[0], ...many.slice(1)])
    expect(sanitized).toHaveLength(MAX_WEBHOOKS)
    expect(sanitizeWebhooks([])).toBeUndefined()
    expect(sanitizeWebhooks([{ id: "bad", name: "Bad", url: "ftp://x", events: ["agent_idle"] }])).toBeUndefined()

    const prefs = sanitizePrefs({
      webhooks: [
        { id: "ok", name: "OK", url: "http://127.0.0.1:8080/hook", kind: "discord", events: ["agent_idle"], enabled: true },
        { id: "bad", name: "Bad", url: "javascript:alert(1)", kind: "discord", events: ["agent_idle"], enabled: true },
      ],
    })
    expect(prefs.webhooks).toEqual([
      { id: "ok", name: "OK", url: "http://127.0.0.1:8080/hook", kind: "discord", events: ["agent_idle"], enabled: true },
    ])
    expect(sanitizePrefs({ webhooks: [] }).webhooks).toBeUndefined()
  })
})

describe("webhook payloads and delivery", () => {
  const payload: WebhookPayload = {
    event: "moved_to_qa",
    title: "Card moved to QA",
    message: 'Kanban: "Task" moved to QA.',
    projectID: "proj_1",
    projectName: "Kanban",
    taskID: "task_1",
    taskTitle: "Task",
    timestamp: 1234,
  }

  it("formats Discord, Slack, and generic bodies", () => {
    expect(buildWebhookBody({ kind: "discord" }, payload)).toEqual({
      content: 'Card moved to QA\nKanban: "Task" moved to QA.',
    })
    expect(buildWebhookBody({ kind: "slack" }, payload)).toEqual({
      text: 'Card moved to QA\nKanban: "Task" moved to QA.',
    })
    expect(buildWebhookBody({ kind: "generic" }, payload)).toEqual({
      event: "moved_to_qa",
      title: "Card moved to QA",
      message: 'Kanban: "Task" moved to QA.',
      timestamp: 1234,
      projectID: "proj_1",
      projectName: "Kanban",
      taskID: "task_1",
      taskTitle: "Task",
    })
  })

  it("dispatches only enabled subscribed targets and never throws on failures", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as unknown as typeof fetch
    const results = await dispatchWebhookEvent(
      [
        target({ id: "a", events: ["moved_to_qa"], enabled: true }),
        target({ id: "b", events: ["moved_to_qa"], enabled: false }),
        target({ id: "c", events: ["agent_idle"], enabled: true }),
        target({ id: "d", url: "http://evil.example.com", events: ["moved_to_qa"], enabled: true }),
      ],
      "moved_to_qa",
      { title: "Moved", message: "Moved to QA", projectID: "proj_1" },
      { fetchImpl, timestamp: 99 },
    )
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ id: "a", ok: true })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(url).toBe("https://example.com/hook")
    expect(init.method).toBe("POST")
    expect(init.redirect).toBe("error")
    expect(JSON.parse(String(init.body))).toMatchObject({
      event: "moved_to_qa",
      title: "Moved",
      message: "Moved to QA",
      timestamp: 99,
    })

    const failed = await sendWebhook(target(), payload, {
      timeoutMs: 50,
      fetchImpl: (async () => {
        throw new Error("offline")
      }) as unknown as typeof fetch,
    })
    expect(failed).toMatchObject({ ok: false, error: "offline" })
  })

  it("enforces the 5s timeout default and reports timeout failures", async () => {
    expect(WEBHOOK_TIMEOUT_MS).toBe(5000)
    const fetchImpl = ((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))
      })) as unknown as typeof fetch
    const result = await sendWebhook(target(), payload, { timeoutMs: 25, fetchImpl })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("timed out")
  })

  it("delivers real HTTP requests to a loopback receiver and reports non-2xx responses", async () => {
    const received: Array<{ path: string; body: unknown }> = []
    const receiver: Server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on("data", (chunk) => chunks.push(Buffer.from(chunk)))
      req.on("end", () => {
        if (req.url === "/fail") {
          res.writeHead(500).end("nope")
          return
        }
        try {
          received.push({ path: req.url ?? "", body: JSON.parse(Buffer.concat(chunks).toString("utf8")) })
        } catch {
          received.push({ path: req.url ?? "", body: null })
        }
        res.writeHead(204).end()
      })
    })
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", () => resolve()))
    cleanup.push(() => new Promise<void>((resolve) => receiver.close(() => resolve())))
    const address = receiver.address()
    if (!address || typeof address === "string") throw new Error("no port")
    const base = `http://127.0.0.1:${address.port}`

    const ok = await sendWebhook(target({ url: `${base}/hook`, kind: "discord" }), payload)
    expect(ok).toMatchObject({ ok: true, status: 204 })
    expect(received).toEqual([
      { path: "/hook", body: { content: 'Card moved to QA\nKanban: "Task" moved to QA.' } },
    ])

    const failed = await sendWebhook(target({ url: `${base}/fail` }), payload)
    expect(failed).toMatchObject({ ok: false, status: 500 })
  })
})

describe("webhook HTTP wiring", () => {
  it("tests configured webhooks and fires moved_to_qa, task_completed, and agent_idle events", async () => {
    const dirs: string[] = []
    const makeDir = async (prefix: string) => {
      const path = await mkdtemp(join(tmpdir(), prefix))
      dirs.push(path)
      return path
    }
    const configDir = await makeDir("ka-wh-cfg-")
    const dataDir = await makeDir("ka-wh-data-")
    const projectDir = await makeDir("ka-wh-proj-")

    const events: Array<{ path: string; body: Record<string, unknown> }> = []
    const waiters: Array<() => void> = []
    const receiver = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on("data", (chunk) => chunks.push(Buffer.from(chunk)))
      req.on("end", () => {
        try {
          events.push({ path: req.url ?? "", body: JSON.parse(Buffer.concat(chunks).toString("utf8")) })
        } catch {
          events.push({ path: req.url ?? "", body: {} })
        }
        res.writeHead(204).end()
        for (const notify of waiters.splice(0)) notify()
      })
    })
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", () => resolve()))
    cleanup.push(() => new Promise<void>((resolve) => receiver.close(() => resolve())))
    const address = receiver.address()
    if (!address || typeof address === "string") throw new Error("no port")
    const hookUrl = `http://127.0.0.1:${address.port}/hook`

    const waitForEvent = async (predicate: (item: (typeof events)[number]) => boolean) => {
      const deadline = Date.now() + 3000
      while (Date.now() < deadline) {
        const found = events.find(predicate)
        if (found) return found
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 50)
          waiters.push(() => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
      throw new Error("Timed out waiting for webhook event.")
    }

    const server: KanbanServer = await startKanbanServer({
      port: 0,
      configDir,
      dataDir,
      writeRuntimeFile: false,
    })
    cleanup.push(async () => {
      await server.close()
      await Promise.all(dirs.splice(0).map((path) => rm(path, { recursive: true, force: true })))
    })
    const authHeaders = {
      Authorization: `Bearer ${server.token}`,
      "Content-Type": "application/json",
    }
    const authGet = { Authorization: `Bearer ${server.token}` }

    // Invalid target URLs are rejected by prefs sanitization and by the test endpoint.
    const badPrefs = await fetch(`${server.url}/api/prefs`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        webhooks: [{ id: "bad", name: "Bad", url: "http://example.com/hook", events: ["agent_idle"] }],
      }),
    })
    expect(((await badPrefs.json()) as { webhooks?: unknown }).webhooks).toBeUndefined()

    const badTest = await fetch(`${server.url}/api/webhooks/test`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ url: "javascript:alert(1)" }),
    })
    expect(badTest.status).toBe(400)

    const prefsRes = await fetch(`${server.url}/api/prefs`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        webhooks: [
          {
            id: "wh_local",
            name: "Local receiver",
            url: hookUrl,
            kind: "generic",
            events: ["agent_idle", "moved_to_qa", "task_completed"],
            enabled: true,
          },
        ],
      }),
    })
    expect(prefsRes.status).toBe(200)

    const testRes = await fetch(`${server.url}/api/webhooks/test`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ id: "wh_local" }),
    })
    expect(testRes.status).toBe(200)
    expect(await testRes.json()).toMatchObject({ ok: true })
    const testEvent = await waitForEvent((item) => item.body.event === "test")
    expect(testEvent.body).toMatchObject({ event: "test", title: "Webhook test" })

    const addProject = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: projectDir, kanbanMode: "simple" }),
    })
    const { project } = (await addProject.json()) as { project: { id: string; root: string; name: string } }

    const now = 1000
    const initialBoard = {
      ...defaultBoard(),
      categories: [
        { id: "backlog", name: "Backlog", color: "#5b8def", position: 0 },
        { id: "in-progress", name: "In progress", color: "#c47f2c", position: 1 },
        { id: "qa", name: "QA", color: "#8b5cf6", position: 2 },
        { id: "done", name: "Done", color: "#2f9e6e", position: 3 },
      ],
      tasks: [
        {
          id: "task_1",
          title: "Ship webhooks",
          projectID: project.id,
          projectRoot: project.root,
          projectName: project.name,
          branch: "",
          categoryID: "in-progress",
          position: 0,
          createdAt: now,
          updatedAt: now,
          archived: false,
        },
      ],
    }
    const save1 = await fetch(`${server.url}/api/projects/${project.id}/board`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ board: initialBoard }),
    })
    expect(save1.status).toBe(200)

    const movedQa = await fetch(`${server.url}/api/projects/${project.id}/board`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        board: {
          ...initialBoard,
          tasks: [{ ...initialBoard.tasks[0], categoryID: "qa", updatedAt: now + 1 }],
        },
      }),
    })
    expect(movedQa.status).toBe(200)
    const qaEvent = await waitForEvent((item) => item.body.event === "moved_to_qa")
    expect(qaEvent.body).toMatchObject({
      event: "moved_to_qa",
      projectID: project.id,
      taskID: "task_1",
      fromCategoryID: "in-progress",
      toCategoryID: "qa",
    })

    const movedDone = await fetch(`${server.url}/api/projects/${project.id}/board`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        board: {
          ...initialBoard,
          tasks: [{ ...initialBoard.tasks[0], categoryID: "done", updatedAt: now + 2 }],
        },
      }),
    })
    expect(movedDone.status).toBe(200)
    const doneEvent = await waitForEvent((item) => item.body.event === "task_completed")
    expect(doneEvent.body).toMatchObject({
      event: "task_completed",
      taskID: "task_1",
      toCategoryID: "done",
    })

    const start = await fetch(`${server.url}/api/agent/events`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ taskId: "task_1", projectId: project.id, status: "running" }),
    })
    expect(start.status).toBe(200)
    const idle = await fetch(`${server.url}/api/agent/events`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ taskId: "task_1", projectId: project.id, status: "idle" }),
    })
    expect(idle.status).toBe(200)
    const idleEvent = await waitForEvent((item) => item.body.event === "agent_idle")
    expect(idleEvent.body).toMatchObject({
      event: "agent_idle",
      projectID: project.id,
      taskID: "task_1",
    })

    // Missing target id returns 404
    const missingTest = await fetch(`${server.url}/api/webhooks/test`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ id: "wh_missing" }),
    })
    expect(missingTest.status).toBe(404)

    // Prefs round-trip keeps the sanitized target
    const prefsGet = await fetch(`${server.url}/api/prefs`, { headers: authGet })
    const prefs = (await prefsGet.json()) as { webhooks?: unknown[] }
    expect(prefs.webhooks).toHaveLength(1)
  })
})
