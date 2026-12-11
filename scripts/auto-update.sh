#!/usr/bin/env bash
# Installs (or removes) a weekly cron entry that runs
# `korsan-mcp setup update --auto` for each given server install.
# Auto mode never drives the browser UI; it applies git/app updates and
# defers the extension reload to the next `setup repair`.
#
# Examples:
#   scripts/auto-update.sh --server "$HOME/korsan/mcp/server.mjs"
#   scripts/auto-update.sh --server ./mcp/server.mjs --cron "30 4 * * 1"
#   scripts/auto-update.sh --mirror ~/korsan-repo ~/korsan-main
#   scripts/auto-update.sh --remove

set -euo pipefail

MARKER="# korsan-mcp-auto-update"
CRON_EXPR="0 4 * * 1"
REMOVE=0
SERVERS=()
MIRROR_SRC=""
MIRROR_DST=""

while [ $# -gt 0 ]; do
  case "$1" in
    --server) SERVERS+=("$2"); shift 2 ;;
    --mirror) MIRROR_SRC="$2"; MIRROR_DST="$3"; shift 3 ;;
    --cron) CRON_EXPR="$2"; shift 2 ;;
    --remove) REMOVE=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

current_crontab() {
  crontab -l 2>/dev/null || true
}

if [ "$REMOVE" = "1" ]; then
  current_crontab | grep -vF "$MARKER" | crontab -
  echo "Removed KorsanMCP auto-update cron entry."
  exit 0
fi

if [ "${#SERVERS[@]}" -eq 0 ]; then
  SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
  SERVERS+=("$SCRIPT_DIR/../mcp/server.mjs")
fi
for server in "${SERVERS[@]}"; do
  [ -f "$server" ] || { echo "Server not found: $server" >&2; exit 1; }
done
if { [ -n "$MIRROR_SRC" ] && [ -z "$MIRROR_DST" ]; } || { [ -z "$MIRROR_SRC" ] && [ -n "$MIRROR_DST" ]; }; then
  echo "Pass both --mirror SRC DST, or neither." >&2
  exit 2
fi

LOG="${KORSAN_MCP_HOME:-$HOME/.korsan-mcp}/auto-update.log"
mkdir -p "$(dirname "$LOG")"

COMMANDS=""
for server in "${SERVERS[@]}"; do
  COMMANDS="${COMMANDS}node '$server' setup update --auto >>'$LOG' 2>&1; "
done
if [ -n "$MIRROR_SRC" ]; then
  # Mirror sync only from a clean git tree, so a half-finished edit in
  # the repo never lands in the mirror copy unattended. Requires rsync.
  COMMANDS="${COMMANDS}if [ -z \"\$(git -C '$MIRROR_SRC' status --porcelain 2>/dev/null)\" ]; then rsync -a --delete --exclude '.git' '$MIRROR_SRC/' '$MIRROR_DST/' >>'$LOG' 2>&1; fi; "
fi

ENTRY="$CRON_EXPR $COMMANDS $MARKER"
{
  current_crontab | grep -vF "$MARKER" || true
  echo "$ENTRY"
} | crontab -

echo "Installed KorsanMCP auto-update cron entry:"
echo "  $ENTRY"
echo "Remove with: scripts/auto-update.sh --remove"
