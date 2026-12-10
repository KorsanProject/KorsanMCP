# KorsanMCP

[English](README.md)

[Kurulum](#kur) · [PC Bridge](#pc-bridge) · [Son sürüm ve tarayıcı ZIP’leri](https://github.com/KorsanProject/KorsanMCP/releases/latest)

KorsanMCP, yapay zekâ istemcini tarayıcıda oturum açtığın hizmetlere bağlayan yerel bir MCP sunucusu ve tarayıcı eklentisidir. Ayrı API anahtarları gerekmez.

- **Google AI Mode** güncel bilgiyi kaynaklarıyla bulur ve görselleri metin olarak açıklar.
- **Claude** planlama, kod yazma ve kod incelemede yardımcı olur.
- **Qwen** doğrudan yanıt verir veya Claude kullanılamadığında devreye girer.
- **Hark** ayrı tarayıcı veya sanal makine gerektiren işleri yapar.

## Kur

Bu isteği bilgisayarında komut çalıştırabilen bir AI kodlama ajanına yapıştır.

```text
Bu istemciye KorsanMCP kur. Proje dizininde işletim sistemime uygun komutu çalıştır.

Windows PowerShell
& ([scriptblock]::Create((Invoke-RestMethod "https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.ps1"))) -Agent

macOS veya Linux
korsan_installer="$(curl -fsSL https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.sh)" && printf '%s\n' "$korsan_installer" | sh -s -- --agent

JSON sonucunu kullan. ready true ise bitir. İstemciyi sadece select_client çıkarsa sor. Yeniden başlatma gerekiyorsa bildir.
```

Oturum açtığın tarayıcıyı açık tut. Ajan kurucusu eski sürümü yükseltir ve güncel yerel kurulumu yeniden kullanır. MCP istemcisi hâlâ eski köprüyü çalıştırıyorsa `restart_client` döndürür. Güncel başlatıcı PATH üzerindeyse `korsan-mcp setup quick --json` ile durumu kontrol edebilirsin. [Kurulum rehberi](docs/guide.tr.md#kurulum)

Eklentiyi yüklemek veya yeniden yüklemek için `korsan-mcp setup extension --install` komutunu çalıştır.

## Dene

> KorsanMCP ile en son Node.js sürümünü bul ve kaynağını göster.

## PC Bridge

`pc_` araçları Windows, macOS ve Linux’ta paylaşılan bir klasörde çalışır. Klasörü seçmek için MCP sunucusunun ortamında `KORSAN_PC_ROOT` tanımla. Varsayılan klasör kullanıcı dizinindeki `KorsanMCP/shared`. Dosyaları listeleyebilir, arayabilir, okuyabilir, yazabilir ve taşıyabilirsin. `pc_delete_file` öğeleri geri alınabilmeleri için `.trash` klasörüne taşır.

Varsayılan bağlantı stdio. Yerel stdio oturumunda `KORSAN_PC_DESKTOP=1` ile ekran görüntüsü, fare ve klavye araçlarını açabilirsin. Yerel komut araçları sürüm ve Node sözdizimi kontrollerini çalıştırır.

Yerel Streamable HTTP bağlantısı için `KORSAN_HTTP_PORT` ve `KORSAN_HTTP_TOKEN` tanımla. Paylaşılan klasörün dosya araçlarına `http://127.0.0.1:<port>/mcp` adresinden Bearer token ile bağlan. [PC Bridge ayarları ve platform gereksinimleri](docs/guide.md#pc-bridge)

[Elle kurulum ve yardım](docs/guide.tr.md) · [Eklentileri indir](https://github.com/KorsanProject/KorsanMCP/releases) · [Lisans](LICENSE)
