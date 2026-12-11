# KorsanMCP

[Türkçe](README.tr.md)

KorsanMCP is a local MCP server and browser extension that connects your AI client to services you're signed in to. Your browser sessions provide access without separate API keys.

- **Google AI Mode** finds current information with sources and reads images for text-only models.
- **Brave Leo** (Ask Brave) also answers with sources and follow-up questions, reads one attached image per turn, and can run deep research. Use `provider: 'brave'` (or `'auto'`/`'both'`) on `korsan_web`; `korsan_search` returns raw Brave results.
- **Claude** helps plan, review, and write code.
- **Qwen** can answer directly or take over when Claude is unavailable.
- **Hark** handles tasks that need its own browser or virtual machine. With PC Bridge, your MCP client can also work with files and the desktop on your PC.

![KorsanMCP demo — terminal recording, no desktop captured](docs/demo.gif)

## Install

Paste this into an AI coding agent that can run commands on your computer.

```text
Install KorsanMCP for this client. Run the command for my OS from the project directory.

Windows PowerShell
& ([scriptblock]::Create((Invoke-RestMethod "https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.ps1"))) -Agent

macOS or Linux
korsan_installer="$(curl -fsSL https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.sh)" && printf '%s\n' "$korsan_installer" | sh -s -- --agent

Use the JSON result. Stop when ready is true. Ask for the client only if select_client appears. Report any required restart.
```

Keep your signed-in browser open. Quick setup picks the Chromium or Firefox build for that window. If you already have KorsanMCP, `korsan-mcp setup extension --install` runs just the browser step, and `korsan-mcp setup update` updates the whole install in place (checksum-verified, previous version kept as a backup).

No MCP client handy? Every tool also runs from the shell: `korsan-mcp call korsan_web '{"prompt":"…","provider":"brave"}'`. Verify any install with `korsan-mcp setup doctor --json` — its `next_actions` field lists the exact recovery commands. Per-client setup commands: `korsan-mcp setup cursor --write`, `korsan-mcp setup codex --write`, `korsan-mcp setup opencode --write` (full list: `korsan-mcp setup --list`).

```mermaid
flowchart LR
    C[MCP client / CLI] --> S[KorsanMCP server<br/>stdio MCP + shell call]
    S -->|"loopback WebSocket :8790"| E[Browser extension]
    E --> P1[Claude]
    E --> P2[Qwen]
    E --> P3[Hark]
    E --> P4[Google AI Mode]
    E --> P5[Brave Leo / Search]
    S --> F[PC Bridge<br/>shared folder]
```

## Try it

> Use KorsanMCP to check the latest Node.js release and give me the source.

## PC bridge

Use the `pc_` tools to work with a shared folder on Windows, macOS, or Linux. Stdio is the default transport. An optional authenticated Streamable HTTP endpoint serves the file tools on loopback. Local stdio sessions can also opt into desktop capture and input. [PC bridge setup](docs/guide.md#pc-bridge)

[Manual setup and help](docs/guide.md) · [Extension downloads](https://github.com/KorsanProject/KorsanMCP/releases) · [License](LICENSE)
