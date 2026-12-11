# Troubleshooting

 symptom → first command to run. Full recipes: [AGENT_PLAYBOOKS.md](AGENT_PLAYBOOKS.md).

| Symptom | First command / check |
|---|---|
| `extension_connected: false` | `korsan-mcp setup doctor --json`, then run its `next_actions`; usually `korsan-mcp setup extension --install` with the browser open |
| Port already in use | Another KorsanMCP server instance owns it — restart your MCP client; to move ports set `KORSAN_MCP_PORT` on both server and extension storage (`korsanBridgePort`) |
| `extension_outdated` / version mismatch | `korsan-mcp setup doctor --json`; reload the extension, restart the client session |
| Two "Korsan MCP Bridge" cards in chrome://extensions | Remove the card whose ID differs from the one your setup loaded (keep exactly one per bridge port); newer servers reject the duplicate automatically, and `setup extension --install` refuses to load a second copy |
| Brave `brave_challenge` (429) | Open search.brave.com/ask in the bridge browser and pass the check; or `korsan_unblock {"provider":"brave"}` with an Ask tab open; retry once (3 failures trip a 60s cooldown) |
| Brave `brave_document_disabled` | Text/PDF documents inline automatically; binary docs need text extraction first |
| Brave image not seen by the model | Send one image (or several — they become a contact sheet); check `korsan_status` probe |
| HEIC image rejected | Convert to JPEG/PNG first; the browser worker cannot decode HEIC |
| `korsan_search` returns nothing | Try `fresh: true` (bypass the 5-minute cache), then check the Brave session with `korsan_status {"probe":true}` |
| Unknown tool over PC HTTP | The HTTP endpoint serves only PC file tools plus `korsan_status`/`korsan_search` semantics — most `korsan_*` tools are stdio-only by design |
| Firefox extension disappears after restart | Temporary add-ons unload on restart by design; load again via about:debugging, or use a Chromium browser for persistent unpacked installs |
| Linux Wayland file chooser stalls | Identify the browser window manually (see INSTALL.md); native Wayland sessions may require the agent/user to identify the browser directly |

Still stuck? Run `korsan-mcp setup doctor --bundle --check-updates` and attach the JSON to a GitHub issue (it contains no secrets, cookies, or conversation keys).
