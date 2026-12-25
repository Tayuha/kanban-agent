# MCP Server, HTTP Events, and CLI Hooks

`kanban-agent` is intentionally agent-agnostic. Any tool that can speak MCP, run a CLI command, send HTTP JSON, or edit `kanban-board.json` integrates cleanly.

## 1. MCP Server (`kanban-agent mcp`)

Configure your agent's MCP settings:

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

- `list_projects()` — returns registered projects with IDs, roots, git status, and board file status.
- `list_tasks({ projectId, categoryId?, query?, tagIds?, includeArchived? })` — lists tasks plus columns and tags.
- `get_task({ projectId, taskId })` — returns task metadata, live status (when server is running), and git changes.
- `create_task({ projectId, title, branch?, baseBranch?, categoryId?, notes?, prompt?, harness?, externalUrl?, tagIds?, makeWorktree?, worktreeMode? })`
- `update_task({ projectId, taskId, title?, notes?, prompt?, harness?, externalUrl?, categoryId?, tagIds?, manualTodos? })`
- `move_task({ projectId, taskId, categoryId, index? })`
- `archive_task({ projectId, taskId, archived? })`
- `report_task_status({ status, taskId?, projectId?, cwd?, harness?, sessionId?, sessionTitle?, cost?, todos?, subagents? })`

When `kanban-agent serve` is running, the MCP server authenticates using `~/.config/kanban-agent/server.json` so browser views update immediately via SSE. When `serve` is stopped, board tools fall back to reading and writing `kanban-board.json` directly.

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
