#!/usr/bin/env sh
# KorsanMCP installer for Linux and macOS.
#
#   sh scripts/install.sh
#   sh scripts/install.sh --source /path/to/KorsanMCP
#   curl -fsSL https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.sh | sh
#   KORSAN_SOURCE=https://example.com/KorsanMCP.tar.gz sh scripts/install.sh
set -eu

APP_NAME="KorsanMCP"
AGENT_RELEASE="2.11.1"
INSTALL_ROOT="${KORSAN_INSTALL_DIR:-$HOME/.korsan-mcp}"
BIN_DIR="${KORSAN_BIN_DIR:-$HOME/.local/bin}"
SOURCE="${KORSAN_SOURCE:-}"
CLIENT=""
QUICK=0
AGENT=0
BROWSER=""
BROWSER_PATH=""
CONFIGURE_CLIENT=0
OPEN_EXTENSION_SETUP=0
DEFAULT_REPO="${KORSAN_REPO:-KorsanProject/KorsanMCP}"
DEFAULT_REF="${KORSAN_REF:-main}"

say() { printf '%s\n' "$*"; }
err() { printf 'error: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
KorsanMCP installer

Usage:
  sh scripts/install.sh [--source PATH|URL] [--client NAME] [--quick | --agent] [--browser NAME] [--browser-path FILE]
  sh scripts/install.sh [--source PATH|URL] [--client NAME] [--configure-client] [--open-extension-setup]

Options:
  --source PATH|URL   KorsanMCP checkout directory, or a .tar.gz/.zip archive/URL.
                      Defaults to the checkout this script lives in, then the
                      GitHub archive of KORSAN_REPO/KORSAN_REF.
  --client NAME       Print the configuration for this MCP client after installation.
  --quick             Configure the client and set up the extension in the open browser.
  --agent             Detect the active client and return quick setup as JSON. Use --client to override.
  --browser NAME      Browser profile or family (default: auto).
  --browser-path FILE Absolute application path for a nonstandard install.
  --configure-client  Write the selected MCP client configuration.
  --open-extension-setup
                      Show the extension setup for the open browser.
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
    --client)
      [ "$#" -ge 2 ] && [ -n "$2" ] || err "--client needs a client name"
      CLIENT="$2"
      shift 2
      ;;
    --configure-client)
      CONFIGURE_CLIENT=1
      shift
      ;;
    --quick)
      QUICK=1
      shift
      ;;
    --agent)
      AGENT=1
      QUICK=1
      shift
      ;;
    --browser)
      [ "$#" -ge 2 ] && [ -n "$2" ] || err "--browser needs a name"
      BROWSER="$2"
      shift 2
      ;;
    --browser-path)
      [ "$#" -ge 2 ] && [ -n "$2" ] || err "--browser-path needs an application path"
      BROWSER_PATH="$2"
      shift 2
      ;;
    --open-extension-setup)
      OPEN_EXTENSION_SETUP=1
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

if [ "$AGENT" -eq 1 ] && [ -z "$CLIENT" ]; then CLIENT=auto; fi
if [ "$QUICK" -eq 1 ] && [ -z "$CLIENT" ]; then
  err "--quick requires --client"
fi
if [ "$CONFIGURE_CLIENT" -eq 1 ] && [ -z "$CLIENT" ]; then
  err "--configure-client requires --client"
fi
if [ -n "$BROWSER_PATH" ] && [ -z "$BROWSER" ]; then
  err "--browser-path requires --browser"
fi
set --
if [ -n "$BROWSER" ]; then set -- --browser "$BROWSER"; fi
if [ -n "$BROWSER_PATH" ]; then set -- "$@" --browser-path "$BROWSER_PATH"; fi

command -v node >/dev/null 2>&1 || err "Node.js 20+ is required: https://nodejs.org/"
APP_DIR="$INSTALL_ROOT/app"
LAUNCHER="$BIN_DIR/korsan-mcp"

package_info() {
  node -p '
    const [file, minimum] = process.argv.slice(1);
    let version = "";
    if (file) {
      try {
        const value = JSON.parse(require("node:fs").readFileSync(file, "utf8").replace(/^\uFEFF/, "")).version;
        if (typeof value === "string") version = value;
      } catch {}
    }
    let current = false;
    if (/^[0-9]+\.[0-9]+\.[0-9]+$/.test(version)) {
      const actual = version.split(".").map(Number);
      const required = minimum.split(".").map(Number);
      const difference = actual.findIndex((part, i) => part !== required[i]);
      current = difference === -1 || actual[difference] > required[difference];
    }
    [process.versions.node.split(".")[0], Number(current), version].join(" ");
  ' "$1" "$AGENT_RELEASE"
}

installed_app() {
  [ ! -L "$APP_DIR" ] && [ -f "$APP_DIR/mcp/server.mjs" ] && [ -f "$APP_DIR/mcp/setup.mjs" ] &&
    [ -f "$APP_DIR/extension/manifest.json" ] && [ -x "$LAUNCHER" ] &&
    { [ "$AGENT" -eq 0 ] || { [ -f "$APP_DIR/mcp/agent-setup.mjs" ] && [ -f "$APP_DIR/mcp/lib/active-client.mjs" ]; }; }
}

