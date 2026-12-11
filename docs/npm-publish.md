# Publishing to npm (preparation checklist)

KorsanMCP is currently distributed via the installers in INSTALL.md. This page prepares an optional npm package named `korsan-mcp` without changing the default install path. **Publishing itself needs the maintainer's npm account** and is deliberately not automated in CI.

## Already prepared in the repo

- `package.json` has a `files` allowlist and `prepublishOnly` (`npm run check && npm test`), so `npm publish --dry-run` shows exactly what would ship.
- `bin` entry `korsan-mcp` → `mcp/server.mjs`; the Windows launcher `korsan-mcp.cmd` is included in `files`.
- Version strings move together via `node scripts/bump-version.mjs <x.y.z>` (and `--check` in `npm run check`).

## Manual publish steps (maintainer)

1. `npm login` with an account that owns the `korsan-mcp` name (check availability first: `npm view korsan-mcp`).
2. `node scripts/bump-version.mjs <next-version>` and add the CHANGELOG entry.
3. `npm publish --dry-run` — verify the tarball contains `mcp/`, `shared/`, `extension/`, `bin/`, `scripts/`, `test/`, docs and **no** local artifacts (`.env`, threads, caches).
4. Install from the tarball in a clean folder and run `npx korsan-mcp setup doctor --json` as a smoke test.
5. `npm publish`, then create the matching GitHub tag `v<version>` (release workflow attaches extension ZIPs).
6. Update `server.json` package version (the bump script does this) before submitting to the MCP registry. The registry workflow (`.github/workflows/publish-mcp-registry.yml`) checks `npm view korsan-mcp@<version>` at publish time: while the npm package does not exist it publishes a source-only entry, and once it exists the entry keeps its `packages` block automatically. If you publish to npm after the tag workflow already ran, re-run it manually (`workflow_dispatch` with the tag) so the registry entry gains the npm package.

## Notes

- The extension still installs by loading the bundled `extension/` folder unpacked; npm is only a distribution channel for the server.
- Never publish with local `.env` values, `threads.json`, or browser profile data present — `files` allowlist plus a clean checkout makes this structural, not habitual.
