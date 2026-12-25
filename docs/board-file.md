# Board file: `kanban-board.json`

Each registered project keeps its authoritative board at `<projectRoot>/kanban-board.json`.

## Compatibility

`kanban-agent` reads and normalizes v1 `kanban-board.json` files exported by `opencode-kanban-desktop` (including legacy `sessionID`, `serverID`, `directory`, `tagsByProject`, and `categoriesByProject`).

New optional task fields added by `kanban-agent`:

- `harness?: string` — free-form agent label (e.g. `claude`, `codex`, `opencode`, `gemini`).
- `prompt?: string` — task prompt kept for quick copy/handoff.
- `externalUrl?: string` — optional `http(s)://` link (PR, issue, remote session).
- `worktreeMode?: "branch" | "detached"` — how the managed worktree was created.
- `manualTodos?: { content: string; status: "pending" | "in_progress" | "completed"; completed: boolean }[]` — persisted checklist shown when no live agent reports todos.

## Fixed filenames and atomic writes

| File | Purpose |
|---|---|
| `kanban-board.json` | Authoritative project board snapshot |
| `kanban-board.json.bak` | Previous `kanban-board.json` copied before each overwrite |
| `kanban-board.backup.json` | Explicit backup created before a confirmed reload or via Backup button |

- Maximum file size: **5,000,000 bytes**.
- Writes use a temporary file + `rename` in the same directory.
- Invalid JSON or wrong outer shape is rejected without replacing the board.
- External edits trigger `fs.watch` (150 ms debounce) and push live over SSE to connected browser tabs.
