#!/usr/bin/env sh
# KorsanMCP installer for Linux and macOS.
#
#   sh scripts/install.sh
#   sh scripts/install.sh --source /path/to/KorsanMCP
#   curl -fsSL https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.sh | sh
#   KORSAN_SOURCE=https://example.com/KorsanMCP.tar.gz sh scripts/install.sh
set -eu

APP_NAME="KorsanMCP"
INSTALL_ROOT="${KORSAN_INSTALL_DIR:-$HOME/.korsan-mcp}"
BIN_DIR="${KORSAN_BIN_DIR:-$HOME/.local/bin}"
SOURCE="${KORSAN_SOURCE:-}"
DEFAULT_REPO="${KORSAN_REPO:-KorsanProject/KorsanMCP}"
DEFAULT_REF="${KORSAN_REF:-main}"

say() { printf '%s\n' "$*"; }
err() { printf 'error: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
KorsanMCP installer

Usage:
  sh scripts/install.sh [--source PATH|URL]

Options:
  --source PATH|URL   KorsanMCP checkout directory, or a .tar.gz/.zip archive/URL.
                      Defaults to the checkout this script lives in, then the
                      GitHub archive of KORSAN_REPO/KORSAN_REF.
  -h, --help          Show this help.

Environment:
  KORSAN_INSTALL_DIR  Install root (default: ~/.korsan-mcp)
  KORSAN_BIN_DIR      Launcher directory (default: ~/.local/bin)
  KORSAN_SOURCE       Same as --source
  KORSAN_REPO         GitHub repo slug (default: KorsanProject/KorsanMCP)
  KORSAN_REF          Branch, tag or commit (default: main)
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --source)
      [ "$#" -ge 2 ] || err "--source needs a value"
      SOURCE="$2"
      shift 2
      ;;
    --source=*)
      SOURCE="${1#*=}"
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

command -v node >/dev/null 2>&1 || err "Node.js 20+ is required: https://nodejs.org/"
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)" || err "could not run node"
[ "$NODE_MAJOR" -ge 20 ] 2>/dev/null || err "Node.js 20+ is required (found $(node -v 2>/dev/null || echo unknown))."
command -v tar >/dev/null 2>&1 || err "tar is required."

SCRIPT_DIR=""
case "$0" in
  */*) SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd)" || SCRIPT_DIR="" ;;
esac
if [ -z "$SOURCE" ] && [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/../mcp/server.mjs" ]; then
  SOURCE="$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)"
fi
if [ -z "$SOURCE" ]; then
  SOURCE="https://github.com/${DEFAULT_REPO}/archive/${DEFAULT_REF}.tar.gz"
fi

TMP_DIR="$(mktemp -d)"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT INT TERM

extract_archive() {
  archive="$1"
  dest="$2"
  mkdir -p "$dest"
  case "$archive" in
    *.zip)
      command -v unzip >/dev/null 2>&1 || err "unzip is required for .zip sources"
      unzip -q "$archive" -d "$dest"
      ;;
    *)
      tar -xzf "$archive" -C "$dest"
      ;;
  esac
}

find_root() {
  server="$(find "$1" -maxdepth 4 -type f -path '*/mcp/server.mjs' 2>/dev/null | head -n 1)"
  [ -n "$server" ] || err "the source does not contain mcp/server.mjs"
  dirname "$(dirname "$server")"
}

SRC_ROOT=""
case "$SOURCE" in
  http://*|https://*)
    command -v curl >/dev/null 2>&1 || err "curl is required to download the source"
    archive="$TMP_DIR/source.tar.gz"
    case "$SOURCE" in *.zip) archive="$TMP_DIR/source.zip" ;; esac
    say "Downloading $SOURCE"
    curl -fL "$SOURCE" -o "$archive"
    extract_archive "$archive" "$TMP_DIR/unpack"
    SRC_ROOT="$(find_root "$TMP_DIR/unpack")"
    ;;
  file://*)
    SOURCE="${SOURCE#file://}"
    ;;
esac

if [ -z "$SRC_ROOT" ]; then
  if [ -d "$SOURCE" ]; then
    [ -f "$SOURCE/mcp/server.mjs" ] || err "not a KorsanMCP checkout: $SOURCE"
    SRC_ROOT="$(CDPATH= cd -- "$SOURCE" && pwd)"
  elif [ -f "$SOURCE" ]; then
    extract_archive "$SOURCE" "$TMP_DIR/unpack"
    SRC_ROOT="$(find_root "$TMP_DIR/unpack")"
  else
    err "source not found: $SOURCE"
  fi
fi

STAGE="$TMP_DIR/app"
mkdir -p "$STAGE"
for item in mcp shared extension bin package.json README.md README.tr.md LICENSE CHANGELOG.md CONTRIBUTING.md SECURITY.md; do
  if [ -e "$SRC_ROOT/$item" ]; then
    cp -R "$SRC_ROOT/$item" "$STAGE/"
  fi
