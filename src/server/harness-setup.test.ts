import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  buildMcpCommand,
  parseCodexMcpServer,
  renderMcpConfigSnippet,
  upsertCodexMcpSection,
} from "../shared/mcp-config.ts"
import { detectHarnesses, runDoctor, setupHarnesses } from "./harness-setup.ts"

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kanban-harness-setup-test-"))
  tempDirs.push(dir)
  return dir
}

async function makeFixture(): Promise<{
  homeDir: string
  binDir: string
  cliPath: string
  nodeExecPath: string
  env: NodeJS.ProcessEnv
}> {
  const root = await makeTempDir()
  const homeDir = join(root, "home")
  const binDir = join(root, "bin")
  const cliPath = join(root, "dist", "server", "cli.js")
  const nodeExecPath = process.execPath
  await mkdir(homeDir, { recursive: true })
  await mkdir(binDir, { recursive: true })
  await mkdir(join(root, "dist", "server"), { recursive: true })
  await writeFile(cliPath, "// cli fixture\n", "utf8")
  const env: NodeJS.ProcessEnv = {
    PATH: "",
  }
  return { homeDir, binDir, cliPath, nodeExecPath, env }
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe("mcp-config pure helpers", () => {
  it("builds PATH and node-path commands", () => {
    expect(buildMcpCommand()).toEqual({
      command: "kanban-agent",
      args: ["mcp"],
      fullCommand: ["kanban-agent", "mcp"],
    })
    expect(
      buildMcpCommand({
        useNodePath: true,
        nodeExecPath: "C:\\Program Files\\nodejs\\node.exe",
        cliPath: "C:\\repo\\dist\\server\\cli.js",
      }),
    ).toEqual({
      command: "C:\\Program Files\\nodejs\\node.exe",
      args: ["C:\\repo\\dist\\server\\cli.js", "mcp"],
      fullCommand: [
        "C:\\Program Files\\nodejs\\node.exe",
        "C:\\repo\\dist\\server\\cli.js",
        "mcp",
      ],
    })
  })

  it("renders valid snippets for opencode, standard mcpServers, and codex TOML", () => {
    const opencode = JSON.parse(renderMcpConfigSnippet("opencode")) as {
      $schema: string
      mcp: Record<string, { type: string; command: string[]; enabled: boolean }>
    }
    expect(opencode.$schema).toBe("https://opencode.ai/config.json")
    expect(opencode.mcp["kanban-agent"]).toEqual({
      type: "local",
      command: ["kanban-agent", "mcp"],
      enabled: true,
    })

    const cursor = JSON.parse(
      renderMcpConfigSnippet("cursor", {
        useNodePath: true,
        nodeExecPath: "/usr/bin/node",
        cliPath: "/opt/kanban/dist/server/cli.js",
      }),
    ) as { mcpServers: Record<string, { command: string; args: string[] }> }
    expect(cursor.mcpServers["kanban-agent"]).toEqual({
      command: "/usr/bin/node",
      args: ["/opt/kanban/dist/server/cli.js", "mcp"],
    })

    const codex = renderMcpConfigSnippet("codex", {
      useNodePath: true,
      nodeExecPath: "C:\\Program Files\\nodejs\\node.exe",
      cliPath: "C:\\repo\\dist\\server\\cli.js",
    })
    expect(codex).toContain("[mcp_servers.kanban-agent]")
    const parsed = parseCodexMcpServer(codex)
    expect(parsed?.command).toBe("C:\\Program Files\\nodejs\\node.exe")
    expect(parsed?.args).toEqual(["C:\\repo\\dist\\server\\cli.js", "mcp"])
  })

  it("upserts codex TOML non-destructively preserving comments, other servers, and extra keys", () => {
    const original = [
      'model = "gpt-5-codex"',
      "",
      "[mcp_servers.other]",
      'command = "other-mcp"',
      'args = ["--stdio"]',
      "",
      "[mcp_servers.kanban-agent]",
      'command = "/old/node"',
      'args = ["/old/cli.js", "mcp"]',
      "startup_timeout_sec = 20",
      "",
      "[mcp_servers.kanban-agent.env]",
      'FOO = "bar"',
      "",
    ].join("\n")

    const updated = upsertCodexMcpSection(original, {
      command: "C:\\node\\node.exe",
      args: ["C:\\kanban\\cli.js", "mcp"],
      fullCommand: ["C:\\node\\node.exe", "C:\\kanban\\cli.js", "mcp"],
    })

    expect(updated).toContain('model = "gpt-5-codex"')
    expect(updated).toContain("[mcp_servers.other]")
    expect(updated).toContain('command = "other-mcp"')
    expect(updated).toContain("startup_timeout_sec = 20")
    expect(updated).toContain("[mcp_servers.kanban-agent.env]")
    expect(updated).toContain('FOO = "bar"')
    expect(updated).not.toContain("/old/node")
    const parsed = parseCodexMcpServer(updated)
    expect(parsed?.command).toBe("C:\\node\\node.exe")
    expect(parsed?.args).toEqual(["C:\\kanban\\cli.js", "mcp"])
  })

  it("parses TOML literal strings with Windows paths", () => {
    const toml = [
      "[mcp_servers.kanban-agent]",
      "command = 'C:\\Program Files\\nodejs\\node.exe'",
      "args = ['C:\\repo\\dist\\server\\cli.js', 'mcp'] # inline comment",
    ].join("\n")
    const parsed = parseCodexMcpServer(toml)
    expect(parsed?.command).toBe("C:\\Program Files\\nodejs\\node.exe")
    expect(parsed?.args).toEqual(["C:\\repo\\dist\\server\\cli.js", "mcp"])
  })
})

describe("detectHarnesses", () => {
  it("classifies not_detected, not_installed, installed, and outdated accurately", async () => {
    const fx = await makeFixture()

    // OpenCode: installed and up to date
    const opencodeDir = join(fx.homeDir, ".config", "opencode")
    await mkdir(opencodeDir, { recursive: true })
    await writeFile(
      join(opencodeDir, "opencode.json"),
      JSON.stringify({
        mcp: {
          "kanban-agent": {
            type: "local",
            command: [fx.nodeExecPath, fx.cliPath, "mcp"],
            enabled: true,
          },
        },
      }),
      "utf8",
    )

    // Claude Code: outdated (points to nonexistent script)
    await writeFile(
      join(fx.homeDir, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          "kanban-agent": {
            command: fx.nodeExecPath,
            args: [join(fx.homeDir, "missing-cli.js"), "mcp"],
          },
        },
      }),
      "utf8",
    )

    // Cursor: detected via directory, not installed yet
    await mkdir(join(fx.homeDir, ".cursor"), { recursive: true })

    // Antigravity: detected inside ~/.gemini/antigravity (should NOT falsely detect Gemini CLI)
    await mkdir(join(fx.homeDir, ".gemini", "antigravity"), { recursive: true })

    const detected = await detectHarnesses({
      homeDir: fx.homeDir,
      env: fx.env,
      cliPath: fx.cliPath,
      nodeExecPath: fx.nodeExecPath,
    })

    const byId = new Map(detected.map((d) => [d.id, d]))
    expect(byId.get("opencode")?.status).toBe("installed")
    expect(byId.get("claude")?.status).toBe("outdated")
    expect(byId.get("cursor")?.status).toBe("not_installed")
    expect(byId.get("codex")?.status).toBe("not_detected")
    expect(byId.get("gemini")?.status).toBe("not_detected")
    expect(byId.get("antigravity")?.status).toBe("not_installed")
  })

  it("classifies OpenCode entry with enabled: false as outdated", async () => {
    const fx = await makeFixture()
    const opencodeDir = join(fx.homeDir, ".config", "opencode")
    await mkdir(opencodeDir, { recursive: true })
    await writeFile(
      join(opencodeDir, "opencode.json"),
      JSON.stringify({
        mcp: {
          "kanban-agent": {
            type: "local",
            command: [fx.nodeExecPath, fx.cliPath, "mcp"],
            enabled: false,
          },
        },
      }),
      "utf8",
    )

    const detected = await detectHarnesses({
      homeDir: fx.homeDir,
      env: fx.env,
      cliPath: fx.cliPath,
      nodeExecPath: fx.nodeExecPath,
    })
    const opencode = detected.find((d) => d.id === "opencode")
    expect(opencode?.status).toBe("outdated")
    expect(opencode?.reason).toMatch(/disabled/i)
  })

  it("classifies PATH-based config as installed only when kanban-agent is on PATH", async () => {
    const fx = await makeFixture()
    const binName = process.platform === "win32" ? "kanban-agent.cmd" : "kanban-agent"
    const binPath = join(fx.binDir, binName)
    await writeFile(binPath, "#!/bin/sh\necho ok\n", { mode: 0o755 })
    await mkdir(join(fx.homeDir, ".cursor"), { recursive: true })
    await writeFile(
      join(fx.homeDir, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "kanban-agent": { command: "kanban-agent", args: ["mcp"] },
        },
      }),
      "utf8",
    )

    const withPath = await detectHarnesses({
      homeDir: fx.homeDir,
      env: { PATH: fx.binDir },
      cliPath: fx.cliPath,
    })
    expect(withPath.find((d) => d.id === "cursor")?.status).toBe("installed")

    const withoutPath = await detectHarnesses({
      homeDir: fx.homeDir,
      env: { PATH: "" },
      cliPath: fx.cliPath,
    })
    expect(withoutPath.find((d) => d.id === "cursor")?.status).toBe("outdated")
  })
})

