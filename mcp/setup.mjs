import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { CLIENT_INSTRUCTIONS } from "../shared/prompt.mjs";
import { HOST, PORT, VERSION } from "../shared/protocol.mjs";
import { activeClients } from "./lib/active-client.mjs";
import { readBridgeHealth } from "./lib/bridge.mjs";
import { checkForUpdate, compareVersions, detectInstallMode, fetchLatestRelease, fetchReleaseByTag, korsanHome, performAppUpdate, performGitUpdate } from "./lib/update.mjs";
import { childEnv } from "./lib/child-env.mjs";
import { BROWSERS, EXTENSION_DIR as EXTENSION, browserSelection, extensionPlan, runBrowserSetup, selectBrowser } from "./lib/browser-setup.mjs";

const SERVER = fileURLToPath(new URL("./server.mjs", import.meta.url));
const SERVER_NAME = "korsan";
const LOADED_BROWSER_STATUSES = ["loaded", "already-loaded", "reloaded"];
const HOME = os.homedir();
const CONFIG_HOME = process.env.XDG_CONFIG_HOME || path.join(HOME, ".config");
const CLAUDE_DESKTOP = path.join(
  process.platform === "win32" ? process.env.APPDATA || path.join(HOME, "AppData", "Roaming")
    : process.platform === "darwin" ? path.join(HOME, "Library", "Application Support") : CONFIG_HOME,
  "Claude", "claude_desktop_config.json",
);
const OPENCODE = path.join(CONFIG_HOME, "opencode", "opencode.json");
const COPILOT = path.join(process.env.COPILOT_HOME || path.join(HOME, ".copilot"), "mcp-config.json");
const CODEX = path.join(process.env.CODEX_HOME || path.join(HOME, ".codex"), "config.toml");
const CODEX_CLI = process.platform === "win32" ? "codex.exe" : "codex";
const GROK = path.join(process.env.GROK_HOME || path.join(HOME, ".grok"), "config.toml");

const CLIENTS = {
  generic: { label: "Generic stdio MCP", hint: "the client's MCP settings" },
  "claude-desktop": { label: "Claude Desktop", file: CLAUDE_DESKTOP },
  "claude-code": { label: "Claude Code", file: ".mcp.json", type: "stdio" },
  codex: { label: "Codex", file: CODEX, format: "toml" },
  copilot: { label: "GitHub Copilot", file: COPILOT, type: "stdio", tools: ["*"] },
  cursor: { label: "Cursor / Grok Build Agents Window", file: path.join(HOME, ".cursor", "mcp.json"), type: "stdio" },
  vscode: { label: "VS Code editor-managed MCP", file: ".vscode/mcp.json", keys: ["servers"], type: "stdio" },
  gemini: { label: "Gemini CLI", file: path.join(HOME, ".gemini", "settings.json") },
  grok: { label: "Grok Build Terminal UI", file: GROK, format: "toml" },
  kiro: { label: "Kiro", file: path.join(HOME, ".kiro", "settings", "mcp.json") },
  opencode: { label: "OpenCode", file: OPENCODE, keys: ["mcp", "servers"], format: "opencode", protocol: "legacy" },
  "opencode-v1": { label: "OpenCode V1", file: OPENCODE, keys: ["mcp"], format: "opencode" },
  windsurf: { label: "Windsurf / Devin Desktop", hint: "the MCP configuration opened in Cascade settings" },
  "lm-studio": { label: "LM Studio", hint: "Edit mcp.json in LM Studio" },
  cline: { label: "Cline", hint: "Cline's MCP server settings" },
  roo: { label: "Roo Code", file: ".roo/mcp.json" },
};

function getClient(name) {
  if (!Object.hasOwn(CLIENTS, name)) {
    throw new Error("Unknown client " + name + ". Run setup --list.");
  }
  return CLIENTS[name];
}

