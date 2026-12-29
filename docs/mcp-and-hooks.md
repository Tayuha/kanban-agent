# MCP Server, HTTP Events, and CLI Hooks

`kanban-agent` is intentionally agent-agnostic. Any tool that can speak MCP, run a CLI command, send HTTP JSON, or edit `kanban-board.json` integrates cleanly.

## 1. MCP Server (`kanban-agent mcp`)

Any MCP-compatible harness can use the exact same zero-dependency stdio server (`kanban-agent mcp`).

### Automated multi-harness installer (`setup`, `doctor`, `mcp-config`)

Detect installed harnesses (`opencode`, `claude`, `cursor`, `codex`, `gemini`, `antigravity`), check whether `kanban-agent` is already configured (`installed` | `outdated` | `not_installed` | `not_detected`), and configure them safely with `.bak` backups and non-destructive merging:

```bash
# Preview what would be installed/updated without modifying files
kanban-agent setup --dry-run

# Configure all detected harnesses (idempotent; skips already installed entries)
kanban-agent setup --all

# Configure specific harnesses, refresh outdated entries, and install the skill
kanban-agent setup --harness opencode,claude --force --with-skill

# Use PATH command ("kanban-agent mcp") instead of absolute node + cli.js path
kanban-agent setup --all --use-path

# Diagnose Node.js version, CLI entrypoint, PATH binary, local server, and harnesses
kanban-agent doctor [--json]

# Print a ready-to-paste MCP config snippet for any harness
kanban-agent mcp-config --harness <opencode|claude|cursor|codex|gemini|antigravity|generic> [--use-node-path]
```

By default, `setup` writes `[process.execPath, absCliPath, "mcp"]` so configs work reliably on Windows and GUI apps that do not inherit shell `PATH`. Existing MCP servers and unrelated keys are preserved, and existing files are copied to `<configPath>.bak` before atomic replacement.

### OpenCode (`opencode.json`)

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "kanban-agent": {
      "type": "local",
      "command": ["kanban-agent", "mcp"],
      "enabled": true
    }
  }
}
```

### Claude Code

```bash
claude mcp add kanban-agent -- kanban-agent mcp
```

### Codex, Gemini CLI, Cursor, Antigravity & other `mcpServers` clients

```json
{
  "mcpServers": {
    "kanban-agent": {
      "command": "kanban-agent",
      "args": ["mcp"]
    }
  }
}
```

### Exposed tools

- `get_server_status()` — checks whether the local server is running and returns its URL, port, project count, and start command.
- `list_projects()` — returns registered projects with IDs, roots, git status, and board file status.
- `list_tasks({ projectId, categoryId?, query?, tagIds?, includeArchived? })` — lists tasks plus columns and tags.
- `get_task({ projectId, taskId })` — returns task metadata, live status (when server is running), and git changes.
- `create_task({ projectId, title, branch?, baseBranch?, categoryId?, notes?, prompt?, harness?, model?, externalUrl?, revision?, dueDate?, assignee?, approvalStatus?, blockedBy?, directory?, tagIds?, makeWorktree?, worktreeMode? })`
- `update_task({ projectId, taskId, title?, notes?, prompt?, harness?, model?, externalUrl?, revision?, dueDate?, assignee?, approvalStatus?, blockedBy?, directory?, categoryId?, tagIds?, manualTodos? })`
- `move_task({ projectId, taskId, categoryId, index? })`
- `reject_task({ projectId, taskId, feedback, checklistItems?, targetCategoryId? })` — rejects a QA card and returns it for fixes: sets `approvalStatus` to `changes_requested`, appends a structured `[QA Changes Requested]` block to `notes` and `prompt`, adds unchecked `manualTodos` for each checklist item, records an activity event, and moves the card to `targetCategoryId` (defaults to the first column).
- `archive_task({ projectId, taskId, archived? })`
- `report_task_status({ status, taskId?, projectId?, cwd?, harness?, model?, sessionId?, sessionTitle?, cost?, todos?, subagents? })`
- `export_task_brief({ projectId, taskId, locale? })` — exports a self-contained Markdown brief for any model or CLI.
- `claim_next_task({ projectId, categoryId?, tagIds?, owner?, harness?, model?, ttlMs? })` — atomically claims the next eligible unblocked task with a TTL lock.
- `release_task_claim({ projectId, taskId, owner? })` — releases an active claim lock.
- `set_brand_profile({ projectId, name?, subtitle?, logoUrl?, primaryColor?, secondaryColor?, clientName?, footerText?, clear? })` — configures or clears the brand identity used in client-facing PDF/print and Markdown summaries.
- `manage_tags({ projectId, action, tagId?, name?, color?, role?, clientVisible? })` — lists, adds, updates, or deletes project tags, including `role` (`"primary" | "auxiliary"`) and `clientVisible`.
- `get_client_summary({ projectId, locale?, includeArchived?, includeEmptyStages?, includeNotes?, includeChecklistItems?, uniquePrimaryTag?, tagIds? })` — returns structured client-facing metrics and rendered Markdown (plus suggested `fileName`).
- `list_task_templates({ projectId })` — lists reusable `taskTemplates` configured on the project's board.

When `kanban-agent serve` is running, the MCP server authenticates using `~/.config/kanban-agent/server.json` so browser views update immediately via SSE. When `serve` is stopped, board tools fall back to reading and writing `kanban-board.json` directly.

### Built-in Multi-Agent Workflow (`initialize.instructions`)

On MCP `initialize`, `kanban-agent mcp` automatically returns a default `instructions` contract so any connected harness (OpenCode, Claude Code, Codex, Gemini CLI, Cursor, Antigravity) follows the same **Plan → Execute in Parallel → QA** loop:

1. `claim_next_task` (acquire next unblocked card with TTL lock)
2. `move_task` → `in-progress` + `report_task_status(status: "running")`
3. Work in an isolated git worktree and run verification gates
4. `update_task` (`manualTodos`) + commit on card branch + `move_task` → `qa` + `report_task_status(status: "idle")`
5. `release_task_claim` (human reviews/merges and moves to `done`, unblocking `blockedBy` dependents)
6. If QA finds issues, use `reject_task` (or the UI's **Reject / Return for fixes** action) to record feedback, add a pending fix checklist, set `approvalStatus` to `changes_requested`, and return the card to backlog or another chosen column.

## 2. CLI Reporting (`kanban-agent report`)

Ideal for lifecycle hooks (e.g. Claude Code hooks, Codex notify scripts, shell wrappers):

```bash
# Mark task running by current working directory (matches worktree path)
kanban-agent report --cwd "$PWD" --status running --harness claude

# Mark task idle with cost and todos
kanban-agent report --cwd "$PWD" --status idle --cost 0.14 \
  --todos-json '[{"content":"Write tests","status":"completed"}]'
```

## 3. Direct HTTP Event API

Read `{ url, token }` from `~/.config/kanban-agent/server.json` and POST:

```bash
curl -fsS -X POST "$URL/api/agent/events" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"cwd":"/path/to/worktree","status":"running","harness":"custom-agent","cost":0.08}'
```

Running tasks automatically degrade to `idle` after a 10-minute heartbeat TTL (or configurable `ttlMs`) and fire a deduplicated `running → idle` browser notification event.
