# KorsanMCP manual guide

[Quick install](../README.md) · [Türkçe rehber](guide.tr.md)

## Features

- **Claude Sonnet 5.5** — prompter: research, plan, review, write code.
- **Qwen4-Max** — automatic fallback when Claude is unavailable.
- **Hark** — agentic AI with its own VM/browser for real browser work.
- **Google AI Mode** — current, sourced answers plus image work.

## Requirements

- Node 20+ (`node -v`)
- Chrome signed in to: claude.ai, qwen.com, hark.com/chat, google.com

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

The installer prints the launcher and Chrome extension paths. Pass `--client cursor` on Linux or macOS, or `-Client cursor` in PowerShell, to print a client configuration during installation.

From a checkout, configure Cursor and open the extension setup page with one command.

```sh
sh scripts/install.sh --client cursor --configure-client --open-extension-setup
```

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 -Client cursor -ConfigureClient -OpenExtensionSetup
```

Both installers use the selected client's profile. Chrome's **Load unpacked** chooser takes the installed extension folder. On Windows, the installer also copies the path to the clipboard. Click **Reload** on an existing KorsanMCP card for the same folder and restart the client.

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
| OpenCode | `opencode` or `opencode-v1` | User OpenCode config. Select the profile for your OpenCode version. |
| Windsurf / Devin Desktop | `windsurf` | Open the MCP configuration from the app's settings |
| LM Studio | `lm-studio` | Program → Install → Edit mcp.json |
| Cline | `cline` | Open the MCP server configuration from Cline |
| Roo Code | `roo` | Workspace `.roo/mcp.json` |
| Other local MCP clients | `generic` | Add the generated command and arguments as a stdio server |

Native Copilot and VS Code editor-managed configurations use different formats. OpenCode V2 groups server entries under `mcp.servers`. [Copilot and VS Code MCP configuration](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) · [OpenCode migration guide](https://opencode.ai/docs/migrate-v1/#mcp-servers)

ChatGPT web connects custom MCP servers over HTTP or SSE. KorsanMCP's setup profiles use local stdio. [ChatGPT custom MCP server documentation](https://developers.openai.com/api/docs/guides/custom-mcp-server)

## Load the extension

Download and extract the Chrome ZIP from [GitHub Releases](https://github.com/KorsanProject/KorsanMCP/releases), or use the extension directory printed by the installer. Keep the local MCP server installed on the same machine.

1. `chrome://extensions` → Developer mode.
2. Load unpacked → the directory containing `manifest.json`.
3. Reload after any file change.

Extension name: **Korsan MCP Bridge**. The toolbar icon shows connected providers (`2/4`); clicking never opens a page.

## Verify

Start KorsanMCP from your client and run `korsan-mcp setup doctor` to check the bridge and browser extension.

A running KorsanMCP bridge can be shared by multiple MCP clients. If the client reported a port conflict, update KorsanMCP and restart the client so it can check the local bridge again.

1. `korsan_status` → `bridge.extension_connected: true`, 4 providers.
2. `korsan_prompt { "task": "say hi in one sentence", "contract": "none" }` → `provider: claude`.
3. `korsan_web { "prompt": "today's date" }` → sourced answer.

## Tools

| Tool | Purpose |
|---|---|
| `korsan_prompt` | Main tool. Claude (Qwen fallback) for plan/review/code |
| `korsan_reply` | Continue a Claude, Qwen, or Google AI Mode thread with optional attachments |
| `korsan_web` | Google AI Mode: current info, sources, images |
| `korsan_agent` | Hark: agentic AI with VM/browser |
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

### Read images with a text-only model

Give `korsan_web` a local image path and ask a specific question. KorsanMCP's Google AI Mode analyzes the image and returns text the client can use. Set `include_html: false` for a compact result with the answer, citations, and image links.

```json
{"prompt":"Transcribe the error message and describe where it appears.","images":["/path/to/screenshot.png"],"include_html":false}
```

### Client instructions

KorsanMCP advertises these tool choices when the client connects and lists its tools. To include the same guidance in your client's instruction file, copy the Markdown from `korsan-mcp setup instructions`. From a checkout, run `node mcp/server.mjs setup instructions`.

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
- `korsan_web` images/attachments: same file limits and formats.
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

## Firefox

The Firefox ZIP in Releases can be extracted and loaded through `about:debugging` → This Firefox → Load Temporary Add-on. Select its `manifest.json`.

Build and load the Firefox variant:

```sh
sh scripts/build-firefox.sh
# Windows: powershell -ExecutionPolicy Bypass -File scripts\build-firefox.ps1
```

Then `about:debugging` → This Firefox → Load Temporary Add-on → `extension-firefox/manifest.json`.

Firefox support is experimental. Load the add-on again after restarting Firefox. [Mozilla's extension setup guide](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Your_first_WebExtension#installing)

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
