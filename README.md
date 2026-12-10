# KorsanMCP

[Türkçe](README.tr.md)

[Install](#install) · [PC Bridge](#pc-bridge) · [Latest release and browser ZIPs](https://github.com/KorsanProject/KorsanMCP/releases/latest)

KorsanMCP is a local MCP server and browser extension that connects your AI client to services you're signed in to. Your browser sessions provide access without separate API keys.

- **Google AI Mode** finds current information with sources and reads images for text-only models.
- **Claude** helps plan, review, and write code.
- **Qwen** can answer directly or take over when Claude is unavailable.
- **Hark** handles tasks that need its own browser or virtual machine.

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

Keep your signed-in browser open. The agent installer upgrades older builds and reuses a current local install. It reports `restart_client` if your MCP client is still running an older bridge. To check an up-to-date install with the launcher on your PATH, run `korsan-mcp setup quick --json`. [Install guide](INSTALL.md)

To load or reload the extension separately, run `korsan-mcp setup extension --install`.

## Try it

> Use KorsanMCP to check the latest Node.js release and give me the source.

## PC Bridge

The `pc_` tools work with a shared folder on Windows, macOS, and Linux. Set `KORSAN_PC_ROOT` in the MCP server environment to choose the folder. The default is `KorsanMCP/shared` in your home directory. You can list, search, read, write, and move files. `pc_delete_file` moves entries to `.trash` for recovery.

Stdio is the default transport. Set `KORSAN_PC_DESKTOP=1` in a local stdio session to enable screenshots, mouse, and keyboard tools. Local command tools support version and Node syntax checks.

For local Streamable HTTP, set `KORSAN_HTTP_PORT` and `KORSAN_HTTP_TOKEN`. Connect to `http://127.0.0.1:<port>/mcp` with a Bearer token to use the shared-folder file tools. [PC Bridge setup and desktop requirements](docs/guide.md#pc-bridge)

[Manual setup and help](docs/guide.md) · [Extension downloads](https://github.com/KorsanProject/KorsanMCP/releases) · [License](LICENSE)