done
[ -f "$STAGE/mcp/server.mjs" ] || err "install failed: mcp/server.mjs is missing from the staged copy"

mkdir -p "$INSTALL_ROOT" "$BIN_DIR"
APP_DIR="$INSTALL_ROOT/app"
OLD_DIR="$INSTALL_ROOT/app.old"
rm -rf "$OLD_DIR"
if [ -d "$APP_DIR" ]; then
  mv "$APP_DIR" "$OLD_DIR" || err "could not move the old install aside: $APP_DIR"
fi
if ! mv "$STAGE" "$APP_DIR"; then
  if [ -d "$OLD_DIR" ]; then mv "$OLD_DIR" "$APP_DIR"; fi
  err "could not install into $APP_DIR"
fi
rm -rf "$OLD_DIR"

LAUNCHER="$BIN_DIR/korsan-mcp"
cat > "$LAUNCHER" <<EOF
#!/usr/bin/env sh
exec node "$APP_DIR/mcp/server.mjs" "\$@"
EOF
chmod +x "$LAUNCHER"

VERSION="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$APP_DIR/package.json" 2>/dev/null | head -n 1)"
[ -n "$VERSION" ] || VERSION="unknown"

EXT_DIR="$APP_DIR/extension"
SERVER="$APP_DIR/mcp/server.mjs"

opencode_config_path() {
  if [ -n "${XDG_CONFIG_HOME:-}" ]; then
    printf '%s\n' "$XDG_CONFIG_HOME/opencode/opencode.json"
  else
    printf '%s\n' "$HOME/.config/opencode/opencode.json"
  fi
}

add_to_opencode() {
  cfg="$(opencode_config_path)"
  cfg_dir="$(dirname "$cfg")"
  mkdir -p "$cfg_dir"
  KORSAN_CFG="$cfg" KORSAN_LAUNCHER="$LAUNCHER" node -e '
const fs=require("fs");
const p=process.env.KORSAN_CFG;
const launcher=process.env.KORSAN_LAUNCHER;
let cfg={};
if(fs.existsSync(p)){
  try{ cfg=JSON.parse(fs.readFileSync(p,"utf8")); }
  catch(e){ console.error("Could not read existing opencode.json; add manually."); process.exit(2); }
}
cfg.mcp = cfg.mcp && typeof cfg.mcp==="object" ? cfg.mcp : {};
cfg.mcp.korsan = { type:"local", command:[launcher], enabled:true };
if(fs.existsSync(p)) fs.copyFileSync(p, p+".bak-korsan");
fs.writeFileSync(p, JSON.stringify(cfg,null,2)+"\n");
console.log("Added to OpenCode config: "+p);
' || {
    say "OpenCode (opencode.json > mcp):"
    printf '{\n  "mcp": {\n    "korsan": {\n      "type": "local",\n      "command": ["%s"],\n      "enabled": true\n    }\n  }\n}\n' "$LAUNCHER"
  }
}

show_configs() {
  say ""
  say "OpenCode (opencode.json > mcp):"
  printf '{\n  "mcp": {\n    "korsan": {\n      "type": "local",\n      "command": ["%s"],\n      "enabled": true\n    }\n  }\n}\n' "$LAUNCHER"
  say ""
  say "Claude Desktop / generic MCP (mcpServers):"
  printf '{\n  "mcpServers": {\n    "korsan": {\n      "command": "node",\n      "args": ["%s"]\n    }\n  }\n}\n' "$SERVER"
}

say ""
say "$APP_NAME $VERSION installed."
say "  Extension: $EXT_DIR"
say "  Launcher:  $LAUNCHER"

if [ -t 0 ] || [ -c /dev/tty ]; then
  while :; do
    say ""
    say "Next step:"
    say "  1) Add to OpenCode"
    say "  2) Show MCP config"
    say "  3) Show extension path"
    say "  4) Exit"
    printf "Choice [1-4]: "
    choice=""
    if [ -t 0 ]; then read -r choice || choice="4"; else read -r choice < /dev/tty || choice="4"; fi
    case "$choice" in
      1) add_to_opencode ;;
      2) show_configs ;;
      3) say "Extension: $EXT_DIR"; say "chrome://extensions -> Developer mode -> Load unpacked" ;;
      4) break ;;
      *) say "Invalid choice." ;;
    esac
  done
else
  say ""
  say "OpenCode (opencode.json > mcp):"
  printf '{\n  "mcp": {\n    "korsan": {\n      "type": "local",\n      "command": ["%s"],\n      "enabled": true\n    }\n  }\n}\n' "$LAUNCHER"
  say "Extension: chrome://extensions -> Developer mode -> Load unpacked -> $EXT_DIR"
fi
