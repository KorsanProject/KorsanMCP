# KorsanMCP manual guide

[Quick install](../README.md) · [Türkçe rehber](guide.tr.md)

## Features

- **Claude Sonnet 5.5** — prompter: research, plan, review, write code.
- **Qwen4-Max** — automatic fallback when Claude is unavailable.
- **Hark** — agentic AI with its own VM/browser for real browser work.
- **Google AI Mode** — current, sourced answers plus image work.
- **Brave Leo (Ask Brave)** — sourced answers with follow-ups, one image per turn, and deep research.

> **TL;DR** — Install below, keep the browser open, and your MCP client gains `korsan_prompt` (Claude/Qwen plans & code), `korsan_web` (current answers with sources; Brave Leo via `provider: "brave"`), `korsan_search` (raw Brave results), `korsan_agent` (Hark tasks), plus PC file tools. No MCP client? Every tool also runs from the shell: `korsan-mcp call korsan_web '{"prompt":"…"}'`. Verify anytime with `korsan-mcp setup doctor --json`.

| Your prompt is about… | Use |
|---|---|
| Latest version, price, news, docs — anything time-sensitive | `korsan_web` (add `provider: "brave"` for Leo, `"both"` to ask both) |
| "What does this screenshot/image say / where is it from?" | `korsan_web` with `images` (Brave for source lookup) |
| Raw ranked links, a specific vertical | `korsan_search` |
| Plan, decision, review, or rewritten code | `korsan_prompt` (+ `files`/`attachments`, contracts) |
| Stuck, unsure, need a second opinion | `korsan_consult` |
| A multi-step task in its own browser/VM | `korsan_agent` |
| Files on this PC | `pc_list_files` / `pc_search_files` / `pc_read_file` |

More: [Examples](examples.md) · [Agent playbooks](AGENT_PLAYBOOKS.md) · [Troubleshooting](troubleshooting.md) · [FAQ](faq.md) · [Trust model](trust-model.md) · [Tools reference](../TOOLS.md)

## Requirements

- Node 20+ (`node -v`)
- A compatible Chromium-based or Firefox-based desktop browser signed in to claude.ai, qwen.com, hark.com/chat, or google.com; Brave Leo needs a Brave Search session at search.brave.com/ask (no separate login)

## Install

Linux / macOS:

```sh
curl -fsSL https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.ps1 | iex
```

From a checkout:

```sh
sh scripts/install.sh
# Windows: powershell -ExecutionPolicy Bypass -File scripts\install.ps1
```

The installer prints the launcher and extension paths. Pass `--client cursor` on Linux or macOS, or `-Client cursor` in PowerShell, to print a client configuration during installation.

From a checkout, configure Cursor and set up the extension in your open browser with one command.

