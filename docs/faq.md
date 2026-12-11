# Frequently asked questions

**Is KorsanMCP free?**
Yes. There are no subscription plans and no API keys: providers run through your own signed-in browser sessions. (Brave's official API plans exist separately and are *not* used by KorsanMCP.)

**Do I need accounts?**
You need a browser profile signed in to the services you use (claude.ai, chat.qwen.ai/www.qwen.com, hark.com, google.com). Brave Leo needs no account — just a Brave Search session in that profile.

**Which browsers work?**
Chromium-based browsers (Chrome, Edge, Brave, Vivaldi, Opera, ...) via Load unpacked, and Firefox-based browsers (Firefox, Zen, LibreWolf, ...) via Load Temporary Add-on. Temporary Firefox add-ons unload on restart — reload them after a browser restart.

**What platforms?**
Windows and macOS are fully supported; Linux works too, except native Wayland sessions may require manually identifying the browser window during extension setup.

**Where do my prompts and files go?**
To the provider you called, through your browser session — the same place they'd go if you typed them in. Attachments are size-limited and secret-looking files (`.env`, keys, credential stores) are never sent.

**What about conversation keys and history?**
Brave Leo conversation keys live in the extension's local storage only (never in `threads.json`, never in tool output) so imported web-UI conversations can be resumed. Clearing extension storage forgets how to resume them; the web UI history itself is unaffected.

**Why does Brave reject my document?**
Leo document upload sits behind Brave's server-side `tapDocumentUpload` experiment. Text documents and readable PDFs are inlined automatically while it is off; other binary formats need text extraction first.

**Can I use it without an MCP client?**
Yes: `korsan-mcp call <tool> '<json>'` runs any tool from the shell, and the authenticated PC HTTP endpoint serves the file tools (plus status/search) for plain HTTP clients.

**How do I update?**
Re-run the installer from INSTALL.md (it reuses matching installs), reload the extension, and restart your MCP client. `korsan-mcp setup doctor --check-updates` tells you whether a newer release exists.
