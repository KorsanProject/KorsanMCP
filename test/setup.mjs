import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { EventEmitter } from "node:events";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { BROWSERS, EXTENSION_DIR, extensionPlan, pickOpenBrowser, selectBrowser } from "../mcp/lib/browser-setup.mjs";
import { renderClient, runSetup, writeClientConfig } from "../mcp/setup.mjs";
import { compareVersions, detectInstallMode, parseChecksums, parseTagVersion, performAppUpdate, selectReleaseAssets } from "../mcp/lib/update.mjs";
import { VERSION } from "../shared/protocol.mjs";

process.env.KORSAN_NO_WINDOW_CACHE = "1";

const server = fileURLToPath(new URL("../mcp/server.mjs", import.meta.url));

async function configFile(context, name = "mcp.json") {
  const dir = await mkdtemp(path.join(os.tmpdir(), "korsan-setup-"));
  context.after(() => rm(dir, { recursive: true, force: true }));
  return path.join(dir, name);
}

function mockBridgeHealth(context, getHealth) {
  return context.mock.method(http, "get", (options, callback) => {
    const request = new EventEmitter();
    request.destroy = () => {};
    const health = getHealth();
    queueMicrotask(() => {
      if (!health) {
        request.emit("error", new Error("Bridge unavailable"));
        return;
      }
      const response = Object.assign(new EventEmitter(), { statusCode: 200, setEncoding() {} });
      callback(response);
      response.emit("data", JSON.stringify({ ok: true, name: "korsan-mcp-bridge", ...health }));
      response.emit("end");
    });
    return request;
  });
}

test("standalone agent installers require the current package release", async () => {
  const [windows, posix, metadata] = await Promise.all(["scripts/install.ps1", "scripts/install.sh", "package.json"]
    .map(file => readFile(new URL("../" + file, import.meta.url), "utf8")));
  assert.equal(windows.match(/^\$agentRelease = \[version\]"([^"]+)"$/m)?.[1], VERSION);
  assert.equal(posix.match(/^AGENT_RELEASE="([^"]+)"$/m)?.[1], VERSION);
  assert.equal(JSON.parse(metadata).version, VERSION);
});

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