```sh
sh scripts/install.sh --client cursor --quick
```

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 -Client cursor -Quick
```

Use `-Browser NAME` on Windows or `--browser NAME` on macOS and Linux to choose among open browsers. [Quick setup from GitHub](../INSTALL.md)

From a checkout you can also install the launcher with `npm install -g .`. Run `korsan-mcp setup --help` to see the bundled extension path.

## Add KorsanMCP to an MCP client

Run the launcher shown by the installer. From a checkout, start the same setup command with `node mcp/server.mjs setup`.

```sh
korsan-mcp setup --list
korsan-mcp setup cursor
korsan-mcp setup cursor --write
```

The middle command prints a configuration with absolute paths to Node.js and the server. The last command merges it into Cursor's user configuration, preserves other servers, and backs up the original file when it changes. Supply an explicit file with `--write FILE` to choose another JSON configuration. For a file with JSONC comments or a TOML configuration, merge the printed snippet in the client's editor.

| Client | Setup profile | Configuration |
|---|---|---|
| Claude Desktop | `claude-desktop` | User `claude_desktop_config.json` |
| Claude Code | `claude-code` | Project `.mcp.json` |
| Codex | `codex` | `[mcp_servers.korsan]` in `config.toml` |
| GitHub Copilot | `copilot` | Native Copilot user config `mcp-config.json`. For a workspace, supply `--write .mcp.json`. |
| VS Code editor-managed MCP | `vscode` | Workspace `.vscode/mcp.json` |
| Cursor and Grok Build Agents Window | `cursor` | User `~/.cursor/mcp.json` |
| Grok Build Terminal UI | `grok` | `[mcp_servers.korsan]` in `config.toml` |
| Gemini CLI | `gemini` | User `~/.gemini/settings.json` |
| Kiro IDE and CLI | `kiro` | User `~/.kiro/settings/mcp.json` |
| OpenCode | `opencode` | User OpenCode config, including existing V1 and V2 entries |
| Windsurf / Devin Desktop | `windsurf` | Open the MCP configuration from the app's settings |
| LM Studio | `lm-studio` | Program → Install → Edit mcp.json |
| Cline | `cline` | Open the MCP server configuration from Cline |
| Roo Code | `roo` | Workspace `.roo/mcp.json` |
| Other local MCP clients | `generic` | Add the generated command and arguments as a stdio server |

Native Copilot and VS Code editor-managed configurations use different formats. `setup opencode --write` preserves the existing Korsan entry's layout and chooses the existing config layout for a new entry. Use `opencode-v1` to request the V1 layout for a new file. [Copilot and VS Code MCP configuration](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) · [OpenCode migration guide](https://opencode.ai/docs/migrate-v1/#mcp-servers)

ChatGPT web connects custom MCP servers over HTTP or SSE. KorsanMCP's setup profiles use local stdio. [ChatGPT custom MCP server documentation](https://developers.openai.com/api/docs/guides/custom-mcp-server)

## Load the extension

Run `korsan-mcp setup extension --install` with your browser open. This runs only the browser step. When several browsers are open, setup prefers the foreground browser, then the topmost compatible window. `--browser NAME` selects among open windows. `korsan-mcp setup extension --list` shows the built-in profiles.

Windows uses UI Automation in the selected window. If automation needs help, setup prints the browser action and the path for the chooser. On macOS and Linux use the open browser's desktop controls. Native Wayland sessions may require the agent or user to identify the browser directly.

| Family | Examples | Select in the browser |
|---|---|---|
| Chromium-based | Chrome, Chromium, Edge, Brave, Vivaldi, Opera, Helium, Thorium, Cromite, Comet, Ecosia, BrowserOS, Catsxp, Ulaa, Wavebox | The printed folder via **Developer mode → Load unpacked** |
| Firefox-based | Firefox, Zen, Waterfox, LibreWolf, Floorp, Mullvad Browser, Tor Browser, FireDragon, Glide, r3dfox, Mercury | The printed `manifest.json` via **Load Temporary Add-on** |

Setup also checks the engine of unlisted running browsers. For an explicit override, use `--browser chromium` or `--browser firefox` with `--browser-path` and the open browser's absolute executable path. Extension support depends on the desktop build's WebExtensions APIs and local loading controls. [Desktop browser catalog](https://browserwall.org/wall) · [ArchWiki browser list](https://wiki.archlinux.org/title/Web_browsers)

The `chrome` and `firefox` ZIPs in Releases contain the builds for their respective browser families. Keep the MCP server on the same computer. [Extension downloads](https://github.com/KorsanProject/KorsanMCP/releases)

Extension name: **Korsan MCP Bridge**. The toolbar icon shows connected providers (`2/5`); clicking never opens a page.

## Verify

Start KorsanMCP from your client and run `korsan-mcp setup doctor` to check the bridge and browser extension.

A running KorsanMCP bridge can be shared by multiple MCP clients. If the client reported a port conflict, update KorsanMCP and restart the client so it can check the local bridge again.

1. `korsan_status` → `bridge.extension_connected: true`, 5 providers.
2. `korsan_prompt { "task": "say hi in one sentence", "contract": "none" }` → `provider: claude`.
3. `korsan_web { "prompt": "today's date" }` → sourced answer.

### Updating

```sh
korsan-mcp setup update --check   # report only: current vs latest release
korsan-mcp setup update           # update in place
```

The command detects how you installed KorsanMCP and updates that way:

| Install type | How it updates |
|---|---|
| Git checkout | `git pull --ff-only` (refuses a dirty tree), then reloads the extension from the checkout |
| Installer app copy (`~/.korsan-mcp/app`, the default installer) | Downloads the release source tarball, **verifies its SHA-256** against the release `SHA256SUMS.txt`, swaps it in with the previous version kept as `app.old`; your threads and config are untouched, then reloads the extension in place |
| npm global package | Prints the exact `npm update -g korsan-mcp` command (run it yourself, then restart the client) |
| Anything else (zip/manual copy) | Explains and points at the installer; nothing is overwritten blindly |

`setup doctor --check-updates` reports whether a newer release exists. Related: only one Korsan MCP Bridge extension should be enabled per bridge port — the server rejects a second instance loaded from a different folder, and the installer refuses to create one.

## Tools

| Tool | Purpose |
|---|---|
| `korsan_consult` | Get a second opinion with a question and optional context. Set `need` to `web` for current sources. |
| `korsan_prompt` | Get a plan, review, or code with file context through Claude with Qwen fallback. |
| `korsan_reply` | Continue a Claude, Qwen, Google AI Mode, or Brave Leo thread with optional attachments |
| `korsan_web` | Current info, sources, images. Google AI Mode by default; `provider: 'brave'`, `'auto'`, or `'both'` for Brave Leo variants |
| `korsan_search` | Direct Brave Search results without an AI answer (web/news/images/videos) |
| `korsan_agent` | Delegate a task to Hark’s browser or VM. Check `task_status` and evidence from the current request before reporting completion. |
| `korsan_image` | Return image(s) as MCP image content (URL or local) |
| `korsan_status` | Bridge + per-provider status |
| `korsan_models` | Available model ids |
| `korsan_unblock` | Refresh an open tab after captcha/risk |
| `korsan_stop` | Cancel a running request |

### Focused web research

Use `korsan_web` to verify current versions, prices, news, schedules, and updated documentation through KorsanMCP's Google AI Mode. The result retains numbered source links from the answer. The UTC `retrieved_at` field records when KorsanMCP received the response. Check source dates to establish how recent the evidence is.

```json
{"prompt":"Compare the documented installation steps for Chrome and Firefox.","deep":true,"hl":"en","include_html":false}
```

Continue with `korsan_reply` and the returned `thread_id`. Google AI Mode follow-ups keep the language, research depth, and HTML settings. Pass an option explicitly to update it for that thread.

Set `provider: "brave"` on `korsan_web` to ask Brave Leo (Ask Brave) instead. Brave answers include citations, suggested `followups`, token `usage`, and resolved enrichment results (web/news/images/infobox cards). `deep: true` requests Brave Leo deep research. Brave Leo accepts one image or one document per turn; images are resized to JPEG like the Brave web UI (max 1000px plus a 256px thumbnail), and document uploads require Brave's `tapDocumentUpload` experimental flag to be enabled for the session — when it is off, text-like documents are inlined into the prompt automatically and binary documents fail with a clear `brave_document_disabled` error instead of Brave's generic HTTP 400 page. `provider: "auto"` picks Brave for image-source and deep-research questions and Google AI Mode otherwise; `provider: "both"` asks both providers and merges sources (continue either side with `korsan_reply` and its returned thread id). Conversations you started in the Ask Brave web UI are imported by the extension: pass their 32-hex conversation id as `thread_id` to `korsan_web`/`korsan_reply` to continue them here. Several images in one call are composed into a single labeled contact sheet (Brave itself reads only one image per turn). `provider: "race"` returns the first successful answer from Google AI Mode or Brave Leo. Long calls emit MCP progress notifications when the client supplies a progress token, and cancelling a call from the client stops the running provider turn (as does `korsan_stop`).

#### Brave Leo protocol

The engine mirrors the Ask Brave web app over `tap/v1` (no tab is opened):

```mermaid
sequenceDiagram
    participant M as MCP client
    participant S as KorsanMCP server
    participant E as Extension (Brave engine)
    participant B as search.brave.com
    M->>S: korsan_web {provider:"brave"}
    S->>E: ask (prompt, attachments, thread state)
    E->>B: GET /ask/__data.json?q=… (settings + signed token)
    E->>B: GET /api/tap/v1/new?symmetric_key&nonce&sig → {id}
    E->>B: POST /api/tap/v1/stream (or stream_multimodal)
    B-->>E: NDJSON text_delta / citations / enrichments
    E->>B: POST /api/tap/v1/run_tool (per augment_* tool_use)
    B-->>E: service_response (web/news/images/infobox…)
    E-->>S: answer + citations + followups (+ X-Conversation id)
    S-->>M: text + Sources + structuredContent
