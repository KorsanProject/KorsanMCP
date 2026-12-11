# KorsanMCP

[English](README.md)

KorsanMCP, yapay zekâ istemcini tarayıcıda oturum açtığın hizmetlere bağlayan yerel bir MCP sunucusu ve tarayıcı eklentisidir. Ayrı API anahtarları gerekmez.

- **Google AI Mode** güncel bilgiyi kaynaklarıyla bulur ve görselleri metin olarak açıklar.
- **Brave Leo** (Ask Brave) da kaynaklı ve takip sorulu cevaplar verir, tur başına bir görsel okur ve derin araştırma yapabilir. `korsan_web` aracında `provider: 'brave'` (veya `'auto'`/`'both'`) kullan; `korsan_search` ham Brave sonuçlarını verir.
- **Claude** planlama, kod yazma ve kod incelemede yardımcı olur.
- **Qwen** doğrudan yanıt verir veya Claude kullanılamadığında devreye girer.
- **Hark** ayrı tarayıcı veya sanal makine gerektiren işleri yapar. PC Bridge ile MCP istemcin bilgisayarındaki dosyalarla ve masaüstüyle de çalışabilir.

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

Oturum açtığın tarayıcıyı açık tut. Hızlı kurulum o pencere için Chromium veya Firefox paketini seçer. KorsanMCP zaten kuruluysa `korsan-mcp setup extension --install` yalnızca tarayıcı adımını çalıştırır.

## Dene

> KorsanMCP ile en son Node.js sürümünü bul ve kaynağını göster.

[Elle kurulum ve yardım](docs/guide.tr.md) · [Eklentileri indir](https://github.com/KorsanProject/KorsanMCP/releases) · [Lisans](LICENSE)