test("setup instructions prints the tool routing rules for client instruction files", async (context) => {
  const log = context.mock.method(console, "log", () => {});
  assert.equal(await runSetup(["instructions"]), 0);
  assert.equal(log.mock.callCount(), 1);
  const [instructions] = log.mock.calls[0].arguments;
  assert.match(instructions, /^## KorsanMCP/);
  assert.match(instructions, /korsan_web.*current facts/);
  assert.match(instructions, /local file paths in `images`/);
  assert.match(instructions, /include_html: false/);
  assert.match(instructions, /error persists.*korsan_consult/);
  assert.match(instructions, /pc_list_files.*pc_read_file/);
});

test("setup instructions --write installs an idempotent marked block", async (context) => {
  context.mock.method(console, "log", () => {});
  context.mock.method(console, "error", () => {});
  const file = await configFile(context, "CLAUDE.md");
  assert.equal(await runSetup(["instructions", "--write", "claude-code", file]), 0);
  const first = await readFile(file, "utf8");
  assert.match(first, /<!-- korsan-mcp:start -->/);
  assert.match(first, /## KorsanMCP tool routing/);
  assert.equal(await runSetup(["instructions", "--write", "claude-code", file]), 0);
  const second = await readFile(file, "utf8");
  assert.equal(second, first);
  assert.equal(second.match(/korsan-mcp:start/g).length, 1);
  assert.equal(await runSetup(["instructions", "--write", "nope", file]), 1);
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

test("Windows setup targets the requested browser and reports extension reload and chooser results", { skip: process.platform !== "win32" }, async (context) => {
  const root = path.dirname(await configFile(context));
  const configDir = path.join(root, "opencode");
  const config = path.join(configDir, "opencode.json");
  await mkdir(configDir);
  const original = '{"mcp":{"servers":{}}}\n';
  await writeFile(config, original);
  const log = context.mock.method(console, "log", () => {});
  const error = context.mock.method(console, "error", () => {});
  const output = () => log.mock.calls.map((call) => call.arguments[0]).join("\n");
  const previousConfigHome = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = root;
  let setup;
  try { setup = await import("../mcp/setup.mjs?test-browser-install"); }
  finally {
    if (previousConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previousConfigHome;
  }

  const chrome = { executable: path.join(root, "chrome.exe"), product: "Google Chrome", window: "12", pid: 34 };
  const terminal = { executable: path.join(root, "WindowsTerminal.exe"), product: "Windows Terminal", window: "56", pid: 78, foreground: true };
  let windows = [terminal, chrome];
  let status = { status: "loaded", action: "" };
  let blocked = false;
  let health = null;
  const plan = await extensionPlan(BROWSERS.get("chrome"));
  const requests = [];
  const readHealth = mockBridgeHealth(context, () => health);
  const exec = context.mock.method(childProcess, "execFile", (command, args, options, callback) => {
    if (blocked) throw Object.assign(new Error("spawn EPERM"), { code: "EPERM" });
    const stdout = new PassThrough();
    const list = JSON.stringify(windows) + "\r\n";
    let input = "";
    const stdin = new Writable({
      write(chunk, encoding, done) { input += chunk.toString(); done(); },
      final(done) {
        requests.push(input ? JSON.parse(input) : null);
        const response = input ? JSON.stringify(status) + "\r\n" : "";
        stdout.end(response);
        done();
        callback(null, list + response, "");
      },
    });
    queueMicrotask(() => {
      stdout.write(list.slice(0, 5));
      stdout.write(list.slice(5));
    });
    return { stdin, stdout };
  });
  syncBuiltinESMExports();
  context.after(() => { context.mock.restoreAll(); syncBuiltinESMExports(); });

  assert.equal(await setup.runSetup(["extension", "--install", "--browser", "chrome"]), 0);
  assert.match(output(), /Korsan MCP Bridge loaded in Google Chrome/);
  assert.match(output(), /Start a fresh MCP client session/);
  assert.equal(exec.mock.callCount(), 1);
  const [helper, helperArgs] = exec.mock.calls[0].arguments;
  assert.equal(helper, "powershell.exe");
  assert.deepEqual(helperArgs.slice(-3), ["-Mode", "install", "-PickWindow"]);
  assert.deepEqual(requests[0], {
    window: "12", pid: 34, page: "chrome://extensions/", selection: EXTENSION_DIR, family: "chromium",
    name: "Korsan MCP Bridge", extensionId: plan.extension_id, version: plan.version,
  });

  log.mock.resetCalls();
  status = { status: "needs-input", action: "select" };
  assert.equal(await setup.runSetup(["extension", "--install"]), 1);
  assert.ok(output().includes("Browser setup pending. In the open Google Chrome window, select " + EXTENSION_DIR + " in the file chooser."));

  log.mock.resetCalls();
  status = { status: "needs-input", action: "reload" };
  assert.equal(await setup.runSetup(["extension", "--install"]), 1);
  assert.match(output(), /Browser setup pending.*click Reload on the Korsan MCP Bridge card/);
  assert.ok(output().includes(plan.extension_id));
  assert.doesNotMatch(output(), /Load unpacked/);

  windows = [];
  assert.equal(await setup.runSetup(["extension", "--install"]), 1);
  assert.match(error.mock.calls.at(-1).arguments[0], /Browser setup pending/);
  assert.equal(exec.mock.callCount(), 4);
  assert.equal(requests.at(-1), null);
  assert.equal(await setup.runSetup(["quick", "opencode", "--browser", "missing-browser"]), 1);
  assert.match(error.mock.calls.at(-1).arguments[0], /Unknown browser missing-browser/);
  assert.equal(exec.mock.callCount(), 4);
  assert.equal(await readFile(config, "utf8"), original);
  blocked = true;
  assert.equal(await setup.runSetup(["quick", "opencode"]), 0);
  assert.match(error.mock.calls.at(-1).arguments[0], /Browser setup pending/);
  const updated = JSON.parse(await readFile(config, "utf8"));
  assert.deepEqual(updated.mcp.servers.korsan.command, [process.execPath, server]);

  blocked = false;
  windows = [terminal, chrome];
  log.mock.resetCalls();
  status = { status: "reloaded", action: "" };
  health = { serverVersion: "2.3.0", extension: true, extensionFamily: "chromium", extensionVersion: plan.version };
  assert.equal(await setup.runSetup(["quick", "opencode"]), 0);
  assert.equal(requests.at(-1).extensionId, plan.extension_id);
  assert.equal(requests.at(-1).version, plan.version);
  assert.match(output(), /Already configured/);
  assert.ok(output().includes("reloaded in Google Chrome (version " + plan.version + ")"));
  assert.match(output(), /Connection verified/);
  assert.ok(output().includes("Installed version " + VERSION + ", running bridge version 2.3.0, connected extension version " + plan.version));
  assert.match(output(), /Start a fresh OpenCode session/);

  log.mock.resetCalls();
  status = { status: "already-loaded", action: "" };
  health.serverVersion = VERSION;
  assert.equal(await setup.runSetup(["quick", "opencode", "--unchanged"]), 0);
  assert.equal(requests.at(-1).extensionId, plan.extension_id);
  assert.equal(requests.at(-1).version, plan.version);
  assert.match(output(), /already loaded in Google Chrome/);
  assert.match(output(), /Connection verified/);
  assert.doesNotMatch(output(), /Start a fresh/);

  status = { status: "opened", action: "developer" };
  assert.equal(await setup.runSetup(["extension", "--open", "--browser", "chrome"]), 0);
  assert.deepEqual(exec.mock.calls.at(-1).arguments[1].slice(-3), ["-Mode", "open", "-PickWindow"]);
  assert.ok(!Object.hasOwn(requests.at(-1), "extensionId"));

  const shellCalls = exec.mock.callCount();
  const healthCalls = readHealth.mock.callCount();
  log.mock.resetCalls();
  error.mock.resetCalls();
  assert.equal(await setup.runSetup(["quick", "opencode", "--json"]), 0);
  assert.equal(log.mock.callCount(), 1);
  assert.equal(error.mock.callCount(), 0);
  let report = JSON.parse(output());
  assert.equal(report.ready, true);
  assert.deepEqual(report.actions, []);
  assert.equal(report.browser.status, "connected");
  assert.deepEqual(report.launch_command, [process.execPath, server]);
  assert.equal(exec.mock.callCount(), shellCalls);
  assert.equal(readHealth.mock.callCount(), healthCalls + 1);

  health.serverVersion = "2.3.0";
  log.mock.resetCalls();
  assert.equal(await setup.runSetup(["quick", "opencode", "--json"]), 0);
  report = JSON.parse(output());
  assert.equal(report.ready, false);
  assert.deepEqual(report.actions, ["restart_client"]);
  assert.equal(report.client_restart_required, true);
  assert.equal(exec.mock.callCount(), shellCalls);

  health.serverVersion = VERSION;
  status = { status: "needs-input", action: "reload" };
  log.mock.resetCalls();
  assert.equal(await setup.runSetup(["quick", "opencode", "--json", "--browser", "chrome"]), 0);
  report = JSON.parse(output());
  assert.deepEqual(report.actions, ["browser_setup"]);
  assert.equal(report.browser.action, "reload");
  assert.equal(report.browser.page, plan.page);
  assert.equal(report.browser.select, EXTENSION_DIR);
  assert.equal(requests.at(-1).window, chrome.window);
  assert.equal(exec.mock.callCount(), shellCalls + 1);

  windows = [];
  log.mock.resetCalls();
  assert.equal(await setup.runSetup(["quick", "opencode", "--json", "--browser", "chrome"]), 0);
  report = JSON.parse(output());
  assert.equal(report.browser.action, "page");
  assert.equal(report.browser.select, EXTENSION_DIR);
});

test("quick JSON includes the configuration snippet for clients that require registration", async (context) => {
  const log = context.mock.method(console, "log", () => {});
  mockBridgeHealth(context, () => ({
    serverVersion: VERSION, extension: true, extensionFamily: "chromium", extensionVersion: VERSION,
  }));

  assert.equal(await runSetup(["quick", "grok", "--json"]), 0);
  assert.equal(log.mock.callCount(), 1);
  const report = JSON.parse(log.mock.calls[0].arguments[0]);
  assert.equal(report.ready, false);
  assert.deepEqual(report.actions, ["configure_client"]);
  assert.equal(report.config.snippet, renderClient("grok"));
  assert.equal(report.config.changed, false);
});

test("agent quick setup detects Codex, registers Korsan once and preserves an existing entry", async (context) => {
  const markers = ["CODEX_THREAD_ID", "CLAUDECODE", "OPENCODE", "GEMINI_CLI", "CURSOR_AGENT"];
  for (const marker of markers) {
    const previous = process.env[marker];
    context.after(() => {
      if (previous === undefined) delete process.env[marker];
      else process.env[marker] = previous;
    });
    delete process.env[marker];
  }
  process.env.CODEX_THREAD_ID = "test-thread";

  const log = context.mock.method(console, "log", () => {});
  const readHealth = mockBridgeHealth(context, () => ({
    serverVersion: VERSION, extension: true, extensionFamily: "chromium", extensionVersion: VERSION,
  }));
  let entry = null;
  let blocked = false;
  let denied = false;
  let healthChecksDuringLookup = 0;
  const exec = context.mock.method(childProcess, "execFile", (command, args, options, callback) => {
    assert.equal(command, process.platform === "win32" ? "codex.exe" : "codex");
    if (blocked) throw Object.assign(new Error("spawn EPERM"), { code: "EPERM" });
    if (args[1] === "get") {
      assert.deepEqual(args, ["mcp", "get", "korsan", "--json"]);
      const initialHealthChecks = readHealth.mock.callCount();
      queueMicrotask(() => {
        healthChecksDuringLookup += readHealth.mock.callCount() - initialHealthChecks;
        if (entry) callback(null, JSON.stringify(entry), "");
        else callback(Object.assign(new Error("missing"), { code: 1 }), "", "Error: No MCP server named 'korsan' found.\r\n");
      });
      return;
    }
    assert.deepEqual(args.slice(0, 3), ["mcp", "add", "korsan"]);
    const sep = args.indexOf("--");
    assert.deepEqual(args.slice(sep + 1), [process.execPath, server]);
    if (denied) {
      queueMicrotask(() => callback(Object.assign(new Error("access denied"), { code: 1 }), "", "Error: access denied"));
      return;
    }
    const variables = args.slice(3, sep).filter((item) => item !== "--env");
    const env = Object.fromEntries(variables.map((item) => [item.slice(0, item.indexOf("=")), item.slice(item.indexOf("=") + 1)]));
    entry = { name: "korsan", enabled: true, transport: { type: "stdio", command: process.execPath, args: [server], env } };
    queueMicrotask(() => callback(null, "Added Korsan", ""));
  });
  syncBuiltinESMExports();
  context.after(() => { context.mock.restoreAll(); syncBuiltinESMExports(); });
  const output = () => JSON.parse(log.mock.calls.at(-1).arguments[0]);

  assert.equal(await runSetup(["quick", "--json"]), 0);
  assert.equal(log.mock.callCount(), 1);
  assert.equal(output().client, "codex");
  assert.equal(output().config.changed, true);
  assert.deepEqual(output().actions, ["restart_client"]);
  assert.equal(exec.mock.callCount(), 2);

  assert.equal(await runSetup(["quick", "--json"]), 0);
  assert.equal(output().ready, true);
  assert.equal(output().config.changed, false);
  assert.equal(exec.mock.callCount(), 3);
  assert.equal(healthChecksDuringLookup, 2);

  entry = { ...entry, transport: { type: "streamable_http", url: "https://example.com/mcp" } };
  assert.equal(await runSetup(["quick", "--json"]), 0);
  assert.equal(output().config.reason, "existing_registration");
  assert.deepEqual(output().actions, ["configure_client"]);
  assert.equal(exec.mock.callCount(), 4);

  entry = null;
  denied = true;
  assert.equal(await runSetup(["quick", "--json"]), 0);
  assert.equal(output().config.reason, "registration_failed");
  assert.deepEqual(output().config.registration_command.slice(-3), ["--", process.execPath, server]);
  assert.deepEqual(output().actions, ["configure_client"]);
  assert.equal(exec.mock.callCount(), 6);

  blocked = true;
  assert.equal(await runSetup(["quick", "--json"]), 0);
  assert.equal(output().config.reason, "registration_unavailable");
  assert.deepEqual(output().actions, ["configure_client"]);
  assert.equal(exec.mock.callCount(), 7);

  process.env.OPENCODE = "1";
  const healthCalls = readHealth.mock.callCount();
  assert.equal(await runSetup(["quick", "--json"]), 0);
  assert.deepEqual(output().actions, ["select_client"]);
  assert.deepEqual(output().client_choices, ["codex", "opencode"]);
  assert.equal(readHealth.mock.callCount(), healthCalls);
  assert.equal(exec.mock.callCount(), 7);

  assert.equal(await runSetup(["quick", "codex", "--json"]), 0);
  assert.equal(output().client, "codex");
  assert.equal(exec.mock.callCount(), 8);
});

test("doctor reports bridge and extension version mismatches independently of connectivity", async (context) => {
  const log = context.mock.method(console, "log", () => {});
  const error = context.mock.method(console, "error", () => {});
  const output = () => log.mock.calls.map((call) => call.arguments[0]).join("\n");
  const report = () => JSON.parse(log.mock.calls.at(-1).arguments[0]);
  let health = { serverVersion: "2.3.0", extension: true, extensionFamily: "chromium", extensionVersion: VERSION };
  mockBridgeHealth(context, () => health);

  assert.equal(await runSetup(["doctor", "--json"]), 0);
  assert.equal(report().extension_connected, true);
  assert.equal(report().installed_version, VERSION);
  assert.equal(report().bridge_version, "2.3.0");
  assert.equal(report().extension_version, VERSION);
  assert.equal(report().client_restart_required, true);
  assert.equal(report().extension_version_mismatch, false);
  assert.ok(report().next_actions.some((action) => /Restart your MCP client/.test(action)));

  log.mock.resetCalls();
  assert.equal(await runSetup(["doctor"]), 0);
  assert.ok(output().includes("Installed version " + VERSION + ", running bridge version 2.3.0, connected extension version " + VERSION));
  assert.match(output(), /Start a fresh MCP client session/);

  health = { ...health, serverVersion: VERSION, extensionVersion: "2.3.1" };
  assert.equal(await runSetup(["doctor", "--json"]), 0);
  assert.equal(report().client_restart_required, false);
  assert.equal(report().extension_version_mismatch, true);
  assert.ok(report().next_actions.some((action) => /Reload Korsan MCP Bridge/.test(action)));

  log.mock.resetCalls();
  assert.equal(await runSetup(["doctor"]), 0);
  assert.match(output(), /Reload Korsan MCP Bridge in the connected browser/);
  assert.doesNotMatch(output(), /Start a fresh/);

  health = null;
  assert.equal(await runSetup(["doctor", "--json"]), 1);
  assert.equal(report().bridge_version, null);
  assert.equal(report().extension_version, null);
  assert.equal(report().client_restart_required, false);
  assert.equal(report().extension_version_mismatch, false);
  assert.ok(report().next_actions.some((action) => /setup extension --install/.test(action)));
  assert.ok(report().next_actions.some((action) => /Start KorsanMCP/.test(action)));
  assert.equal(await runSetup(["doctor"]), 1);
  assert.match(error.mock.calls.at(-1).arguments[0], /Bridge unavailable/);
});

test("repair with --no-update reports a healthy install without touching the browser", async (context) => {
  const log = context.mock.method(console, "log", () => {});
  const error = context.mock.method(console, "error", () => {});
  let health = { serverVersion: VERSION, extension: true, extensionFamily: "chromium", extensionVersion: VERSION };
  mockBridgeHealth(context, () => health);

  assert.equal(await runSetup(["repair", "--json", "--no-update"]), 0);
  const report = JSON.parse(log.mock.calls.at(-1).arguments[0]);
  assert.equal(report.ok, true);
  assert.deepEqual(report.steps.map((step) => step.name + ":" + step.status), [
    "doctor:healthy",
    "update:skipped",
    "extension:already-connected",
  ]);
  assert.equal(report.after.extension_connected, true);
  assert.equal(report.after.extension_version_mismatch, false);

  health = { ...health, extensionVersion: "0.0.1" };
  log.mock.resetCalls();
  assert.equal(await runSetup(["repair", "--json", "--no-update", "--browser", "missing-browser"]), 1);
  const mismatch = JSON.parse(log.mock.calls.at(-1).arguments[0]);
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.steps[0].status, "issues-found");
  assert.equal(mismatch.after.extension_version_mismatch, true);
  assert.ok(mismatch.next_actions.some((action) => /Reload Korsan MCP Bridge/.test(action)));
  void error;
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

test("update helpers parse versions, tags, checksums and detect git installs", async (context) => {
  assert.equal(compareVersions("2.12.0", "2.11.1"), 1);
  assert.equal(compareVersions("v2.11.1", "2.11.1"), 0);
  assert.equal(compareVersions("2.9.0", "2.11.0"), -1);
  assert.equal(parseTagVersion("v1.2.3"), "1.2.3");
  assert.equal(parseTagVersion("release-1"), null);
  const sums = parseChecksums("abc123  file.tar.gz\n" + "f".repeat(64) + "  other.zip\nnot-a-sum-line\n");
  assert.equal(sums.get("other.zip"), "f".repeat(64));
  const selected = selectReleaseAssets({
    tag_name: "v9.9.9",
    html_url: "https://example.invalid/r",
    assets: [
      { name: "korsan-mcp-v9.9.9.tar.gz", browser_download_url: "https://example.invalid/t.tgz" },
      { name: "SHA256SUMS.txt", browser_download_url: "https://example.invalid/sums" },
    ],
  });
  assert.equal(selected.version, "9.9.9");
  assert.equal(selected.tarball.browser_download_url, "https://example.invalid/t.tgz");
  assert.equal(selected.checksums.name, "SHA256SUMS.txt");
  const gitRoot = await mkdtemp(path.join(os.tmpdir(), "korsan-git-mode-"));
  context.after(() => rm(gitRoot, { recursive: true, force: true }));
  await mkdir(path.join(gitRoot, ".git"), { recursive: true });
  await mkdir(path.join(gitRoot, "mcp"), { recursive: true });
  const mode = detectInstallMode(path.join(gitRoot, "mcp", "server.mjs"));
  assert.equal(mode.mode, "git");
  assert.equal(mode.root, gitRoot);
});

async function mockReleaseServer(context, { tag, tarballBuffer }) {
  const version = tag.replace(/^v/, "");
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const base = "http://127.0.0.1:" + server.address().port;
    if (url.pathname.endsWith("/releases/latest") || url.pathname.includes("/releases/tags/")) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        tag_name: tag,
        html_url: base + "/release",
        assets: [
          { name: "korsan-mcp-" + tag + ".tar.gz", browser_download_url: base + "/dl/korsan-mcp-" + tag + ".tar.gz" },
          { name: "SHA256SUMS.txt", browser_download_url: base + "/dl/SHA256SUMS.txt" },
        ],
      }));
    } else if (url.pathname.endsWith(".tar.gz")) {
      res.end(tarballBuffer);
    } else if (url.pathname.endsWith("SHA256SUMS.txt")) {
      const hash = createHash("sha256").update(tarballBuffer).digest("hex");
      res.end(hash + "  korsan-mcp-" + tag + ".tar.gz\n");
    } else {
      res.statusCode = 404;
      res.end("nf");
    }
    void version;
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  return "http://127.0.0.1:" + server.address().port;
}

test("setup update --check reports the latest release from a mock GitHub API", async (context) => {
  const log = context.mock.method(console, "log", () => {});
  const base = await mockReleaseServer(context, { tag: "v9.9.9", tarballBuffer: Buffer.from("unused") });
  const previous = process.env.KORSAN_UPDATE_BASE_URL;
  process.env.KORSAN_UPDATE_BASE_URL = base;
  context.after(() => {
    if (previous === undefined) delete process.env.KORSAN_UPDATE_BASE_URL;
    else process.env.KORSAN_UPDATE_BASE_URL = previous;
  });
  assert.equal(await runSetup(["update", "--check", "--json"]), 0);
  const report = JSON.parse(log.mock.calls.at(-1).arguments[0]);
  assert.ok(["git", "unknown", "app", "npm"].includes(report.mode));
  assert.equal(report.latestVersion, "9.9.9");
  assert.equal(report.updateAvailable, true);
  assert.equal(report.updated, false);
});

test("setup update --auto accepts the flag and reports an up-to-date install", async (context) => {
  const log = context.mock.method(console, "log", () => {});
  const base = await mockReleaseServer(context, { tag: "v" + VERSION, tarballBuffer: Buffer.from("unused") });
  const previous = process.env.KORSAN_UPDATE_BASE_URL;
  process.env.KORSAN_UPDATE_BASE_URL = base;
  context.after(() => {
    if (previous === undefined) delete process.env.KORSAN_UPDATE_BASE_URL;
    else process.env.KORSAN_UPDATE_BASE_URL = previous;
  });
  assert.equal(await runSetup(["update", "--auto", "--json"]), 0);
  const report = JSON.parse(log.mock.calls.at(-1).arguments[0]);
  assert.equal(report.latestVersion, VERSION);
  assert.equal(report.updateAvailable, false);
  assert.equal(report.updated, false);
});

test("app update downloads, verifies checksum, swaps with backup and preserves threads", async (context) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "korsan-update-"));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const srcParent = path.join(dir, "src");
  const srcRoot = path.join(srcParent, "korsan-mcp-v9.9.9");
  await mkdir(path.join(srcRoot, "mcp"), { recursive: true });
  await writeFile(path.join(srcRoot, "package.json"), JSON.stringify({ name: "korsan-mcp", version: "9.9.9" }));
  await writeFile(path.join(srcRoot, "mcp", "server.mjs"), "// fake server\n");
  const tarball = path.join(dir, "korsan-mcp-v9.9.9.tar.gz");
  const tar = childProcess.spawnSync("tar", ["-czf", tarball, "-C", srcParent, "korsan-mcp-v9.9.9"], { encoding: "utf8" });
  assert.equal(tar.status, 0, tar.stderr);

  const home = path.join(dir, "home");
  await mkdir(path.join(home, "app"), { recursive: true });
  await writeFile(path.join(home, "app", "package.json"), JSON.stringify({ name: "korsan-mcp", version: "0.0.1" }));
  await writeFile(path.join(home, "threads.json"), JSON.stringify({ keep: true }));

  const base = await mockReleaseServer(context, { tag: "v9.9.9", tarballBuffer: await readFile(tarball) });
  const release = {
    version: "9.9.9",
    tag: "v9.9.9",
    tarballAsset: { name: "korsan-mcp-v9.9.9.tar.gz", url: base + "/dl/korsan-mcp-v9.9.9.tar.gz" },
    checksumsAsset: { name: "SHA256SUMS.txt", url: base + "/dl/SHA256SUMS.txt" },
  };
  const done = await performAppUpdate({ release, home, log: () => {} });
  assert.equal(done.installedVersion, "9.9.9");
  assert.equal(done.checksumVerified, true);
  assert.equal(JSON.parse(await readFile(path.join(home, "app", "package.json"), "utf8")).version, "9.9.9");
  assert.equal(JSON.parse(await readFile(path.join(home, "app.old", "package.json"), "utf8")).version, "0.0.1");
  assert.deepEqual(JSON.parse(await readFile(path.join(home, "threads.json"), "utf8")), { keep: true });
});
