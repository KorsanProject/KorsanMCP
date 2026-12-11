# Adding a provider — touchpoint checklist

Every engine touches the same places. Missing one usually fails silently (bridge "engine not loaded", empty status, or docs drift). `node scripts/check-touchpoints.mjs` verifies the mechanical items in CI.

## Extension

- [ ] `extension/engines/<id>.js` — engine with `self.<Name>Engine = { ask, status, stop, ... }`, unique top-level names (all engines share one scope; prefix everything), busy/stop handling, coded errors.
- [ ] `extension/manifest.json` — host permission for the provider domain.
- [ ] `extension/manifest.firefox.json` — host permission **and** `<id>.js` in `background.scripts` (order: browser-api, sse, engines…, bridge, service_worker).
- [ ] `extension/service_worker.js` — add the engine file to `importScripts` in the same position.
- [ ] `extension/bridge.js` — `ENGINES` entry + `OPS` allowlist.
- [ ] If the provider needs page-world capture: content scripts in both manifests.

## Server & shared

- [ ] `shared/protocol.mjs` — `PROVIDERS` entry + `MODELS` entry (bump VERSION via `scripts/bump-version.mjs`).
- [ ] `mcp/lib/providers.mjs` — `PROVIDER_INFO` (caps, model, role) + `HINTS` for any new error codes.
- [ ] `mcp/lib/files.mjs` — `shapeAttachments` branch if the engine takes attachments.
- [ ] `mcp/server.mjs` — routing (prompt order / runWeb / runAgent as applicable), tool schema enums, `korsan_stop` provider list, thread record fields (provider-specific continuation state belongs in extension storage where possible).
- [ ] `mcp/lib/bridge.mjs` only if the transport changes (progress forwarding already exists).

## Docs & release

- [ ] `README.md` + `README.tr.md` — one bullet.
- [ ] `docs/guide.md` + `docs/guide.tr.md` — features, requirements, tools table, limitations.
- [ ] `CHANGELOG.md` — entry under the new version.
- [ ] Version bump via `node scripts/bump-version.mjs <x.y.z>` (package/protocol/manifests/installers/server.json).
- [ ] Tests: engine sandbox check + fake-extension stub + server routing check in `test/smoke.mjs`; regenerate `TOOLS.md` (`node scripts/gen-tools-doc.mjs`) if tool surface changed.

## Verify

```sh
npm run check   # includes scripts/check-touchpoints.mjs and bump --check
npm test        # includes TOOLS.md freshness check
```
