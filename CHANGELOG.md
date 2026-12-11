# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project aims to follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [3.0.0] - 2026-12-11

### Added

- `korsan-mcp setup repair [--json] [--no-update] [--browser NAME]`: one-shot fix-up chaining doctor → update → extension install/reload → doctor, with a per-step report. A healthy install is a fast no-op; `--no-update` skips the update step.
- MCP Tasks extension (`io.modelcontextprotocol/tasks`): clients that declare it in per-request capabilities get a task handle (`resultType: "task"`) from long-running tools (`korsan_web`, `korsan_reply`, `korsan_consult`, `korsan_prompt`, `korsan_agent`) and poll `tasks/get` (plus `tasks/cancel`) instead of one blocking call. Tasks are in-memory with a 1h TTL; clients that do not declare the extension keep the exact previous blocking behavior.
- Sampling support: `korsan_web` accepts `verify_with_client: true` to have the MCP client's own model verify the answer against its sources via `sampling/createMessage` (capability-gated, silently skipped otherwise; verdict in `client_verification`).
- Roots support: without `KORSAN_PC_ROOT`, the PC shared folder derives from the client's declared roots (`<first file root>/.korsan-shared`). An explicit env/config root still wins.
- Tool annotations (`readOnlyHint`/`destructiveHint`/`openWorldHint`) and output schemas on every tool.
- MCP Registry publish workflow now keeps the npm `packages` block automatically once `korsan-mcp@<version>` exists on npm (source-only entry until then).
- Automatic updates: built-in daily update check in both halves — the MCP server checks GitHub at most once per day at startup (opt out with `KORSAN_UPDATE_CHECK=0`; result in `korsan_status.update_check`) and the extension checks daily via a 24h alarm, reporting through the bridge hello/`korsan_status` (`bridge.extension_update`, toolbar badge; opt out with storage `updateCheckDisabled`). `korsan-mcp setup update --auto` applies updates unattended (extension reload deferred, never drives the browser UI), and `KORSAN_AUTO_UPDATE=1` makes the server's daily check spawn it in the background. `scripts/auto-update.ps1` / `scripts/auto-update.sh` additionally register a weekly OS-scheduled run for one or more installs, with optional clean-tree mirror sync.

## [2.13.0] - 2026-12-11

### Added

- Setup speed: `setup extension --install` skips browser automation entirely when a correct-version extension is already connected (~5s → ~0.2s); window enumeration is cached briefly across setup invocations (Linux included) with a stale fallback; bridge health probes are memoized per setup command with fast polling while the extension reconnects; the npm/launcher entry point is now a thin router (`mcp/cli.mjs`) so `setup` commands skip loading the full server graph.

### Fixed

- Windows installer automation: the extension-card finder now works on current Chrome UI (cards are flat siblings, so the old container walk never matched and every install fell through to the slow file-dialog path). Card-scoped searches use vertical-band geometry around the ID label; the duplicate-instance guard uses the same enumeration. Headless logic tests cover the selection rules.
- Microsoft Store/publisher info lookups in the window list are skipped for known browser binaries; the PowerShell helper assembly is cached across invocations.

## [2.12.0] - 2026-12-11

### Added

- Proper update system: `korsan-mcp setup update [--check] [--json] [--to TAG]` detects the install type and updates in place — git checkouts fast-forward (dirty trees refused), installer app copies download the checksum-verified release tarball and swap with an `app.old` backup (threads/config preserved), npm installs get the exact update command, unknown layouts are left untouched with guidance. Doctor's update hint now points here.
- Release workflow publishes a source tarball (`korsan-mcp-<tag>.tar.gz`) plus `SHA256SUMS.txt` alongside the extension ZIPs.
- Opt-in weekly update check at server startup (`KORSAN_UPDATE_CHECK=1`, throttled via `~/.korsan-mcp/update-check.json`).
- Duplicate-instance prevention: the bridge leader identifies the connected extension by runtime id and rejects a second instance loaded from a different folder (same-id reloads still reconnect); the rejected instance stops reconnecting instead of stealing the connection. The Windows installer automation likewise refuses to load a second copy next to an existing different-id card and explains the cleanup. `korsan_status` reports duplicate-extension rejections.
- PC HTTP transport also serves the read-only `korsan_status` and `korsan_search` tools (ask/prompt agent tools remain stdio-only).
- Turkish error hints for the Brave/no-extension codes when `KORSAN_LANG=tr` is set.

