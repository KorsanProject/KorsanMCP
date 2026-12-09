# Contributing to KorsanMCP

Thanks for your interest in contributing.

## Before you start

- For bugs, include reproduction steps, logs, OS, Node version, Chrome/Firefox version, and the affected provider.
- For security issues, do **not** open a public issue. See [SECURITY.md](SECURITY.md).
- For larger changes, open an issue first so the approach can be discussed.

## Development setup

Requirements:

- Node.js 20+
- Chrome for the main extension flow
- Firefox only if you are working on the experimental Firefox build

Clone the repository and run the checks:

```sh
npm run check
npm test
```

## Project layout

- `mcp/` — MCP server and bridge/runtime helpers.
- `extension/` — Chrome extension (Manifest V3).
- `shared/` — shared protocol/contracts/prompt code.
- `scripts/` — install, uninstall, and Firefox build scripts.
- `test/` — smoke tests.

## Making changes

- Keep changes focused and compatible with the existing tool contracts.
- Preserve the local-only bridge model: no API keys, no cookie export, no remote backend.
- Do not commit secrets, private tokens, or personal session data.
- Update `README.md` and `README.tr.md` when user-facing behavior changes.
- Add or update tests when changing protocol, tool behavior, or extension bridge behavior.

## Validation

Before opening a PR, run:

```sh
npm run check
npm test
```

If you changed Firefox packaging, also rebuild it:

```sh
sh scripts/build-firefox.sh
# Windows:
# powershell -ExecutionPolicy Bypass -File scripts/build-firefox.ps1
```

## Browser extension releases

Update the version in `package.json`, `shared/protocol.mjs`, both extension manifests, and both installer scripts before tagging the release. Update the changelog for the same version.

Run `pwsh -File scripts/package-extensions.ps1` to build the Chrome and Firefox ZIPs in `dist/extensions`. Pushing a version tag runs the tests and attaches the two extension ZIPs to the GitHub release. GitHub adds its source archive links automatically.

## Pull requests

- Describe the problem, the fix, and any user-visible behavior change.
- Include verification steps or test output.
- Keep commit/PR scope reviewable.
