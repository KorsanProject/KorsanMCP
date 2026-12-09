import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { EventEmitter } from "node:events";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { BROWSERS, EXTENSION_DIR, extensionPlan, pickOpenBrowser, selectBrowser } from "../mcp/lib/browser-setup.mjs";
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
  assert.equal(await runSetup(["extension", "--browser", "chrome", "--json"]), 0);
  assert.equal(log.mock.callCount(), 1);
  const [output] = log.mock.calls[0].arguments;
  const plan = JSON.parse(output);
  const directory = path.join(path.dirname(server), "..", "extension");
  assert.equal(plan.directory, directory);
  assert.equal(plan.manifest, path.join(directory, "manifest.json"));
  assert.equal(plan.page, "chrome://extensions/");
  const manifest = JSON.parse(await readFile(plan.manifest, "utf8"));
  assert.equal(plan.name, manifest.name);
  assert.equal(plan.version, manifest.version);
  if (process.platform === "win32") assert.match(plan.extension_id, /^[a-p]{32}$/);
  assert.equal(plan.family, "chromium");
  assert.equal(plan.select, plan.directory);
});

test("setup uses the extension family for named browsers and custom executables", async (context) => {
  const root = path.dirname(await configFile(context));
  const source = path.join(root, "extension");
  await cp(EXTENSION_DIR, source, { recursive: true });
  const executable = path.join(root, "Custom Browser");
  const [zen, waterfox, helium, custom] = await Promise.all([
    selectBrowser("zen"), selectBrowser("waterfox"), selectBrowser("helium"), selectBrowser("chromium", executable),
  ]);
  const plans = await Promise.all([zen, waterfox, helium, custom].map((browser) => extensionPlan(browser, source)));
  for (const plan of plans.slice(0, 2)) {
    assert.equal(plan.family, "firefox");
    assert.equal(plan.select, path.join(root, "extension-firefox", "manifest.json"));
    assert.equal(plan.temporary, true);
    const manifest = JSON.parse(await readFile(plan.manifest, "utf8"));
    assert.ok(manifest.browser_specific_settings.gecko.id);
    assert.ok(manifest.background.scripts.includes("service_worker.js"));
  }
  for (const plan of plans.slice(2)) {
    assert.equal(plan.family, "chromium");
    assert.equal(plan.select, source);
    assert.equal(plan.temporary, false);
  }
  assert.equal(plans[2].page, "helium://extensions/");
  assert.equal(custom.executable, executable);
});

test("setup selects the foreground browser and recognizes branded forks", async (context) => {
  const root = path.dirname(await configFile(context));
  const zen = { executable: path.join(root, "Zen Browser", "zen.exe"), product: "Zen Browser", pid: 7, window: "71" };
  const chrome = { executable: path.join(root, "Google", "Chrome", "Application", "chrome.exe"), product: "Google Chrome", pid: 8, window: "81", foreground: true };
  const helium = { executable: path.join(root, "imput", "Helium", "Application", "chrome.exe"), product: "Chromium", pid: 9, window: "91" };
  const secure = { executable: path.join(root, "360se.exe"), product: "360\u5b89\u5168\u6d4f\u89c8\u5668", pid: 10, window: "101" };
  assert.equal((await pickOpenBrowser([zen, chrome])).id, "chrome");
  assert.equal((await pickOpenBrowser([chrome, zen], BROWSERS.get("zen"))).window, "71");
  assert.equal((await pickOpenBrowser([zen, helium], BROWSERS.get("chromium"))).id, "helium");
  assert.equal((await pickOpenBrowser([secure])).page, "se://extensions/");
  assert.equal(await pickOpenBrowser([chrome], BROWSERS.get("firefox")), null);
  assert.equal(await pickOpenBrowser([]), null);
  for (const id of ["comet", "browseros", "catsxp", "ecosia", "ulaa", "wavebox", "samsung", "ghost-browser", "360-extreme"]) assert.equal(BROWSERS.get(id).family, "chromium");
  for (const id of ["glide", "r3dfox", "mercury"]) assert.equal(BROWSERS.get(id).family, "firefox");
});

test("setup detects an unlisted Gecko fork and accepts an explicit executable for an open window", async (context) => {
  const root = path.dirname(await configFile(context));
  const executable = path.join(root, "quiet-browser.exe");
  const window = { executable, product: "Quiet Browser", pid: 1, window: "11" };
  await writeFile(path.join(root, "libxul.so"), "");
  assert.equal((await pickOpenBrowser([window])).family, "firefox");
  assert.equal((await pickOpenBrowser([window], BROWSERS.get("firefox"), executable)).name, "Quiet Browser");
  assert.equal(await pickOpenBrowser([window], BROWSERS.get("firefox"), path.join(root, "closed-browser.exe")), null);
  assert.equal(await pickOpenBrowser([{ ...window, product: "Thunderbird" }]), null);
});