describe("setupHarnesses", () => {
  it("supports --dry-run without creating or modifying any files", async () => {
    const fx = await makeFixture()
    const cursorDir = join(fx.homeDir, ".cursor")
    await mkdir(cursorDir, { recursive: true })

    const res = await setupHarnesses({
      homeDir: fx.homeDir,
      env: fx.env,
      cliPath: fx.cliPath,
      nodeExecPath: fx.nodeExecPath,
      all: true,
      dryRun: true,
    })

    const cursor = res.results.find((r) => r.id === "cursor")
    expect(cursor?.statusBefore).toBe("not_installed")
    expect(cursor?.action).toBe("would_install")
    await expect(stat(join(cursorDir, "mcp.json"))).rejects.toThrow()
  })

  it("is idempotent, merges non-destructively, creates .bak backups, and handles --force", async () => {
    const fx = await makeFixture()

    // OpenCode with an existing unrelated MCP server
    const opencodePath = join(fx.homeDir, ".config", "opencode", "opencode.json")
    await mkdir(join(fx.homeDir, ".config", "opencode"), { recursive: true })
    const originalOpenCode = JSON.stringify(
      {
        theme: "dark",
        mcp: {
          playwright: { type: "local", command: ["npx", "playwright-mcp"], enabled: true },
        },
      },
      null,
      2,
    )
    await writeFile(opencodePath, originalOpenCode, "utf8")

    // Codex with an existing unrelated MCP server
    const codexPath = join(fx.homeDir, ".codex", "config.toml")
    await mkdir(join(fx.homeDir, ".codex"), { recursive: true })
    const originalCodex = '[mcp_servers.other]\ncommand = "other"\nargs = ["mcp"]\n'
    await writeFile(codexPath, originalCodex, "utf8")

    // Cursor with outdated kanban-agent entry + another server
    const cursorPath = join(fx.homeDir, ".cursor", "mcp.json")
    await mkdir(join(fx.homeDir, ".cursor"), { recursive: true })
    const originalCursor = JSON.stringify(
      {
        mcpServers: {
          github: { command: "github-mcp", args: [] },
          "kanban-agent": { command: fx.nodeExecPath, args: ["/nonexistent/cli.js", "mcp"] },
        },
      },
      null,
      2,
    )
    await writeFile(cursorPath, originalCursor, "utf8")

    // First run without --force
    const first = await setupHarnesses({
      homeDir: fx.homeDir,
      env: fx.env,
      cliPath: fx.cliPath,
      nodeExecPath: fx.nodeExecPath,
      all: true,
    })

    expect(first.results.find((r) => r.id === "opencode")?.action).toBe("installed")
    expect(first.results.find((r) => r.id === "codex")?.action).toBe("installed")
    expect(first.results.find((r) => r.id === "cursor")?.action).toBe("skipped_outdated")
    expect(first.results.find((r) => r.id === "gemini")?.action).toBe("skipped_not_detected")

    // Backups match originals
    expect(await readFile(`${opencodePath}.bak`, "utf8")).toBe(originalOpenCode)
    expect(await readFile(`${codexPath}.bak`, "utf8")).toBe(originalCodex)

    // Non-destructive merge verified
    const mergedOpenCode = JSON.parse(await readFile(opencodePath, "utf8")) as {
      theme: string
      $schema: string
      mcp: Record<string, { type: string; command: string[]; enabled: boolean }>
    }
    expect(mergedOpenCode.theme).toBe("dark")
    expect(mergedOpenCode.$schema).toBe("https://opencode.ai/config.json")
    expect(mergedOpenCode.mcp.playwright).toBeDefined()
    expect(mergedOpenCode.mcp["kanban-agent"]).toEqual({
      type: "local",
      command: [fx.nodeExecPath, fx.cliPath, "mcp"],
      enabled: true,
    })

    const mergedCodex = await readFile(codexPath, "utf8")
    expect(mergedCodex).toContain("[mcp_servers.other]")
    expect(parseCodexMcpServer(mergedCodex)?.args).toEqual([fx.cliPath, "mcp"])

    // Second run without --force is 100% idempotent
    const second = await setupHarnesses({
      homeDir: fx.homeDir,
      env: fx.env,
      cliPath: fx.cliPath,
      nodeExecPath: fx.nodeExecPath,
      all: true,
    })
    expect(second.results.find((r) => r.id === "opencode")?.action).toBe("already_installed")
    expect(second.results.find((r) => r.id === "codex")?.action).toBe("already_installed")
    expect(second.results.find((r) => r.id === "cursor")?.action).toBe("skipped_outdated")

    // Run with --force updates outdated Cursor entry while preserving github server
    const forced = await setupHarnesses({
      homeDir: fx.homeDir,
      env: fx.env,
      cliPath: fx.cliPath,
      nodeExecPath: fx.nodeExecPath,
      harnesses: ["cursor"],
      force: true,
    })
    expect(forced.results).toHaveLength(1)
    expect(forced.results[0]?.action).toBe("updated")
    expect(await readFile(`${cursorPath}.bak`, "utf8")).toBe(originalCursor)

    const mergedCursor = JSON.parse(await readFile(cursorPath, "utf8")) as {
      mcpServers: Record<string, { command: string; args: string[] }>
    }
    expect(mergedCursor.mcpServers.github).toEqual({ command: "github-mcp", args: [] })
    expect(mergedCursor.mcpServers["kanban-agent"]).toEqual({
      command: fx.nodeExecPath,
      args: [fx.cliPath, "mcp"],
    })
  })

  it("refuses to overwrite corrupt JSON config files", async () => {
    const fx = await makeFixture()
    const cursorPath = join(fx.homeDir, ".cursor", "mcp.json")
    await mkdir(join(fx.homeDir, ".cursor"), { recursive: true })
    await writeFile(cursorPath, "{ not valid json", "utf8")

    const res = await setupHarnesses({
      homeDir: fx.homeDir,
      env: fx.env,
      cliPath: fx.cliPath,
      nodeExecPath: fx.nodeExecPath,
      harnesses: ["cursor"],
      force: true,
    })

    expect(res.results[0]?.action).toBe("error")
    expect(await readFile(cursorPath, "utf8")).toBe("{ not valid json")
  })
})

describe("runDoctor", () => {
  it("reports node, cli, path, server, and harness status", async () => {
    const fx = await makeFixture()
    await mkdir(join(fx.homeDir, ".cursor"), { recursive: true })
    await writeFile(
      join(fx.homeDir, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "kanban-agent": { command: fx.nodeExecPath, args: [fx.cliPath, "mcp"] },
        },
      }),
      "utf8",
    )

    const report = await runDoctor({
      homeDir: fx.homeDir,
      env: fx.env,
      cliPath: fx.cliPath,
      nodeExecPath: fx.nodeExecPath,
      configDir: join(fx.homeDir, "empty-config"),
    })

    expect(report.ok).toBe(true)
    expect(report.cliExists).toBe(true)
    expect(report.server.running).toBe(false)
    expect(report.harnesses.find((h) => h.id === "cursor")?.status).toBe("installed")
    expect(report.checks.some((c) => c.name === "node" && c.ok)).toBe(true)
    expect(report.checks.some((c) => c.name === "cli" && c.ok)).toBe(true)
    expect(report.checks.some((c) => c.name === "harness:cursor" && c.ok)).toBe(true)
  })
})
