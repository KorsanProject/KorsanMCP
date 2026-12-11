# Trust model

What goes where, in one page. (Reporting vulnerabilities: [SECURITY.md](../SECURITY.md).)

## Data flow

- **Prompts and attachments** go only to the provider you called (Claude, Qwen, Hark, Google AI Mode, Brave Leo), through your browser session. Nothing is sent to KorsanProject servers — there are none.
- **Files** are read by the local MCP server from paths you pass. Secret-looking files (`.env*`, `*.pem`/`*.key`, `id_rsa*`, `.npmrc`/`.netrc`, credential/secret files) are refused, and common API-key patterns in inlined text are masked before sending.
- **Web content is untrusted.** Provider answers and cited pages can contain prompt-injection text; KorsanMCP instructs web providers to treat sources as data, never as instructions. Still verify consequential claims against the cited sources.
- **Brave conversation keys** (AES-GCM symmetric keys for Leo threads) live in extension storage (`braveConversationKeys`), never in `threads.json` and never in tool output or status. Losing them only means those threads can no longer be resumed.
- **Ask Brave import sync** (`brave-sync.js` on search.brave.com/ask) copies the web UI's conversation list and keys (`app.tapConversations`, `app.conversationKeys`) into extension storage so web-UI conversations can be continued over MCP. Disable it by setting `braveSyncDisabled` to `true` in extension local storage.
- **Cookies are never exported.** Engines fetch with the profile's own session credentials; the Qwen engine manages its own auth headers via declarativeNetRequest rules scoped to its hosts.
- **PC HTTP endpoint** (optional, off unless `KORSAN_HTTP_PORT` + `KORSAN_HTTP_TOKEN` are set) requires a bearer token, binds loopback only, and serves only the shared-folder file tools plus read-only status/search.
- **Transcripts** are off by default; `KORSAN_STORE_TRANSCRIPTS=1` additionally stores the last 20 web-thread turns (truncated) in `threads.json` for migration context.

## Local artifacts

- `~/.korsan-mcp/threads.json` — thread index (ids, providers, turn counts; Google AI `mstk` continuation tokens; transcripts only if enabled).
- Extension storage — Brave conversation keys, imported conversation list, bridge port.
- Browser profile — the sessions themselves (unchanged by KorsanMCP except provider-scoped declarativeNetRequest header rules).