test("extension-only setup targets the open window and reports a pending chooser", { skip: process.platform !== "win32" }, async (context) => {
  const root = path.dirname(await configFile(context));
  const configDir = path.join(root, "opencode");
  const config = path.join(configDir, "opencode.json");
  await mkdir(configDir);
  const original = '{"mcp":{"servers":{}}}\n';
  await writeFile(config, original);
  const log = context.mock.method(console, "log", () => {});
  const error = context.mock.method(console, "error", () => {});
  const previousConfigHome = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = root;
  let setup;
  try { setup = await import("../mcp/setup.mjs?test-browser-install"); }
  finally {
    if (previousConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previousConfigHome;
  }

  let windows = [{ executable: path.join(root, "chrome.exe"), product: "Google Chrome", window: "12", pid: 34, foreground: true }];
  let status = { status: "loaded", action: "" };
  let blocked = false;
  let family = "chromium";
  const manifest = JSON.parse(await readFile(path.join(EXTENSION_DIR, "manifest.json"), "utf8"));
  context.mock.method(http, "get", (options, callback) => {
    const request = new EventEmitter();
    request.destroy = () => {};
    const response = Object.assign(new EventEmitter(), { statusCode: 200, setEncoding() {} });
    queueMicrotask(() => {
      callback(response);
      response.emit("data", JSON.stringify({
        ok: true, name: "korsan-mcp-bridge", extension: true, extensionFamily: family, extensionVersion: manifest.version,
      }));
      response.emit("end");
    });
    return request;
  });
  const exec = context.mock.method(childProcess, "execFile", (command, args, options, callback) => {
    if (blocked) throw Object.assign(new Error("spawn EPERM"), { code: "EPERM" });
    const response = args.includes("list") ? windows : status;
    queueMicrotask(() => callback(null, JSON.stringify(response), ""));
  });
  syncBuiltinESMExports();
  context.after(() => { context.mock.restoreAll(); syncBuiltinESMExports(); });

  assert.equal(await setup.runSetup(["extension", "--install"]), 0);
  assert.match(log.mock.calls.at(-1).arguments[0], /^Connection verified/);
  const calls = exec.mock.calls.map((call) => call.arguments.slice(0, 2));
  const [[finder, finderArgs], [helper, helperArgs]] = calls;
  assert.equal(calls.length, 2);
  assert.equal(finder, "powershell.exe");
  assert.deepEqual(finderArgs.slice(-2), ["-Mode", "list"]);
  assert.equal(helper, finder);
  assert.deepEqual(helperArgs.slice(-14), ["-Mode", "install", "-Window", "12", "-BrowserProcess", "34", "-Page", "chrome://extensions/", "-Selection", EXTENSION_DIR, "-Family", "chromium", "-ExtensionName", "Korsan MCP Bridge"]);

  status = { status: "needs-input", action: "select" };
  assert.equal(await setup.runSetup(["extension", "--install"]), 1);
  assert.equal(log.mock.calls.at(-1).arguments[0], "Browser setup pending. In the open Google Chrome window, select " + EXTENSION_DIR + " in the file chooser.");
  windows = [];
  assert.equal(await setup.runSetup(["extension", "--install"]), 1);
  assert.match(error.mock.calls.at(-1).arguments[0], /Browser setup pending/);
  assert.equal(exec.mock.callCount(), 5);
  assert.equal(await readFile(config, "utf8"), original);
  blocked = true;
  assert.equal(await setup.runSetup(["quick", "opencode"]), 0);
  assert.match(error.mock.calls.at(-1).arguments[0], /Browser setup pending/);
  const updated = JSON.parse(await readFile(config, "utf8"));
  assert.deepEqual(updated.mcp.servers.korsan.command, [process.execPath, server]);

  blocked = false;
  windows = [{ executable: path.join(root, "chrome.exe"), product: "Google Chrome", window: "12", pid: 34, foreground: true }];
  status = { status: "already-loaded", action: "" };
  const plan = await extensionPlan(BROWSERS.get("chrome"));
  assert.equal(await setup.runSetup(["quick", "opencode", "--unchanged"]), 0);
  const reuseArgs = exec.mock.calls.at(-1).arguments[1];
  assert.deepEqual(reuseArgs.slice(-4), ["-ExistingId", plan.extension_id, "-ExtensionVersion", manifest.version]);
  assert.match(log.mock.calls.at(-2).arguments[0], /already loaded in Google Chrome/);
  assert.match(log.mock.calls.at(-1).arguments[0], /^Connection verified/);

  family = "firefox";
  status = { status: "needs-input", action: "select" };
  assert.equal(await setup.runSetup(["quick", "opencode", "--unchanged"]), 0);
  assert.ok(!exec.mock.calls.at(-1).arguments[1].includes("-ExistingId"));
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

  const nativeConfig = renderClient("opencode");
  await writeFile(file, nativeConfig);
  await assert.rejects(writeClientConfig("opencode-v1", file), /OpenCode V2 server settings/);
  assert.equal(await readFile(file, "utf8"), nativeConfig);
});

test("setup updates Korsan in a mixed OpenCode config without moving other servers", async (context) => {
  const file = await configFile(context, "opencode.json");
  const mixed = {
    mcp: {
      korsan: { type: "local", command: ["old-launcher"], enabled: true },
      other: { type: "local", command: ["keep-launcher"] },
      servers: { parallel: { type: "remote", url: "https://example.com/mcp" } },
    },
  };
  const original = JSON.stringify(mixed);
  await writeFile(file, original);
  const result = await writeClientConfig("opencode", file);
  assert.equal(await readFile(result.backup, "utf8"), original);
  const config = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(config.mcp.korsan, { type: "local", command: [process.execPath, server], enabled: true });
  assert.deepEqual(config.mcp.other, mixed.mcp.other);
  assert.deepEqual(config.mcp.servers, mixed.mcp.servers);
  assert.equal((await writeClientConfig("opencode", file)).changed, false);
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
