# Install KorsanMCP

Keep the desktop browser you use for Claude, Qwen, Hark, or Google AI Mode open. The installer configures your MCP client and sets up the extension in that browser's open profile. With several browsers open, bring the one you want to the foreground.

If KorsanMCP is already installed and you want to use the existing connection, check `korsan_status` or `korsan-mcp setup doctor --json` first. When the requested connection is healthy, setup is complete. To load only the extension, run `korsan-mcp setup extension --install` with the installed launcher.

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

Run the local installer with the same options from an up-to-date checkout. When the archive server confirms the source is unchanged, quick setup reuses the installed files. Windows can reuse a connected Chromium extension after checking it in the selected profile.

Quick setup writes supported JSON configs. If the client uses TOML or its own editor, use `-OpenExtensionSetup` or `--open-extension-setup` in place of quick mode, then register the printed stdio command with that client. If Node is missing or too old, install Node.js 20+ and retry. Use the absolute launcher path printed by the installer for any follow-up commands. [Client profiles](docs/guide.md#add-korsanmcp-to-an-mcp-client)

## 2. Finish browser setup if prompted

Windows quick setup uses the open browser window and its file chooser. If setup prints a remaining action, complete it in that window. Agents should use desktop controls for browser pages and native file choosers. `korsan-mcp setup extension --json --current` prints the page and selection path. If the terminal cannot see the desktop, use desktop controls to identify the open browser and get its plan with `korsan-mcp setup extension --json --browser NAME`.

Use `-Browser NAME` on Windows or `--browser NAME` on macOS and Linux to select a specific open browser. `korsan-mcp setup extension --list` lists the built-in profiles. For another compatible desktop fork, pass `chromium` or `firefox` with the absolute application path in `-BrowserPath` or `--browser-path`.

Use the exact path from setup.

- **Chromium-based** browsers use **Developer mode → Load unpacked**. Choose the printed folder. [Chromium extension setup](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)
- **Firefox-based** browsers use **Load Temporary Add-on** on the debugging page. Choose the printed `manifest.json`. Repeat this after restarting the browser. [Temporary add-on setup](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/)

Click **Reload** if the extension is already loaded from that path. If you need the user's help, give them the remaining action in the browser they actually have open. Use one enabled KorsanMCP extension per bridge port.

## 3. Check once

Quick setup checks the bridge after loading the extension. If the client needs to load its new configuration, start a fresh client session and run `korsan_status`. A working setup has `extension_connected: true`. `korsan-mcp setup doctor --json` reports the installed, running bridge, and connected extension versions.

Report any remaining restart, browser action, or provider sign-in in one short message. A health check is enough for installation verification.