### Fixed

- Compressed PDF text extraction in the Brave document fallback (latin1 vs windows-1252 byte corruption).

## [2.11.1] - 2026-12-11

### Fixed

- Smoke test timestamp assertion now tolerates small CI runner clock slews (observed flake on windows-latest).

## [2.11.0] - 2026-12-11

### Added

- Duplicate-instance prevention: the bridge leader now identifies the connected extension by runtime id and rejects a second Korsan MCP Bridge loaded from a different folder (same-id reloads still reconnect normally); the rejected instance shows a badge and stops reconnecting instead of stealing the connection. The Windows installer automation likewise refuses to load a second copy next to an existing instance and explains the cleanup. `korsan_status` reports duplicate-extension rejections.
- PC HTTP transport also serves the read-only `korsan_status` and `korsan_search` tools (ask/prompt agent tools remain stdio-only).
- Turkish error hints for the Brave/no-extension codes when `KORSAN_LANG=tr` is set.

### Fixed

- Compressed PDF text extraction in the Brave document fallback (latin1 vs windows-1252 byte corruption).

## [2.10.0] - 2026-12-11

### Added

- Agent-facing, non-MCP assets: root `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` with generated routing blocks, `START_HERE_FOR_AGENTS.md`, a `skills/korsan-mcp/SKILL.md` agent skill, per-client rule files (Cursor, Copilot, Windsurf), `llms.txt` / `llms-full.txt`, and a `server.json` registry draft.
- `korsan-mcp setup doctor` learned `--bundle` (platform/home/thread count), `--check-updates` (latest GitHub release), and machine-readable `next_actions` recovery commands in both JSON and human output.
- `korsan-mcp setup instructions --write <client> [FILE]` installs the routing block into Claude Code/Codex/OpenCode/Cursor/Copilot/Windsurf/Gemini instruction files (marked and idempotent); `--list` shows targets.
- `korsan-mcp call <tool> [json] [--text]` runs any tool from the shell without an MCP client.
- Contributor tooling: `scripts/bump-version.mjs` (one-command version bumps + `--check`), `scripts/check-touchpoints.mjs` (provider registration completeness, in `npm run check`), `scripts/gen-tools-doc.mjs` (`TOOLS.md` generated from live `tools/list`, freshness enforced in `npm test`), `scripts/demo.mjs` (+ps1/sh wrappers) and `scripts/record-demo.*`.
- Docs: examples cookbook (EN/TR prompts), agent playbooks, troubleshooting table, FAQ, trust model, golden evaluation questions, npm-publish preparation, PROVIDER_CHECKLIST, example stdio clients (Python/TypeScript/Go), sanitized example outputs, issue templates, `.env.example`, and VS Code tasks/launch configs. `npm run doctor|demo|inspector` scripts added; `TOOLS.md` and the touchpoint/bump checks run in CI.
- Agent note: no breaking changes; tool defaults, transports, and the file-only PC HTTP surface are unchanged.

## [2.9.0] - 2026-12-11

### Added

- MCP protocol depth: progress notifications for long calls (client `progressToken`), `notifications/cancelled` now stops the running provider call, `resources/list` + `resources/read` (`korsan://status`, `korsan://threads`), `prompts/list`/`prompts/get` templates, and `logging/setLevel`.
- Brave Leo: concurrent asks queue instead of failing busy; multiple images are sent as one labeled contact sheet (Brave reads only one image per turn — verified live); readable PDF text is extracted and inlined like text documents while upload is off; inlined documents are secret-redacted; stale signed tokens get one fresh-token retry and expired conversations remint with a fresh token; results carry entities, event types, and token totals in status.
- `korsan_web` gains `provider: "race"` (first successful answer wins), Brave `verify_citations` (HEAD-checks cited sources), and `both` consensus URLs. Repeated Brave rate-limit errors trip a 60s circuit-breaker cooldown.
- `korsan_search` gains `freshness` (Brave `tf`: pd/pw/pm/py/custom range — verified live), `country`, `safesearch`, `offset`, `extra_snippets`, and a 5-minute in-memory result cache (`fresh: true` bypasses).
- Optional transcripts (`KORSAN_STORE_TRANSCRIPTS=1`) make cross-provider `migrate` carry the previous exchange instead of restarting blind.
- Web answers now instruct the model to treat web content as untrusted data.

