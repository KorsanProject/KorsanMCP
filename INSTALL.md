# Install KorsanMCP

Keep the desktop browser you use for Claude, Qwen, Hark, Google AI Mode, or Brave Leo open. The installer configures your MCP client and sets up the extension in that browser's open profile. With several browsers open, bring the one you want to the foreground.

## Install from an agent

Run one command from the intended project directory. Agent setup detects the active client from the shell environment. It returns `select_client` when it needs a client profile. Use `-Client NAME` or `--client NAME` to choose explicitly. If the installed launcher is available and up to date, run `korsan-mcp setup quick --json` directly to skip the installer download.

From a KorsanMCP checkout, run `./scripts/install.ps1 -Agent` on Windows or `sh scripts/install.sh --agent` on macOS and Linux.

**Windows PowerShell**

```powershell
& ([scriptblock]::Create((Invoke-RestMethod "https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.ps1"))) -Agent
```

**macOS or Linux**

```sh
korsan_installer="$(curl -fsSL https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.sh)" && printf '%s\n' "$korsan_installer" | sh -s -- --agent
```

The downloaded agent installer reuses compatible installations at its release version or newer. It upgrades older installations and reuses a connected extension at the installed version when browser selection is automatic. Pass a source to install from that source or a browser to set up a specific open browser.

Agent setup uses the Codex CLI to add an absent Korsan MCP registration and reuses a matching entry. It returns `configure_client` when an existing entry needs review or automatic registration is unavailable. [Codex MCP setup](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

Stop when `ready` is `true`. Otherwise follow the JSON `actions` in order. Use `config.snippet` or the supplied `config.registration_command` for pending client setup. Use `browser.action`, `browser.page`, and `browser.select` for pending browser setup. When the browser action is `choose-browser`, identify the open browser and supply its name. Use `launch_command` for follow-up commands. Report a required client restart and verify the connection once after completing the actions.

## 1. Run one command

For a manual check of an existing connection, use `korsan_status` or `korsan-mcp setup doctor --json`. To load only the extension, run `korsan-mcp setup extension --install` with the installed launcher.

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
Windows quick setup also reuses a local checkout or archive when its installed files match. A change to the source or installation triggers a fresh copy.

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

## Update an existing install

```sh
korsan-mcp setup update --check   # what would change (no changes made)
korsan-mcp setup update           # update in place, then restart your MCP client session
```

`setup update` detects the install type: git checkouts fast-forward with `git pull --ff-only` (refuses a dirty tree); installer app copies download the checksum-verified release tarball and swap it in with the previous version kept as `~/.korsan-mcp/app.old` (threads and client configuration are untouched); npm installs print the exact `npm update -g korsan-mcp` command. The extension is reloaded in place afterwards — keep exactly one enabled Korsan MCP Bridge per browser profile; newer servers reject a duplicate instance loaded from another folder, and the installer refuses to load one next to an existing card.

### Automatic updates

For unattended runs use `korsan-mcp setup update --auto`: it applies the same update but never drives the browser UI — the extension reload is deferred until the next `korsan-mcp setup repair` (doctor will report the version mismatch meanwhile).

- **Daily check (built in)**: the MCP server checks GitHub for the latest release at most once per day at startup and logs a line when a newer version exists; the result is surfaced by `korsan_status` as `update_check`. Opt out with `KORSAN_UPDATE_CHECK=0`. The browser extension does the same daily check on its own via a 24h alarm (`extension/update-check.js`): it cannot replace its own unpacked files, so it records the result in storage (reported as `bridge.extension_update` in `korsan_status`, plus a toolbar badge) and the actual file update happens through `setup update --auto`/`setup repair`. Opt out in extension storage with `updateCheckDisabled: true`. `KORSAN_AUTO_UPDATE=1` goes further on the server side: the daily check spawns `setup update --auto` in the background whenever a newer release exists. Set it in the environment your MCP client launches the server with (for example the `env` block of the client config), then restart the client session once.
- **OS scheduler**: `scripts/auto-update.ps1` registers a weekly Windows scheduled task, `scripts/auto-update.sh` installs a weekly cron entry. Both accept multiple `--server`/`-ServerPath` installs and an optional mirror sync (`-MirrorSource`/`-MirrorTarget` or `--mirror SRC DST`, applied only from a clean git tree). Remove them with `-Remove`/`--remove`.
