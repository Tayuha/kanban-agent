import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"

export type SkillTarget = "project" | "claude" | "agents" | "path"

export const SKILL_NAME = "kanban-agent"
export const VALID_SKILL_TARGETS: readonly SkillTarget[] = ["project", "claude", "agents", "path"]

const KANBAN_SKILL_MD = `---
name: kanban-agent
description: Check, start, and manage Kanban Agent local boards, projects, and cards via MCP tools or the kanban-agent CLI.
---

# Kanban Agent

Portable, opt-in workflow skill for **Kanban Agent** — compatible with Claude Code, Codex, Gemini CLI, OpenCode, Antigravity, Cursor, and any harness that supports \`SKILL.md\`, stdio MCP, or CLI execution.

Kanban Agent stores each project's board in \`<projectRoot>/kanban-board.json\` and serves a loopback-only browser UI on \`127.0.0.1\`.

## 1. Check Server Status

Prefer the MCP tool when \`kanban-agent mcp\` is connected:

- Call \`get_server_status\` to check whether the server is running and retrieve its URL, port, project count, and start command.

Or use the CLI:

\`\`\`bash
kanban-agent open --no-open
\`\`\`

## 2. Start or Open the Local Server

If the server is offline (or when the user asks to open or register a project):

\`\`\`bash
kanban-agent open [--project <dir>] [--mode simple|full] [--preset engineering]
\`\`\`

- Add \`--no-open\` on headless machines or when you only want to start/check the server without launching a browser.
- Use \`--mode simple\` for clean non-git workflows (engineering/architecture stages, checklists, links) or \`--mode full\` for branches, git worktrees, diffs, and live agent reporting.
- Use \`--preset engineering\` to initialize a new project without an existing \`kanban-board.json\` using the 5-stage engineering/architecture template.
- Always share the **authenticated URL** returned by \`kanban-agent open\` (\`http://127.0.0.1:<port>/?token=...\`) so the user can open the board immediately.

## 3. Manage Projects and Cards

### Via MCP tools (preferred when available)

- \`list_projects\` — list registered local projects and IDs.
- \`list_tasks\` — list tasks in a project (supports \`categoryId\`, \`query\`, \`tagIds\`, \`includeArchived\`).
- \`get_task\` — inspect full task details, live state, and git changes.
- \`create_task\` — create a card (optionally with \`makeWorktree: true\` and \`worktreeMode: "branch" | "detached"\`).
- \`update_task\` — update title, notes, prompt, harness, link, column, tags, or \`manualTodos\`.
- \`move_task\` — move a card to another column/index.
- \`reject_task\` — reject a QA card and return it for fixes (\`feedback\`, optional \`checklistItems\`, \`targetCategoryId\`); sets \`approvalStatus\` to \`changes_requested\`, appends a \`[QA Changes Requested]\` block to notes and prompt, adds pending \`manualTodos\`, and moves it back to the chosen column (default first/backlog).
- \`archive_task\` — archive (\`archived: true\`) or restore (\`archived: false\`) a card.
- \`report_task_status\` — report live status (\`running\` / \`idle\` / \`none\`), cost, todos, and subagents.
- \`set_brand_profile\` — configure or clear report branding (name, subtitle, logo, colors, client, footer) from any MCP harness.
- \`manage_tags\` — list, add, update, or delete project tags (including \`role: "primary" | "auxiliary"\` and \`clientVisible\`).
- \`get_client_summary\` — generate structured client-facing metrics and rendered Markdown for a project.
- \`list_task_templates\` — list reusable task templates configured on a project's board.

### Via CLI

\`\`\`bash
kanban-agent setup [--all] [--harness <list>] [--dry-run] [--force] [--use-path] [--with-skill] [--json]
kanban-agent doctor [--json]
kanban-agent mcp-config --harness <name> [--use-node-path]

kanban-agent projects list
kanban-agent projects add <dir> [--name <name>] [--mode simple|full] [--preset default|engineering]
kanban-agent projects remove <id>

kanban-agent tasks list --project <id> [--column <id>] [--query <text>]
kanban-agent tasks create --project <id> --title <title> [--branch <name>] [--worktree] [--detached] [--prompt <text>] [--harness <name>]
kanban-agent tasks move --project <id> --task <id> --column <id>

kanban-agent report --status <running|idle|none> [--task <id>] [--cwd "$PWD"] [--harness <name>]
kanban-agent brand <get|set|clear> --project <id> [--name <text>] [--subtitle <text>] [--client <text>] [--logo <url>] [--primary <#rrggbb>] [--secondary <#rrggbb>] [--footer <text>]
\`\`\`

## 4. Standard Multi-Agent Workflow (Plan → Execute in Parallel → QA)

Follow this default harness-agnostic contract whenever working on a Kanban Agent board (especially when multiple harnesses run concurrently):

| Column | Owner | Golden rule |
|---|---|---|
| \`backlog\` | Planner / User | Only add cards with a clear \`prompt\`, \`manualTodos\` checklist, target files, and \`blockedBy\` dependencies. |
| \`in-progress\` | Any harness | Acquire a TTL lock via \`claim_next_task\` and work inside an isolated git worktree. |
| \`qa\` | Agent delivers → Human reviews | Run quality gates (\`typecheck\`, \`test\`, \`build\`), commit on the card branch, and move to \`qa\` — never skip straight to \`done\` on critical tasks. |
| \`done\` | After merge to \`main\` | Moving to \`done\` automatically unblocks dependent cards (\`blockedBy\`) for the next wave. |

### 5-step execution loop (via MCP)

1. **Claim without collisions:** call \`claim_next_task\` to lock the next eligible unblocked card.
2. **Signal start:** call \`move_task\` → \`in-progress\` and \`report_task_status(status: "running", harness, model)\`.
3. **Execute isolated:** work in the card's git worktree (\`makeWorktree: true\` whenever 2+ agents run simultaneously) and run verification gates.
4. **Deliver to QA:** mark \`manualTodos\` completed via \`update_task\`, commit on the card branch, call \`move_task\` → \`qa\`, and call \`report_task_status(status: "idle")\`.
5. **Release lock:** call \`release_task_claim\`.

If QA requests fixes on a card, call \`reject_task\` (or use the UI's **Reject / Return for fixes** action) to record the feedback, append a pending fix checklist, set \`approvalStatus\` to \`changes_requested\`, and return the card to backlog or another chosen column.

*Concurrency tip:* chain cards that edit overlapping hot files (e.g. \`types.ts\`, \`i18n.ts\`, \`style.css\`) using \`blockedBy\` so parallel agents never collide.

## 5. Safety Rules

- **Never delete git branches** or legacy \`task.directory\` folders.
- **Keep \`kanban-board.json\` v1-compatible** with \`opencode-kanban-desktop\` board snapshots.
- **Do not bypass loopback security** — keep the server bound to \`127.0.0.1\` with token authentication intact.
- **Do not auto-install skills** — this skill is strictly opt-in via \`kanban-agent skill install\`.
- **Prefer MCP tools or structured CLI flags** instead of hand-editing \`kanban-board.json\` while the server is running.
`

