import { execFile } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { promisify } from "node:util"
import { afterEach, describe, expect, it } from "vitest"
import { startKanbanServer, type KanbanServer } from "../server/http.ts"
import { isGitRepo } from "../server/git.ts"
import { ProjectRegistry } from "../server/registry.ts"
import { KanbanMcpHandler, runMcpStdio } from "./server.ts"

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []
const servers: KanbanServer[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (servers.length > 0) await servers.pop()!.close()
  while (tempDirs.length > 0) await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined)
})

describe("MCP stdio server", () => {
  it("completes JSON-RPC handshake and executes board + live status tools", async () => {
    const configDir = await makeTempDir("ka-mcp-cfg-")
    const dataDir = await makeTempDir("ka-mcp-data-")
    const repo = await makeTempDir("ka-mcp-repo-")
    await execFileAsync("git", ["init", "-b", "main"], { cwd: repo })
    await execFileAsync("git", ["config", "user.email", "t@example.com"], { cwd: repo })
    await execFileAsync("git", ["config", "user.name", "Test"], { cwd: repo })
    await writeFile(join(repo, "README.md"), "hello\n", "utf8")
    await execFileAsync("git", ["add", "README.md"], { cwd: repo })
    await execFileAsync("git", ["commit", "-m", "init"], { cwd: repo })

    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: true })
    servers.push(server)
    const { project } = await server.registry.addProject(repo, { checkGit: isGitRepo })

    const input = new PassThrough()
    const output = new PassThrough()
    const responses: Record<string, unknown>[] = []
    let buffer = ""
    output.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8")
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""
      for (const line of lines) {
        if (line.trim()) responses.push(JSON.parse(line) as Record<string, unknown>)
      }
    })

    const done = runMcpStdio({ input, output, configDir, dataDir })
    const send = (obj: Record<string, unknown>) => input.write(JSON.stringify(obj) + "\n")

    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } })
    send({ jsonrpc: "2.0", method: "notifications/initialized" })
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" })
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_projects", arguments: {} } })
    send({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "create_task",
        arguments: {
          projectId: project.id,
          title: "MCP created task",
          branch: "feature/mcp-demo",
          harness: "claude-code",
          model: "claude-opus-5-6",
          prompt: "Ship MCP tests",
        },
      },
    })

    const waitFor = async (id: number) => {
      const deadline = Date.now() + 5000
      while (!responses.some((r) => r.id === id) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20))
      }
      return responses.find((r) => r.id === id)
    }

    const initRes = await waitFor(1)
    expect((initRes?.result as { protocolVersion: string }).protocolVersion).toBe("2025-03-26")

    const listToolsRes = await waitFor(2)
    expect((listToolsRes?.result as { tools: unknown[] }).tools).toHaveLength(13)

    const createRes = await waitFor(4)
    const createdText = (createRes?.result as { content: [{ text: string }] }).content[0].text
    const createdTask = (JSON.parse(createdText) as { task: { id: string; harness: string; model: string } }).task
    expect(createdTask.harness).toBe("claude-code")
    expect(createdTask.model).toBe("claude-opus-5-6")

    send({
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: {
        name: "update_task",
        arguments: {
          projectId: project.id,
          taskId: createdTask.id,
          harness: "antigravity",
          model: "gemini-helium-high",
        },
      },
    })

    send({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "move_task",
        arguments: { projectId: project.id, taskId: createdTask.id, categoryId: "in-progress" },
      },
    })
    send({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: {
        name: "report_task_status",
        arguments: {
          taskId: createdTask.id,
          status: "running",
          harness: "antigravity",
          model: "gemini-helium-high",
          cost: 0.12,
          todos: [{ content: "Verify MCP", status: "completed" }],
        },
      },
    })
    send({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "get_task", arguments: { projectId: project.id, taskId: createdTask.id } },
    })

    await waitFor(8)
    await waitFor(5)
    await waitFor(6)
    const getRes = await waitFor(7)
    const getText = (getRes?.result as { content: [{ text: string }] }).content[0].text
    const detail = JSON.parse(getText) as {
      task: { categoryID: string; harness?: string; model?: string }
      live: { status: string; harness?: string; model?: string; cost: number; todos: { done: number; total: number } }
    }
    expect(detail.task.categoryID).toBe("in-progress")
    expect(detail.task.harness).toBe("antigravity")
    expect(detail.task.model).toBe("gemini-helium-high")
    expect(detail.live.status).toBe("running")
    expect(detail.live.harness).toBe("antigravity")
    expect(detail.live.model).toBe("gemini-helium-high")
    expect(detail.live.cost).toBe(0.12)
    expect(detail.live.todos.done).toBe(1)

    input.end()
    await done
  })

  it("creates empty-branch tasks and skips git changes in simple mode", async () => {
    const configDir = await makeTempDir("ka-mcp-simple-cfg-")
    const dataDir = await makeTempDir("ka-mcp-simple-data-")
    const repo = await makeTempDir("ka-mcp-simple-repo-")
    // Even inside a dirty git repo, simple mode must skip getVcsChanges and omit auto-generated branch
    await execFileAsync("git", ["init", "-b", "main"], { cwd: repo })
    await execFileAsync("git", ["config", "user.email", "t@example.com"], { cwd: repo })
    await execFileAsync("git", ["config", "user.name", "Test"], { cwd: repo })
    await writeFile(join(repo, "README.md"), "hello\n", "utf8")
    await execFileAsync("git", ["add", "README.md"], { cwd: repo })
    await execFileAsync("git", ["commit", "-m", "init"], { cwd: repo })
    await writeFile(join(repo, "README.md"), "dirty change\n", "utf8")

    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: true })
    servers.push(server)
    const { project } = await server.registry.addProject(repo, { kanbanMode: "simple", checkGit: isGitRepo })

    const handler = new KanbanMcpHandler({ configDir, dataDir })
    const created = (await handler.callTool("create_task", {
      projectId: project.id,
      title: "Revise floor plan",
      revision: "R00",
      dueDate: "2026-12-15",
      directory: "/tmp/projects/01_ARQ",
    })) as {
      task: {
        id: string
        branch: string
        title: string
        revision?: string
        dueDate?: string
        directory?: string
      }
    }
    expect(created.task.title).toBe("Revise floor plan")
    expect(created.task.branch).toBe("")
    expect(created.task.revision).toBe("R00")
    expect(created.task.dueDate).toBe("2026-12-15")
    expect(created.task.directory).toBe("/tmp/projects/01_ARQ")

    const updated = (await handler.callTool("update_task", {
      projectId: project.id,
      taskId: created.task.id,
      revision: "R01",
      dueDate: "2027-01-10",
      directory: "/tmp/projects/02_PE",
    })) as {
      task: { revision?: string; dueDate?: string; directory?: string }
    }
    expect(updated.task.revision).toBe("R01")
    expect(updated.task.dueDate).toBe("2027-01-10")
    expect(updated.task.directory).toBe("/tmp/projects/02_PE")

    const detail = (await handler.callTool("get_task", {
      projectId: project.id,
      taskId: created.task.id,
    })) as { task: { branch: string }; changes: unknown }
    expect(detail.task.branch).toBe("")
    expect(detail.changes).toBeNull()

    // Switching to full mode restores auto-generated branch and git changes
    await server.registry.updateProject(project.id, { kanbanMode: "full" })
    const fullCreated = (await handler.callTool("create_task", {
      projectId: project.id,
      title: "Full mode task",
    })) as { task: { id: string; branch: string } }
    expect(fullCreated.task.branch).toMatch(/^feature\//)

    const fullDetail = (await handler.callTool("get_task", {
      projectId: project.id,
      taskId: fullCreated.task.id,
    })) as { changes: { files: unknown[] } | null }
    expect(fullDetail.changes).not.toBeNull()
  })

  it("reports server status without exposing the auth token", async () => {
    const configDir = await makeTempDir("ka-mcp-status-cfg-")
    const dataDir = await makeTempDir("ka-mcp-status-data-")
    const projectDir = await makeTempDir("ka-mcp-status-proj-")

    const handler = new KanbanMcpHandler({ configDir, dataDir })

    // Offline before server starts
    const offline = (await handler.callTool("get_server_status", {})) as Record<string, unknown>
    expect(offline).toEqual({
      running: false,
      url: null,
      port: null,
      projectCount: 0,
      startCommand: "kanban-agent open",
    })
    expect("token" in offline).toBe(false)

    // Online after server starts with one project registered
    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: true })
    servers.push(server)
    await server.registry.addProject(projectDir, { checkGit: isGitRepo })

    const online = (await handler.callTool("get_server_status", {})) as Record<string, unknown>
    expect(online).toEqual({
      running: true,
      url: server.url,
      port: server.port,
      projectCount: 1,
      startCommand: "kanban-agent open",
    })
    expect("token" in online).toBe(false)
    expect(JSON.stringify(online)).not.toContain(server.token)
  })

  it("supports assignee, approvalStatus, and cycle-safe blockedBy on create_task and update_task", async () => {
    const configDir = await makeTempDir("ka-mcp-v12-cfg-")
    const dataDir = await makeTempDir("ka-mcp-v12-data-")
    const projectDir = await makeTempDir("ka-mcp-v12-proj-")

    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: true })
    servers.push(server)
    const { project } = await server.registry.addProject(projectDir, { kanbanMode: "simple", checkGit: isGitRepo })
    const handler = new KanbanMcpHandler({ configDir, dataDir })

    const t1 = (await handler.callTool("create_task", {
      projectId: project.id,
      title: "Base task",
      assignee: "Ana Silva",
      approvalStatus: "waiting_client",
    })) as {
      task: { id: string; assignee?: string; approvalStatus?: string; blockedBy?: string[]; stageEnteredAt?: number }
    }
    expect(t1.task.assignee).toBe("Ana Silva")
    expect(t1.task.approvalStatus).toBe("waiting_client")
    expect(typeof t1.task.stageEnteredAt).toBe("number")

    const t2 = (await handler.callTool("create_task", {
      projectId: project.id,
      title: "Dependent task",
      blockedBy: [t1.task.id],
    })) as { task: { id: string; blockedBy?: string[] } }
    expect(t2.task.blockedBy).toEqual([t1.task.id])

    // Attempt cycle t1 -> t2 (must be rejected silently by sanitizeBlockedBy)
    const t1Updated = (await handler.callTool("update_task", {
      projectId: project.id,
      taskId: t1.task.id,
      assignee: "Carlos",
      approvalStatus: "",
      blockedBy: [t2.task.id],
    })) as { task: { assignee?: string; approvalStatus?: string; blockedBy?: string[] } }
    expect(t1Updated.task.assignee).toBe("Carlos")
    expect(t1Updated.task.approvalStatus).toBeUndefined()
    expect(t1Updated.task.blockedBy).toBeUndefined()
  })

  it("supports export_task_brief, claim_next_task, and release_task_claim (online and offline)", async () => {
    const configDir = await makeTempDir("ka-mcp-v13-cfg-")
    const dataDir = await makeTempDir("ka-mcp-v13-data-")
    const projectDir = await makeTempDir("ka-mcp-v13-proj-")

    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: true })
    servers.push(server)
    const { project } = await server.registry.addProject(projectDir, { kanbanMode: "simple", checkGit: isGitRepo })
    const handler = new KanbanMcpHandler({ configDir, dataDir })

    const created = (await handler.callTool("create_task", {
      projectId: project.id,
      title: "Model-agnostic card",
      notes: "Ready for any harness.",
      assignee: "Team A",
    })) as { task: { id: string } }

    const briefEn = (await handler.callTool("export_task_brief", {
      projectId: project.id,
      taskId: created.task.id,
      locale: "en",
    })) as { taskId: string; markdown: string }
    expect(briefEn.taskId).toBe(created.task.id)
    expect(briefEn.markdown).toContain("# Model-agnostic card")
    expect(briefEn.markdown).toContain("Ready for any harness.")
    expect(briefEn.markdown).toContain("- **Assignee:** Team A")

    const briefPt = (await handler.callTool("export_task_brief", {
      projectId: project.id,
      taskId: created.task.id,
      locale: "pt-BR",
    })) as { taskId: string; markdown: string }
    expect(briefPt.markdown).toContain("- **Responsável:** Team A")

    const claimed = (await handler.callTool("claim_next_task", {
      projectId: project.id,
      owner: "claude-code",
      harness: "claude-code",
      model: "claude-opus-5-6",
      ttlMs: 60_000,
    })) as { claimed: boolean; task: { id: string } | null; claim: { owner: string } | null }
    expect(claimed.claimed).toBe(true)
    expect(claimed.task?.id).toBe(created.task.id)
    expect(claimed.claim?.owner).toBe("claude-code")

    const released = (await handler.callTool("release_task_claim", {
      projectId: project.id,
      taskId: created.task.id,
      owner: "claude-code",
    })) as { released: boolean }
    expect(released.released).toBe(true)

    // Graceful offline behavior when server is stopped
    await server.close()
    servers.pop()

    const offlineClaim = (await handler.callTool("claim_next_task", {
      projectId: project.id,
      owner: "codex",
    })) as { claimed: boolean; offline?: boolean; note?: string }
    expect(offlineClaim.claimed).toBe(false)
    expect(offlineClaim.offline).toBe(true)
    expect(offlineClaim.note).toBeTruthy()

    const offlineRelease = (await handler.callTool("release_task_claim", {
      projectId: project.id,
      taskId: created.task.id,
    })) as { released: boolean; offline?: boolean; note?: string }
    expect(offlineRelease.released).toBe(false)
    expect(offlineRelease.offline).toBe(true)
    expect(offlineRelease.note).toBeTruthy()
  })

  it("supports set_brand_profile across any MCP harness and rejects unsafe logo URLs", async () => {
    const configDir = await makeTempDir("ka-mcp-brand-cfg-")
    const dataDir = await makeTempDir("ka-mcp-brand-data-")
    const projectDir = await makeTempDir("ka-mcp-brand-proj-")
    const registry = new ProjectRegistry({ configDir, dataDir })
    await registry.load()
    const { project } = await registry.addProject(projectDir, { name: "Studio X" })

    const handler = new KanbanMcpHandler({ configDir, dataDir })
    const saved = (await handler.callTool("set_brand_profile", {
      projectId: project.id,
      name: "Studio X Arquitetura",
      subtitle: "Residencial & Comercial",
      clientName: "Residência Sol",
      primaryColor: "#1E3A5F",
      logoUrl: "javascript:alert(1)",
      footerText: "contato@studiox.example",
    })) as { projectId: string; brandProfile: Record<string, string> | null }

    expect(saved.projectId).toBe(project.id)
    expect(saved.brandProfile?.name).toBe("Studio X Arquitetura")
    expect(saved.brandProfile?.primaryColor).toBe("#1e3a5f")
    expect(saved.brandProfile?.logoUrl).toBeUndefined()
    expect(saved.brandProfile?.footerText).toBe("contato@studiox.example")

    const cleared = (await handler.callTool("set_brand_profile", {
      projectId: project.id,
      clear: true,
    })) as { brandProfile: null }
    expect(cleared.brandProfile).toBeNull()
  })
})