```

#### Brave Leo limitations

- One attachment per turn (image up to 10 MB, or one document). Extra `image_file` fields are ignored by Brave's model — verified live — so several images are sent as one labeled contact sheet instead of silently dropping all but the last.
- Document upload needs Brave's server-side `tapDocumentUpload` flag (not cookie-settable); text documents and readable PDFs are inlined automatically (best-effort text extraction) while it is off.
- HEIC/HEIF images need conversion to JPEG/PNG first (browser image decoders cannot read them in the worker).
- A Brave 429 challenge (`brave_challenge`) means: pass the check on search.brave.com/ask in the bridge browser (or `korsan_unblock` with `provider: "brave"` on an open Ask tab), then retry.
- Conversation symmetric keys are stored in extension storage, not in `threads.json`. Clearing extension storage forgets how to resume Brave threads (answers in the web UI are unaffected).
- `provider: "both"` starts two new threads and cannot continue an existing one.

### Read images with a text-only model

Give `korsan_web` a local image path and ask a specific question. KorsanMCP's Google AI Mode analyzes the image and returns text the client can use. Set `include_html: false` for a compact result with the answer, citations, and image links.

```json
{"prompt":"Transcribe the error message and describe where it appears.","images":["/path/to/screenshot.png"],"include_html":false}
```

### Client instructions

KorsanMCP advertises these tool choices when the client connects and lists its tools. To include the same guidance in your client's instruction file, copy the Markdown from `korsan-mcp setup instructions`. From a checkout, run `node mcp/server.mjs setup instructions`.

## PC bridge

Stdio remains the default transport for existing MCP clients. Set `KORSAN_PC_ROOT` in the server environment to select a shared folder. The default is `KorsanMCP/shared` in your home directory. Tool paths are relative to this folder. The bridge rejects paths outside it and skips links, `.trash`, and audit folders in listings and search results.

| Tools | Behavior |
| --- | --- |
| `pc_list_files`, `pc_search_files`, `pc_read_file`, `pc_read_image`, `pc_read_binary` | Search names or read UTF-8 text up to 200 KB, raster images up to 8 MB, and base64 data up to 4 MB. |
| `pc_write_file`, `pc_append_file`, `pc_mkdir`, `pc_move_file`, `pc_delete_file` | Write or append up to 1 MB per call. Deletion returns a `trash_path` inside the shared folder. Move the entry back with your file manager to recover it. |
| `pc_run_command`, `pc_run_background`, `pc_job_status`, `pc_job_kill` | Local stdio diagnostics. Pass `["--version"]` to an installed allowlisted program or `["--check", "file.js"]` to Node. Jobs run from the shared folder with a filtered environment, a timeout of up to 600 seconds, and bounded output in memory. |

PC calls append metadata to `logs/audit.jsonl`. Each `pc_type_text` record contains the character count.

### Desktop tools

Set `KORSAN_PC_DESKTOP=1` in a local stdio client's environment. The desktop tools are `pc_screenshot`, `pc_mouse_move`, `pc_mouse_click`, `pc_type_text`, and `pc_key_press`. Use unscaled desktop coordinates for pointer actions. Screenshots include the image dimensions and the source dimensions.

| Platform | Desktop requirements |
| --- | --- |
| Windows | Use an interactive session with Windows PowerShell 5.1. The screenshot shows the cursor with a red crosshair. Text entry uses the clipboard and Ctrl+V. |
| macOS | Grant Screen & System Audio Recording for capture and Accessibility for input. Text entry uses the clipboard and Command+V. [Apple screen recording settings](https://support.apple.com/guide/mac-help/mchld6aa7d23/mac) · [Apple Accessibility settings](https://support.apple.com/guide/mac-help/mh43185/mac) |
| Linux | Use ImageMagick for X11 screenshots and `xdotool` for X11 input. Compatible Wayland compositors can capture with `grim` and resize with ImageMagick. [xdotool manual](https://man.archlinux.org/man/xdotool.1.en) |

### Optional Streamable HTTP

Set `KORSAN_HTTP_PORT` and `KORSAN_HTTP_TOKEN` to enable a stateless JSON endpoint on `127.0.0.1`. Use a random token of 32 to 128 base64url characters. Generate one with `node -p "require('node:crypto').randomBytes(32).toString('base64url')"`. Launch `node mcp/server.mjs --daemon` from a checkout for a standalone listener.

Point a local MCP client at `http://127.0.0.1:<port>/mcp` with `Authorization: Bearer <token>`. A client that needs the token in the local URL can use `/mcp/<token>`. `GET /health` reports listener health. The HTTP tool list contains the shared-folder file tools plus the read-only `korsan_status` and `korsan_search`; ask/prompt agent tools stay stdio-only. [MCP transport specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

