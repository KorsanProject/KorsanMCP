# Install KorsanMCP with an AI agent

Carry out these steps on the user's computer. Use the terminal for installation and the desktop controls for browser setup when available. Give the user only the steps that require their input.

## 1. Find the right setup

- Identify Windows, macOS, or the Linux distribution and the local MCP client the user wants to use. Work on the same machine as the client and browser.
- Check for Node.js 20+ and identify the user's browser. Use Chrome when the user has no browser preference. Install missing prerequisites through the system's package manager or their official installers, using the agent's normal permissions.
- Get the current [official source](https://github.com/KorsanProject/KorsanMCP) from the `main` branch. Use an existing official checkout or clone or extract the repository. Use the install scripts from that source.

## 2. Install and configure the client

Run `node "<checkout>/mcp/server.mjs" setup --list` to find the matching client profile. For a project configuration, run the installer from the user's project. Replace the placeholders in the commands with the checkout path and the profile.

Use the configure option for profiles with a known JSON config path such as Cursor, Claude Desktop, and VS Code. Omit it for TOML or a client that requires its own config editor, then register the server as described below. For Firefox, omit the Chrome opening option.

**Windows**

```powershell
powershell -ExecutionPolicy Bypass -File "<checkout>\scripts\install.ps1" -Client "<profile>" -ConfigureClient -OpenExtensionSetup
```

**macOS and Linux**

```sh
sh "<checkout>/scripts/install.sh" --client "<profile>" --configure-client --open-extension-setup
```

Use the absolute launcher path printed by the installer in the remaining commands. Examples use `korsan-mcp` as shorthand for that launcher.

- For a profile with a compatible JSON config, the configure option adds or updates the `korsan` entry and preserves the other servers. Use `korsan-mcp setup <profile> --write <config-file>` when the client uses a specific file.
- For Codex or a client with a different config format, omit the configure option and use `korsan-mcp setup <profile>` to obtain the command, arguments, and any environment settings. Use the client's own MCP command or settings UI to register a local stdio server named `korsan`. For example, Codex accepts `codex mcp add korsan -- "<absolute-node-path>" "<absolute-server-path>"`. Reuse an existing matching registration and preserve unrelated settings. [Codex MCP configuration](https://developers.openai.com/codex/mcp/)
- For OpenCode, select the profile that matches its version. Use the client's config editor or documented format for files with comments. Keep the other settings and comments. [Client profiles](docs/guide.md#add-korsanmcp-to-an-mcp-client)

## 3. Add the browser extension

### Chrome

Run `korsan-mcp setup extension --json`. The `directory` field is the folder to load. Use the Chrome profile the user normally uses for the AI sites. If the install command did not open the extension page, run `korsan-mcp setup extension --open` or navigate to the reported `page` in that profile.

Use desktop controls to complete the browser steps yourself when available. The folder chooser is a desktop dialog.

1. Open `chrome://extensions/` and turn on **Developer mode**.
2. Click **Load unpacked**, paste the exact `directory` path into the chooser, and select the folder. If **Korsan MCP Bridge** is already loaded from that folder, use **Reload** on its card.
3. Confirm that the extension is enabled. Leave the browser open. If a provider requires sign-in, have the user sign in directly in the browser. [Chrome extension setup](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)

If desktop controls cannot reach the page or folder chooser, open the extension page and give the user the exact folder path and the clicks from the current screen. The Windows installer already copies the folder path to the clipboard when possible.

### Firefox

Get the Firefox ZIP from Releases or build the Firefox variant from the checkout. Extract the ZIP into a persistent folder. Use desktop controls to open `about:debugging` → **This Firefox** → **Load Temporary Add-on** and choose its `manifest.json`. Repeat the load after restarting Firefox. [Releases](https://github.com/KorsanProject/KorsanMCP/releases) · [Firefox setup](docs/guide.md#firefox)

## 4. Verify before reporting success

Reload the MCP client configuration or start a new client session. Then run `korsan-mcp setup doctor --json` and check for `bridge_running: true` and `extension_connected: true`. Run `korsan_status` in the target client when available to confirm it can call the server.

- If the bridge is unavailable, check that the target client started the configured server. For a port conflict, identify the listener and check that the client and extension use the same port.
- If the bridge is running and the extension is disconnected, check that the correct browser profile is open and the extension is enabled and reloaded.
- If the session requires the user to reopen the client or complete a browser step, report the exact action still needed. Report a working connection once the checks pass.