const CLAUDE_COMMAND_MD = `---
description: Check or start the local Kanban Agent server and summarize open tasks for the current project.
---

Help me open and review my Kanban Agent board for the current workspace:

1. Check if the local server is running by calling the \`get_server_status\` MCP tool (or running \`kanban-agent open --no-open\`).
2. If it is not running, or if the current workspace is not registered yet, run:
   \`kanban-agent open --project "$PWD"\`
   (include \`--mode simple|full\` or \`--preset engineering\` only if requested).
3. Share the authenticated local URL printed by Kanban Agent so I can open it in my browser.
4. List registered projects (\`list_projects\` or \`kanban-agent projects list\`) and summarize the open tasks for the matching project grouped by column (\`list_tasks\` or \`kanban-agent tasks list --project <id>\`).
5. Never delete git branches or legacy \`task.directory\` folders, and keep \`kanban-board.json\` v1-compatible.
`

export function renderKanbanSkill(): string {
  return KANBAN_SKILL_MD
}

export function renderClaudeCommand(): string {
  return CLAUDE_COMMAND_MD
}

export function isSkillTarget(value: string): value is SkillTarget {
  return (VALID_SKILL_TARGETS as readonly string[]).includes(value)
}

export type InstallKanbanSkillOptions = {
  target: SkillTarget
  cwd?: string
  dir?: string
  homeDir?: string
  force?: boolean
}

export type InstallKanbanSkillResult = {
  target: SkillTarget
  files: string[]
}

function plannedFiles(options: InstallKanbanSkillOptions): Array<{ path: string; content: string }> {
  const { target } = options
  if (!isSkillTarget(target)) {
    throw new Error(`Invalid skill target "${String(target)}". Must be one of: ${VALID_SKILL_TARGETS.join(", ")}.`)
  }
  const cwd = resolve(options.cwd ?? process.cwd())
  switch (target) {
    case "project":
      return [
        {
          path: join(cwd, ".agents", "skills", SKILL_NAME, "SKILL.md"),
          content: renderKanbanSkill(),
        },
      ]
    case "claude":
      return [
        {
          path: join(cwd, ".claude", "skills", SKILL_NAME, "SKILL.md"),
          content: renderKanbanSkill(),
        },
        {
          path: join(cwd, ".claude", "commands", "kanban-open.md"),
          content: renderClaudeCommand(),
        },
      ]
    case "agents": {
      const home = resolve(options.homeDir ?? homedir())
      return [
        {
          path: join(home, ".agents", "skills", SKILL_NAME, "SKILL.md"),
          content: renderKanbanSkill(),
        },
      ]
    }
    case "path": {
      const rawDir = options.dir?.trim()
      if (!rawDir) {
        throw new Error("--dir <path> is required when --target path is used.")
      }
      return [
        {
          path: join(resolve(rawDir), "SKILL.md"),
          content: renderKanbanSkill(),
        },
      ]
    }
  }
}

async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const temporary = `${filePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`
  try {
    await writeFile(temporary, content, "utf8")
    await rename(temporary, filePath)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

export async function installKanbanSkill(
  options: InstallKanbanSkillOptions,
): Promise<InstallKanbanSkillResult> {
  const entries = plannedFiles(options)

  // Validate all destination paths before writing any file.
  for (const entry of entries) {
    const existing = await stat(entry.path).catch(() => undefined)
    if (existing) {
      if (existing.isDirectory()) {
        throw new Error(`Cannot overwrite directory at ${entry.path}.`)
      }
      if (!options.force) {
        throw new Error(
          `Refusing to overwrite existing file: ${entry.path}. Re-run with --force to replace it.`,
        )
      }
    }
  }

  for (const entry of entries) {
    await atomicWriteFile(entry.path, entry.content)
  }

  return {
    target: options.target,
    files: entries.map((entry) => entry.path),
  }
}