## Configuration

| Variable | Default | Description |
|---|---|---|
| `KORSAN_MCP_PORT` | `8790` | Single bridge port (MCP + extension) |
| `KORSAN_MCP_HOME` | `~/.korsan-mcp` | Thread store (`threads.json`) |
| `KORSAN_CLAUDE_MODEL` | `claude-sonnet-5-5` | Claude model id |

The extension port must match the server; it can be changed via `chrome.storage.local.korsanBridgePort`.

## Limits

- `files`: 4 MB / 60k chars per file, 180k total.
- `attachments`: 5 files, 20 MB each, 50 MB total.
- `korsan_image`: 5 images, 20 MB each, 50 MB total. Local: png, jpg/jpeg, gif, webp, bmp, tif/tiff, heic/heif, svg. Remote: `image/*`.
- `korsan_web` images/attachments: same file limits and formats. Brave Leo (`provider: 'brave'`): one attachment per turn — an image up to 10 MB (resized to JPEG, max 1000px, plus a 256px thumbnail), one document when Brave's `tapDocumentUpload` flag is enabled, or a text-like document inlined automatically while the flag is off.
- Secret files (`.env*`, `*.pem`, `id_rsa*`, `credentials*`, `secrets.*`, keystores) are never sent; common API keys are masked.

