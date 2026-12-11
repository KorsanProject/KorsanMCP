#!/bin/sh
# One-command KorsanMCP demo (macOS/Linux).
set -eu
cd "$(dirname "$0")/.."
exec node scripts/demo.mjs "$@"