function launchSettings() {
  const env = {};
  for (const key of ["KORSAN_MCP_PORT", "KORSAN_MCP_HOME", "KORSAN_CLAUDE_MODEL"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return { command: process.execPath, args: [SERVER], env };
}

function clientEntry(client, launch) {
  const { command, args, env } = launch;
  const hasEnvironment = Object.keys(env).length > 0;
  if (client.format === "opencode") {
    return {
      type: "local",
      command: [command, ...args],
      ...(client.protocol ? { protocol: client.protocol } : {}),
      ...(hasEnvironment ? { environment: env } : {}),
    };
  }
  return {
    ...(client.type ? { type: client.type } : {}),
    command,
    args,
    ...(client.tools ? { tools: client.tools } : {}),
    ...(hasEnvironment ? { env } : {}),
  };
}

function configSection(config, client) {
  let section = config;
  for (const key of client.keys || ["mcpServers"]) {
    if (!Object.hasOwn(section, key)) section[key] = {};
    if (!isObject(section[key])) throw new Error("Expected a JSON object at " + key + ".");
    section = section[key];
  }
  return section;
}

function isObject(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

function openCodeClient(name, mcp) {
  const isFlatEntry = (value) => isObject(value) && ["local", "remote"].includes(value.type);
  const hasGroup = Object.hasOwn(mcp, "servers") && !isFlatEntry(mcp.servers);
  const flatKorsan = Object.hasOwn(mcp, SERVER_NAME);
  const groupedKorsan = hasGroup && isObject(mcp.servers) && Object.hasOwn(mcp.servers, SERVER_NAME);

  if (name === "opencode-v1") {
    if (groupedKorsan || (hasGroup && !flatKorsan)) {
      throw new Error("This configuration uses OpenCode V2 server settings. Use setup opencode --write.");
    }
    return CLIENTS["opencode-v1"];
  }
  // OpenCode V2 accepts both layouts and gives a native entry precedence.
  if (groupedKorsan) return CLIENTS.opencode;
  if (flatKorsan || (!hasGroup && Object.values(mcp).some(isFlatEntry))) return CLIENTS["opencode-v1"];
  return CLIENTS.opencode;
}

export function renderClient(name) {
  const client = getClient(name);
  const launch = launchSettings();
  if (client.format === "toml") {
    const entries = Object.entries(launch.env);
    const lines = [
      "[mcp_servers.korsan]",
      "command = " + JSON.stringify(launch.command),
      "args = " + JSON.stringify(launch.args),
    ];
    if (entries.length > 0) {
      lines.push("", "[mcp_servers.korsan.env]");
      for (const [key, value] of entries) lines.push(key + " = " + JSON.stringify(value));
    }
    return lines.join("\n") + "\n";
  }
  const config = {};
  configSection(config, client)[SERVER_NAME] = clientEntry(client, launch);
  return JSON.stringify(config, null, 2) + "\n";
}

async function readSettings(file) {
  try {
    const target = await realpath(file);
    return { file: target, bytes: await readFile(target), mode: (await stat(target)).mode & 0o777 };
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    return { file, bytes: null, mode: 0o600 };
  }
}

export async function writeClientConfig(name, target) {
  const client = getClient(name);
  if (client.format === "toml") {
    throw new Error("Use the printed TOML in " + client.file + " or register with " + name + " mcp add.");
  }
  if (!target && !client.file) throw new Error("Pass the path shown by your client after --write.");
  const requested = path.resolve(target || client.file);
  if (!/\.jsonc?$/i.test(requested)) throw new Error("Use a .json or .jsonc configuration path.");
  let settings = await readSettings(requested);
  if (!target && client.format === "opencode" && !settings.bytes) {
    const jsonc = await readSettings(requested + "c");
    if (jsonc.bytes) settings = jsonc;
  }

  const { file, bytes, mode } = settings;
  let config = {};
  if (bytes) {
    try {
      config = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
    } catch {
      throw new Error("Could not parse " + file + " as JSON. Merge the printed snippet in the client's editor.");
    }
    if (!isObject(config)) throw new Error("Expected a JSON object in " + file + ".");
  }
  const configClient = client.format === "opencode" && isObject(config.mcp) ? openCodeClient(name, config.mcp) : client;
  const section = configSection(config, configClient);
  const existing = section[SERVER_NAME];
  const entry = clientEntry(configClient, launchSettings());
  if (Object.hasOwn(section, SERVER_NAME) && (!isObject(existing)
    || ["url", "httpUrl", "serverUrl"].some((key) => Object.hasOwn(existing, key))
    || (existing.type && existing.type !== (entry.type || "stdio")))) {
    throw new Error("The existing korsan entry uses a different transport. Review " + file + " in your client.");
  }
  const envKey = client.format === "opencode" ? "environment" : "env";
  if (entry[envKey] && isObject(existing?.[envKey])) {
    entry[envKey] = { ...existing[envKey], ...entry[envKey] };
  }
  if (entry.tools && Object.hasOwn(existing || {}, "tools")) entry.tools = existing.tools;
  const updated = { ...existing, ...entry };
  if (existing && JSON.stringify(existing) === JSON.stringify(updated)) {
    return { file, changed: false, backup: null };
  }
  section[SERVER_NAME] = updated;

  await mkdir(path.dirname(file), { recursive: true });
  const suffix = randomUUID();
  const temporary = file + ".korsan-" + suffix + ".tmp";
  let backup = null;
  try {
    await writeFile(temporary, JSON.stringify(config, null, 2) + "\n", { flag: "wx", mode });
    if (bytes) {
      if (!bytes.equals(await readFile(file))) throw new Error("The file changed during setup. Retry " + file + ".");
      backup = file + ".bak-korsan-" + suffix;
      await writeFile(backup, bytes, { flag: "wx", mode: 0o600 });
      await rename(temporary, file);
    } else {
      await copyFile(temporary, file, constants.COPYFILE_EXCL);
    }
  } finally {
    await rm(temporary, { force: true });
  }
  return { file, changed: true, backup };
}

function runCodexMcp(args) {
  const env = childEnv();
  if (process.env.CODEX_HOME) env.CODEX_HOME = process.env.CODEX_HOME;
  return new Promise((resolve) => {
    try {
      execFile(CODEX_CLI, ["mcp", ...args], { timeout: 5000, windowsHide: true, maxBuffer: 131072, env },
        (error, stdout, stderr) => resolve({ error, stdout, stderr }));
    } catch (error) {
      resolve({ error });
    }
  });
}

async function configureAgentClient(name, client) {
  if (client.format !== "toml" && client.file) return await writeClientConfig(name);
  const manual = { file: client.file ?? null, hint: client.hint, changed: false, snippet: renderClient(name) };
  if (name !== "codex") return manual;

  const launch = launchSettings();
  const { stdout, stderr, error } = await runCodexMcp(["get", SERVER_NAME, "--json"]);
  const missingMessage = "Error: No MCP server named '" + SERVER_NAME + "' found.";
  const missing = error?.code === 1 && stderr?.split(/\r?\n/).includes(missingMessage);
  if (missing) {
    const envArgs = Object.entries(launch.env).flatMap(([key, value]) => ["--env", key + "=" + value]);
    const args = ["add", SERVER_NAME, ...envArgs, "--", launch.command, ...launch.args];
    const added = await runCodexMcp(args);
    return added.error
      ? { ...manual, reason: "registration_failed", registration_command: [CODEX_CLI, "mcp", ...args] }
      : { file: client.file, changed: true, backup: null };
  }

  let existing;
  try { existing = JSON.parse(stdout); } catch {}
  if (existing?.name !== SERVER_NAME) return { ...manual, reason: "registration_unavailable" };
  const transport = existing.transport;
  if (existing.enabled === true && transport?.type === "stdio" && transport.command === launch.command &&
      JSON.stringify(transport.args) === JSON.stringify(launch.args) &&
      Object.entries(launch.env).every(([key, value]) => transport.env?.[key] === value)) {
    return { file: null, changed: false, backup: null };
  }
  return { ...manual, file: null, reason: "existing_registration" };
}

function parseBrowserOptions(args, allowMode = false) {
  const options = {};
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i];
    if (allowMode && !options.mode && ["--install", "--open", "--json"].includes(flag)) {
      options.mode = flag;
    } else if (!allowMode && flag === "--json") {
      options.json = true;
    } else if (allowMode && flag === "--current") {
      options.current = true;
    } else if (!allowMode && flag === "--unchanged") {
      // Accept the flag passed by installers when they reuse the installed files.
      continue;
    } else if (flag === "--browser" || flag === "--browser-path") {
      const value = args[i + 1];
      if (!value || value.startsWith("--")) throw new Error(flag + " needs a value.");
      options[flag === "--browser" ? "browser" : "executable"] = value;
      i += 1;
    } else {
      throw new Error("Invalid setup option " + flag + ". Run setup --help.");
    }
  }
  return options;
}

async function extensionSetup(option, { browser, plan, status, action }, client) {
  if (!browser) {
    console.error("Browser setup pending. Bring the browser you want to use to the foreground, then run setup extension --install from its desktop session.");
    if (option === "--install") await printSetupConnection(client);
    return 1;
  }
  plan ??= await extensionPlan(browser);
  if (option === "--json") {
    console.log(JSON.stringify(plan, null, 2));
    return 0;
  }
  if (option === "--install" || option === "--open") {
    const loaded = LOADED_BROWSER_STATUSES.includes(status);
    if (loaded) {
      const version = status === "loaded" ? "" : " (version " + plan.version + ")";
      console.log(plan.name + " " + status.replace("-", " ") + " in " + browser.name + version + ".");
      if (plan.temporary) console.log("Run setup extension --install again after restarting " + browser.name + ".");
    } else {
      printBrowserAction(browser, plan, action, status === "needs-input");
    }
    if (option === "--install") await printSetupConnection(client, plan, loaded);
    return loaded || status === "opened" ? 0 : 1;
  }
  printBrowserAction(browser, plan, "page");
  return 0;
}

function isConnected(health, plan) {
  return health?.extension === true && health.extensionFamily === plan.family && health.extensionVersion === plan.version;
}

let healthMemo = null;

// One memoized bridge-health probe per setup invocation: a single setup
// command used to re-probe /health several times (quick flow, connection
// print, update check). Fresh probes bypass the 1s memo explicitly.
async function probeHealth(timeoutMs = 250, { fresh = false } = {}) {
  if (!healthMemo) healthMemo = new Map();
  const hit = healthMemo.get("bridge");
  if (!fresh && hit && Date.now() - hit.at < 1000) return hit.value;
  const value = await readBridgeHealth({ timeoutMs }).catch(() => null);
  healthMemo.set("bridge", { at: Date.now(), value });
  return value;
}

async function readSetupHealth(plan, loaded) {
  let health = await probeHealth(250, { fresh: true });
  if (!loaded || !health) return health;
  const deadline = Date.now() + 2500;
  while (!isConnected(health, plan) && Date.now() < deadline) {
    await delay(75);
    health = await probeHealth(250, { fresh: true });
    if (!health) return health;
  }
  return health;
}

function versionReport(health, expectedExtensionVersion = VERSION) {
  const bridge = health?.serverVersion ?? null;
  const extension = health?.extensionVersion ?? null;
  return {
    installed_version: VERSION,
    bridge_version: bridge,
    extension_version: extension,
    client_restart_required: bridge !== null && bridge !== VERSION,
    extension_version_mismatch: health?.extension === true && extension !== null && extension !== expectedExtensionVersion,
  };
}

function printVersions(report, health, clientLabel, startClient) {
  const bridge = report.bridge_version ?? (health ? "unknown" : "unavailable");
  const extension = report.extension_version ?? (health?.extension ? "unknown" : "unavailable");
  console.log("Installed version " + report.installed_version + ", running bridge version " + bridge +
    ", connected extension version " + extension + ".");
  if (report.extension_version_mismatch) {
    console.log("Reload Korsan MCP Bridge in the connected browser to resolve the extension version mismatch.");
  }
  if (report.client_restart_required || startClient) {
    const reason = report.client_restart_required ? "The running bridge version differs from the installed version. " : "";
    console.log(reason + "Start a fresh " + (clientLabel || "MCP client") + " session and run korsan_status.");
  }
}

async function printSetupConnection(client, plan, loaded = false) {
  const health = await readSetupHealth(plan, loaded);
  const connected = loaded && isConnected(health, plan);
  if (connected) console.log("Connection verified at " + HOST + ":" + PORT + ".");
  const report = versionReport(health, plan?.version);
  printVersions(report, health, client?.label, client?.changed || (loaded && !connected && !report.extension_version_mismatch));
}

function printBrowserAction(browser, plan, action, pending = false) {
  const load = plan.temporary ? "Load Temporary Add-on" : "Load unpacked";
  const location = (pending ? "Browser setup pending. " : "") + "In the open " + browser.name + " window";
  const choose = "select " + plan.select;
  const developer = plan.temporary ? "" : "enable Developer mode, then ";
  const open = action === "page" ? "open " + plan.page + ", then " : "";
  if (action === "duplicate-instance") {
    console.log(location + ", another " + plan.name + " instance (different ID) is already loaded. Remove the older-path card on " + plan.page + " (keep the card whose ID is " + plan.extension_id + "), then re-run setup extension --install. Loading a second copy would make the two instances steal the bridge connection from each other.");
  } else if (action === "reload") {
    console.log(location + ", enable Developer mode if needed and click Reload on the " + plan.name + " card (ID " + plan.extension_id + ").");
  } else if (action === "enable") {
    console.log(location + ", turn on " + plan.name + " on " + plan.page + ".");
  } else if (action === "verify") {
    console.log(location + ", check that " + plan.name + " appears on " + plan.page + ". If it is missing, use " + load + " and " + choose + ".");
  } else if (action === "select") {
    console.log(location + ", " + choose + " in the file chooser.");
  } else {
    console.log(location + ", " + open + (action === "load" ? "" : developer) + "click " + load + " and " + choose + ".");
  }
}

function doctorNextActions(report, health) {
  const actions = [];
  if (!health) {
    actions.push("Start KorsanMCP from your MCP client so it listens on ws://" + HOST + ":" + PORT + "/extension (check the configured port if a client already runs).");
    actions.push("korsan-mcp setup extension --install");
    return actions;
  }
  if (!health.extension) {
    actions.push("korsan-mcp setup extension --install");
  }
  if (report.extension_version_mismatch) {
    actions.push("Reload Korsan MCP Bridge in the connected browser (chrome://extensions -> Reload), or run: korsan-mcp setup extension --install");
  }
  if (report.client_restart_required) {
    actions.push("Restart your MCP client session so it launches the installed server version, then run korsan_status");
  }
  return actions;
}

async function checkForUpdates() {
  const result = await checkForUpdate(VERSION, process.env.KORSAN_UPDATE_BASE_URL || undefined);
  if (!result.ok) return { ok: false, error: result.error };
  return {
    ok: true,
    latest_version: result.latestVersion,
    update_available: result.updateAvailable,
    release_url: result.releaseUrl,
    upgrade_hint: "Run: korsan-mcp setup update (then restart your MCP client session).",
  };
}

async function runUpdate({ checkOnly = false, toTag = null, json = false, onReport = null, auto = false } = {}) {
  const baseUrl = process.env.KORSAN_UPDATE_BASE_URL || undefined;
  const modeInfo = detectInstallMode(SERVER);
  const say = (line) => { if (!json && !onReport) console.log(line); };
  const emit = (report, text, isError = false) => {
    if (onReport) { onReport(report); return; }
    if (json) console.log(JSON.stringify(report, null, 2));
    else if (text) (isError ? console.error : console.log)(text);
  };
  let release;
  try {
    release = toTag ? await fetchReleaseByTag(toTag, baseUrl) : await fetchLatestRelease(baseUrl);
  } catch (err) {
    const report = { mode: modeInfo.mode, currentVersion: VERSION, error: String((err && err.message) || err) };
    emit(report, "Update check failed: " + report.error, true);
    return 1;
  }
  const report = {
    mode: modeInfo.mode,
    root: modeInfo.root,
    currentVersion: VERSION,
    latestVersion: release.version,
    updateAvailable: release.version ? compareVersions(release.version, VERSION) > 0 : false,
    releaseUrl: release.url,
    updated: false,
  };
  if (checkOnly || !report.updateAvailable) {
    emit(report, "Installed " + VERSION + " (" + modeInfo.mode + "). Latest release: " + (release.version || "unknown") + (report.updateAvailable ? " — run `korsan-mcp setup update` to install it." : " — you are up to date."));
    return 0;
  }
  try {
    if (modeInfo.mode === "git") {
      const done = await performGitUpdate(modeInfo.root, say);
      report.installedVersion = done.installedVersion;
      report.updated = true;
    } else if (modeInfo.mode === "app") {
      const done = await performAppUpdate({ release, home: korsanHome(), log: say });
      report.installedVersion = done.installedVersion;
      report.backupPath = done.backupPath;
      report.checksumVerified = done.checksumVerified;
      report.updated = true;
    } else if (modeInfo.mode === "npm") {
      report.manualAction = "npm update -g korsan-mcp (or reinstall the latest from npm), then restart your MCP client session.";
      emit(report, report.manualAction);
      return 0;
    } else {
      report.manualAction = "This install location is not auto-updatable (no git checkout, npm package, or installer app dir detected). Reinstall with scripts/install.ps1 or scripts/install.sh from INSTALL.md, then updates run through this command.";
      emit(report, report.manualAction);
      return 1;
    }
  } catch (err) {
    report.error = String((err && err.message) || err);
    emit(report, "Update failed: " + report.error, true);
    return 1;
  }
  // Best-effort extension reload so the browser picks up new engine code
  // without creating a duplicate instance (same-path reload in place).
  // Auto mode (scheduled/startup runs) never drives the browser UI: the
  // reload is deferred and doctor reports the version mismatch until the
  // next `setup repair` or manual extension reload.
  if (auto) {
    report.extensionReload = "deferred";
  } else {
    try {
      const selection = browserSelection();
      const setup = await runBrowserSetup(selection, "install");
      report.extensionReload = setup?.status ?? null;
    } catch {
      report.extensionReload = "failed";
    }
  }
  const health = await probeHealth(600, { fresh: true });
  report.clientRestartRequired = Boolean(health && health.serverVersion !== report.installedVersion);
  emit(report, null);
  if (!onReport && !json) {
    say("Updated to " + report.installedVersion + (report.backupPath ? " (previous version backed up at " + report.backupPath + ")" : "") + ".");
    if (report.extensionReload && report.extensionReload !== "failed") say("Extension reload: " + report.extensionReload + ".");
    else say("Reload the extension manually: korsan-mcp setup extension --install");
    if (report.clientRestartRequired) say("Restart your MCP client session so it launches the new server version, then run korsan_status.");
  }
  return report.updated ? 0 : 1;
}

async function collectDoctorReport({ bundle = false, checkUpdates = false, fresh = false } = {}) {
  const address = "http://" + HOST + ":" + PORT + "/health";
  const health = await probeHealth(600, { fresh });
  const extensionPath = health?.extensionFamily === "firefox"
    ? path.join(path.dirname(EXTENSION), "extension-firefox")
    : EXTENSION;
  const versions = versionReport(health);
  const nextActions = doctorNextActions(versions, health);
  const update = checkUpdates ? await checkForUpdates() : null;
  const report = {
    bridge_address: address,
    bridge_running: Boolean(health),
    extension_connected: health?.extension === true,
    ...versions,
    extension_family: health?.extensionFamily ?? null,
    server_path: SERVER,
    extension_path: extensionPath,
    next_actions: nextActions,
    ...(update ? { update } : {}),
    ...(bundle ? await doctorBundle() : {}),
  };
  return { report, health, versions, nextActions, update, extensionPath, address };
}

async function doctor(json, { bundle = false, checkUpdates = false } = {}) {
  const { report, health, versions, nextActions, update, extensionPath, address } = await collectDoctorReport({ bundle, checkUpdates });
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return report.extension_connected ? 0 : 1;
  }
  console.log("Node " + process.versions.node + " at " + process.execPath);
  console.log("Server " + SERVER);
  console.log("Extension " + extensionPath);
  printVersions(versions, health);
  if (update) {
    console.log(update.ok
      ? "Latest release " + update.latest_version + (update.update_available ? " is available (installed " + VERSION + "). " + update.upgrade_hint : " — you are up to date.")
      : "Update check failed: " + update.error);
  }
  for (const action of nextActions) console.log("Next: " + action);
  if (!health) {
    console.error("Bridge unavailable at " + address + ". Start KorsanMCP from an MCP client and check the configured port.");
    return 1;
  }
  if (!health.extension) {
    console.error("Bridge running. Use setup extension --install to load Korsan MCP Bridge in your open browser.");
    return 1;
  }
  console.log("Bridge running and browser extension connected at " + HOST + ":" + PORT);
  return 0;
}

