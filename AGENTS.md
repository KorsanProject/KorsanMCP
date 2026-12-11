# KorsanMCP — agent instructions

KorsanMCP is a local MCP server + browser extension that gives MCP clients access to Claude, Qwen, Hark, Google AI Mode, and Brave Leo through the user's signed-in browser sessions. No API keys.

## Verify the install first

```sh
korsan-mcp setup doctor --json
```

Read `next_actions` if anything is not connected, and run those commands. `setup doctor --bundle --check-updates` adds platform/thread info and the latest-release check. To call a tool without an MCP client: `korsan-mcp call korsan_status '{}'`.

## Rules

- Pick tools by task (see the routing block below). Current facts → `korsan_web`; image reading for text-only models → `korsan_web` with `images`; plans/reviews/code → `korsan_prompt`; follow-ups → `korsan_reply` with the returned `thread_id`.
- Two web answers disagreeing is information: use `provider: "both"` or `korsan_consult` with `need: "web"` when sources matter.
- Never print or pass around conversation symmetric keys, cookies, or tokens. Brave keys live in extension storage by design.
- Default behavior is frozen: Google AI Mode stays the `korsan_web` default, Brave needs `provider: "brave"`, and no paid Brave API is used anywhere.
- Before changing provider wiring, read `PROVIDER_CHECKLIST.md` and run `node scripts/check-touchpoints.mjs`.

<!-- korsan-mcp:start -->
## KorsanMCP tool routing

KorsanMCP uses the user’s signed-in browser sessions for provider tools. Pick the tool that fits the task and follow the user’s access restrictions.

- Use `korsan_reply` with the returned `thread_id` and your `message` when following up on a consultation or provider answer.
- Call `korsan_web` before answering questions that depend on current facts such as latest releases, prices, news, schedules, or updated documentation. Use it to verify claims with sources when asked. Follow the user's source restrictions.
- For a text description or transcription of an image, call `korsan_web` with a specific `prompt` and local file paths in `images`. KorsanMCP's Google AI Mode reads the images and returns text for models that cannot view images. Set `provider: 'brave'` on `korsan_web` to use Brave Leo instead; it reads one attached image per turn, returns follow-up questions and enrichment sources, and supports `deep: true` deep research. `provider: 'auto'` picks per question (Brave for image-source/deep-research, Google AI otherwise) and `provider: 'both'` asks both and merges sources. Use `korsan_search` for a raw Brave result list (web/news/images/videos) without an AI answer.
- Set `include_html: false` for a compact answer. Cite the source URLs for web claims and say what could not be verified when evidence is missing.
- For files on the user's PC, call `pc_list_files` or `pc_search_files` to find the path, then `pc_read_file` for text. Paths are relative to the shared folder.
- Use `pc_read_image` for an image in the shared folder or `korsan_image` to return an image at a supplied path or URL. Use `pc_screenshot` when the task needs a view of the local desktop and desktop access is enabled; to have Google AI Mode or Brave Leo read a screenshot, capture it first and pass its path in `korsan_web` `images`.
- Use `korsan_agent` for tasks that need Hark’s own browser or virtual machine.
- Verify the requested result using evidence from the current action. Report blocked, partial, and unverified results as such.
- For a detailed plan or code review, call `korsan_prompt`. Pass `files` to include text context. Use `attachments` and the `code` contract to request complete rewritten files.
- If the next step is unclear, an error persists, or you need an independent check, call `korsan_consult`. Give it the goal in `task` and the error, evidence, and attempts in `context`. It asks Claude, with Qwen as the fallback.
- If a provider fails to connect, call `korsan_status` to check its connection and sign-in state. Verify provider advice against the task evidence before acting on it.
- Examples: current fact -> `korsan_web {"prompt":"latest Node.js release version and its source"}`; read an image for a text-only model -> `korsan_web {"prompt":"transcribe the visible text","images":["C:/shot.png"]}`; where is this image from -> `korsan_web {"prompt":"where is this image from?","provider":"brave","images":["C:/shot.png"]}`; plan with files -> `korsan_prompt {"task":"plan the fix","files":["C:/repo/src/a.ts"],"contract":"plan"}`; rewritten file -> `korsan_prompt {"task":"fix this file","attachments":["C:/repo/src/a.ts"],"contract":"code"}`.
<!-- korsan-mcp:end -->
