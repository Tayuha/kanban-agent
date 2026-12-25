# Changelog

## v0.1.0 — 2026-12-25

Initial standalone browser-based, agent-agnostic release (ported and adapted from `Tayuha/opencode-kanban-desktop` v0.1.3).

- Localhost-only Node.js 22+ HTTP + SSE companion server with zero runtime dependencies.
- Full-viewport SolidJS + Vite SPA with split-pane detail drawer, `Ctrl+K`/`Cmd+K` command palette, compact mode, drag-and-drop, keyboard navigation, and light/dark/system themes.
- File-first `<projectRoot>/kanban-board.json` storage with `fs.watch` → SSE sync, atomic writes, `.bak`/`.backup.json`, and ETag `If-Match` conflict protection.
- Backward-compatible loading of `opencode-kanban-desktop` v1 board snapshots.
- Native git worktree engine via `execFile`: real branch creation (`git worktree add -b`) by default, detached mode (`--detach`), attach-existing-branch support, two-step dirty removal confirmation, and branch preservation.
- Built-in stdio MCP server (`kanban-agent mcp`) exposing 8 board and live-status tools.
- HTTP event API (`POST /api/agent/events`) and CLI (`kanban-agent report`, `projects`, `tasks`).
- Harness-agnostic handoff: POSIX-quoted command templates, prompt copy, IDE URI links (`vscode://`, `cursor://`, `zed://`, custom), and `http(s)://` external URLs.
- Host/Origin allowlists, per-run `HttpOnly; SameSite=Strict` cookie / Bearer auth, and mode-`0600` runtime discovery file.
