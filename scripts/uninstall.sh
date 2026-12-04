#!/usr/bin/env sh
# KorsanMCP uninstaller for Linux and macOS.
#
#   sh scripts/uninstall.sh
#   sh scripts/uninstall.sh --yes
#   sh scripts/uninstall.sh --yes --remove-path
set -eu

APP_NAME="KorsanMCP"
INSTALL_ROOT="${KORSAN_INSTALL_DIR:-$HOME/.korsan-mcp}"
BIN_DIR="${KORSAN_BIN_DIR:-$HOME/.local/bin}"
REMOVE_PATH=0
ASSUME_YES=0

say() { printf '%s\n' "$*"; }
err() { printf 'error: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
KorsanMCP uninstaller

Usage:
  sh scripts/uninstall.sh [options]

Options:
  --install-dir PATH  Install root (default: ~/.korsan-mcp)
  --bin-dir PATH      Launcher directory (default: ~/.local/bin)
  --remove-path       Remove the exact launcher PATH line from shell rc files.
                      A .korsan-uninstall.bak backup is written next to each file.
  --yes, -y           Do not ask for confirmation.
  -h, --help          Show this help.

Environment:
  KORSAN_INSTALL_DIR  Install root
  KORSAN_BIN_DIR      Launcher directory

Thread history (threads.json) and Chrome sessions are never removed.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --install-dir)
      [ "$#" -ge 2 ] || err "--install-dir needs a value"
      INSTALL_ROOT="$2"
      shift 2
      ;;
    --install-dir=*)
      INSTALL_ROOT="${1#*=}"
      shift
      ;;
    --bin-dir)
      [ "$#" -ge 2 ] || err "--bin-dir needs a value"
      BIN_DIR="$2"
      shift 2
      ;;
    --bin-dir=*)
      BIN_DIR="${1#*=}"
      shift
      ;;
    --remove-path)
      REMOVE_PATH=1
      shift
      ;;
    --yes|-y)
      ASSUME_YES=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      err "unknown option: $1 (try --help)"
      ;;
  esac
done

[ -n "$INSTALL_ROOT" ] || err "install dir is empty"
[ -n "$BIN_DIR" ] || err "bin dir is empty"
case "$INSTALL_ROOT" in /|.|..) err "refusing to use $INSTALL_ROOT as the install dir" ;; esac
case "$BIN_DIR" in /|.|..) err "refusing to use $BIN_DIR as the bin dir" ;; esac

APP_DIR="$INSTALL_ROOT/app"
OLD_DIR="$INSTALL_ROOT/app.old"
LAUNCHER="$BIN_DIR/korsan-mcp"

looks_like_app() {
  [ -f "$1/mcp/server.mjs" ] || [ -f "$1/extension/manifest.json" ]
}

looks_like_launcher() {
  [ -f "$1" ] && grep -q 'server.mjs' "$1" 2>/dev/null
}

say "$APP_NAME uninstall"
say ""
say "Will remove:"

FOUND=0
if [ -d "$APP_DIR" ] && looks_like_app "$APP_DIR"; then
  say "  $APP_DIR"
  FOUND=1
elif [ -d "$APP_DIR" ]; then
  say "  warning: $APP_DIR does not look like a KorsanMCP install; it will not be touched."
fi

if [ -d "$OLD_DIR" ] && looks_like_app "$OLD_DIR"; then
  say "  $OLD_DIR"
  FOUND=1
elif [ -d "$OLD_DIR" ]; then
  say "  warning: $OLD_DIR does not look like a KorsanMCP install; it will not be touched."
fi

if looks_like_launcher "$LAUNCHER"; then
  say "  $LAUNCHER"
  FOUND=1
elif [ -e "$LAUNCHER" ]; then
  say "  warning: $LAUNCHER does not look like the KorsanMCP launcher; it will not be touched."
fi

if [ "$REMOVE_PATH" = "1" ]; then
  say "  the exact launcher PATH line in shell rc files"
