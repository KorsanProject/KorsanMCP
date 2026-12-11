---
name: korsan-mcp
description: Use when you need current web information with sources, to read/describe an image for a text-only model, to get a second-opinion plan/review/code from Claude or Qwen, to delegate a browser task to Hark, or to work with files on the user's PC. Connects through the KorsanMCP server's signed-in browser sessions; no API keys.
license: GPL-3.0
compatibility: Requires Node 20+, a Chromium/Firefox browser with Korsan MCP Bridge installed, and an MCP client (or the korsan-mcp CLI).
metadata:
  version: "2.10.0"
  source: https://github.com/KorsanProject/KorsanMCP
---

# KorsanMCP

Local MCP server + browser extension that routes tool calls to Claude, Qwen, Hark, Google AI Mode, and Brave Leo in the user's signed-in browser profile.

## First verify the connection

```sh
korsan-mcp setup doctor --json
```

If `extension_connected` is false, execute the commands in `next_actions` (typically `korsan-mcp setup extension --install` with the browser open), then re-run doctor. Without any MCP client you can still call every tool:

```sh
korsan-mcp call korsan_web '{"prompt":"latest Node.js release and its source"}'
```

## Routing

- Current facts → `korsan_web`. Provider: `googleai` (default), `brave`, `auto` (KorsanMCP chooses), `both` (ask both, merge sources), `race` (first answer wins).
- Read an image as text → `korsan_web` with `images: ["<local path>"]` (Brave: one image per turn, or several as a contact sheet).
- Raw Brave results, no AI answer → `korsan_search` (`type`: web/news/images/videos; supports `freshness`, `country`, `safesearch`, `offset`).
- Plan/review/code → `korsan_prompt` (Claude with Qwen fallback); continue with `korsan_reply` + `thread_id`.
- Stuck → `korsan_consult` with the goal, exact error, and attempts.
- PC files → `pc_list_files`, `pc_search_files`, `pc_read_file`; screenshots → `pc_screenshot` (opt-in desktop mode).
- Continue a Brave thread started in the web UI: pass its 32-hex conversation id as `thread_id`.

## Examples

See `docs/examples.md` in the repository for copy-paste prompts per scenario, and `docs/AGENT_PLAYBOOKS.md` for failure playbooks. Verify outcomes from the current action's evidence; report blocked/partial results honestly.
