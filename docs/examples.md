# KorsanMCP examples

Copy-paste prompts for the common jobs. Each example shows the natural-language prompt and the exact tool call behind it. Turkish equivalents are included where a Turkish prompt changes anything (Brave answers in the prompt's language).

## Current facts with sources

> What is the latest Node.js release, and what is the source?

```json
{"prompt": "latest Node.js release version and its source"}
```
→ `korsan_web` (Google AI Mode). For a second, independent answer: add `"provider": "both"`.

> En son Node.js sürümü ne, kaynağı ne?

```json
{"prompt": "en son Node.js sürümü ne, kaynağını da ver", "provider": "brave"}
```

## Read an image (text-only model)

> Transcribe the error message in this screenshot and say where it appears.

```json
{"prompt": "Transcribe the error message and describe where it appears.", "images": ["C:/shots/error.png"], "include_html": false}
```

## Where is this image from? (Brave reverse-image enrichments)

> Bu görsel nereden, kaynağı ne?

```json
{"prompt": "bu görsel nereden, kaynağını bul", "provider": "brave", "images": ["C:/shots/photo.jpg"]}
```

Several images at once are sent as one labeled contact sheet:

```json
{"prompt": "Compare these two screenshots.", "provider": "brave", "images": ["C:/a.png", "C:/b.png"]}
```

## Summarize a page

```json
{"prompt": "Summarize this page in 5 bullet points.", "provider": "brave", "url": "https://example.com/article"}
```

## Deep research

```json
{"prompt": "Compare the pros and cons of a four-day work week, with sources.", "provider": "brave", "deep": true}
```

## Raw results without an AI answer

```json
{"query": "Brave Leo", "type": "web", "count": 10, "freshness": "pw"}
```
→ `korsan_search`. Operators work inside the query: `site:github.com "exact phrase" -term`.

## Plan / review / code with files

> Make a plan to fix the failing test in this file.

```json
{"task": "plan the fix for the failing test", "context": "npm test reports ...", "files": ["C:/repo/test/smoke.mjs"], "contract": "plan"}
```
→ `korsan_prompt`. Continue the same conversation with `korsan_reply` + the returned `thread_id`.

Rewrite a whole file (returns complete file contents, ready to write):

```json
{"task": "fix this file", "attachments": ["C:/repo/src/a.ts"], "contract": "code"}
```

## Second opinion when stuck

```json
{"task": "Choose the next debugging check.", "context": "Exact error: ... Tried: ...", "need": "advice"}
```
→ `korsan_consult` (Claude, Qwen fallback). With `"need": "web"` it verifies against current sources instead.

## Raw result list, then verify citations

```json
{"prompt": "latest release notes", "provider": "brave", "verify_citations": true}
```
→ citations gain `alive` / `httpStatus` annotations.

## Explain selected text (Brave contextual mode)

```json
{"prompt": "explain this in simple terms", "provider": "brave", "quote": "quantum annealing", "query_type": "contextual_explain"}
```

## Continue a conversation from the Ask Brave web UI

Pass the 32-hex conversation id (imported by the extension) as `thread_id`:

```json
{"prompt": "continue my imported chat", "provider": "brave", "thread_id": "<32 hex conversation id>"}
```

## No MCP client? Same tools from the shell

```sh
korsan-mcp call korsan_web '{"prompt":"today\'s date","provider":"brave"}'
korsan-mcp call korsan_search '{"query":"Brave Leo","type":"news","freshness":"pw"}' --text
```

## Screenshot → Leo (desktop mode)

Capture first, then let Brave or Google AI Mode read it: `pc_screenshot` → take the returned path → `korsan_web` with that path in `images`.
