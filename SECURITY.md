# Security Policy

## Trust model and boundaries

`kanban-agent` runs a **loopback-only** companion server (`127.0.0.1`, `localhost`, or `::1`) paired with a browser SPA and local CLI/MCP tools.

### Controls in place

1. **Loopback enforcement** — `startKanbanServer` refuses to bind to non-loopback hosts.
2. **DNS rebinding protection** — Every request validates the `Host` header against loopback hosts (`127.0.0.1`, `localhost`, `[::1]`).
3. **CSRF / cross-origin protection** — Any request containing an `Origin` header must match `http://<same-host>`.
4. **Per-session authentication** — `serve` mints a 32-byte random hex token.
   - Browser sessions exchange `GET /?token=<token>` for an `HttpOnly; SameSite=Strict; Path=/` cookie and redirect `302` to `/` (stripping the token from the URL).
   - `GET /` and all `/api/*` endpoints reject unauthenticated requests with `401`.
   - CLI/MCP clients read `<configDir>/server.json` (mode `0600`) and authenticate via `Authorization: Bearer <token>`.
5. **Project allowlist** — Browser API endpoints accept only registered `projectID`s, never arbitrary filesystem paths.
6. **Zero shell execution** — Git operations run via `child_process.execFile("git", args)` with explicit argument arrays, `--end-of-options`, and `--`. Handoff commands are only copied to the clipboard (never executed), with POSIX single-quote escaping.
7. **Worktree deletion safeguards** — Removal verifies the target path matches a non-main entry in `git worktree list --porcelain`. Dirty removal fails first unless explicitly confirmed with `force: true`. Branches and legacy `task.directory` paths are never deleted.
8. **Board file safeguards** — Fixed filenames only (`kanban-board.json`, `kanban-board.json.bak`, `kanban-board.backup.json`), 5,000,000-byte cap, atomic temp-file + `rename`, and ETag `If-Match` conflict detection.
9. **URI & color sanitization** — `safeExternalUrl` allows only `http:` and `https:`; `editorUri` rejects dangerous schemes (`javascript:`, `data:`); `safeColor` enforces 6-digit hex colors.

## Sensitive data

`kanban-board.json` and `~/.config/kanban-agent/config.json` contain local paths, task titles, notes, prompts, and branch names. `~/.config/kanban-agent/server.json` contains the live session Bearer token (created mode `0600` and deleted on clean shutdown).

## Reporting a vulnerability

Please open a private security advisory on GitHub (**Security → Advisories → New draft security advisory**) rather than a public issue.
