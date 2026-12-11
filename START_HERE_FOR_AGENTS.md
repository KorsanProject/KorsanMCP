# Start here, agent

You are reading the KorsanMCP repository. It gives your MCP client access to Claude, Qwen, Hark, Google AI Mode, and Brave Leo through the user's signed-in browser. No API keys are needed or accepted.

1. Run `korsan-mcp setup doctor --json`. If `extension_connected` is false, run the commands in `next_actions` (usually `korsan-mcp setup extension --install` with the browser open), then re-run doctor.
2. Prove it works: `korsan-mcp call korsan_status '{}'` — or through MCP tools, call `korsan_status`.
3. Route by task:
   - Current facts, prices, news, versions, docs → `korsan_web` (Google AI Mode by default; `provider: "brave"` for Brave Leo, `"auto"` to let KorsanMCP choose, `"both"` to ask both and merge sources).
   - Read/describe/transcribe an image for a text-only model → `korsan_web` with `images: ["<local path>"]`.
   - Raw Brave results without an AI answer → `korsan_search`.
   - Plan, decision, code review, or rewritten file → `korsan_prompt` (Claude, Qwen fallback). Continue with `korsan_reply` + returned `thread_id`.
   - Stuck or unsure → `korsan_consult` with the exact error and what you tried.
   - Files on the user's PC → `pc_list_files` / `pc_search_files` / `pc_read_file`.
4. Full copy-paste examples: `docs/examples.md`. Troubleshooting by symptom: `docs/troubleshooting.md`. End-to-end demo: `scripts/demo.ps1` or `scripts/demo.sh`.
5. No MCP client attached? Use the CLI for everything: `korsan-mcp call <tool> '<json>' [--text]`.

Report blocked, partial, and unverified results as such; verify the requested outcome from the current action's evidence before claiming success.
