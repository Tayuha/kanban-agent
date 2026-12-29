import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import {
  installKanbanSkill,
  renderClaudeCommand,
  renderKanbanSkill,
} from "./skill-template.ts"

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kanban-skill-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe("renderKanbanSkill", () => {
  it("renders valid YAML frontmatter and required workflow guidance", () => {
    const skill = renderKanbanSkill()
    expect(skill.startsWith("---\n")).toBe(true)
    const endFrontmatter = skill.indexOf("\n---\n", 4)
    expect(endFrontmatter).toBeGreaterThan(4)
    const frontmatter = skill.slice(4, endFrontmatter)
    expect(frontmatter).toMatch(/^name:\s*kanban-agent$/m)
    expect(frontmatter).toMatch(/^description:\s*\S+/m)

    // Server status and launch instructions
    expect(skill).toContain("get_server_status")
    expect(skill).toContain("kanban-agent open")
    expect(skill).toContain("--no-open")
    expect(skill).toContain("--mode simple|full")
    expect(skill).toContain("--preset engineering")

    // MCP tools
    for (const tool of [
      "list_projects",
      "list_tasks",
      "create_task",
      "update_task",
      "move_task",
      "reject_task",
      "archive_task",
      "report_task_status",
    ]) {
      expect(skill).toContain(tool)
    }

    // CLI commands
    expect(skill).toContain("kanban-agent projects")
    expect(skill).toContain("kanban-agent tasks")

    // Safety rules
    expect(skill).toContain("Never delete git branches")
    expect(skill).toContain("task.directory")
    expect(skill).toContain("kanban-board.json")
    expect(skill).toContain("v1-compatible")

    // Portable harness mentions
    for (const harness of ["Claude Code", "Codex", "Gemini CLI", "OpenCode", "Antigravity", "Cursor"]) {
      expect(skill).toContain(harness)
    }
  })

  it("matches the static repository copy at skills/kanban-agent/SKILL.md", async () => {
    const repoRoot = resolve(fileURLToPath(new URL("../../", import.meta.url)))
    const staticCopy = await readFile(join(repoRoot, "skills", "kanban-agent", "SKILL.md"), "utf8")
    expect(staticCopy.replace(/\r\n/g, "\n")).toBe(renderKanbanSkill().replace(/\r\n/g, "\n"))
  })
})

describe("renderClaudeCommand", () => {
  it("renders a concise /kanban-open slash command markdown", () => {
    const command = renderClaudeCommand()
    expect(command.startsWith("---\n")).toBe(true)
    expect(command).toMatch(/^description:\s*\S+/m)
    expect(command).toContain("get_server_status")
    expect(command).toContain("kanban-agent open")
    expect(command).toContain("list_tasks")
    expect(command).toContain("kanban-board.json")
  })
})

describe("installKanbanSkill", () => {
  it("installs to project .agents/skills/kanban-agent/SKILL.md", async () => {
    const cwd = await makeTempDir()
    const result = await installKanbanSkill({ target: "project", cwd })
    const expectedPath = join(cwd, ".agents", "skills", "kanban-agent", "SKILL.md")
    expect(result).toEqual({ target: "project", files: [expectedPath] })
    expect(await readFile(expectedPath, "utf8")).toBe(renderKanbanSkill())
  })

  it("installs both skill and /kanban-open command for claude target", async () => {
    const cwd = await makeTempDir()
    const result = await installKanbanSkill({ target: "claude", cwd })
    const skillPath = join(cwd, ".claude", "skills", "kanban-agent", "SKILL.md")
    const cmdPath = join(cwd, ".claude", "commands", "kanban-open.md")
    expect(result).toEqual({ target: "claude", files: [skillPath, cmdPath] })
    expect(await readFile(skillPath, "utf8")).toBe(renderKanbanSkill())
    expect(await readFile(cmdPath, "utf8")).toBe(renderClaudeCommand())
  })

  it("installs to <homeDir>/.agents/skills/kanban-agent/SKILL.md for agents target", async () => {
    const homeDir = await makeTempDir()
    const result = await installKanbanSkill({ target: "agents", homeDir })
    const expectedPath = join(homeDir, ".agents", "skills", "kanban-agent", "SKILL.md")
    expect(result).toEqual({ target: "agents", files: [expectedPath] })
    expect(await readFile(expectedPath, "utf8")).toBe(renderKanbanSkill())
  })

  it("installs to <resolve(dir)>/SKILL.md for path target and requires dir", async () => {
    await expect(installKanbanSkill({ target: "path" })).rejects.toThrow("--dir")
    const dir = await makeTempDir()
    const result = await installKanbanSkill({ target: "path", dir })
    const expectedPath = join(resolve(dir), "SKILL.md")
    expect(result).toEqual({ target: "path", files: [expectedPath] })
    expect(await readFile(expectedPath, "utf8")).toBe(renderKanbanSkill())
  })

  it("refuses to overwrite existing files without force and succeeds with force: true", async () => {
    const cwd = await makeTempDir()
    const first = await installKanbanSkill({ target: "project", cwd })
    const targetFile = first.files[0]!
    await writeFile(targetFile, "custom content\n", "utf8")

    await expect(installKanbanSkill({ target: "project", cwd })).rejects.toThrow(/--force/)
    expect(await readFile(targetFile, "utf8")).toBe("custom content\n")

    const forced = await installKanbanSkill({ target: "project", cwd, force: true })
    expect(forced.files).toEqual([targetFile])
    expect(await readFile(targetFile, "utf8")).toBe(renderKanbanSkill())
  })

  it("does not partially write claude files if the second file already exists without force", async () => {
    const cwd = await makeTempDir()
    const cmdPath = join(cwd, ".claude", "commands", "kanban-open.md")
    const skillPath = join(cwd, ".claude", "skills", "kanban-agent", "SKILL.md")
    await installKanbanSkill({ target: "claude", cwd })
    await rm(skillPath)
    await writeFile(cmdPath, "existing command\n", "utf8")

    await expect(installKanbanSkill({ target: "claude", cwd })).rejects.toThrow(/--force/)
    await expect(readFile(skillPath, "utf8")).rejects.toThrow()
    expect(await readFile(cmdPath, "utf8")).toBe("existing command\n")
  })
})
