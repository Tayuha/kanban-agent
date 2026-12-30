import { EventEmitter } from "node:events"
import { realpathSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join, resolve } from "node:path"
import type { ChildProcess } from "node:child_process"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { createTask, defaultBoard } from "../shared/board.ts"
import type { ExecutionProfile, Task, TaskLogEvent, TaskRunStateEvent } from "../shared/types.ts"
import {
  discoverHarnessAgents,
  discoverOpenCodeDynamic,
  dispatchTaskToHarness,
  HARNESS_DISPATCH_ALLOWLIST,
  HeadlessProcessRegistry,
  MAX_LOG_LINES,
  type SpawnLike,
} from "./harness-dispatch.ts"
import { startKanbanServer, type KanbanServer } from "./http.ts"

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
    // Ignore
  }
  return [...dirs].join(delimiter)
}

beforeAll(() => {
  originalGitCeiling = process.env.GIT_CEILING_DIRECTORIES
  process.env.GIT_CEILING_DIRECTORIES = withTmpdirCeiling(originalGitCeiling)
})

afterAll(() => {
  if (originalGitCeiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES
  else process.env.GIT_CEILING_DIRECTORIES = originalGitCeiling
})

afterEach(async () => {
  while (servers.length > 0) await servers.pop()!.close()
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined)
  }
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeTask(projectRoot: string, overrides: Partial<Task> = {}): Task {
  const base = createTask(defaultBoard(), {
    id: "task-1",
    title: "Implement dispatch menu",
    branch: "feat/dispatch-menu",
    projectID: "proj-1",
    projectRoot,
    projectName: "Demo",
    categoryID: "todo",
    prompt: "Implement the right-click dispatch menu safely.",
  })
  return {
    ...base.tasks[0]!,
    ...overrides,
  }
}

function createFakeChild(pid = 4242): ChildProcess & EventEmitter {
  const emitter = new EventEmitter() as ChildProcess & EventEmitter
  Object.defineProperty(emitter, "pid", { value: pid, configurable: true })
  emitter.unref = vi.fn() as unknown as ChildProcess["unref"]
  return emitter
}

function createStreamChild(pid = 5555) {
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

describe("discoverHarnessAgents", () => {
  it("combines saved ExecutionProfiles, local config discovery, and presets across harnesses", async () => {
    const homeDir = await makeTempDir("ka-disp-home-")
    const projectRoot = await makeTempDir("ka-disp-proj-")
    const xdgConfig = join(homeDir, ".config")
    const emptyEnv: NodeJS.ProcessEnv = { PATH: "", XDG_CONFIG_HOME: xdgConfig }

    // OpenCode global + project config + project markdown agent
    const opencodeDir = join(xdgConfig, "opencode")
    await mkdir(opencodeDir, { recursive: true })
    await writeFile(
      join(opencodeDir, "opencode.json"),
      JSON.stringify({
        model: "anthropic/claude-sonnet-4",
        provider: {
          deepseek: {
            models: {
              "deepseek-chat": { name: "DeepSeek Chat" },
            },
          },
        },
        agent: {
          reviewer: { description: "Code reviewer", model: "deepseek/deepseek-chat" },
        },
      }),
      "utf8",
    )
    await mkdir(join(projectRoot, ".opencode", "agent"), { recursive: true })
    await writeFile(
      join(projectRoot, ".opencode", "agent", "architect.md"),
      "---\nname: Architect\ndescription: Designs systems\n---\nPrompt body\n",
      "utf8",
    )

    // Claude Code settings + agent + presets
    const claudeDir = join(homeDir, ".claude")
    await mkdir(join(claudeDir, "agents"), { recursive: true })
    await writeFile(join(claudeDir, "settings.json"), JSON.stringify({ model: "claude-opus-4" }), "utf8")
    await writeFile(
      join(claudeDir, "agents", "debugger.md"),
      "---\nname: Debugger\ndescription: Finds root causes\n---\n",
      "utf8",
    )

    // Codex config.toml
    const codexDir = join(homeDir, ".codex")
    await mkdir(codexDir, { recursive: true })
    await writeFile(
      join(codexDir, "config.toml"),
      [
        'model = "o3"',
        "",
        "[profiles.fast]",
        'model = "o4-mini"',
        "",
        '[profiles."deep-work"]',
        'model = "gpt-5"',
      ].join("\n"),
      "utf8",
    )

    // Gemini settings.json (corrupt JSON should not crash other harnesses)
    const geminiDir = join(homeDir, ".gemini")
    await mkdir(geminiDir, { recursive: true })
    await writeFile(join(geminiDir, "settings.json"), JSON.stringify({ model: { name: "gemini-2.5-pro" } }), "utf8")

    // Saved profiles using aliases
    const profiles: ExecutionProfile[] = [
      { id: "p-claude", name: "Claude Fast", harness: "claude-code", model: "haiku" },
      { id: "p-opencode", name: "OpenCode Default", harness: "opencode", model: "deepseek/deepseek-chat" },
      { id: "p-codex", name: "Codex Main", harness: "codex-cli", model: "o3" },
      { id: "p-agy", name: "AGY Editor", harness: "agy" },
    ]

    const list = await discoverHarnessAgents({
      homeDir,
      env: emptyEnv,
      platform: "linux",
      projectRoot,
      profiles,
    })

    const byId = new Map(list.map((h) => [h.id, h]))

    const opencode = byId.get("opencode")!
    expect(opencode.detected).toBe(true)
    expect(opencode.profiles.map((p) => p.id)).toEqual(["p-opencode"])
    expect(opencode.models.map((m) => m.model)).toContain("anthropic/claude-sonnet-4")
    expect(opencode.models.map((m) => m.model)).toContain("deepseek/deepseek-chat")
    expect(opencode.models.find((m) => m.model === "anthropic/claude-sonnet-4")?.supportedEfforts).toEqual([
      "low",
      "medium",
      "high",
      "max",
    ])
    expect(opencode.models.find((m) => m.model === "deepseek/deepseek-chat")?.supportedEfforts).toBeUndefined()
    expect(opencode.agents.map((a) => a.agent)).toContain("reviewer")
    expect(opencode.agents.map((a) => a.agent)).toContain("architect")

    const claude = byId.get("claude")!
    expect(claude.detected).toBe(true)
    expect(claude.profiles.map((p) => p.id)).toEqual(["p-claude"])
    expect(claude.agents.map((a) => a.agent)).toContain("debugger")
    expect(claude.models.map((m) => m.model)).toEqual(
      expect.arrayContaining(["claude-opus-4", "opus", "sonnet", "haiku"]),
    )

    const codex = byId.get("codex")!
    expect(codex.detected).toBe(true)
    expect(codex.profiles.map((p) => p.id)).toEqual(["p-codex"])
    expect(codex.models.map((m) => m.model)).toEqual(expect.arrayContaining(["o3", "o4-mini", "gpt-5"]))
    expect(codex.models.find((m) => m.model === "o3")?.supportedEfforts).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ])
    expect(codex.profiles[0]?.supportedEfforts).toEqual(["low", "medium", "high", "xhigh"])
    expect(codex.agents.map((a) => a.agent)).toEqual(expect.arrayContaining(["fast", "deep-work"]))

    const gemini = byId.get("gemini")!
    expect(gemini.detected).toBe(true)
    expect(gemini.models.map((m) => m.model)).toContain("gemini-2.5-pro")

    const antigravity = byId.get("antigravity")!
    expect(antigravity.capabilities.headless).toBe(false)
    expect(antigravity.capabilities.supportsModel).toBe(true)
    expect(antigravity.profiles.map((p) => p.id)).toEqual(["p-agy"])
    expect(antigravity.models.find((m) => m.model === "gemini-helium-high")?.supportedEfforts).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ])
    expect(antigravity.models.find((m) => m.model === "gemini-carbon-high")?.supportedEfforts).toEqual([
      "low",
      "medium",
      "high",
    ])
    expect(antigravity.models.find((m) => m.model === "claude-opus-5-5")?.supportedEfforts).toEqual([
      "low",
      "medium",
      "high",
    ])
  })

  it("maps Antigravity model families and OpenCode config variants to supported effort levels", async () => {
    const homeDir = await makeTempDir("ka-disp-effort-")
    const xdgConfig = join(homeDir, ".config")
    const opencodeDir = join(xdgConfig, "opencode")
    await mkdir(opencodeDir, { recursive: true })
    await writeFile(
      join(opencodeDir, "opencode.json"),
      JSON.stringify({
        provider: {
          custom: {
            models: {
              "variant-model": { variants: { low: {}, high: {}, max: {} } },
              "no-variants": { name: "Plain chat" },
            },
          },
        },
      }),
      "utf8",
    )

    const list = await discoverHarnessAgents({
      homeDir,
      env: { PATH: "", XDG_CONFIG_HOME: xdgConfig },
      platform: "linux",
      profiles: [
        { id: "p-hel", name: "Helium", harness: "antigravity", model: "gemini-helium-high" },
        { id: "p-carbon", name: "Carbon", harness: "antigravity", model: "Claude Opus 5.5" },
        { id: "p-op", name: "OpenCode", harness: "opencode", model: "custom/variant-model", effort: "high" },
      ],
    })
    const byId = new Map(list.map((h) => [h.id, h]))

    const opencode = byId.get("opencode")!
    expect(opencode.models.find((m) => m.model === "custom/variant-model")?.supportedEfforts).toEqual([
      "low",
      "high",
      "max",
    ])
    expect(opencode.models.find((m) => m.model === "custom/no-variants")?.supportedEfforts).toBeUndefined()
    expect(opencode.profiles[0]?.supportedEfforts).toEqual(["low", "high", "max"])
    expect(opencode.profiles[0]?.effort).toBe("high")

    const antigravity = byId.get("antigravity")!
    expect(antigravity.profiles.find((p) => p.id === "p-hel")?.supportedEfforts).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ])
    expect(antigravity.profiles.find((p) => p.id === "p-carbon")?.supportedEfforts).toEqual([
      "low",
      "medium",
      "high",
    ])
  })

  it("resolves provider-agnostic efforts across OpenRouter, OpenCode Go, DeepSeek, Claude, Gemini, and profile overrides", async () => {
    const homeDir = await makeTempDir("ka-disp-providers-")
    const xdgConfig = join(homeDir, ".config")
    const opencodeDir = join(xdgConfig, "opencode")
    await mkdir(opencodeDir, { recursive: true })
    await writeFile(
      join(opencodeDir, "opencode.json"),
      JSON.stringify({
        provider: {
          openrouter: {
            models: {
              "deepseek/deepseek-v4.1-flash": { name: "OpenRouter DeepSeek" },
              "anthropic/claude-sonnet-4.5": { name: "OpenRouter Claude" },
            },
          },
          "opencode-go": {
            models: {
              "deepseek-v4.1-flash": { name: "OpenCode Go DeepSeek" },
            },
          },
          custom: {
            models: {
              "future-model": { name: "Future model" },
            },
          },
        },
      }),
      "utf8",
    )
    await mkdir(join(homeDir, ".claude"), { recursive: true })
    await writeFile(
      join(homeDir, ".claude", "settings.json"),
      JSON.stringify({ model: "claude-opus-4" }),
      "utf8",
    )
    await mkdir(join(homeDir, ".gemini"), { recursive: true })
    await writeFile(
      join(homeDir, ".gemini", "settings.json"),
      JSON.stringify({ model: { name: "gemini-2.5-pro" } }),
      "utf8",
    )

    const profiles: ExecutionProfile[] = [
      {
        id: "p-custom",
        name: "Custom override",
        harness: "opencode",
        model: "custom/future-model",
        effort: "max",
        supportedEfforts: ["low", "max"],
      },
      {
        id: "p-openrouter",
        name: "OpenRouter DeepSeek",
        harness: "opencode",
        model: "openrouter/deepseek/deepseek-v4.1-flash",
      },
      {
        id: "p-go",
        name: "OpenCode Go DeepSeek",
        harness: "opencode",
        model: "opencode-go/deepseek-v4.1-flash",
      },
      {
        id: "p-deepseek",
        name: "DeepSeek direct",
        harness: "opencode",
        model: "deepseek/deepseek-r1",
      },
      {
        id: "p-claude",
        name: "Claude direct",
        harness: "claude-code",
        model: "anthropic/claude-sonnet-4",
      },
      {
        id: "p-gemini",
        name: "Gemini direct",
        harness: "gemini-cli",
        model: "google/gemini-2.5-pro",
      },
    ]

    const list = await discoverHarnessAgents({
      homeDir,
      env: { PATH: "", XDG_CONFIG_HOME: xdgConfig },
      platform: "linux",
      profiles,
    })
    const byId = new Map(list.map((h) => [h.id, h]))
    const opencode = byId.get("opencode")!
    const full = ["low", "medium", "high", "xhigh"]
    const claude = ["low", "medium", "high", "max"]

    expect(
      opencode.models.find((m) => m.model === "openrouter/deepseek/deepseek-v4.1-flash")
        ?.supportedEfforts,
    ).toEqual(full)
    expect(
      opencode.models.find((m) => m.model === "openrouter/anthropic/claude-sonnet-4.5")
        ?.supportedEfforts,
    ).toEqual(claude)
    expect(
      opencode.models.find((m) => m.model === "opencode-go/deepseek-v4.1-flash")
        ?.supportedEfforts,
    ).toEqual(full)
    expect(
      opencode.models.find((m) => m.model === "custom/future-model")?.supportedEfforts,
    ).toBeUndefined()

    expect(opencode.profiles.find((p) => p.id === "p-custom")?.supportedEfforts).toEqual([
      "low",
      "max",
    ])
    expect(opencode.profiles.find((p) => p.id === "p-custom")?.effort).toBe("max")
    expect(opencode.profiles.find((p) => p.id === "p-openrouter")?.supportedEfforts).toEqual(full)
    expect(opencode.profiles.find((p) => p.id === "p-go")?.supportedEfforts).toEqual(full)
    expect(opencode.profiles.find((p) => p.id === "p-deepseek")?.supportedEfforts).toEqual(full)

    const claudeHarness = byId.get("claude")!
    expect(claudeHarness.profiles.find((p) => p.id === "p-claude")?.supportedEfforts).toEqual(claude)
    expect(
      claudeHarness.models.find((m) => m.model === "claude-opus-4")?.supportedEfforts,
    ).toEqual(claude)

    const geminiHarness = byId.get("gemini")!
    expect(geminiHarness.profiles.find((p) => p.id === "p-gemini")?.supportedEfforts).toEqual(full)
    expect(
      geminiHarness.models.find((m) => m.model === "gemini-2.5-pro")?.supportedEfforts,
    ).toEqual(full)
  })

  it("accepts provider-agnostic and profile-override efforts during dispatch", async () => {
    const projectRoot = await makeTempDir("ka-disp-providers-args-")
    const task = makeTask(projectRoot, { prompt: "Provider agnostic effort" })
    const profiles: ExecutionProfile[] = [
      {
        id: "p-custom",
        name: "Custom override",
        harness: "opencode",
        model: "custom/future-model",
        supportedEfforts: ["low", "max"],
      },
    ]

    const openrouter = await dispatchTaskToHarness({
      harnessId: "opencode",
      task,
      projectRoot,
      mode: "headless",
      model: "openrouter/deepseek/deepseek-v4.1-flash",
      effort: "xhigh",
      dryRun: true,
      env: { PATH: "" },
    })
    expect(openrouter.effort).toBe("xhigh")
    expect(openrouter.args[3]).toBe("openrouter/deepseek/deepseek-v4.1-flash#xhigh")

    const opencodeGo = await dispatchTaskToHarness({
      harnessId: "opencode",
      task,
      projectRoot,
      mode: "headless",
      model: "opencode-go/deepseek-v4.1-flash",
      effort: "high",
      dryRun: true,
      env: { PATH: "" },
    })
    expect(opencodeGo.effort).toBe("high")

    const custom = await dispatchTaskToHarness({
      harnessId: "opencode",
      task,
      projectRoot,
      mode: "headless",
      model: "custom/future-model",
      effort: "max",
      profileId: "p-custom",
      profiles,
      dryRun: true,
      env: { PATH: "" },
    })
    expect(custom.effort).toBe("max")
    expect(custom.profileId).toBe("p-custom")
    expect(custom.args[3]).toBe("custom/future-model#max")

    await expect(
      dispatchTaskToHarness({
        harnessId: "opencode",
        task,
        projectRoot,
        mode: "headless",
        model: "custom/future-model",
        effort: "max",
        dryRun: true,
        env: { PATH: "" },
      }),
    ).rejects.toMatchObject({ name: "DispatchError", code: "invalid_argument" })

    await expect(
      dispatchTaskToHarness({
        harnessId: "opencode",
        task,
        projectRoot,
        mode: "headless",
        model: "custom/future-model",
        effort: "high",
        profileId: "p-custom",
        profiles,
        dryRun: true,
        env: { PATH: "" },
      }),
    ).rejects.toMatchObject({ name: "DispatchError", code: "invalid_argument" })
  })

  it("runs dynamic OpenCode discovery with execFile parsing and merges config entries", async () => {
    const homeDir = await makeTempDir("ka-disp-opencode-")
    const xdgConfig = join(homeDir, ".config")
    const opencodeDir = join(xdgConfig, "opencode")
    await mkdir(opencodeDir, { recursive: true })
    await writeFile(
      join(opencodeDir, "opencode.json"),
      JSON.stringify({
        agent: { planner: { description: "Plans work" } },
        provider: { custom: { models: { "my-model": { variants: { low: {}, medium: {} } } } } },
      }),
      "utf8",
    )

    const seenArgs: string[][] = []
    const discovery = await discoverOpenCodeDynamic({
      homeDir,
      env: { PATH: "", XDG_CONFIG_HOME: xdgConfig },
      platform: "linux",
      commandRunner: async (args) => {
        seenArgs.push([...args])
        if (args[0] === "models") {
          return [
            "anthropic/claude-sonnet-4",
            "openai/gpt-5#xhigh",
            "custom/my-model",
          ].join("\n")
        }
        if (args[0] === "debug" && args[1] === "agents") {
          return JSON.stringify([
            { id: "build", description: "Default agent" },
            { id: "reviewer", description: "Reviews code" },
          ])
        }
        return ""
      },
    })

    expect(seenArgs).toEqual([["models"], ["debug", "agents"]])
    expect(typeof discovery.updatedAt).toBe("number")
    expect(discovery.models.find((m) => m.id === "anthropic/claude-sonnet-4")?.supportedEfforts).toEqual([
      "low",
      "medium",
      "high",
      "max",
    ])
    expect(discovery.models.find((m) => m.id === "openai/gpt-5")?.supportedEfforts).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ])
    expect(discovery.models.find((m) => m.id === "custom/my-model")?.supportedEfforts).toEqual([
      "low",
      "medium",
    ])
    expect(discovery.agents.map((a) => a.id)).toEqual(expect.arrayContaining(["planner", "build", "reviewer"]))
    expect(discovery.agents.find((a) => a.id === "reviewer")?.description).toBe("Reviews code")
  })

  it("only parses explicit effort fields and #variant tokens from OpenCode CLI output", async () => {
    const homeDir = await makeTempDir("ka-disp-effort-text-")
    const discovery = await discoverOpenCodeDynamic({
      homeDir,
      env: { PATH: "", XDG_CONFIG_HOME: join(homeDir, ".config") },
      platform: "linux",
      commandRunner: async (args) => {
        if (args[0] === "models") {
          return [
            "meta/plain-model Fast model with low latency and max tokens",
            "custom/field-model (variants: low, high)",
            "custom/prose-field-model effort: low latency",
            "custom/flag-model --effort medium",
            "custom/hash-model #xhigh",
          ].join("\n")
        }
        return "[]"
      },
    })

    expect(discovery.models.find((m) => m.id === "meta/plain-model")?.supportedEfforts).toBeUndefined()
    expect(discovery.models.find((m) => m.id === "custom/field-model")?.supportedEfforts).toEqual(["low", "high"])
    expect(discovery.models.find((m) => m.id === "custom/prose-field-model")?.supportedEfforts).toBeUndefined()
    expect(discovery.models.find((m) => m.id === "custom/flag-model")?.supportedEfforts).toEqual(["medium"])
    expect(discovery.models.find((m) => m.id === "custom/hash-model")?.supportedEfforts).toEqual(["xhigh"])
  })

  it("runs dynamic OpenCode discovery with an explicit opencodeBinary instead of cliPath", async () => {
    const homeDir = await makeTempDir("ka-disp-bin-home-")
    const binDir = await makeTempDir("ka-disp-bin-disc-")
    const env: NodeJS.ProcessEnv = { PATH: "", XDG_CONFIG_HOME: join(homeDir, ".config") }
    let opencodeBinary: string
    if (process.platform === "win32") {
      const pkgDir = join(binDir, "node_modules", "opencode-fake")
      await mkdir(pkgDir, { recursive: true })
      await writeFile(
        join(pkgDir, "cli.js"),
        [
          "const args = process.argv.slice(2)",
          'if (args[0] === "models") console.log("custom/binary-model #high")',
          'else if (args[0] === "debug" && args[1] === "agents") console.log(JSON.stringify([{ id: "binary-agent" }]))',
        ].join("\n"),
        "utf8",
      )
      opencodeBinary = join(binDir, "opencode.cmd")
      await writeFile(
        opencodeBinary,
        `@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\opencode-fake\\cli.js" %*\r\n`,
        "utf8",
      )
    } else {
      opencodeBinary = join(binDir, "opencode")
      await writeFile(
        opencodeBinary,
        [
          "#!/bin/sh",
          'if [ "$1" = "models" ]; then echo "custom/binary-model #high"; exit 0; fi',
          'if [ "$1" = "debug" ] && [ "$2" = "agents" ]; then echo \'[{"id":"binary-agent"}]\'; exit 0; fi',
          "exit 0",
        ].join("\n"),
        { mode: 0o755 },
      )
    }

    const discovery = await discoverOpenCodeDynamic({
      homeDir,
      env,
      platform: process.platform,
      opencodeBinary,
      // Must not be used as the OpenCode binary (it points at the kanban-agent CLI).
      cliPath: join(binDir, "kanban-agent"),
    })

    expect(discovery.models.find((m) => m.id === "custom/binary-model")?.supportedEfforts).toEqual(["high"])
    expect(discovery.agents.find((a) => a.id === "binary-agent")).toBeDefined()
  })

  it("handles corrupt config files gracefully", async () => {
    const homeDir = await makeTempDir("ka-disp-corrupt-")
    await mkdir(join(homeDir, ".config", "opencode"), { recursive: true })
    await writeFile(join(homeDir, ".config", "opencode", "opencode.json"), "{ invalid json", "utf8")

    const list = await discoverHarnessAgents({
      homeDir,
      env: { PATH: "", XDG_CONFIG_HOME: join(homeDir, ".config") },
      platform: "linux",
    })
    const opencode = list.find((h) => h.id === "opencode")!
    expect(opencode).toBeDefined()
    expect(opencode.models).toEqual([])
    expect(opencode.agents).toEqual([])
  })
})

