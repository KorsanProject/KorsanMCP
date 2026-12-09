import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { renderClient, runSetup, writeClientConfig } from "../mcp/setup.mjs";

const server = fileURLToPath(new URL("../mcp/server.mjs", import.meta.url));

async function configFile(context, name = "mcp.json") {
  const dir = await mkdtemp(path.join(os.tmpdir(), "korsan-setup-"));
  context.after(() => rm(dir, { recursive: true, force: true }));
  return path.join(dir, name);
}

test("setup generates commands for standard, editor, OpenCode, and Codex configurations", () => {
  for (const client of ["generic", "claude-desktop", "claude-code", "copilot", "cursor", "gemini", "kiro", "windsurf", "lm-studio", "cline", "roo"]) {
    const entry = JSON.parse(renderClient(client)).mcpServers.korsan;
    assert.equal(entry.command, process.execPath);
    assert.deepEqual(entry.args, [server]);
  }
  assert.equal(JSON.parse(renderClient("copilot")).mcpServers.korsan.type, "stdio");
  assert.equal(JSON.parse(renderClient("vscode")).servers.korsan.type, "stdio");
  const legacy = JSON.parse(renderClient("opencode-v1")).mcp.korsan;
  assert.deepEqual(legacy.command, [process.execPath, server]);
  const opencode = JSON.parse(renderClient("opencode")).mcp.servers.korsan;
  assert.deepEqual(opencode.command, [process.execPath, server]);
  assert.equal(opencode.protocol, "legacy");
  for (const client of ["codex", "grok"]) {
    assert.ok(renderClient(client).startsWith(
      "[mcp_servers.korsan]\ncommand = " + JSON.stringify(process.execPath) + "\nargs = " + JSON.stringify([server]),
    ));
  }
  assert.throws(() => renderClient("missing-client"), /Unknown client/);
});

test("setup instructions prints the web and image routing rules", async (context) => {
  const log = context.mock.method(console, "log", () => {});
  assert.equal(await runSetup(["instructions"]), 0);
  assert.equal(log.mock.callCount(), 1);
  const [instructions] = log.mock.calls[0].arguments;
  assert.match(instructions, /^## KorsanMCP/);
  assert.match(instructions, /korsan_web.*current facts/);
  assert.match(instructions, /local file paths in `images`/);
  assert.match(instructions, /include_html: false/);
});

test("setup extension reports the exact folder and manifest for the browser chooser", async (context) => {
  const log = context.mock.method(console, "log", () => {});
  assert.equal(await runSetup(["extension", "--json"]), 0);
  assert.equal(log.mock.callCount(), 1);
  const [output] = log.mock.calls[0].arguments;
  const plan = JSON.parse(output);
  const directory = path.join(path.dirname(server), "..", "extension");
  assert.equal(plan.directory, directory);
  assert.equal(plan.manifest, path.join(directory, "manifest.json"));
  assert.equal(plan.page, "chrome://extensions/");
  const manifest = JSON.parse(await readFile(plan.manifest, "utf8"));
  assert.equal(plan.name, manifest.name);
});

test("setup merges a client config, backs up the original, and is idempotent", async (context) => {
  const file = await configFile(context, "profile with spaces.json");
  const original = {
    custom: { setting: true },
    mcpServers: {
      existing: { command: "existing-server" },
      korsan: { type: "stdio", command: "old-korsan", env: { CUSTOM: "keep" }, tools: ["korsan_status"] },
    },
  };
  const bytes = "\uFEFF" + JSON.stringify(original);
  await writeFile(file, bytes);
  const first = await writeClientConfig("copilot", file);
  assert.equal(first.changed, true);
  assert.equal(await readFile(first.backup, "utf8"), bytes);

  const config = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(config.custom, original.custom);
  assert.deepEqual(config.mcpServers.existing, original.mcpServers.existing);
  const entry = config.mcpServers.korsan;
  assert.equal(entry.command, process.execPath);
  assert.deepEqual(entry.args, [server]);
  assert.equal(entry.env.CUSTOM, "keep");
  assert.deepEqual(entry.tools, ["korsan_status"]);
  assert.deepEqual(await writeClientConfig("copilot", file), { file: first.file, changed: false, backup: null });
});

test("setup creates a new configuration without a backup", async (context) => {
  const file = path.join(path.dirname(await configFile(context)), "workspace", ".vscode", "mcp.json");
  const result = await writeClientConfig("vscode", file);
  assert.equal(result.changed, true);
  assert.equal(result.backup, null);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), JSON.parse(renderClient("vscode")));
});

test("setup leaves malformed configs and incompatible OpenCode entries intact", async (context) => {
  const file = await configFile(context, "opencode.jsonc");
  const commented = '{\n  // preserve me\n  "mcp": {}\n}\n';
  await writeFile(file, commented);
  await assert.rejects(writeClientConfig("opencode", file), /Could not parse/);
  assert.equal(await readFile(file, "utf8"), commented);

  const oldConfig = renderClient("opencode-v1");
  await writeFile(file, oldConfig);
  await assert.rejects(writeClientConfig("opencode", file), /other dialect/);
  assert.equal(await readFile(file, "utf8"), oldConfig);
});

test("setup preserves an existing remote connection with the same name", async (context) => {
  const file = await configFile(context);
  const remote = JSON.stringify({ mcpServers: { korsan: { type: "http", url: "https://example.com/mcp" } } });
  await writeFile(file, remote);
  await assert.rejects(writeClientConfig("cursor", file), /different transport/);
  assert.equal(await readFile(file, "utf8"), remote);
});

test("setup preserves OpenCode V2 MCP settings when creating the server list", async (context) => {
  const file = await configFile(context, "opencode.json");
  const timeout = { catalog: 16000, execution: 40000 };
  await writeFile(file, JSON.stringify({ mcp: { timeout } }));
  await writeClientConfig("opencode", file);
  const settings = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(settings.mcp.timeout, timeout);
  assert.deepEqual(settings.mcp.servers, JSON.parse(renderClient("opencode")).mcp.servers);
});