// One-shot fix-up: doctor snapshot -> update (unless --no-update) ->
// extension install/reload when needed -> final doctor snapshot. The
// update step already reloads the extension after a successful install;
// when nothing updated, repair runs the same browser setup itself. It
// only ever uses the existing setup paths, so a healthy install is a
// fast no-op (health probes + an update check).
async function repair({ json = false, skipUpdate = false, browserOptions = {} } = {}) {
  const steps = [];
  const before = (await collectDoctorReport({ fresh: true })).report;
  steps.push({ name: "doctor", status: before.extension_connected && !before.extension_version_mismatch ? "healthy" : "issues-found" });

  let updateReport = null;
  let updated = false;
  if (skipUpdate) {
    steps.push({ name: "update", status: "skipped" });
  } else {
    let code = 1;
    try {
      code = await runUpdate({ onReport: (report) => { updateReport = report; } });
    } catch (err) {
      updateReport = { error: String((err && err.message) || err) };
    }
    updated = Boolean(updateReport?.updated);
    steps.push({
      name: "update",
      status: updateReport?.updated ? "updated"
        : updateReport?.manualAction ? "manual-upgrade-required"
        : updateReport?.error ? "failed"
        : "up-to-date",
      ...(updateReport?.manualAction ? { manual_action: updateReport.manualAction } : {}),
      ...(updateReport?.error ? { error: updateReport.error } : {}),
      ...(code !== 0 && !updateReport?.error && !updateReport?.manualAction ? { code } : {}),
    });
  }

  const nowHealth = await probeHealth(400, { fresh: true });
  const extensionHealthy = nowHealth?.extension === true
    && nowHealth.extensionVersion === VERSION
    && !updated;
  if (updated) {
    steps.push({ name: "extension", status: updateReport?.extensionReload && updateReport.extensionReload !== "failed" ? "reloaded-by-update" : "needs-manual-reload" });
  } else if (extensionHealthy) {
    steps.push({ name: "extension", status: "already-connected" });
  } else {
    try {
      const selection = browserSelection(browserOptions.browser, browserOptions.executable);
      const setup = await runBrowserSetup(selection, "install");
      steps.push({ name: "extension", status: setup?.status ?? "unknown", ...(setup?.browser ? { browser: setup.browser.id ?? setup.browser.name ?? null } : {}) });
      if (setup?.plan && LOADED_BROWSER_STATUSES.includes(setup.status)) {
        await readSetupHealth(setup.plan, true);
      }
    } catch (err) {
      steps.push({ name: "extension", status: "failed", error: String((err && err.message) || err) });
    }
  }

  const after = (await collectDoctorReport({ fresh: true })).report;
  const ok = Boolean(after.extension_connected && !after.extension_version_mismatch);
  const report = {
    ok,
    steps,
    before,
    update: updateReport,
    after,
    next_actions: after.next_actions,
    ...(after.client_restart_required ? { client_restart_required: true } : {}),
  };
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const step of steps) console.log("Repair step " + step.name + ": " + step.status + (step.error ? " (" + step.error + ")" : ""));
    if (updateReport?.manualAction) console.log("Next: " + updateReport.manualAction);
    for (const action of after.next_actions) console.log("Next: " + action);
    console.log(ok ? "Repair complete: bridge running and extension connected." : "Repair finished but something still needs attention (see Next lines above).");
  }
  return ok ? 0 : 1;
}

