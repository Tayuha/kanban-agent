# AGENTS.md — kanban-agent

Guidance for AI coding agents contributing to `kanban-agent`.

## Project overview

Standalone, browser-based, agent-agnostic kanban board for git worktrees and coding agents.
Zero runtime dependencies for the Node.js 22+ companion server, CLI, and stdio MCP server.
SolidJS + Vite browser SPA bundled to `dist/web/`.

## Architecture map

```text
src/shared/         Pure, SDK-free TypeScript model, handoff builders, i18n, formatters
src/server/         Localhost HTTP+SSE server, ProjectRegistry, git engine, watcher, LiveAggregator, security, CLI
  board-file.ts     Atomic fixed-filename read/write for kanban-board.json (+ .bak, .backup.json, 5 MB cap)
  git.ts            execFile("git", args) branch/worktree/status engine (never uses a shell)
  http.ts           127.0.0.1 HTTP + SSE server, ETag conflict detection, static dist/web serving
  security.ts       Host/Origin allowlists, timing-safe token cookie & Bearer auth, mode-0600 server.json
src/mcp/server.ts   Zero-dependency stdio JSON-RPC 2.0 MCP server (8 tools)
src/web/            SolidJS browser SPA (context.tsx, api-client.ts, ui/, components/, style.css)
e2e/board.spec.ts   Playwright E2E workflow against a live temp server + temp git repo
```

## Quality gates

Run before committing changes:

```bash
npm run typecheck
npm test
npm run build
npm run test:e2e
```

## Hard constraints

- **Zero runtime dependencies** in `package.json` (`dependencies: {}`).
- **Never run a shell** (`child_process.exec` / `shell: true`). Use `execFile` with explicit argument arrays and `--` before refs/paths.
- **Never delete git branches** or legacy `task.directory` folders.
- **Always validate linked worktree ownership** via `git worktree list --porcelain` (excluding the main worktree) before `git worktree remove`.
- **Keep `src/shared/` pure**: no Node built-ins, no SolidJS, no agent SDK imports.
- **Keep relative imports with `.ts` extensions** in `src/shared/`, `src/server/`, and `src/mcp/` (compiled with `rewriteRelativeImportExtensions: true`).
- **Keep security boundaries strict**: loopback-only bind, `Host`/`Origin` validation, timing-safe token auth, registered `projectID` allowlist, and scheme-validated URIs (`safeExternalUrl`, `editorUri`).
- **Keep `kanban-board.json` backward-compatible** with `opencode-kanban-desktop` v1 board snapshots.
- Do **not** commit `dist/` or `node_modules/`.
