#!/bin/sh
# Record a terminal demo (macOS/Linux). Requires asciinema:
#   macOS: brew install asciinema   Linux: apt/pacman install asciinema
set -eu
cd "$(dirname "$0")/.."
if ! command -v asciinema >/dev/null 2>&1; then
  echo "asciinema not found. Install it first (brew install asciinema / apt install asciinema)." >&2
  exit 1
fi
asciinema record docs/demo.cast --command "node scripts/demo.mjs"
echo "Wrote docs/demo.cast"
