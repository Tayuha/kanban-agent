# kanban-agent

A standalone, browser-based, **agent-agnostic kanban board** for git worktrees and coding agents.

Every task card tracks a branch, an optional isolated git worktree (`git worktree add -b` by default, or `--detach`), a prompt, notes, tags, checklists, and live agent status (running/idle, todos, subagents, cost). Your board lives directly in `<projectRoot>/kanban-board.json` and syncs live to the browser over Server-Sent Events (SSE).

Works with **any coding agent or harness** — Claude Code, Codex CLI, Gemini CLI, OpenCode, Cursor, Aider, or plain shell scripts — through:

1. **Direct `kanban-board.json` sync** (`fs.watch` → SSE push + ETag conflict detection)
2. **Built-in stdio MCP server** (`kanban-agent mcp`)
3. **HTTP event API & CLI reporter** (`POST /api/agent/events`, `kanban-agent report`)

Adapted from [`Tayuha/opencode-kanban-desktop`](https://github.com/Tayuha/opencode-kanban-desktop) and originally inspired by [`TomCC7/opencode-kanban`](https://github.com/TomCC7/opencode-kanban).

## Quick start

Requirements: **Node.js >= 22** and **Git** (optional; non-git folders are supported without worktrees).

```bash
git clone https://github.com/Tayuha/kanban-agent.git
cd kanban-agent
npm ci
npm run build
node dist/server/cli.js serve --project /path/to/your/repo
```

Or link the binary globally:

```bash
npm link
kanban-agent serve --project /path/to/your/repo
```

Open the authenticated `http://127.0.0.1:4310/?token=...` URL printed by `serve`. The token is exchanged immediately for an `HttpOnly; SameSite=Strict` cookie and stripped from the address bar.

## Key features

- **Zero runtime dependencies** — server, git engine, CLI, and MCP server use only Node.js 22 built-ins.
- **Full-viewport SolidJS browser UI** — responsive split-pane detail drawer (`>= 1024px`), light/dark/system themes, compact mode (`C`), drag-and-drop, keyboard navigation, and `Ctrl+K` / `Cmd+K` command palette.
- **Real git worktrees via `execFile`** — never invokes a shell.
  - Default mode creates a real git branch: `git worktree add -b <branch> -- <path> <base>`.
  - Optional detached mode: `git worktree add --detach -- <path> <base>`.
  - Option to attach an existing branch into a new worktree.
  - Removing a worktree tries safe `git worktree remove` first and requires a second confirmation before `--force`. Branches and legacy `directory` paths are never deleted.
- **Safe, harness-agnostic handoff** — copy POSIX-quoted launch commands, copy task prompts, open in VS Code / Cursor / Zed / custom allowed URI scheme, or open `http(s)://` links.
- **File-first authority** — `<projectRoot>/kanban-board.json` is the source of truth (with atomic writes, `kanban-board.json.bak`, `kanban-board.backup.json`, and 5 MB size cap). Backward-compatible with `opencode-kanban-desktop` v1 board files.
- **Live agent telemetry** — running/idle status dot with heartbeat TTL expiration, progress bars for live or manual checklists, subagent summaries, cost, and browser completion notifications.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `Ctrl+K` / `Cmd+K` | Open command palette |
| `N` | New task |
| `E` | Edit selected task |
| `A` | Archive selected task |
| `V` | Toggle details drawer / view |
| `Shift+V` | Open archive view |
| `Enter` | Run default handoff action for selected task |
| `/` | Focus search |
| `C` | Toggle compact columns |
| `↑` `↓` `←` `→` | Move selection |
| `Shift` + arrows | Move task between columns or reorder |
| `Esc` | Clear search, close drawer/modal, or clear selection |

## MCP server setup

Use the idempotent multi-harness installer to detect installed coding agents (OpenCode, Claude Code, Cursor, Codex CLI, Gemini CLI, Antigravity), check whether `kanban-agent` is already configured, and merge MCP entries safely with `.bak` backups:

```bash
kanban-agent setup --dry-run     # preview status (installed | outdated | not_installed | not_detected)
kanban-agent setup --all         # configure all detected harnesses without removing other MCPs
kanban-agent doctor              # check Node >= 22, CLI build, PATH, local server, and harnesses
kanban-agent mcp-config --harness opencode [--use-node-path]
```

Or add `kanban-agent` manually to any MCP-compatible coding agent:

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

Tools exposed: `list_projects`, `list_tasks`, `get_task`, `create_task`, `update_task`, `move_task`, `archive_task`, and `report_task_status`.

See [`docs/mcp-and-hooks.md`](docs/mcp-and-hooks.md) for CLI hook examples and offline vs. live server behavior.

## CLI commands

```bash
kanban-agent serve [--port 4310] [--host 127.0.0.1] [--project <dir>] [--no-open]
kanban-agent mcp
kanban-agent setup [--all] [--harness <list>] [--dry-run] [--force] [--use-path] [--with-skill] [--json]
kanban-agent doctor [--json]
kanban-agent mcp-config --harness <name> [--use-node-path]
kanban-agent report --status <running|idle|none> [--task <id>] [--cwd <dir>] [--harness <name>] [--cost <num>] [--todos-json <json>]
kanban-agent projects list | add <dir> [--name <name>] | remove <id>
kanban-agent tasks list --project <id> [--column <id>] [--query <text>]
kanban-agent tasks create --project <id> --title <title> [--branch <name>] [--worktree] [--detached] [--prompt <text>] [--harness <name>]
kanban-agent tasks move --project <id> --task <id> --column <id>
```

## Security model

- Binds strictly to loopback (`127.0.0.1`, `localhost`, or `::1`).
- Enforces `Host` and same-origin `Origin` allowlists (blocks DNS rebinding and CSRF).
- Protects all `/api/*` endpoints and `/` bootstrap with a per-run random 32-byte token (`HttpOnly; SameSite=Strict` cookie for browser, `Bearer` token stored mode `0600` in `server.json` for CLI/MCP).
- Browser endpoints accept only registered `projectID`s (never arbitrary filesystem paths).
- All git operations use `execFile("git", args)` with argument arrays — no shell execution.

See [`SECURITY.md`](SECURITY.md) for full details.

## Development

```bash
npm run typecheck   # tsc --noEmit
npm test            # vitest run (139 tests)
npm run build       # vite build (dist/web) + tsc -p tsconfig.server.json (dist/server, dist/mcp, dist/shared)
npm run test:e2e    # playwright test (full real-git + SSE browser workflow)
```

## Documentation

- [`docs/design.md`](docs/design.md) — architecture, modules, state, and trade-offs
- [`docs/board-file.md`](docs/board-file.md) — `kanban-board.json` schema, backups, conflict handling, and desktop compatibility
- [`docs/mcp-and-hooks.md`](docs/mcp-and-hooks.md) — MCP tools, CLI reporter, and hook patterns
- [`AGENTS.md`](AGENTS.md) — instructions for AI coding agents working on this repo
- [`SECURITY.md`](SECURITY.md) — threat model, controls, and trust boundaries
- [`CHANGELOG.md`](CHANGELOG.md) — release history

## Attribution & License

MIT. See [`LICENSE`](LICENSE).

Ported and adapted from [`Tayuha/opencode-kanban-desktop`](https://github.com/Tayuha/opencode-kanban-desktop) (MIT). Original task/category model, worktree workflow, branch generator, and board interaction derive from [`TomCC7/opencode-kanban`](https://github.com/TomCC7/opencode-kanban) (MIT).