async function doctorBundle() {
  const home = process.env.KORSAN_MCP_HOME ? path.resolve(process.env.KORSAN_MCP_HOME) : path.join(os.homedir(), ".korsan-mcp");
  let threadCount = null;
  try {
    const threads = JSON.parse(await readFile(path.join(home, "threads.json"), "utf8"));
    threadCount = threads && typeof threads === "object" ? Object.keys(threads).length : null;
  } catch {
    threadCount = null;
  }
  return {
    platform: process.platform + "/" + process.arch,
    node_version: process.version,
    korsan_home: home,
    thread_count: threadCount,
    port: PORT,
    host: HOST,
  };
}

const INSTRUCTION_TARGETS = {
  "claude-code": { label: "Claude Code", file: "CLAUDE.md" },
  codex: { label: "Codex", file: "AGENTS.md" },
  opencode: { label: "OpenCode", file: "AGENTS.md" },
  cursor: { label: "Cursor", file: path.join(".cursor", "rules", "korsan-mcp.mdc") },
  copilot: { label: "GitHub Copilot", file: path.join(".github", "muse-instructions.md") },
  windsurf: { label: "Windsurf", file: path.join(".windsurf", "rules", "korsan-mcp.md") },
  gemini: { label: "Gemini CLI", file: "GEMINI.md" },
};

