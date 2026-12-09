# Install KorsanMCP

Run the command for this computer and the user's MCP client. The installer downloads the official source archive, configures the client, and prepares the extension.

## 1. Run one command

These examples use OpenCode. Use the active client's profile in place of `opencode`, for example `cursor`, `claude-desktop`, `claude-code`, or `vscode`. Use the user's project directory for a project client.

**Windows PowerShell**

```powershell
& ([scriptblock]::Create((Invoke-RestMethod "https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.ps1"))) -Client opencode -Quick
```

**macOS or Linux**

```sh
korsan_installer="$(curl -fsSL https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.sh)" && printf '%s\n' "$korsan_installer" | sh -s -- --client opencode --quick
```

An up-to-date checkout can run its local installer with the same options. If the target client already has a working connection and the user asked only to set it up, confirm with `korsan_status` and use that install.

Quick setup writes supported JSON configs. If the client uses TOML or its own editor, use `-OpenExtensionSetup` or `--open-extension-setup` in place of quick mode, then register the printed stdio command with that client. If Node is missing or too old, install Node.js 20+ and retry. Use the absolute launcher path printed by the installer for any follow-up commands. [Client profiles](docs/guide.md#add-korsanmcp-to-an-mcp-client)

## 2. Load the extension if prompted

The installer detects the default browser. For a different browser, add `-Browser NAME` on Windows or `--browser NAME` on macOS or Linux. Examples include `edge`, `brave`, `vivaldi`, `opera`, `helium`, `zen`, `waterfox`, `librewolf`, and `floorp`. Use `korsan-mcp setup extension --list` for the full list.

For any other compatible desktop fork, choose `chromium` or `firefox` and pass its absolute application path with `-BrowserPath` or `--browser-path`. To change the choice after install, run `korsan-mcp setup extension --open --browser NAME` with the same optional path.

Use the browser page and the exact **Select** path printed by setup. With desktop controls, complete the steps in the user's signed-in browser profile.

- **Chromium-based** browsers use **Developer mode → Load unpacked**. Choose the printed folder. [Chromium extension setup](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)
- **Firefox-based** browsers use **Load Temporary Add-on** on the debugging page. Choose the printed `manifest.json`. Repeat this after restarting the browser. [Temporary add-on setup](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/)

Click **Reload** if the extension is already loaded from that path. If your controls cannot reach the browser or file chooser, give the user the exact remaining click and path. Use one enabled KorsanMCP extension per bridge port.

## 3. Check once

Start a fresh client session and run `korsan_status`. A working setup has `extension_connected: true`. Use `korsan-mcp setup doctor --json` if you can check the local bridge before the client reloads. It reports the versions of the installation, bridge, and connected extension when available.

Report any remaining restart, browser action, or provider sign-in in one short message. A health check is enough for installation verification.
