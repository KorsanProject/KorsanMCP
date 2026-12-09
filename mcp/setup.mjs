import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { WEB_TOOL_ROUTING } from "../shared/prompt.mjs";
import { HOST, PORT, VERSION } from "../shared/protocol.mjs";
import { readBridgeHealth } from "./lib/bridge.mjs";
import { BROWSERS, EXTENSION_DIR as EXTENSION, extensionPlan, runBrowserSetup, selectBrowser } from "./lib/browser-setup.mjs";

const SERVER = fileURLToPath(new URL("./server.mjs", import.meta.url));
const SERVER_NAME = "korsan";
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

function parseBrowserOptions(args, allowMode = false) {
  const options = { browser: "auto" };
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i];
    if (allowMode && !options.mode && ["--install", "--open", "--json"].includes(flag)) {
      options.mode = flag;
    } else if (allowMode && flag === "--current") {
      options.current = true;
    } else if (!allowMode && flag === "--unchanged") {
      options.unchanged = true;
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

async function extensionSetup(option, browser, client) {
  if (!browser) {
    console.error("Browser setup pending. Bring the browser you want to use to the foreground, then run setup extension --install from its desktop session.");
    return 1;
  }
  const plan = await extensionPlan(browser);
  if (option === "--json") {
    console.log(JSON.stringify(plan, null, 2));
    return 0;
  }
  if (option === "--install" || option === "--open") {
    const reuse = client?.unchanged && plan.extension_id && isConnected(await readBridgeHealth({ timeoutMs: 200 }), plan);
    const { status, action } = await runBrowserSetup(browser, plan, option.slice(2), reuse);
    if (status === "loaded" || status === "already-loaded") {
      console.log(plan.name + (status === "loaded" ? " loaded in " : " already loaded in ") + browser.name + ".");
      if (plan.temporary) console.log("Run setup extension --install again after restarting " + browser.name + ".");
      const connected = (reuse && status === "already-loaded") || await verifyConnection(plan);
      if (connected) console.log("Connection verified at " + HOST + ":" + PORT + ".");
      if (client?.changed || !connected) {
        console.log("Start a fresh " + (client?.label || "MCP client") + " session and run korsan_status.");
      }
      return 0;
    }
    printBrowserAction(browser, plan, action, status === "needs-input");
    return status === "opened" ? 0 : 1;
  }
  printBrowserAction(browser, plan, "page");
  return 0;
}

function isConnected(health, plan) {
  return health?.extension === true && health.extensionFamily === plan.family && health.extensionVersion === plan.version;
}

async function verifyConnection(plan) {
  let health = await readBridgeHealth({ timeoutMs: 200 });
  for (const interval of [100, 200, 400]) {
    if (!health || isConnected(health, plan)) break;
    await delay(interval);
    health = await readBridgeHealth({ timeoutMs: 200 });
  }
  return isConnected(health, plan);
}

function printBrowserAction(browser, plan, action, pending = false) {
  const load = plan.temporary ? "Load Temporary Add-on" : "Load unpacked";
  const location = (pending ? "Browser setup pending. " : "") + "In the open " + browser.name + " window";
  const choose = "select " + plan.select;
  const developer = plan.temporary ? "" : "enable Developer mode, then ";
  const open = action === "page" ? "open " + plan.page + ", then " : "";
  if (action === "verify") {
    console.log(location + ", check that " + plan.name + " appears on " + plan.page + ". If it is missing, use " + load + " and " + choose + ".");
  } else if (action === "select") {
    console.log(location + ", " + choose + " in the file chooser.");
  } else {
    console.log(location + ", " + open + (action === "load" ? "" : developer) + "click " + load + " and " + choose + ".");
  }
}

async function doctor(json) {
  const address = "http://" + HOST + ":" + PORT + "/health";
  const health = await readBridgeHealth();
  const extensionPath = health?.extensionFamily === "firefox"
    ? path.join(path.dirname(EXTENSION), "extension-firefox")
    : EXTENSION;
  if (json) {
    const report = {
      bridge_address: address,
      bridge_running: Boolean(health),
      extension_connected: health?.extension === true,
      installed_version: VERSION,
      bridge_version: health?.serverVersion ?? null,
      extension_version: health?.extensionVersion ?? null,
      extension_family: health?.extensionFamily ?? null,
      server_path: SERVER,
      extension_path: extensionPath,
    };
    console.log(JSON.stringify(report, null, 2));
    return report.extension_connected ? 0 : 1;
  }
  console.log("Node " + process.versions.node + " at " + process.execPath);
  console.log("Server " + SERVER);
  console.log("Extension " + extensionPath);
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

function printConfigResult(result) {
  console.log((result.changed ? "Configured " : "Already configured in ") + result.file);
  if (result.backup) console.log("Backup " + result.backup);
}

async function quickSetup(name, options) {
  const client = getClient(name);
  const browser = await selectBrowser(options.browser, options.executable, true);
  const result = await writeClientConfig(name);
  printConfigResult(result);
  await extensionSetup("--install", browser, { label: client.label, changed: result.changed, unchanged: options.unchanged });
  return 0;
}

export async function runSetup(args) {
  const [name, option, target] = args;
  try {
    if (args.length <= 1 && (!name || name === "--help" || name === "-h")) {
      console.log([
        "Usage: korsan-mcp setup --list",
        "       korsan-mcp setup CLIENT",
        "       korsan-mcp setup CLIENT --write [FILE]",
        "       korsan-mcp setup quick CLIENT [--browser NAME] [--browser-path FILE]",
        "       korsan-mcp setup extension [--install | --open | --json] [--current] [--browser NAME] [--browser-path FILE]",
        "       korsan-mcp setup extension --list",
        "       korsan-mcp setup instructions",
        "       korsan-mcp setup doctor [--json]",
        "",
        "Print the local MCP configuration or merge it into a JSON config with --write.",
        "Use setup quick to configure the client and set up the extension in the open browser.",
        "Use setup extension --install to load only the extension in the open browser.",
        "Use setup extension --json --current to get its browser page and selection path.",
        "Use setup instructions to print a Markdown block for your client's instruction file.",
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
    if (name === "quick" && option) return await quickSetup(option, parseBrowserOptions(args.slice(2)));
    if (name === "extension") {
      if (option === "--list" && args.length === 2) {
        for (const browser of BROWSERS.values()) console.log(browser.id + "\t" + browser.family + "\t" + browser.name);
        return 0;
      }
      const options = parseBrowserOptions(args.slice(1), true);
      const openOnly = options.current || ["--install", "--open"].includes(options.mode);
      return await extensionSetup(options.mode, await selectBrowser(options.browser, options.executable, openOnly));
    }
    if (name === "doctor" && args.length <= 2 && [undefined, "--json"].includes(option)) {
      return await doctor(option === "--json");
    }
    if (args.length === 1 && name === "instructions") {
      console.log(["## KorsanMCP for current facts and images", "", ...WEB_TOOL_ROUTING.map((rule) => "- " + rule)].join("\n"));
      return 0;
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
