#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
if [[ -f .env ]]; then
    set -a
    source .env
    set +a
fi
exec "${SUSLIDE_CODEX_BIN:-codex}" -p suslide-local -C "$PWD" "$@"