fi

if [ "$FOUND" = "0" ] && [ "$REMOVE_PATH" = "0" ]; then
  say "  (nothing found)"
  say ""
  say "Nothing to remove."
  exit 0
fi

say ""
say "Will keep:"
say "  thread history, the Chrome extension and site sessions"

if [ "$ASSUME_YES" != "1" ]; then
  printf 'Continue? [y/N] '
  answer=""
  read -r answer || answer=""
  case "$answer" in
    y|Y|yes|YES) ;;
    *)
      say "Aborted."
      exit 0
      ;;
  esac
fi

if [ -d "$APP_DIR" ] && looks_like_app "$APP_DIR"; then
  rm -rf "$APP_DIR" || err "could not remove $APP_DIR; close MCP clients and retry"
  say "removed $APP_DIR"
fi

if [ -d "$OLD_DIR" ] && looks_like_app "$OLD_DIR"; then
  rm -rf "$OLD_DIR" || err "could not remove $OLD_DIR"
  say "removed $OLD_DIR"
fi

if looks_like_launcher "$LAUNCHER"; then
  rm -f "$LAUNCHER" || err "could not remove $LAUNCHER"
  say "removed $LAUNCHER"
fi

if [ -d "$BIN_DIR" ]; then
  if rmdir "$BIN_DIR" 2>/dev/null; then
    say "removed empty $BIN_DIR"
  fi
fi

if [ -d "$INSTALL_ROOT" ]; then
  if [ -f "$INSTALL_ROOT/threads.json" ]; then
    say "kept thread history: $INSTALL_ROOT/threads.json"
  fi
  if rmdir "$INSTALL_ROOT" 2>/dev/null; then
    say "removed empty $INSTALL_ROOT"
  fi
fi

remove_path_line() {
  file="$1"
  line="export PATH=\"$BIN_DIR:\$PATH\""
  home_line=""
  case "$BIN_DIR" in
    "$HOME"/*)
      rel="${BIN_DIR#"$HOME"/}"
      home_line="export PATH=\"\$HOME/$rel:\$PATH\""
      ;;
  esac

  found=0
  if grep -F -x -q -e "$line" "$file"; then found=1; fi
  if [ -n "$home_line" ] && grep -F -x -q -e "$home_line" "$file"; then found=1; fi
  [ "$found" = "1" ] || return 1

  tmp="$(mktemp "${file}.korsan.XXXXXX")" || err "could not create a temp file for $file"
  code=0
  if [ -n "$home_line" ]; then
    grep -F -x -v -e "$line" -e "$home_line" "$file" > "$tmp" || code=$?
  else
    grep -F -x -v -e "$line" "$file" > "$tmp" || code=$?
  fi
  if [ "$code" -gt 1 ]; then
    rm -f "$tmp"
    err "could not read $file"
  fi

  cp -p "$file" "$file.korsan-uninstall.bak" || { rm -f "$tmp"; err "could not back up $file"; }
  cat "$tmp" > "$file"
  rm -f "$tmp"
  return 0
}

if [ "$REMOVE_PATH" = "1" ]; then
  PATH_CHANGED=0
  for rc in "$HOME/.profile" "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.bashrc" "$HOME/.zshrc" "$HOME/.zprofile"; do
    [ -f "$rc" ] || continue
    if remove_path_line "$rc"; then
      say "removed the launcher PATH line from $rc (backup: $rc.korsan-uninstall.bak)"
      PATH_CHANGED=1
    fi
  done
  if [ "$PATH_CHANGED" = "0" ]; then
    say "no exact launcher PATH line found in shell rc files; left them unchanged"
  fi
  case ":$PATH:" in
    *":$BIN_DIR:"*)
      say "this shell still has $BIN_DIR on PATH; open a new terminal."
      ;;
  esac
else
  say "PATH entries were left unchanged (use --remove-path)."
fi

say ""
say "Done."
say "If the extension is still listed in Chrome, remove it at chrome://extensions."