run_quick_setup() {
  if [ "$AGENT" -eq 1 ]; then
    node "$APP_DIR/mcp/agent-setup.mjs" "$CLIENT" "$@"
  else
    node "$APP_DIR/mcp/server.mjs" setup quick "$CLIENT" "$@"
  fi
}

SCRIPT_DIR=""
case "$0" in
  */*) SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd)" || SCRIPT_DIR="" ;;
esac
if [ -z "$SOURCE" ] && [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/../mcp/server.mjs" ]; then
  SOURCE="$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)"
fi
DEFAULT_AGENT_SOURCE=0
INSTALLED_PACKAGE=""
if [ "$AGENT" -eq 1 ] && [ -z "$SOURCE" ] && [ -z "${KORSAN_REPO:-}${KORSAN_REF:-}" ]; then
  DEFAULT_AGENT_SOURCE=1
  if installed_app; then INSTALLED_PACKAGE="$APP_DIR/package.json"; fi
fi
NODE_INFO="$(package_info "$INSTALLED_PACKAGE" 2>/dev/null)" || err "could not run node"
NODE_MAJOR="${NODE_INFO%% *}"
[ "$NODE_MAJOR" -ge 20 ] 2>/dev/null || err "Node.js 20+ is required (found $(node -v 2>/dev/null || echo unknown))."
INSTALLED_INFO="${NODE_INFO#* }"
if [ "${INSTALLED_INFO%% *}" = 1 ]; then
  run_quick_setup "$@"
  exit 0
fi
if [ -z "$SOURCE" ]; then
  SOURCE="https://github.com/${DEFAULT_REPO}/archive/${DEFAULT_REF}.tar.gz"
fi

TMP_DIR="$(mktemp -d)"
STAGE=""
SOURCE_RECORD="$APP_DIR/.source-etag"
SOURCE_TAG=""
cleanup() {
  if [ -n "$STAGE" ] && [ -d "$STAGE" ]; then rm -rf "$STAGE"; fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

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
      command -v tar >/dev/null 2>&1 || err "tar is required for .tar.gz sources"
      tar -xzf "$archive" -C "$dest"
      ;;
  esac
}

find_root() {
  server="$(find "$1" -maxdepth 4 -type f -path '*/mcp/server.mjs' 2>/dev/null | head -n 1)"
  [ -n "$server" ] || err "the source does not contain mcp/server.mjs"
  dirname "$(dirname "$server")"
}

installed_tag() {
  installed_app && [ -f "$SOURCE_RECORD" ] || return 0
  {
    IFS= read -r cached_url && IFS= read -r cached_etag && [ "$cached_url" = "$SOURCE" ] || return 0
    printf '%s\n' "$cached_etag" | LC_ALL=C grep -E '^(W/)?"[!#-~]{1,250}"$' || :
  } < "$SOURCE_RECORD"
}

request_archive() {
  etag="$1"
  set --
  if [ -n "$etag" ]; then set -- --header "If-None-Match: $etag"; fi
  curl -fLsS --output "$archive" --dump-header "$TMP_DIR/response-headers" --write-out '%{http_code}' "$@" -- "$SOURCE"
}

SRC_ROOT=""
case "$SOURCE" in
  http://*|https://*)
    command -v curl >/dev/null 2>&1 || err "curl is required to download the source"
    archive="$TMP_DIR/source.tar.gz"
    case "$SOURCE" in *.zip) archive="$TMP_DIR/source.zip" ;; esac
    if [ "$QUICK" -eq 1 ]; then
      etag=""
      if [ "$DEFAULT_AGENT_SOURCE" -eq 0 ]; then etag="$(installed_tag)"; fi
      code="$(request_archive "$etag")"
      if [ "$code" = 304 ] && [ -n "$etag" ] && [ "$(installed_tag)" = "$etag" ]; then
        if [ "$AGENT" -eq 0 ]; then
          say "$APP_NAME source is unchanged. Using the installed files."
          say "  Launcher:  $LAUNCHER"
        fi
        run_quick_setup --unchanged "$@"
        exit 0
      fi
      if [ "$code" = 304 ]; then code="$(request_archive '')"; fi
      [ "$code" = 200 ] || err "could not download the source (HTTP $code)"
      SOURCE_TAG="$(awk '
        /^HTTP\// { etag="" }
        tolower($0) ~ /^etag:[ \t]*/ { etag=$0; sub(/^[^:]*:[ \t]*/, "", etag); sub(/[ \t\r]+$/, "", etag) }
        END { print etag }
      ' "$TMP_DIR/response-headers" | LC_ALL=C grep -E '^(W/)?"[!#-~]{1,250}"$' || :)"
    else
      say "Downloading $SOURCE"
      curl -fL "$SOURCE" -o "$archive"
    fi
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