## [2.8.0] - 2026-12-11

### Added

- Brave Leo: quote/query_type turns (contextual explain/search, regenerate, elaboration), goggles, per-turn language override, edit-last-turn, optional auto-follow-up, share links on request, research queries/steps and thinking in results, settings caching for follow-up turns, a stream stall timeout with partial answers, bounded enrichment fetching, and 422/5xx recovery.
- Brave Leo text documents are inlined into the prompt automatically while Brave's tapDocumentUpload flag is off; binary documents still fail with `brave_document_disabled`.
- `provider: "auto"` routing and `provider: "both"` fan-out merge for `korsan_web`, plus `migrate: true` thread restarts across web providers.
- Web-UI Brave conversations can be adopted: the extension imports Ask Brave history (brave-sync content script) and `korsan_web`/`korsan_reply` accept the 32-hex conversation id as `thread_id`. Conversation symmetric keys now live in extension storage instead of `threads.json`.
- `korsan_search` returns direct Brave Search results (web/news/images/videos) without an AI answer.
- `korsan_unblock` supports Brave Leo (reloads an open Ask tab), and `korsan_status {probe:true}` reports the live Brave session (paid tier, flags, SERP version). Brave engine status now includes DNR state, country/paid tier, and session cookie names.

### Fixed

- Brave web result URLs that are site-relative (`/go/v1/...` cloaks) are absolutized in citations and search results.

## [2.7.0] - 2026-12-11

### Added

- Add Brave Leo (Ask Brave) as a fifth provider behind `korsan_web` with `provider: "brave"`: sourced answers with follow-up questions, resolved enrichments (web/news/discussions/images/infobox), token usage, one image or document per turn (images resized like the Brave web UI), deep research with `deep: true`, and thread continuation through `korsan_reply`. Document uploads report a clear `brave_document_disabled` error while Brave's `tapDocumentUpload` flag is off for the session, and Brave 429 challenges map to `brave_challenge`/`brave_rate_limited` hints.

## [2.6.0] - 2026-12-10

### Added

- Add `korsan_consult` for short second opinions and source checks, with tool selection instructions for MCP clients.

### Fixed

- Match Hark replies to the current request and report blocked or unverified outcomes separately from provider connectivity.
- Keep Hark chat history out of `korsan_status` and reject unsupported providers in `korsan_unblock`.

## [2.5.0] - 2026-12-10

### Added

- Add shared-folder PC file tools and an optional authenticated Streamable HTTP listener on loopback.
- Add local diagnostic jobs and opt-in desktop tools for Windows, macOS, and Linux.

### Changed

- Run the initial bridge check alongside client configuration during agent setup.

### Fixed

- Upgrade older installs when running the default agent installer. Reuse current installs without downloading the source archive.

## [2.4.1] - 2026-12-09

### Added

- Detect the active MCP client in agent setup and return setup actions in one JSON result.

### Changed

- Speed up Windows setup by reusing matching local installations and running browser setup in one PowerShell process.

### Fixed

- Focus the selected browser and reload outdated Chromium extensions by ID.
- Report installed, bridge, and extension versions and identify when the client needs a restart.

## [2.3.2] - 2026-12-09

### Changed

- Reuse installed files when the archive server confirms the source is unchanged.
- Verify the browser connection during quick setup.

### Fixed

- Improve Windows automation for browser focus, extension controls, and the native file chooser.
- Reuse an already connected extension when setup verifies it in the selected Chromium profile.

