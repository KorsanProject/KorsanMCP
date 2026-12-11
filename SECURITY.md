# Security Policy

## Supported version

Security fixes are provided for the latest released version of KorsanMCP.

| Version | Supported |
| --- | --- |
| 2.x | Yes |
| < 2.0 | No |

## Reporting a vulnerability

Please report security vulnerabilities privately through GitHub Security Advisories:

- https://github.com/KorsanProject/KorsanMCP/security/advisories/new

If private advisories are unavailable, open a minimal issue without exploit details and ask for a private contact channel.

## What to include

- A clear description of the issue and impact.
- Reproduction steps or a proof of concept.
- Affected version, OS, Node.js version, and browser version.
- Any suggested mitigation, if you have one.

## Scope notes

KorsanMCP runs locally and bridges MCP clients to signed-in browser sessions. Reports are especially useful for:

- credential/token/session leakage;
- unsafe file handling or path traversal;
- command execution or arbitrary file access bugs;
- extension permission or origin-boundary issues;
- malicious content escaping into tool output in unsafe ways;
- Ask Brave import sync (`brave-sync.js`): with Brave Leo enabled, the extension copies the web UI's `app.tapConversations` and `app.conversationKeys` localStorage entries (conversation ids, queries, symmetric keys) from `search.brave.com/ask` into extension storage so those conversations can be resumed over MCP. Disable it by setting `braveSyncDisabled` to `true` in the extension's local storage.

Please do not include real user secrets, cookies, or private session data in reports.