async function writeInstructions(clientId, targetArg) {
  const target = INSTRUCTION_TARGETS[clientId];
  if (!target) {
    throw new Error("Client '" + clientId + "' has no instruction-file target. Run: korsan-mcp setup instructions --list");
  }
  const file = targetArg ? path.resolve(targetArg) : path.resolve(target.file);
  const block = "<!-- korsan-mcp:start -->\n" + CLIENT_INSTRUCTIONS + "\n<!-- korsan-mcp:end -->\n";
  let existing = "";
  try {
    existing = await readFile(file, "utf8");
  } catch {
    existing = "";
  }
  const startMarker = "<!-- korsan-mcp:start -->";
  const endMarker = "<!-- korsan-mcp:end -->";
  let updated;
  if (existing.includes(startMarker)) {
    const start = existing.indexOf(startMarker);
    const end = existing.indexOf(endMarker);
    updated = end >= start && end >= 0
      ? existing.slice(0, start) + block + existing.slice(end + endMarker.length).replace(/^\n/, "")
      : existing.trimEnd() + "\n\n" + block;
  } else {
    updated = existing ? existing.trimEnd() + "\n\n" + block : block;
  }
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, updated, "utf8");
  console.log("Wrote KorsanMCP instructions to " + file);
  return 0;
}

