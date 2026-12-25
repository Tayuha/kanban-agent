# Design

## Goals

1. Keep the fast, keyboard-first kanban + git worktree workflow from `opencode-kanban-desktop`.
2. Run independently in any modern browser, completely decoupled from any specific IDE or coding agent.
3. Make `<projectRoot>/kanban-board.json` the single authoritative board store so humans and agents collaborate on plain files.
4. Keep the server, CLI, and MCP layer zero-dependency, shell-free, and loopback-hardened.

## Layering

```text
Browser SPA (src/web/)
  ├── context.tsx         Reactive state, dialogs, toasts, theme, notifications, handoff
  ├── api-client.ts       REST + EventSource SSE client with ETag tracking
  ├── ui/                 Accessible SolidJS primitives + inline SVG icons
  └── components/         Workspace, BoardView, DetailView, ArchiveView, Dialogs,
                          ProjectManager, Settings, CommandPalette, Help
           │ HTTP + SSE (127.0.0.1, cookie auth)
           ▼
Companion Server (src/server/)
  ├── http.ts             REST + SSE router + static dist/web serving
  ├── security.ts         Host/Origin allowlist, timing-safe token auth, server.json
  ├── registry.ts         Project allowlist + global prefs (~/.config/kanban-agent/config.json)
  ├── board-file.ts       Atomic kanban-board.json read/write (+ .bak, .backup.json, 5 MB cap)
  ├── watcher.ts          fs.watch debounce + self-write hash suppression
  ├── git.ts              execFile("git", args) branches, worktrees, porcelain/numstat diffs
  ├── live.ts             In-memory live aggregator (cwd/taskId match, TTL expiry, transitions)
  └── cli.ts              serve / mcp / report / projects / tasks entrypoint
           ▲
MCP Server (src/mcp/server.ts)
  └── Stdio JSON-RPC 2.0 server proxying to live HTTP server (or falling back to board files offline)
           │
Shared Core (src/shared/)
  └── Pure SDK-free types, board CRUD/normalization, board scoping, filters, todo parser,
      status helpers, formatters, handoff URI/command builders, i18n
```

## Storage ownership

| State | Location |
|---|---|
| Per-project tasks, columns, tags, archive state, manual checklists | `<projectRoot>/kanban-board.json` |
| Previous snapshot on save | `<projectRoot>/kanban-board.json.bak` |
| Pre-reload / manual backup | `<projectRoot>/kanban-board.backup.json` |
| Registered projects and global UI/handoff preferences | `~/.config/kanban-agent/config.json` (mode `0600`) |
| Active server discovery URL & Bearer token | `~/.config/kanban-agent/server.json` (mode `0600`, removed on shutdown) |
| Created git worktrees (default) | `~/.local/share/kanban-agent/worktrees/<repo>-<hash>/<branch>` |
| Live agent status, cost, subagents, live todos | Ephemeral in-memory `LiveAggregator` (never dirties board JSON) |

## Concurrency

Every `GET /api/projects/:id/board` returns an `etag` (`sha256` of canonical `boardKey`). Every browser `PUT` sends `If-Match`. If an external agent modified `kanban-board.json` since the browser's snapshot, the server replies `409 Conflict` and the browser shows a non-destructive conflict banner offering **Load disk version**.
