# KorsanMCP kullanım rehberi

[Hızlı kurulum](../README.tr.md) · [English guide](guide.md)

## Özellikler

- **Claude Sonnet 5.5** — prompter: araştırma, plan, review, kod.
- **Qwen4-Max** — Claude yoksa otomatik fallback.
- **Hark** — kendi VM/tarayıcısı olan agentic AI; gerçek tarayıcı işleri için.
- **Google AI Mode** — güncel, kaynaklı cevaplar ve görsel işleri.
- **Brave Leo (Ask Brave)** — takip sorulu kaynaklı cevaplar, tur başına bir görsel ve derin araştırma.

> **Özet** — Aşağıdan kurun, tarayıcıyı açık tutun; MCP istemciniz `korsan_prompt` (Claude/Qwen plan ve kod), `korsan_web` (kaynaklı güncel cevaplar; Brave Leo için `provider: "brave"`), `korsan_search` (ham Brave sonuçları), `korsan_agent` (Hark görevleri) ve PC dosya araçlarını kazanır. MCP istemcisi yoksa her araç kabuktan da çalışır: `korsan-mcp call korsan_web '{"prompt":"…"}'`. Doğrulama: `korsan-mcp setup doctor --json`.
>
> Daha fazlası: [Örnekler](examples.md) · [Ajan playbook'ları](AGENT_PLAYBOOKS.md) · [Sorun giderme](troubleshooting.md) · [SSS](faq.md) · [Güven modeli](trust-model.md) · [Araç referansı](../TOOLS.md)

## Gereksinimler

- Node 20+ (`node -v`)
- Chromium veya Firefox tabanlı uyumlu bir masaüstü tarayıcısında claude.ai, qwen.com, hark.com/chat ya da google.com oturumu; Brave Leo için search.brave.com/ask üzerinde bir Brave Search oturumu (ayrı giriş gerekmez)

## Kurulum

Linux / macOS:

```sh
curl -fsSL https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.ps1 | iex
```

Kurucu, başlatıcı ve eklenti yollarını gösterir. Kurulum sırasında istemci ayarını almak için Linux veya macOS'ta `--client cursor`, PowerShell'de `-Client cursor` kullanabilirsin.

Cursor ayarını eklemek ve eklentiyi açık tarayıcına kurmak için repo klasöründe işletim sistemine uygun komutu çalıştır.

```sh
sh scripts/install.sh --client cursor --quick
```

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 -Client cursor -Quick
```

Windows'ta `-Browser AD`, macOS ve Linux'ta `--browser AD` ile açık tarayıcılar arasından seçim yapabilirsin.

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
| OpenCode | `opencode` | Mevcut V1 ve V2 kayıtlarının bulunduğu kullanıcı ayarı |
| Windsurf / Devin Desktop | `windsurf` | Uygulamadaki MCP ayar dosyası |
| LM Studio | `lm-studio` | Program → Install → Edit mcp.json |
| Cline | `cline` | Cline'ın MCP sunucu ayarları |
| Roo Code | `roo` | Projedeki `.roo/mcp.json` |
| Diğer yerel MCP istemcileri | `generic` | Çıktıdaki çalıştırılabilir dosya ve argümanları bir stdio sunucusu olarak ekle |

Copilot ve VS Code’un editör yönetimli MCP ayarları farklı dosya biçimleri kullanır. `setup opencode --write`, Korsan kaydını zaten bulunduğu yerde günceller. Yeni dosyada özellikle V1 biçimini istiyorsan `opencode-v1` kullan. [Copilot ve VS Code yapılandırması](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) · [OpenCode geçiş rehberi](https://opencode.ai/docs/migrate-v1/#mcp-servers)

ChatGPT web, özel MCP sunucularına HTTP veya SSE üzerinden bağlanır. KorsanMCP’nin kurulum profilleri yerel stdio kullanır. [ChatGPT özel MCP sunucusu belgeleri](https://developers.openai.com/api/docs/guides/custom-mcp-server)

## Eklentiyi yükle

Tarayıcın açıkken `korsan-mcp setup extension --install` komutunu çalıştır. Bu komut yalnızca eklentiyi yükler. Birkaç tarayıcı açıksa ön plandaki tarayıcı, ardından en üstteki uyumlu pencere seçilir. `--browser AD` ile açık pencereler arasından seçim yapabilirsin. Hazır profilleri `korsan-mcp setup extension --list` gösterir.

Windows, seçilen pencerede erişilebilirlik kontrollerini kullanarak kurulumu yapar. Otomasyon yardıma ihtiyaç duyarsa tarayıcıdaki işlemi ve dosya seçicisinde kullanılacak yolu gösterir. macOS ve Linux'ta açık pencerenin masaüstü kontrollerini kullan. Yerel Wayland oturumlarında tarayıcıyı doğrudan masaüstünden belirlemek gerekebilir.

| Aile | Örnekler | Tarayıcıda seçilecek öğe |
|---|---|---|
| Chromium tabanlı | Chrome, Chromium, Edge, Brave, Vivaldi, Opera, Helium, Thorium, Cromite, Comet, Ecosia, BrowserOS, Catsxp, Ulaa, Wavebox | **Geliştirici modu → Paketlenmemiş öğe yükle** ile gösterilen klasör |
| Firefox tabanlı | Firefox, Zen, Waterfox, LibreWolf, Floorp, Mullvad Browser, Tor Browser, FireDragon, Glide, r3dfox, Mercury | **Load Temporary Add-on** ile gösterilen `manifest.json` |

Kurucu, listede olmayan açık tarayıcıların motorunu da denetler. Elle seçim için `--browser chromium` veya `--browser firefox` ile aileyi ve `--browser-path` ile açık tarayıcının tam çalıştırılabilir dosya yolunu ver. Uyum, masaüstü sürümünün WebExtensions API'lerine ve yerel eklenti yükleme desteğine bağlıdır. [Masaüstü tarayıcı kataloğu](https://browserwall.org/wall) · [ArchWiki tarayıcı listesi](https://wiki.archlinux.org/title/Web_browsers)

Firefox tabanlı tarayıcıyı yeniden başlattığında geçici eklentiyi tekrar yükle. Releases sayfasındaki `chrome` ve `firefox` ZIP'leri ilgili ailelerin paketlerini içerir. [Mozilla eklenti rehberi](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/) · [Eklentileri indir](https://github.com/KorsanProject/KorsanMCP/releases)

## Doğrula

İstemciyi başlatıp köprü ile tarayıcı eklentisini `korsan-mcp setup doctor` komutuyla kontrol et.

Çalışan bir KorsanMCP köprüsünü birden fazla MCP istemcisi paylaşabilir. İstemci port çakışması raporluyorsa KorsanMCP'yi güncelle ve istemciyi yeniden başlat.

1. `korsan_status` → `bridge.extension_connected: true`, 5 sağlayıcı.
2. `korsan_prompt { "task": "tek cümleyle merhaba de", "contract": "none" }` → `provider: claude`.
3. `korsan_web { "prompt": "bugünün tarihi ne" }` → kaynaklı cevap.

### Güncelleme

`korsan-mcp setup update --check` güncel sürümü gösterir, `korsan-mcp setup update` yerinde günceller: git checkout ise `git pull --ff-only`, installer app kopyası ise SHA-256 ile doğrulanmış release tarball'ını yedekli (`app.old`) değiştirir, npm kurulumunda doğru `npm update` komutunu basar. Thread'ler ve istemci yapılandırması korunur; sonrasında MCP istemci oturumunu yenilemeniz gerekir.

## Araçlar

| Araç | Ne yapar |
|---|---|
| `korsan_consult` | Bir soru ve isteğe bağlı bağlamla ikinci görüş alır. Güncel kaynak için `need` alanına `web` ver. |
| `korsan_prompt` | Dosya bağlamıyla plan, kod incelemesi veya kod ister. Claude kullanılamazsa Qwen’e geçer. |
| `korsan_reply` | Claude, Qwen, Google AI Mode veya Brave Leo konuşmasını isteğe bağlı dosya ekleyerek sürdürür |
| `korsan_web` | Güncel bilgi, kaynaklar, görseller. Varsayılan Google AI Mode; Brave Leo için `provider: 'brave'`, `'auto'` veya `'both'` ver |
| `korsan_search` | AI cevabı olmadan doğrudan Brave Search sonuçları (web/haber/görsel/video) |
| `korsan_agent` | İşi Hark’ın tarayıcısına veya sanal makinesine verir. Tamamlandığını bildirmeden önce `task_status` alanını ve o isteğin kanıtını kontrol et. |
| `korsan_image` | Görseli MCP `image` içeriği olarak verir (URL veya yerel) |
| `korsan_status` | Köprü + her sağlayıcı durumu |
| `korsan_models` | Kullanılabilir model kimlikleri |
| `korsan_unblock` | Captcha/risk sonrası açık sekmeyi tazeler |
| `korsan_stop` | Süren isteği iptal eder |

### Web araştırması

Güncel sürümleri, fiyatları, haberleri, takvimleri ve belgeleri KorsanMCP’nin Google AI Mode bağlantısıyla doğrulamak için `korsan_web` kullan. Sonuç, yanıttaki numaralı kaynak bağlantılarını korur. UTC biçimindeki `retrieved_at` alanı KorsanMCP’nin yanıtı ne zaman aldığını gösterir. Bilginin güncelliğini kaynak tarihlerinden kontrol et.

```json
{"prompt":"Chrome ve Firefox için belgelenmiş kurulum adımlarını karşılaştır.","deep":true,"hl":"tr","include_html":false}
```

Dönen `thread_id` ile `korsan_reply` üzerinden devam et. Dil, araştırma derinliği ve HTML ayarı konuşmada korunur. Yeni bir değer gönderdiğinde ayar o konuşma için güncellenir.

Brave Leo'ya (Ask Brave) sormak için `korsan_web` çağrısında `provider: "brave"` ver. Brave cevapları kaynakları, önerilen takip sorularını (`followups`), token kullanımını (`usage`) ve çözümlenmiş zenginleştirme sonuçlarını (web/haber/görsel/bilgi kutusu kartları) içerir. `deep: true` Brave Leo derin araştırması ister. Brave Leo tur başına bir görsel veya bir belge kabul eder; görseller Brave web arayüzündeki gibi JPEG olarak yeniden boyutlandırılır (en fazla 1000px + 256px küçük resim) ve belge yükleme, oturum için Brave'in `tapDocumentUpload` deneysel işaretinin etkin olmasını gerektirir — işaret kapalıyken metin belgeleri otomatik olarak isteme gömülür, ikili belgeler Brave'in genel HTTP 400 sayfası yerine açık bir `brave_document_disabled` hatasıyla başarısız olur. `provider: "auto"` görsel-kaynak ve derin araştırma sorularında Brave'i, diğer sorularda Google AI Mode'u seçer; `provider: "both"` ikisine de sorup kaynakları birleştirir. Ask Brave web arayüzünde başlattığın konuşmalar eklenti tarafından içe aktarılır: 32 hex karakterlik conversation id'sini `thread_id` olarak vererek buradan sürdürebilirsin.

#### Brave Leo sınırlamaları

- Tur başına tek ek (en fazla 10 MB görsel veya bir belge). Birden fazla `image_file` alanı Brave modeli tarafından yok sayılır — canlı doğrulandı; bu yüzden birden fazla görsel, etiketli tek bir contact sheet olarak gönderilir.
- Belge yükleme, Brave'in sunucu taraflı `tapDocumentUpload` işaretini gerektirir (cookie ile açılamaz); işaret kapalıyken metin belgeleri ve okunabilir PDF metni otomatik gömülür.
- HEIC/HEIF görseller önce JPEG/PNG'ye çevrilmeli (tarayıcı görsel çözücüleri worker'da okuyamaz).
- Brave 429 challenge (`brave_challenge`): köprü tarayıcısında search.brave.com/ask üzerinde kontrolü geç (veya açık Ask sekmesinde `korsan_unblock` + `provider: "brave"`), sonra tekrar dene.
- Conversation symmetric key'leri `threads.json` yerine eklenti depolamasında tutulur. Eklenti depolamasını temizlemek Brave thread'lerini sürdürmeyi unutturur (web arayüzündeki cevaplar etkilenmez).
- `provider: "both"` iki yeni thread başlatır, mevcut thread'i sürdüremez.

### Görseli metin olarak inceleme

`korsan_web` aracına yerel görselin yolunu ve neyi incelemesini istediğini ver. KorsanMCP’nin Google AI Mode motoru görseli okuyup istemcinin kullanabileceği bir metin döndürür. `include_html: false` ile yanıtı, kaynakları ve görsel bağlantılarını içeren kısa çıktı alabilirsin.

```json
{"prompt":"Hata mesajını yazıya dök ve ekranda nerede olduğunu tarif et.","images":["C:/Proje/ekran-goruntusu.png"],"hl":"tr","include_html":false}
```

### İstemci talimatları

KorsanMCP, istemci bağlandığında ve araçları listelediğinde bu kullanım alanlarını bildirir. Aynı yönlendirmeyi istemcinin talimat dosyasına eklemek için `korsan-mcp setup instructions` komutunun Markdown çıktısını kullan. Depo kopyasında `node mcp/server.mjs setup instructions` komutunu çalıştır.

## Yapılandırma

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `KORSAN_MCP_PORT` | `8790` | Tek köprü portu (MCP + eklenti) |
| `KORSAN_MCP_HOME` | `~/.korsan-mcp` | Thread kayıtları (`threads.json`) |
| `KORSAN_CLAUDE_MODEL` | `claude-sonnet-5-5` | Claude model kimliği |

## Kaldırma

- Linux ve macOS için `sh scripts/uninstall.sh` çalıştır.
- Windows için `powershell -ExecutionPolicy Bypass -File scripts\uninstall.ps1` çalıştır.

## Lisans

GPL-3.0. Ayrıntılar: [LICENSE](../LICENSE).