function printConfigResult(result) {
  console.log((result.changed ? "Configured " : "Already configured in ") + result.file);
  if (result.backup) console.log("Backup " + result.backup);
}

async function quickReport(name, config, selection, initialHealth) {
  const family = initialHealth?.extensionFamily;
  let expectedVersion;
  if (initialHealth?.extension === true && ["chromium", "firefox"].includes(family)) {
    const manifest = family === "firefox" ? "manifest.firefox.json" : "manifest.json";
    expectedVersion = JSON.parse(await readFile(path.join(EXTENSION, manifest), "utf8")).version;
  }
  const existing = expectedVersion !== undefined && isConnected(initialHealth, { family, version: expectedVersion });
  const setup = existing ? { status: "connected" } : await runBrowserSetup(selection, "install");
  const browser = setup.browser ?? selection.requested;
  const plan = setup.plan ?? (browser ? await extensionPlan(browser) : undefined);
  const loaded = LOADED_BROWSER_STATUSES.includes(setup.status);
  const health = !setup.browser && initialHealth !== undefined ? initialHealth : await readSetupHealth(plan, loaded);
  const versions = versionReport(health, plan?.version ?? expectedVersion);
  const restart = config.changed || health?.serverVersion !== VERSION;
  const browserAction = existing || loaded ? null : (plan ? setup.action : "choose-browser");
  const connected = existing || (loaded && isConnected(health, plan));
  const actions = [];
  if (config.snippet) actions.push("configure_client");
  if (browserAction) actions.push("browser_setup");
  if (restart) actions.push("restart_client");
  if (!browserAction && versions.extension_version_mismatch) actions.push("reload_extension");
  if (!actions.length && !connected) actions.push("verify_connection");

  return {
    ready: actions.length === 0,
    actions,
    client: name,
    config,
    launch_command: [process.execPath, SERVER],
    browser: { ...plan, family: plan?.family ?? health?.extensionFamily ?? null, status: setup.status, action: browserAction },
    extension_connected: health?.extension === true,
    ...versions,
    client_restart_required: restart,
  };
}

