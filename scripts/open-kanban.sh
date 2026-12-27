#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

if [[ ! -f "$REPO_ROOT/dist/server/cli.js" || ! -f "$REPO_ROOT/dist/web/index.html" ]]; then
  npm run build
fi

exec node "$REPO_ROOT/dist/server/cli.js" open "$@"