mkdir -p "$INSTALL_ROOT" "$BIN_DIR"
INSTALL_ROOT="$(CDPATH= cd -- "$INSTALL_ROOT" && pwd -P)"
BIN_DIR="$(CDPATH= cd -- "$BIN_DIR" && pwd -P)"
STAGE="$(mktemp -d "$INSTALL_ROOT/.app-stage.XXXXXX")"
for item in mcp shared extension bin package.json README.md README.tr.md INSTALL.md docs LICENSE CHANGELOG.md CONTRIBUTING.md SECURITY.md; do
  if [ -e "$SRC_ROOT/$item" ]; then
    cp -R "$SRC_ROOT/$item" "$STAGE/"
  fi
done
[ -f "$STAGE/mcp/server.mjs" ] && [ -f "$STAGE/extension/manifest.json" ] || err "the staged source is missing the server or browser extension"
if [ "$AGENT" -eq 1 ] && [ ! -f "$STAGE/mcp/agent-setup.mjs" ]; then
  err "this source version does not support --agent"
fi
if [ "$AGENT" -eq 1 ] && [ "$CLIENT" = auto ] && [ ! -f "$STAGE/mcp/lib/active-client.mjs" ]; then
  err "this source version requires an explicit --client for agent setup"
fi
STAGE_INFO="$(package_info "$STAGE/package.json")" || err "invalid package metadata"
STAGE_INFO="${STAGE_INFO#* }"
VERSION="${STAGE_INFO#* }"
[ -n "$VERSION" ] || err "invalid package metadata"
if [ "$DEFAULT_AGENT_SOURCE" -eq 1 ] && [ "${STAGE_INFO%% *}" != 1 ]; then
  err "the source package version ($VERSION) is older than the installer requires ($AGENT_RELEASE), or invalid"
fi
if [ -f "$APP_DIR/extension-firefox/manifest.json" ] && [ -f "$STAGE/mcp/lib/browser-setup.mjs" ]; then
  node "$STAGE/mcp/server.mjs" setup extension --browser firefox --json >/dev/null ||
    err "could not prepare the Firefox-based extension"
fi
if [ -n "$CLIENT" ] && { [ "$AGENT" -eq 0 ] || [ "$CLIENT" != auto ]; }; then
  case "$CLIENT" in -*|doctor|extension|instructions|quick) err "invalid client profile: $CLIENT" ;; esac
  [ -f "$STAGE/mcp/setup.mjs" ] || err "this source version has no client setup command"
  node "$STAGE/mcp/server.mjs" setup "$CLIENT" >/dev/null || err "invalid client profile: $CLIENT"
fi
if [ -n "$SOURCE_TAG" ]; then printf '%s\n' "$SOURCE" "$SOURCE_TAG" > "$STAGE/.source-etag"; fi

APP_DIR="$INSTALL_ROOT/app"
OLD_DIR="$INSTALL_ROOT/app.old"
for slot in "$APP_DIR" "$OLD_DIR"; do
  if [ -e "$slot" ] || [ -L "$slot" ]; then
    [ ! -L "$slot" ] && [ -f "$slot/mcp/server.mjs" ] || err "not a KorsanMCP installation: $slot"
  fi
done
if [ -d "$APP_DIR" ]; then
  if [ -d "$OLD_DIR" ]; then rm -rf "$OLD_DIR"; fi
  mv "$APP_DIR" "$OLD_DIR" || err "could not move the old install aside: $APP_DIR"
fi
if ! mv "$STAGE" "$APP_DIR"; then
  if [ -d "$OLD_DIR" ] && [ ! -e "$APP_DIR" ]; then mv "$OLD_DIR" "$APP_DIR"; fi
  err "could not install into $APP_DIR"
fi
if [ -d "$OLD_DIR" ]; then rm -rf "$OLD_DIR"; fi

SERVER="$APP_DIR/mcp/server.mjs"
EXT_DIR="$APP_DIR/extension"
LAUNCHER="$BIN_DIR/korsan-mcp"
quoted_server="$(printf '%s' "$SERVER" | sed "s/'/'\\\\''/g")"
printf '%s\n' '#!/usr/bin/env sh' "exec node '$quoted_server' \"\$@\"" > "$LAUNCHER"
chmod +x "$LAUNCHER"

if [ "$AGENT" -eq 0 ]; then
  say "$APP_NAME $VERSION installed."
  say "  Launcher:  $LAUNCHER"
fi
if [ "$QUICK" -eq 1 ]; then
  run_quick_setup "$@"
  exit 0
fi
if [ "$OPEN_EXTENSION_SETUP" -eq 1 ]; then
  node "$SERVER" setup extension --open "$@" || :
else
  say "  Chromium extension: $EXT_DIR"
  say "Use the launcher with setup extension --install to load it in your open browser."
fi
if [ "$CONFIGURE_CLIENT" -eq 1 ]; then
  node "$SERVER" setup "$CLIENT" --write
  say "Restart $CLIENT after loading or reloading the extension."
elif [ -n "$CLIENT" ]; then
  node "$SERVER" setup "$CLIENT"
elif [ -f "$APP_DIR/mcp/setup.mjs" ]; then
  say "Run the launcher with setup --list to see the supported clients."
else
  node -e 'const launch = { command: process.execPath, args: [process.argv[1]] }; console.log(JSON.stringify({ mcpServers: { korsan: launch } }, null, 2));' "$SERVER"
fi
