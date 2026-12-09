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

Kurucu, başlatıcı ile Chrome eklentisinin yollarını gösterir. Kurulum sırasında istemci ayarını almak için Linux veya macOS'ta `--client cursor`, PowerShell'de `-Client cursor` kullanabilirsin.

Depo kopyasından `npm install -g .` ile de kurabilirsin. Paketle gelen eklentinin yolu `korsan-mcp setup --help` çıktısında yer alır.

## MCP'yi ekle

Kurulumda gösterilen başlatıcıyı kullan. Depo kopyasından çalışıyorsan `node mcp/server.mjs setup` ile aynı komutlara erişebilirsin.

```sh
korsan-mcp setup --list
korsan-mcp setup cursor
korsan-mcp setup cursor --write
```

İkinci komut, Node.js ile sunucunun tam yollarını içeren ayarı gösterir. Son komut, ayarı Cursor'ın kullanıcı dosyasına ekler. Diğer MCP sunucularını korur ve dosya değiştiğinde önceki sürümü yedekler. Başka bir JSON dosyası için `--write DOSYA` kullanabilirsin. Yorumlu JSONC ve TOML dosyalarında çıktıdaki bölümü istemcinin ayar düzenleyicisine ekle.

| İstemci | Profil | Ayar konumu |
|---|---|---|
| Claude Desktop | `claude-desktop` | Kullanıcı `claude_desktop_config.json` dosyası |
| Claude Code | `claude-code` | Projedeki `.mcp.json` |
| Codex | `codex` | `config.toml` içindeki `[mcp_servers.korsan]` |
| GitHub Copilot | `copilot` | Kullanıcı `mcp-config.json` dosyası. Proje için `--write .mcp.json`. |
| VS Code editör yönetimli MCP | `vscode` | Projedeki `.vscode/mcp.json` |
| Cursor ve Grok Build Agents Window | `cursor` | Kullanıcı `~/.cursor/mcp.json` dosyası |
| Grok Build Terminal UI | `grok` | `config.toml` içindeki `[mcp_servers.korsan]` |
| Gemini CLI | `gemini` | Kullanıcı `~/.gemini/settings.json` dosyası |
| Kiro IDE ve CLI | `kiro` | Kullanıcı `~/.kiro/settings/mcp.json` dosyası |
| OpenCode | `opencode` veya `opencode-v1` | Sürümüne uygun OpenCode ayar dosyası |
| Windsurf / Devin Desktop | `windsurf` | Uygulamadaki MCP ayar dosyası |
| LM Studio | `lm-studio` | Program → Install → Edit mcp.json |
| Cline | `cline` | Cline'ın MCP sunucu ayarları |
| Roo Code | `roo` | Projedeki `.roo/mcp.json` |
| Diğer yerel MCP istemcileri | `generic` | Çıktıdaki çalıştırılabilir dosya ve argümanları bir stdio sunucusu olarak ekle |

Copilot ve VS Code’un editör yönetimli MCP ayarları farklı dosya biçimleri kullanır. OpenCode V2 sunucu kayıtlarını `mcp.servers` altında toplar. [Copilot ve VS Code yapılandırması](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) · [OpenCode geçiş rehberi](https://opencode.ai/docs/migrate-v1/#mcp-servers)

ChatGPT web, özel MCP sunucularına HTTP veya SSE üzerinden bağlanır. KorsanMCP’nin kurulum profilleri yerel stdio kullanır. [ChatGPT özel MCP sunucusu belgeleri](https://developers.openai.com/api/docs/guides/custom-mcp-server)

## Eklentiyi yükle

Chrome ZIP'ini [GitHub Releases](https://github.com/KorsanProject/KorsanMCP/releases) sayfasından indirip çıkartabilir veya kurucunun gösterdiği eklenti klasörünü kullanabilirsin. MCP sunucusunu tarayıcıyla aynı bilgisayarda çalıştır.

1. `chrome://extensions` → Developer mode.
2. Load unpacked → `manifest.json` içeren klasör.
3. Dosya değişince Reload.

Firefox ZIP'i için `about:debugging` → This Firefox → Load Temporary Add-on adımlarını izle ve çıkartılan `manifest.json` dosyasını seç.

## Doğrula

İstemciyi başlatıp köprü ile tarayıcı eklentisini `korsan-mcp setup doctor` komutuyla kontrol et.

Çalışan bir KorsanMCP köprüsünü birden fazla MCP istemcisi paylaşabilir. İstemci port çakışması raporluyorsa KorsanMCP'yi güncelle ve istemciyi yeniden başlat.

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

### Web araştırması

`korsan_web`, Google AI Mode yanıtındaki bağlantıları numaralandırır ve başlıklarıyla birlikte kaynak listesine ekler. `include_html: false` ile yanıtı, kaynakları ve görselleri içeren daha kısa çıktı alabilirsin.

```json
{"prompt":"Chrome ve Firefox için belgelenmiş kurulum adımlarını karşılaştır.","deep":true,"hl":"tr","include_html":false}
```

Dönen `thread_id` ile `korsan_reply` üzerinden devam et. Dil, araştırma derinliği ve HTML ayarı konuşmada korunur. Yeni bir değer gönderdiğinde ayar o konuşma için güncellenir.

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