async function quickSetup(name, options) {
  if (options.json && name === "auto") {
    const candidates = activeClients();
    if (candidates.length !== 1) {
      console.log(JSON.stringify({
        ready: false,
        actions: ["select_client"],
        client: null,
        client_choices: candidates.length ? candidates : Object.keys(CLIENTS),
        launch_command: [process.execPath, SERVER],
      }));
      return 0;
    }
    [name] = candidates;
  }
  const client = getClient(name);
  const selection = browserSelection(options.browser, options.executable);
  if (options.json) {
    const [config, initialHealth] = await Promise.all([
      configureAgentClient(name, client),
      options.browser === undefined ? probeHealth(250) : undefined,
    ]);
    console.log(JSON.stringify(await quickReport(name, config, selection, initialHealth)));
    return 0;
  }
  const result = await writeClientConfig(name);
  printConfigResult(result);
  const setup = await runBrowserSetup(selection, "install");
  await extensionSetup("--install", setup, { label: client.label, changed: result.changed });
  return 0;
}

export async function runSetup(args) {
  healthMemo = new Map();
  try {
    return await runSetupInner(args);
  } finally {
    healthMemo = null;
  }
}

async function runSetupInner(args) {
  const [name, option, target] = args;
  try {
    if (args.length <= 1 && (!name || name === "--help" || name === "-h")) {
      console.log([
        "Usage: korsan-mcp setup --list",
        "       korsan-mcp setup CLIENT",
        "       korsan-mcp setup CLIENT --write [FILE]",
        "       korsan-mcp setup quick CLIENT [--json] [--browser NAME] [--browser-path FILE]",
        "       korsan-mcp setup quick --json [--browser NAME] [--browser-path FILE]",
        "       korsan-mcp setup extension [--install | --open | --json] [--current] [--browser NAME] [--browser-path FILE]",
        "       korsan-mcp setup extension --list",
        "       korsan-mcp setup instructions [--list | --write CLIENT [FILE]]",
        "       korsan-mcp setup doctor [--json] [--bundle] [--check-updates]",
        "       korsan-mcp setup repair [--json] [--no-update] [--browser NAME] [--browser-path FILE]",
        "       korsan-mcp setup update [--check] [--json] [--to TAG] [--auto]",
        "",
        "Print the local MCP configuration or merge it into a JSON config with --write.",
        "Use setup quick to configure the client and set up the extension in the open browser.",
        "Use setup extension --install to load only the extension in the open browser.",
        "Use setup extension --json --current to get its browser page and selection path.",
        "Use setup instructions to print the routing Markdown block, or --write to install it into the client's instruction file (marked, idempotent).",
        "Use setup repair to run doctor, update, and extension reload in one pass (add --no-update to skip the update step).",
        "Use setup update --auto for unattended runs (scheduler/startup): applies available updates without driving the browser UI; set KORSAN_AUTO_UPDATE=1 to auto-apply from the daily startup check.",
        "Use korsan-mcp call <tool> [jsonArgs] [--text] to call a tool without an MCP client.",
        "Chromium extension folder: " + EXTENSION,
      ].join("\n"));
      return 0;
    }
    if (args.length === 1 && name === "--list") {
      for (const [id, client] of Object.entries(CLIENTS)) {
        console.log(id + "\t" + client.label + "\t" + (client.file || client.hint));
      }
      return 0;
    }
    if (name === "quick" && option) {
      if (option === "--json") return await quickSetup("auto", parseBrowserOptions(args.slice(1)));
      return await quickSetup(option, parseBrowserOptions(args.slice(2)));
    }
    if (name === "extension") {
      if (option === "--list" && args.length === 2) {
        for (const browser of BROWSERS.values()) console.log(browser.id + "\t" + browser.family + "\t" + browser.name);
        return 0;
      }
      const options = parseBrowserOptions(args.slice(1), true);
      if (["--install", "--open"].includes(options.mode)) {
        const selection = browserSelection(options.browser, options.executable);
        // Fast path: a connected extension at the installed version needs
        // no browser automation at all (repeat setup calls stay instant).
        if (options.mode === "--install" && !selection.executable) {
          const health = await probeHealth(400, { fresh: true });
          if (health?.extension === true && health.extensionVersion === VERSION &&
            (!selection.requested || health.extensionFamily === selection.requested.family)) {
            console.log("Korsan MCP Bridge already loaded and connected (version " + VERSION + "). Skipping browser setup.");
            await printSetupConnection(undefined, { family: health.extensionFamily, version: VERSION }, true);
            return 0;
          }
        }
        return await extensionSetup(options.mode, await runBrowserSetup(selection, options.mode.slice(2)));
      }
      return await extensionSetup(options.mode, { browser: await selectBrowser(options.browser, options.executable, options.current) });
    }
    if (name === "update") {
      const flags = args.slice(1);
      let toTag = null;
      for (let index = 0; index < flags.length; index += 1) {
        if (flags[index] === "--to") {
          toTag = flags[index + 1] || null;
          index += 1;
        } else if (flags[index] !== "--check" && flags[index] !== "--json" && flags[index] !== "--auto") {
          throw new Error("Unknown update option: " + flags[index]);
        }
      }
      return await runUpdate({ checkOnly: flags.includes("--check"), toTag, json: flags.includes("--json"), auto: flags.includes("--auto") });
    }
    if (name === "repair") {
      const flags = args.slice(1);
      const rest = flags.filter((flag) => flag !== "--json" && flag !== "--no-update");
      return await repair({
        json: flags.includes("--json"),
        skipUpdate: flags.includes("--no-update"),
        browserOptions: parseBrowserOptions(rest),
      });
    }
    if (name === "doctor" && args.slice(1).every((flag) => ["--json", "--bundle", "--check-updates"].includes(flag))) {
      const flags = new Set(args.slice(1));
      return await doctor(flags.has("--json") || flags.has("--bundle"), {
        bundle: flags.has("--bundle"),
        checkUpdates: flags.has("--check-updates"),
      });
    }
    if (name === "instructions") {
      if (args.length === 1) {
        console.log(CLIENT_INSTRUCTIONS);
        return 0;
      }
      if (option === "--list" && args.length === 2) {
        for (const [id, target] of Object.entries(INSTRUCTION_TARGETS)) {
          console.log(id + "\t" + target.label + "\t" + target.file);
        }
        return 0;
      }
      if (option === "--write" && args.length >= 3 && args.length <= 4) {
        return await writeInstructions(args[2], args[3]);
      }
      throw new Error("Invalid instructions arguments. Run setup --help.");
    }
    if (option === "--write" && args.length <= 3) {
      printConfigResult(await writeClientConfig(name, target));
      return 0;
    }
    if (args.length !== 1) throw new Error("Invalid setup arguments. Run setup --help.");
    process.stdout.write(renderClient(name));
    return 0;
  } catch (err) {
    console.error("Setup: " + err.message);
    return 1;
  }
}
