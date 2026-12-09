# KorsanMCP

[![CI](https://github.com/KorsanProject/KorsanMCP/actions/workflows/ci.yml/badge.svg)](https://github.com/KorsanProject/KorsanMCP/actions/workflows/ci.yml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](package.json)

One MCP server + one browser extension combining **Claude**, **Qwen**, **Hark**, and **Google AI Mode**. No API keys; everything runs through your signed-in browser sessions over a single local bridge on `127.0.0.1`.

> Türkçe için: [Türkçe bölüm](#türkçe) / [README.tr.md](README.tr.md)

## Features

- **Claude Sonnet 5.5** — prompter: research, plan, review, write code.
- **Qwen4-Max** — automatic fallback when Claude is unavailable.
- **Hark** — agentic AI with its own VM/browser for real browser work.
- **Google AI Mode** — current, sourced answers plus image work.

## Requirements

- Node 20+ (`node -v`)
- Chrome signed in to: claude.ai, qwen.com, hark.com/chat, google.com

## Install

### Install with an AI coding agent

Paste this into an agent with terminal access, such as the one you want to configure.

```text
Install KorsanProject/KorsanMCP for my OS using its official README. Configure my MCP client, set up the browser extension, and verify the connection with setup doctor. Guide me through any browser clicks or sign-in I need to do.
```

Use the agent's normal permission prompts for installation and configuration changes.

### Install from the terminal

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

From a Windows checkout, configure Cursor and open Chrome's extension setup in one command.

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 -Client cursor -ConfigureClient -OpenExtensionSetup
```

For profiles that support `setup CLIENT --write`, `-ConfigureClient` adds KorsanMCP to the client configuration. `-OpenExtensionSetup` opens `chrome://extensions/` and copies the installed extension folder path. In Chrome, enable Developer mode, click **Load unpacked**, and paste and select the folder. If KorsanMCP is already loaded from that folder, click **Reload** on its card. Restart the MCP client to pick up the configuration.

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

Firefox support is experimental.

## Development

```sh
npm run check
npm test
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

Please report vulnerabilities privately. See [SECURITY.md](SECURITY.md).

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

GPL-3.0. See [LICENSE](LICENSE).

---

## Türkçe

**Claude**, **Qwen**, **Hark** ve **Google AI Mode**'u tek MCP sunucusu + tek tarayıcı eklentisinde birleştirir. API anahtarı yok; her şey oturum açılmış tarayıcı seanslarınız üzerinden, `127.0.0.1` üzerindeki tek köprüyle çalışır.

### Özellikler

- **Claude Sonnet 5.5** — prompter: araştırma, plan, review, kod.
- **Qwen4-Max** — Claude yoksa otomatik fallback.
- **Hark** — kendi VM/tarayıcısı olan agentic AI; gerçek tarayıcı işleri için.
- **Google AI Mode** — güncel, kaynaklı cevaplar ve görsel işleri.

### Gereksinimler

- Node 20+ (`node -v`)
- Chrome'da şu sitelere giriş: claude.ai, qwen.com, hark.com/chat, google.com

### Kurulum

#### AI ajanıyla kur

Bu isteği terminal erişimi olan bir kodlama ajanına yapıştır.

```text
KorsanProject/KorsanMCP'yi resmi README'ye göre işletim sistemime kur. MCP istemcimi yapılandır, tarayıcı eklentisini hazırla ve setup doctor ile bağlantıyı doğrula. Tarayıcıda tıklamam veya giriş yapmam gerekirse adımları göster.
```

Kurulum ve yapılandırma değişiklikleri için ajanın kendi izin ekranlarını kullan.

#### Terminalden kur

Linux / macOS:

```sh
curl -fsSL https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.ps1 | iex
```

Kurucu, başlatıcı ile Chrome eklentisinin yollarını gösterir.

### MCP'yi ekle

`korsan-mcp setup --list` ile istemci profilini bul. `korsan-mcp setup cursor` ayarı yazdırır, `korsan-mcp setup cursor --write` ise Cursor'ın kullanıcı dosyasına ekler. İstemci tablosu ve örnekler [Türkçe kurulum rehberinde](README.tr.md).

### Eklentiyi yükle

Releases bölümündeki Chrome ZIP'ini çıkart veya kurucunun gösterdiği eklenti klasörünü kullan.

1. `chrome://extensions` → Developer mode.
2. Load unpacked → `manifest.json` içeren klasör.
3. Dosya değişince Reload.

### Doğrula

İstemciyi başlatıp köprü ile tarayıcı eklentisini `korsan-mcp setup doctor` komutuyla kontrol et.

1. `korsan_status` → `bridge.extension_connected: true`, 4 sağlayıcı.
2. `korsan_prompt { "task": "tek cümleyle merhaba de", "contract": "none" }` → `provider: claude`.
3. `korsan_web { "prompt": "bugünün tarihi ne" }` → kaynaklı cevap.

### Araçlar

| Araç | Ne yapar |
|---|---|
| `korsan_prompt` | Ana araç. Claude (Qwen fallback): plan/review/kod |
| `korsan_reply` | Claude, Qwen veya Google AI Mode konuşmasını isteğe bağlı dosya ekleyerek sürdürür |
| `korsan_web` | Google AI Mode: güncel bilgi, kaynaklar, görseller |
| `korsan_agent` | Hark: VM/tarayıcılı agentic AI |
| `korsan_image` | Görseli MCP `image` içeriği olarak verir (URL veya yerel) |
| `korsan_status` | Köprü + her sağlayıcı durumu |
| `korsan_models` | Kullanılabilir model kimlikleri |
| `korsan_unblock` | Captcha/risk sonrası açık sekmeyi tazeler |
| `korsan_stop` | Süren isteği iptal eder |

Araştırma yanıtında kaynak numaraları, yanıtla birlikte dönen kaynak listesine işaret eder. `include_html: false` daha kısa çıktı verir. `korsan_reply` konuşmanın dilini ve araştırma ayarlarını korur.

### Yapılandırma

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `KORSAN_MCP_PORT` | `8790` | Tek köprü portu (MCP + eklenti) |
| `KORSAN_MCP_HOME` | `~/.korsan-mcp` | Thread kayıtları (`threads.json`) |
| `KORSAN_CLAUDE_MODEL` | `claude-sonnet-5-5` | Claude model kimliği |

### Kaldırma

Linux / macOS: `sh scripts/uninstall.sh`  
Windows: `powershell -ExecutionPolicy Bypass -File scripts\uninstall.ps1`

### Lisans

GPL-3.0. Ayrıntılar: [LICENSE](LICENSE).