## [2.3.1] - 2026-12-09

### Fixed

- Select an open browser window during quick setup and load the extension in its existing profile on Windows.
- Show the remaining browser action and exact extension path when desktop automation needs help.

### Added

- Install just the browser extension with `setup extension --install`.
- Recognize 80 Chromium and Firefox browser profiles and detect compatible unlisted forks by engine.

## [2.3.0] - 2026-12-09

### Added

- Run installation, client configuration, and extension setup with one quick command. Detect the default browser or select a Chromium or Firefox derivative by name or application path.
- Show the running bridge version and connected extension version and family in `setup doctor --json`.
- Add commands for agents to find the installed extension and open the selected browser's extension setup page.

### Changed

- Update the existing Korsan entry in OpenCode configurations that contain both legacy and native MCP entries.
- Explain the four providers in the two short READMEs.
- Start each README with a copyable prompt for a local AI agent and move detailed instructions into separate guides.

## [2.2.0] - 2026-12-09

### Added

- Configure supported MCP clients, open Chrome's extension page, and copy the extension folder path from the Windows installer.
- Include the UTC response time in Google AI Mode results as `retrieved_at`.
- Print reusable tool selection guidance with `setup instructions`.

### Changed

- Guide MCP clients to use `korsan_web` for current facts and text descriptions of local images through the existing Google AI Mode engine.
- Ask Google AI Mode for relevant source dates on time-sensitive questions, including follow-ups.

## [2.1.2] - 2026-12-09

### Changed

- Keep the language, research depth, and HTML setting across Google AI Mode follow-ups.
- Add numbered references and source titles to web answers, with an option for compact output.

### Fixed

- Preserve answer content following inline source cards and line breaks.

## [2.1.1] - 2026-12-09

### Added

- Generate and install local MCP client configurations with one setup command.
- Check the local bridge and browser extension connection with `setup doctor`.
- Package the Chrome and Firefox add-ons as GitHub release ZIPs.

### Changed

- Use the same client setup on Windows, Linux, and macOS.
- Stage installations on the destination drive and print the extension and launcher paths without an interactive menu.

### Fixed

- Connect directly to the local bridge when the MCP client uses an HTTP proxy.
- Retry bridge startup after a temporary port conflict.
- Start the Firefox background page with the browser's extension APIs.
- Keep one browser connection during startup and reject pending requests promptly when it disconnects.
- Transfer images up to the documented 20 MB limit and enforce that limit on the received image.
- Keep Google AI Mode threads on their provider and include attachments on follow-up calls.

## [2.0.0] - 2026-12-04

### Added

- Unified MCP server and Chrome extension bridge for Claude, Qwen, Hark, and Google AI Mode.
- `korsan_prompt` for planning, review, decisions, and code generation with automatic Claude-to-Qwen fallback.
- `korsan_reply` for continuing provider-aware threads.
- `korsan_web` for current web answers, citations, and image-aware lookups through Google AI Mode.
- `korsan_agent` for delegating browser/VM tasks to Hark.
- `korsan_image` for returning local or remote images as MCP image content.
- `korsan_status`, `korsan_models`, `korsan_unblock`, and `korsan_stop` operational tools.
- Local file context and attachment support with size limits and secret-file protections.
- Install/uninstall scripts for Windows, Linux, and macOS.
- Experimental Firefox build scripts.

[2.13.0]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.13.0
[2.12.0]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.12.0
[2.11.1]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.11.1
[2.11.0]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.11.0
[2.10.0]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.10.0
[2.9.0]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.9.0
[2.8.0]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.8.0
[2.7.0]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.7.0
[2.6.0]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.6.0
[2.5.0]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.5.0
[2.4.1]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.4.1
[2.3.2]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.3.2
[2.3.1]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.3.1
[2.3.0]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.3.0
[2.2.0]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.2.0
[2.1.2]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.1.2
[2.1.1]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.1.1
[2.0.0]: https://github.com/KorsanProject/KorsanMCP/releases/tag/v2.0.0
