# Agent playbooks

Step-by-step recovery and workflow recipes for AI agents. Run the commands in order; stop at the first step that fixes the state.

## "Extension not connected"

1. `korsan-mcp setup doctor --json` — read `next_actions`.
2. Open the target browser (the one from `extension_path`'s family) and run `korsan-mcp setup extension --install`.
3. Re-run doctor; `extension_connected` must be `true` before any provider call. Alternatively call `korsan_status` through MCP.

## "extension_outdated" / version mismatch

1. `korsan-mcp setup doctor --json` — compare `installed_version` vs `extension_version`.
2. Run `korsan-mcp setup extension --install` (reloads the bundled extension build), then restart your MCP client session so it launches the installed server.
3. Re-run doctor until `extension_version_mismatch` is false.

## Port already in use

1. `korsan-mcp setup doctor --json` — if `bridge_running` is true with a different version, an old server instance owns the port: restart your MCP client.
2. To move everything: set `KORSAN_MCP_PORT` in your MCP client's env for KorsanMCP **and** set the extension port (`chrome.storage.local.korsanBridgePort`) to the same value, then restart the client and reload the extension.

## Brave 429 / browser check (`brave_challenge`)

1. Open https://search.brave.com/ask in the bridge browser; complete the check or ask one question there.
2. Or, if an Ask tab is already open: `korsan_unblock {"provider":"brave"}` reloads it.
3. Retry once. Three rate-limit failures in a row trip a 60-second server-side cooldown — wait it out instead of hammering.

## A provider answer looks wrong

1. Re-ask with `provider: "both"` and compare; disagreement between independent providers is information.
2. Use `verify_citations: true` (Brave) to drop dead sources, and `korsan_consult {"need":"web"}` for a sourced second check.
3. For code/plan quality, re-run `korsan_prompt` with the exact error and the relevant files in `files`/`attachments`.

## Image came back described by the wrong image

Brave reads one image per turn. Send a single image, or several images (they are composed into a labeled contact sheet). If the model says no image is attached, the thumbnail step failed — check `korsan_status` probe output and retry once.

## Document rejected with `brave_document_disabled`

Text documents and readable PDFs are inlined automatically while Brave's upload flag is off. For binary docs (DOCX etc.), extract the text first (`pc_read_file` cannot read binary; convert with a local tool) and pass it as prompt text or a `.txt` attachment.

## Verify a fresh install end-to-end

1. `korsan-mcp setup doctor --json` → connected.
2. `korsan-mcp call korsan_status '{}'`.
3. `korsan-mcp call korsan_web '{"prompt":"What is the capital of France? One sentence.","provider":"brave"}'`.
4. Or the one-command demo: `scripts/demo.ps1` / `scripts/demo.sh`.
