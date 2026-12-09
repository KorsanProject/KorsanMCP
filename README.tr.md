# KorsanMCP

[![CI](https://github.com/KorsanProject/KorsanMCP/actions/workflows/ci.yml/badge.svg)](https://github.com/KorsanProject/KorsanMCP/actions/workflows/ci.yml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](package.json)

**Claude**, **Qwen**, **Hark** ve **Google AI Mode**'u tek MCP sunucusu + tek tarayıcı eklentisinde birleştirir. API anahtarı yok; her şey oturum açılmış tarayıcı seanslarınız üzerinden, `127.0.0.1` üzerindeki tek köprüyle çalışır.

> English version: [README.md](README.md#english)

## Özellikler

- **Claude Sonnet 5.5** — prompter: araştırma, plan, review, kod.
- **Qwen4-Max** — Claude yoksa otomatik fallback.
- **Hark** — kendi VM/tarayıcısı olan agentic AI; gerçek tarayıcı işleri için.
- **Google AI Mode** — güncel, kaynaklı cevaplar ve görsel işleri.

## Gereksinimler

- Node 20+ (`node -v`)
- Chrome'da şu sitelere giriş: claude.ai, qwen.com, hark.com/chat, google.com

## Kurulum

Linux / macOS:

```sh
curl -fsSL https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.ps1 | iex
```

Kurulumdan sonra betik kısa bir özet gösterir ve isterseniz OpenCode/MCP yapılandırması, eklenti yolu gibi seçenekler sunar.

## MCP'yi ekle

### OpenCode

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

### Claude Desktop / genel MCP istemcileri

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

## Eklentiyi yükle

1. `chrome://extensions` → Developer mode.
2. Load unpacked → `<kurulum>/extension` (veya repo `extension`).
3. Dosya değişince Reload.

## Doğrula

1. `korsan_status` → `bridge.extension_connected: true`, 4 sağlayıcı.
2. `korsan_prompt { "task": "tek cümleyle merhaba de", "contract": "none" }` → `provider: claude`.
3. `korsan_web { "prompt": "bugünün tarihi ne" }` → kaynaklı cevap.

## Araçlar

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

## Yapılandırma

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `KORSAN_MCP_PORT` | `8790` | Tek köprü portu (MCP + eklenti) |
| `KORSAN_MCP_HOME` | `~/.korsan-mcp` | Thread kayıtları (`threads.json`) |
| `KORSAN_CLAUDE_MODEL` | `claude-sonnet-5-5` | Claude model kimliği |

## Kaldırma

Linux / macOS: `sh scripts/uninstall.sh`  
Windows: `powershell -ExecutionPolicy Bypass -File scripts\uninstall.ps1`

## Lisans

GPL-3.0. Ayrıntılar: [LICENSE](LICENSE).
