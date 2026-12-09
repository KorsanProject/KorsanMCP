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

After install, the script prints a short summary and offers setup options (Add to OpenCode, show MCP config, show extension path).

## Add the MCP

### OpenCode

Add to the `mcp` section of `opencode.json`:

```json
{
  "mcp": {
    "korsan": {
      "type": "local",
      "command": ["node", "/path/to/KorsanMCP/app/mcp/server.mjs"],
      "enabled": true
    }
  }
}
```

On Windows with the installed launcher:

```json
{
  "mcp": {
    "korsan": {
      "type": "local",
      "command": ["C:\\Users\\USER\\AppData\\Local\\KorsanMCP\\bin\\korsan-mcp.cmd"],
      "enabled": true
    }
  }
}
```

### Claude Desktop / generic MCP clients

```json
{
  "mcpServers": {
    "korsan": {
      "command": "node",
      "args": ["/path/to/KorsanMCP/app/mcp/server.mjs"]
    }
  }
}
```

## Load the extension

1. `chrome://extensions` → Developer mode.
2. Load unpacked → `<install>/extension` (or repo `extension`).
3. Reload after any file change.

Extension name: **Korsan MCP Bridge**. The toolbar icon shows connected providers (`2/4`); clicking never opens a page.

## Verify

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

Linux / macOS:

```sh
curl -fsSL https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.ps1 | iex
```

Kurulumdan sonra betik kısa bir özet gösterir ve kurulum seçenekleri sunar (OpenCode'a ekle, MCP config göster, eklenti yolunu göster).

### MCP'yi ekle

#### OpenCode

`opencode.json` içindeki `mcp` bölümüne ekleyin:

```json
{
  "mcp": {
    "korsan": {
      "type": "local",
      "command": ["node", "/yol/KorsanMCP/app/mcp/server.mjs"],
      "enabled": true
    }
  }
}
```

Windows'ta kurulum başlatıcısıyla:

```json
{
  "mcp": {
    "korsan": {
      "type": "local",
      "command": ["C:\\Users\\KULLANICI\\AppData\\Local\\KorsanMCP\\bin\\korsan-mcp.cmd"],
      "enabled": true
    }
  }
}
```

#### Claude Desktop / genel MCP istemcileri

```json
{
  "mcpServers": {
    "korsan": {
      "command": "node",
      "args": ["/yol/KorsanMCP/app/mcp/server.mjs"]
    }
  }
}
```

### Eklentiyi yükle

1. `chrome://extensions` → Developer mode.
2. Load unpacked → `<kurulum>/extension` (veya repo `extension`).
3. Dosya değişince Reload.

### Doğrula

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
