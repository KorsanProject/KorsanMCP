import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WEB_TOOL_ROUTING } from "../shared/prompt.mjs";
import { HOST, PORT } from "../shared/protocol.mjs";
import { readBridgeHealth } from "./lib/bridge.mjs";

const SERVER = fileURLToPath(new URL("./server.mjs", import.meta.url));
const EXTENSION = fileURLToPath(new URL("../extension", import.meta.url));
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
  opencode: { label: "OpenCode V2", file: OPENCODE, keys: ["mcp", "servers"], format: "opencode", protocol: "legacy" },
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
  if (client.format === "opencode" && isObject(config.mcp)) {
    const v2 = client.protocol === "legacy";
    const isLegacyEntry = (value) => isObject(value) && ["local", "remote"].includes(value.type);
    const hasV1 = Object.values(config.mcp).some(isLegacyEntry);
    const hasV2 = Object.hasOwn(config.mcp, "servers") && !isLegacyEntry(config.mcp.servers);
    if ((v2 && hasV1) || (!v2 && hasV2)) {
      throw new Error("This OpenCode configuration uses the other dialect. Choose opencode for V2 or opencode-v1 for V1.");
    }
  }

  const section = configSection(config, client);
  const existing = section[SERVER_NAME];
  const entry = clientEntry(client, launchSettings());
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

async function doctor() {
  console.log("Node " + process.versions.node + " at " + process.execPath);
  console.log("Server " + SERVER);
  console.log("Extension " + EXTENSION);
  const address = "http://" + HOST + ":" + PORT + "/health";
  const health = await readBridgeHealth();
  if (!health) {
    console.error("Bridge unavailable at " + address + ". Start KorsanMCP from an MCP client and check the configured port.");
    return 1;
  }
  if (!health.extension) {
    console.error("Bridge running. Open Chrome and load Korsan MCP Bridge from the extension path above.");
    return 1;
  }
  console.log("Bridge running and browser extension connected at " + HOST + ":" + PORT);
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
        "       korsan-mcp setup instructions",
        "       korsan-mcp setup doctor",
        "",
        "Print the local MCP configuration or merge it into a JSON config with --write.",
        "Use setup instructions to print a Markdown block for your client's instruction file.",
        "Load the Chrome extension from " + EXTENSION,
      ].join("\n"));
      return 0;
    }
    if (args.length === 1 && name === "--list") {
      for (const [id, client] of Object.entries(CLIENTS)) {
        console.log(id + "\t" + client.label + "\t" + (client.file || client.hint));
      }
      return 0;
    }
    if (args.length === 1 && name === "doctor") return await doctor();
    if (args.length === 1 && name === "instructions") {
      console.log(["## KorsanMCP for current facts and images", "", ...WEB_TOOL_ROUTING.map((rule) => "- " + rule)].join("\n"));
      return 0;
    }
    if (option === "--write" && args.length <= 3) {
      const result = await writeClientConfig(name, target);
      console.log((result.changed ? "Configured " : "Already configured in ") + result.file);
      if (result.backup) console.log("Backup " + result.backup);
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