describe("dispatchTaskToHarness", () => {
  it("enforces the fixed harness allowlist and rejects injection attempts", async () => {
    const projectRoot = await makeTempDir("ka-disp-sec-")
    const task = makeTask(projectRoot)

    expect(HARNESS_DISPATCH_ALLOWLIST).toEqual([
      "opencode",
      "claude",
      "cursor",
      "codex",
      "gemini",
      "antigravity",
    ])

    for (const badHarness of ["", "bash", "sh", "cmd", "powershell", "opencode; rm -rf /", "../bin/opencode"]) {
      await expect(
        dispatchTaskToHarness({ harnessId: badHarness, task, projectRoot, dryRun: true }),
      ).rejects.toMatchObject({ name: "DispatchError", code: "invalid_harness" })
    }

    // Reject option-injection and control characters in model/agent
    await expect(
      dispatchTaskToHarness({
        harnessId: "claude",
        task,
        projectRoot,
        model: "--dangerously-skip-permissions",
        dryRun: true,
      }),
    ).rejects.toMatchObject({ name: "DispatchError", code: "invalid_argument" })

    await expect(
      dispatchTaskToHarness({
        harnessId: "opencode",
        task,
        projectRoot,
        agent: "reviewer\nrm -rf /",
        dryRun: true,
      }),
    ).rejects.toMatchObject({ name: "DispatchError", code: "invalid_argument" })

    // Reject headless on GUI harnesses
    await expect(
      dispatchTaskToHarness({
        harnessId: "cursor",
        task,
        projectRoot,
        mode: "headless",
        dryRun: true,
      }),
    ).rejects.toMatchObject({ name: "DispatchError", code: "unsupported_mode" })

    await expect(
      dispatchTaskToHarness({
        harnessId: "antigravity",
        task,
        projectRoot,
        mode: "headless",
        dryRun: true,
      }),
    ).rejects.toMatchObject({ name: "DispatchError", code: "unsupported_mode" })

    // Reject mismatched profileId
    await expect(
      dispatchTaskToHarness({
        harnessId: "opencode",
        task,
        projectRoot,
        profileId: "p-claude",
        profiles: [{ id: "p-claude", name: "Claude", harness: "claude-code", model: "opus" }],
        dryRun: true,
      }),
    ).rejects.toMatchObject({ name: "DispatchError", code: "invalid_argument" })
  })

  it("builds safe dryRun argument arrays for all allowlisted harnesses", async () => {
    const projectRoot = await makeTempDir("ka-disp-dry-")
    const task = makeTask(projectRoot, { prompt: "Build feature X" })

    const opencode = await dispatchTaskToHarness({
      harnessId: "opencode",
      task,
      projectRoot,
      mode: "headless",
      model: "deepseek/deepseek-chat",
      agent: "build",
      dryRun: true,
      env: { PATH: "" },
    })
    expect(opencode.dryRun).toBe(true)
    expect(opencode.mode).toBe("headless")
    expect(opencode.args.slice(0, 7)).toEqual([
      "run",
      "--thinking",
      "--model",
      "deepseek/deepseek-chat",
      "--agent",
      "build",
      "--",
    ])
    expect(opencode.args[7]).toContain("Build feature X")
    expect(opencode.args[7]).toContain("[Kanban Agent MCP Lifecycle:")

    const claude = await dispatchTaskToHarness({
      harnessId: "claude",
      task,
      projectRoot,
      mode: "headless",
      model: "opus",
      agent: "debugger",
      dryRun: true,
      env: { PATH: "" },
    })
    expect(claude.args.slice(0, 6)).toEqual(["-p", "--model", "opus", "--agent", "debugger", "--"])
    expect(claude.args[6]).toContain("Build feature X")

    const codex = await dispatchTaskToHarness({
      harnessId: "codex",
      task,
      projectRoot,
      mode: "headless",
      model: "o3",
      dryRun: true,
      env: { PATH: "" },
    })
    expect(codex.args.slice(0, 4)).toEqual(["exec", "--model", "o3", "--"])
    expect(codex.args[4]).toContain("Build feature X")

    const gemini = await dispatchTaskToHarness({
      harnessId: "gemini",
      task,
      projectRoot,
      mode: "headless",
      model: "gemini-2.5-pro",
      dryRun: true,
      env: { PATH: "" },
    })
    expect(gemini.args[0]).toBe("-p")
    expect(gemini.args[1]).toContain("Build feature X")
    expect(gemini.args.slice(2)).toEqual(["--model", "gemini-2.5-pro"])

    const cursor = await dispatchTaskToHarness({
      harnessId: "cursor",
      task,
      projectRoot,
      mode: "terminal",
      dryRun: true,
      env: { PATH: "" },
    })
    expect(cursor.args).toEqual(["--", resolve(projectRoot)])
  })

  it("formats per-provider effort arguments and rejects invalid or unsupported efforts", async () => {
    const projectRoot = await makeTempDir("ka-disp-effort-args-")
    const task = makeTask(projectRoot, { prompt: "Reason carefully" })

    const opencode = await dispatchTaskToHarness({
      harnessId: "opencode",
      task,
      projectRoot,
      mode: "headless",
      model: "anthropic/claude-sonnet-4",
      effort: "high",
      dryRun: true,
      env: { PATH: "" },
    })
    expect(opencode.effort).toBe("high")
    expect(opencode.args.slice(0, 5)).toEqual([
      "run",
      "--thinking",
      "--model",
      "anthropic/claude-sonnet-4#high",
      "--",
    ])

    const taskWithEffort = makeTask(projectRoot, {
      prompt: "Use task effort",
      model: "anthropic/claude-sonnet-4",
      effort: "medium",
    })
    const opencodeFromTask = await dispatchTaskToHarness({
      harnessId: "opencode",
      task: taskWithEffort,
      projectRoot,
      mode: "headless",
      model: "anthropic/claude-sonnet-4",
      dryRun: true,
      env: { PATH: "" },
    })
    expect(opencodeFromTask.args[3]).toBe("anthropic/claude-sonnet-4#medium")

    const codex = await dispatchTaskToHarness({
      harnessId: "codex",
      task,
      projectRoot,
      mode: "headless",
      model: "o3",
      effort: "high",
      dryRun: true,
      env: { PATH: "" },
    })
    expect(codex.effort).toBe("high")
    expect(codex.args.slice(0, 6)).toEqual([
      "exec",
      "--model",
      "o3",
      "-c",
      "model_reasoning_effort=high",
      "--",
    ])

    const antigravityHelium = await dispatchTaskToHarness({
      harnessId: "antigravity",
      task,
      projectRoot,
      mode: "terminal",
      model: "gemini-helium-high",
      effort: "xhigh",
      dryRun: true,
      env: { PATH: "" },
    })
    expect(antigravityHelium.effort).toBe("xhigh")

    await expect(
      dispatchTaskToHarness({
        harnessId: "opencode",
        task,
        projectRoot,
        model: "anthropic/claude-sonnet-4",
        effort: "ultra",
        dryRun: true,
        env: { PATH: "" },
      }),
    ).rejects.toMatchObject({ name: "DispatchError", code: "invalid_argument" })

    await expect(
      dispatchTaskToHarness({
        harnessId: "opencode",
        task,
        projectRoot,
        model: "anthropic/claude-sonnet-4",
        effort: "xhigh",
        dryRun: true,
        env: { PATH: "" },
      }),
    ).rejects.toMatchObject({ name: "DispatchError", code: "invalid_argument" })

    await expect(
      dispatchTaskToHarness({
        harnessId: "opencode",
        task,
        projectRoot,
        model: "deepseek/deepseek-chat",
        effort: "high",
        dryRun: true,
        env: { PATH: "" },
      }),
    ).rejects.toMatchObject({ name: "DispatchError", code: "invalid_argument" })

    await expect(
      dispatchTaskToHarness({
        harnessId: "opencode",
        task,
        projectRoot,
        model: "custom/no-variants",
        effort: "high",
        dryRun: true,
        env: { PATH: "" },
      }),
    ).rejects.toMatchObject({ name: "DispatchError", code: "invalid_argument" })

    await expect(
      dispatchTaskToHarness({
        harnessId: "antigravity",
        task,
        projectRoot,
        mode: "terminal",
        model: "unknown-model",
        effort: "low",
        dryRun: true,
        env: { PATH: "" },
      }),
    ).rejects.toMatchObject({ name: "DispatchError", code: "invalid_argument" })

    await expect(
      dispatchTaskToHarness({
        harnessId: "codex",
        task,
        projectRoot,
        model: "o3",
        effort: "max",
        dryRun: true,
        env: { PATH: "" },
      }),
    ).rejects.toMatchObject({ name: "DispatchError", code: "invalid_argument" })

    await expect(
      dispatchTaskToHarness({
        harnessId: "antigravity",
        task,
        projectRoot,
        mode: "terminal",
        model: "Claude Opus 5.5",
        effort: "max",
        dryRun: true,
        env: { PATH: "" },
      }),
    ).rejects.toMatchObject({ name: "DispatchError", code: "invalid_argument" })
  })

  it("invokes spawnFn with shell:false and emits running -> idle lifecycle callbacks in headless mode", async () => {
    const binDir = await makeTempDir("ka-disp-bin-")
    const projectRoot = await makeTempDir("ka-disp-live-")
    const task = makeTask(projectRoot, { prompt: "Run checks" })

    let env: NodeJS.ProcessEnv
    if (process.platform === "win32") {
      const pkgDir = join(binDir, "node_modules", "opencode-fake")
      await mkdir(pkgDir, { recursive: true })
      await writeFile(join(pkgDir, "cli.js"), "process.exit(0)\n", "utf8")
      await writeFile(
        join(binDir, "opencode.cmd"),
        `@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\opencode-fake\\cli.js" %*\r\n`,
        "utf8",
      )
      env = { PATH: binDir, PATHEXT: ".CMD;.EXE" }
    } else {
      const fakeBin = join(binDir, "opencode")
      await writeFile(fakeBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      env = { PATH: binDir }
    }

    const child = createFakeChild(9876)
    const spawnCalls: { file: string; args: readonly string[]; shell: boolean; env: NodeJS.ProcessEnv }[] = []
    const spawnFn: SpawnLike = (file, args, options) => {
      spawnCalls.push({ file, args, shell: options.shell, env: options.env })
      return child
    }

    const events: string[] = []
    const result = await dispatchTaskToHarness({
      harnessId: "opencode",
      task,
      projectRoot,
      mode: "headless",
      env,
      platform: process.platform,
      spawnFn,
      onLiveStatus: (status) => events.push(status),
    })

    expect(result.pid).toBe(9876)
    expect(spawnCalls).toHaveLength(1)
    expect(spawnCalls[0]!.shell).toBe(false)
    expect(spawnCalls[0]!.env.KANBAN_AGENT_TASK_ID).toBe(task.id)
    expect(spawnCalls[0]!.env.KANBAN_AGENT_PROJECT_ID).toBe(task.projectID)
    expect(events).toEqual(["running"])

    child.emit("exit", 0)
    expect(events).toEqual(["running", "idle"])
  })

  it("does not attach a launcher pid for terminal dispatches while headless dispatches track pid", async () => {
    const binDir = await makeTempDir("ka-disp-pid-bin-")
    const projectRoot = await makeTempDir("ka-disp-pid-proj-")
    const task = makeTask(projectRoot, { prompt: "Check pid tracking" })

    let env: NodeJS.ProcessEnv
    if (process.platform === "win32") {
      await writeFile(join(binDir, "cursor.exe"), "", "utf8")
      await writeFile(join(binDir, "opencode.exe"), "", "utf8")
      env = { PATH: binDir, PATHEXT: ".EXE" }
    } else {
      await writeFile(join(binDir, "cursor"), "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      await writeFile(join(binDir, "opencode"), "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      env = { PATH: binDir }
    }

    const terminalChild = createFakeChild(1111)
    const headlessChild = createFakeChild(2222)
    let terminalMeta: { harness: string; model?: string; pid?: number } | undefined
    let headlessMeta: { harness: string; model?: string; pid?: number } | undefined
    const spawnFn: SpawnLike = () => terminalChild

    const terminalResult = await dispatchTaskToHarness({
      harnessId: "cursor",
      task,
      projectRoot,
      mode: "terminal",
      env,
      platform: process.platform,
      spawnFn,
      onLiveStatus: (_status, meta) => {
        terminalMeta = meta
      },
    })

    expect(terminalResult.pid).toBeUndefined()
    expect(terminalMeta?.pid).toBeUndefined()
    expect(terminalChild.unref).toHaveBeenCalled()

    const headlessResult = await dispatchTaskToHarness({
      harnessId: "opencode",
      task,
      projectRoot,
      mode: "headless",
      env,
      platform: process.platform,
      spawnFn: () => headlessChild,
      onLiveStatus: (_status, meta) => {
        headlessMeta = meta
      },
    })

    expect(headlessResult.pid).toBe(2222)
    expect(headlessMeta?.pid).toBe(2222)
  })

  it("tracks headless stdout/stderr and run state through the registry", async () => {
    const binDir = await makeTempDir("ka-disp-reg-bin-")
    const projectRoot = await makeTempDir("ka-disp-reg-proj-")
    const task = makeTask(projectRoot, { prompt: "Track me" })

    let env: NodeJS.ProcessEnv
    if (process.platform === "win32") {
      const pkgDir = join(binDir, "node_modules", "opencode-fake")
      await mkdir(pkgDir, { recursive: true })
      await writeFile(join(pkgDir, "cli.js"), "process.exit(0)\n", "utf8")
      await writeFile(
        join(binDir, "opencode.cmd"),
        `@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\opencode-fake\\cli.js" %*\r\n`,
        "utf8",
      )
      env = { PATH: binDir, PATHEXT: ".CMD;.EXE" }
    } else {
      const fakeBin = join(binDir, "opencode")
      await writeFile(fakeBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      env = { PATH: binDir }
    }

    const { child, stdout, stderr } = createStreamChild(7654)
    const logs: TaskLogEvent[] = []
    const states: TaskRunStateEvent[] = []
    const registry = new HeadlessProcessRegistry({
      onLog: (event) => logs.push(event),
      onState: (event) => states.push(event),
    })
    const spawnFn: SpawnLike = () => child

    const result = await dispatchTaskToHarness({
      harnessId: "opencode",
      task,
      projectRoot,
      mode: "headless",
      model: "deepseek/deepseek-chat",
      agent: "build",
      env,
      platform: process.platform,
      spawnFn,
      registry,
    })

    expect(result.pid).toBe(7654)
    expect(registry.hasActive(task.id)).toBe(true)
    expect(states).toEqual([{ projectId: "proj-1", taskId: "task-1", state: "running" }])
    expect(registry.getLogs(task.id).lastRun).toMatchObject({
      harnessId: "opencode",
      model: "deepseek/deepseek-chat",
      agent: "build",
      state: "running",
    })

    stdout.emit("data", Buffer.from("hello "))
    stdout.emit("data", Buffer.from("world\nsecond line\n"))
    stderr.emit("data", Buffer.from("warn\n"))
    expect(registry.getLogs(task.id).lines.map((line) => `${line.stream}:${line.line}`)).toEqual([
      "stdout:hello world",
      "stdout:second line",
      "stderr:warn",
    ])
    expect(logs.map((event) => event.line)).toEqual(["hello world", "second line", "warn"])

    child.emit("exit", 0)
    expect(registry.hasActive(task.id)).toBe(false)
    expect(states.map((event) => event.state)).toEqual(["running", "succeeded"])
    expect(registry.getLogs(task.id).lastRun).toMatchObject({
      harnessId: "opencode",
      model: "deepseek/deepseek-chat",
      agent: "build",
      state: "succeeded",
      exitCode: 0,
    })
  })

  it("resolves Windows npm .cmd shims to node + script without invoking a shell", async () => {
    const binDir = await makeTempDir("ka-disp-win-")
    const pkgDir = join(binDir, "node_modules", "fake-cli", "bin")
    await mkdir(pkgDir, { recursive: true })
    const scriptPath = join(pkgDir, "cli.js")
    await writeFile(scriptPath, "console.log('ok')\n", "utf8")
    const shimPath = join(binDir, "claude.cmd")
    await writeFile(
      shimPath,
      `@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\fake-cli\\bin\\cli.js" %*\r\n`,
      "utf8",
    )

    const projectRoot = await makeTempDir("ka-disp-win-proj-")
    const task = makeTask(projectRoot, { prompt: "Hello Windows" })
    const result = await dispatchTaskToHarness({
      harnessId: "claude",
      task,
      projectRoot,
      mode: "headless",
      dryRun: true,
      platform: "win32",
      env: { PATH: binDir, PATHEXT: ".CMD;.EXE" },
      nodeExecPath: "C:\\Program Files\\nodejs\\node.exe",
    })

    expect(result.command).toBe("C:\\Program Files\\nodejs\\node.exe")
    expect(result.args[0]).toBe(resolve(scriptPath))
    expect(result.args.slice(1, 3)).toEqual(["-p", "--"])
    expect(result.args[3]).toContain("Hello Windows")
  })
})

describe("HeadlessProcessRegistry", () => {
  it("keeps a 500-line ring buffer combining stdout and stderr", () => {
    const logs: TaskLogEvent[] = []
    const registry = new HeadlessProcessRegistry({ onLog: (event) => logs.push(event) })
    const { child, stdout, stderr } = createStreamChild()
    registry.track({
      taskId: "task-ring",
      projectId: "proj-1",
      child,
      harnessId: "opencode",
      model: "deepseek/deepseek-chat",
      startedAt: 1000,
    })

    for (let i = 0; i < 600; i += 1) {
      stdout.emit("data", Buffer.from(`line-${i}\n`))
    }
    for (let i = 0; i < 5; i += 1) {
      stderr.emit("data", Buffer.from(`err-${i}\n`))
    }

    const snapshot = registry.getLogs("task-ring")
    expect(MAX_LOG_LINES).toBe(500)
    expect(snapshot.lines).toHaveLength(500)
    expect(snapshot.lines[0]).toMatchObject({ stream: "stdout", line: "line-105" })
    expect(snapshot.lines.at(-1)).toMatchObject({ stream: "stderr", line: "err-4" })
    expect(logs).toHaveLength(605)
    expect(logs[0]).toMatchObject({
      projectId: "proj-1",
      taskId: "task-ring",
      stream: "stdout",
      line: "line-0",
    })
    expect(typeof logs[0]!.ts).toBe("number")

    // Final partial line is flushed on exit and state becomes succeeded.
    stdout.emit("data", Buffer.from("tail-without-newline"))
    child.emit("exit", 0)
    expect(registry.getLogs("task-ring").lines.at(-1)).toMatchObject({
      stream: "stdout",
      line: "tail-without-newline",
    })
    expect(registry.getLogs("task-ring").lastRun).toMatchObject({
      harnessId: "opencode",
      model: "deepseek/deepseek-chat",
      state: "succeeded",
      exitCode: 0,
      startedAt: 1000,
    })
  })

  it("classifies succeeded, failed, and cancelled outcomes", () => {
    const states: TaskRunStateEvent[] = []
    const registry = new HeadlessProcessRegistry({ onState: (event) => states.push(event) })

    const ok = createStreamChild(1)
    registry.track({ taskId: "task-ok", projectId: "proj-1", child: ok.child, harnessId: "claude", model: "sonnet" })
    ok.child.emit("exit", 0)
    expect(registry.getLogs("task-ok").lastRun).toMatchObject({ state: "succeeded", exitCode: 0 })

    const fail = createStreamChild(2)
    registry.track({ taskId: "task-fail", projectId: "proj-1", child: fail.child, harnessId: "claude" })
    fail.child.emit("exit", 7)
    expect(registry.getLogs("task-fail").lastRun).toMatchObject({ state: "failed", exitCode: 7 })

    const cancel = createStreamChild(3)
    registry.track({ taskId: "task-cancel", projectId: "proj-1", child: cancel.child, harnessId: "codex" })
    expect(registry.stop("task-cancel")).toBe(true)
    cancel.child.emit("exit", null)
    expect(registry.getLogs("task-cancel").lastRun).toMatchObject({ state: "cancelled", exitCode: null })

    expect(states.filter((event) => event.taskId === "task-ok").map((event) => event.state)).toEqual([
      "running",
      "succeeded",
    ])
    expect(states.filter((event) => event.taskId === "task-fail").map((event) => event.state)).toEqual([
      "running",
      "failed",
    ])
    expect(states.filter((event) => event.taskId === "task-cancel").map((event) => event.state)).toEqual([
      "running",
      "cancelled",
    ])
  })

  it("stops active processes with SIGTERM and escalates to SIGKILL after the grace period", async () => {
    const registry = new HeadlessProcessRegistry({ stopGraceMs: 20 })
    const { child, stdout, kill } = createStreamChild(99)
    registry.track({ taskId: "task-stop", projectId: "proj-1", child, harnessId: "opencode" })

    stdout.emit("data", Buffer.from("working\npartial"))
    expect(registry.stop("task-stop")).toBe(true)
    expect(kill).toHaveBeenCalledTimes(1)
    expect(kill).toHaveBeenCalledWith("SIGTERM")
    expect(registry.stop("task-missing")).toBe(false)

    await new Promise((resolve) => setTimeout(resolve, 35))
    expect(kill).toHaveBeenCalledWith("SIGKILL")
    expect(kill).toHaveBeenCalledTimes(2)

    child.emit("exit", null)
    const snapshot = registry.getLogs("task-stop")
    expect(snapshot.lines.map((line) => line.line)).toEqual(["working", "partial"])
    expect(snapshot.lastRun).toMatchObject({ state: "cancelled", exitCode: null })
  })
})

describe("HTTP dispatch routes", () => {
  it("exposes GET /api/harnesses and validates POST /api/projects/:id/tasks/:taskId/dispatch", async () => {
    const configDir = await makeTempDir("ka-http-dcfg-")
    const dataDir = await makeTempDir("ka-http-ddata-")
    const projectRoot = await makeTempDir("ka-http-dproj-")
    const server = await startKanbanServer({ port: 0, configDir, dataDir, writeRuntimeFile: false })
    servers.push(server)

    const authHeaders = {
      Authorization: `Bearer ${server.token}`,
      "Content-Type": "application/json",
    }

    // Register project
    const addRes = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: projectRoot, name: "DispatchTest" }),
    })
    expect(addRes.status).toBe(201)
    const { project } = (await addRes.json()) as { project: { id: string; root: string; name: string } }

    // Seed a task
    const board = createTask(defaultBoard(), {
      id: "task-dispatch-1",
      title: "Test dispatch",
      branch: "feat/test-dispatch",
      projectID: project.id,
      projectRoot: project.root,
      projectName: project.name,
      categoryID: "todo",
      prompt: "Say hi",
    })
    const saveRes = await fetch(`${server.url}/api/projects/${encodeURIComponent(project.id)}/board`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ board }),
    })
    expect(saveRes.status).toBe(200)

    // GET /api/harnesses returns all 6 allowlisted harnesses
    const harnessesRes = await fetch(`${server.url}/api/harnesses?projectId=${encodeURIComponent(project.id)}`, {
      headers: authHeaders,
    })
    expect(harnessesRes.status).toBe(200)
    const harnessesBody = (await harnessesRes.json()) as { harnesses: { id: string }[] }
    expect(harnessesBody.harnesses.map((h) => h.id)).toEqual([
      "opencode",
      "claude",
      "cursor",
      "codex",
      "gemini",
      "antigravity",
    ])

    // Unknown projectId -> 404
    const badProjectRes = await fetch(`${server.url}/api/projects/missing-proj/tasks/task-dispatch-1/dispatch`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ harnessId: "opencode", dryRun: true }),
    })
    expect(badProjectRes.status).toBe(404)

    // Unknown taskId -> 404
    const badTaskRes = await fetch(
      `${server.url}/api/projects/${encodeURIComponent(project.id)}/tasks/missing-task/dispatch`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ harnessId: "opencode", dryRun: true }),
      },
    )
    expect(badTaskRes.status).toBe(404)

    // Disallowed harnessId -> 400
    const badHarnessRes = await fetch(
      `${server.url}/api/projects/${encodeURIComponent(project.id)}/tasks/task-dispatch-1/dispatch`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ harnessId: "bash", dryRun: true }),
      },
    )
    expect(badHarnessRes.status).toBe(400)

    // Invalid mode -> 400
    const badModeRes = await fetch(
      `${server.url}/api/projects/${encodeURIComponent(project.id)}/tasks/task-dispatch-1/dispatch`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ harnessId: "opencode", mode: "shell", dryRun: true }),
      },
    )
    expect(badModeRes.status).toBe(400)

    // Valid dryRun dispatch -> 200
    const okRes = await fetch(
      `${server.url}/api/projects/${encodeURIComponent(project.id)}/tasks/task-dispatch-1/dispatch`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          harnessId: "claude",
          mode: "headless",
          model: "sonnet",
          dryRun: true,
        }),
      },
    )
    expect(okRes.status).toBe(200)
    const okBody = (await okRes.json()) as { ok: boolean; harnessId: string; mode: string; dryRun: boolean; args: string[] }
    expect(okBody.ok).toBe(true)
    expect(okBody.harnessId).toBe("claude")
    expect(okBody.mode).toBe("headless")
    expect(okBody.dryRun).toBe(true)
    expect(okBody.args.slice(0, 4)).toEqual(["-p", "--model", "sonnet", "--"])
    expect(okBody.args[4]).toContain("Say hi")
    expect(okBody.args[4]).toContain("[Kanban Agent MCP Lifecycle:")

    // Effort is forwarded to provider-specific arguments and invalid values are rejected.
    const effortRes = await fetch(
      `${server.url}/api/projects/${encodeURIComponent(project.id)}/tasks/task-dispatch-1/dispatch`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          harnessId: "codex",
          mode: "headless",
          model: "o3",
          effort: "high",
          dryRun: true,
        }),
      },
    )
    expect(effortRes.status).toBe(200)
    const effortBody = (await effortRes.json()) as { effort?: string; args: string[] }
    expect(effortBody.effort).toBe("high")
    expect(effortBody.args.slice(0, 6)).toEqual([
      "exec",
      "--model",
      "o3",
      "-c",
      "model_reasoning_effort=high",
      "--",
    ])

    const badEffortRes = await fetch(
      `${server.url}/api/projects/${encodeURIComponent(project.id)}/tasks/task-dispatch-1/dispatch`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          harnessId: "codex",
          mode: "headless",
          model: "o3",
          effort: "ultra",
          dryRun: true,
        }),
      },
    )
    expect(badEffortRes.status).toBe(400)
  })
})