## Uninstall

Linux / macOS:

```sh
sh scripts/uninstall.sh
# no repo: curl -fsSL https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/uninstall.sh | sh -s -- --yes
```

Windows:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\uninstall.ps1
# no repo: & ([scriptblock]::Create((irm https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/uninstall.ps1))) -Force
```

Removes `app`, `app.old`, and the launcher; keeps `threads.json` and Chrome sessions. Pass `--remove-path` / `-RemovePath` to clean PATH.

## Firefox-based package details

The Firefox ZIP in Releases can be extracted and loaded through `about:debugging` → This Firefox → Load Temporary Add-on. Select its `manifest.json`.

Build and load the Firefox variant:

```sh
sh scripts/build-firefox.sh
# Windows: powershell -ExecutionPolicy Bypass -File scripts\build-firefox.ps1
```

Then `about:debugging` → This Firefox → Load Temporary Add-on → `extension-firefox/manifest.json`.

These browsers unload temporary add-ons on restart. Load the add-on again when you reopen the browser. [Mozilla's extension setup guide](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Your_first_WebExtension#installing)

## Development

```sh
npm run check
npm test
```

## Contributing

See [CONTRIBUTING.md](../CONTRIBUTING.md).

## Security

Please report vulnerabilities privately. See [SECURITY.md](../SECURITY.md).

## Changelog

See [CHANGELOG.md](../CHANGELOG.md).

## License

GPL-3.0. See [LICENSE](../LICENSE).
