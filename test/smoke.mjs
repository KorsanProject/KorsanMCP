import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { LIMITS } from "../shared/protocol.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const PORT = 8899;
const home = fs.mkdtempSync(path.join(os.tmpdir(), "korsan-test-"));
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const checks = [];
function check(name, fn) {
  checks.push({ name, fn });
}

// ---------------------------------------------------------------------------
// 1. The merged service worker must compile as one script scope. Duplicate
//    top-level const/let/function declarations throw here, exactly like Chrome.
// ---------------------------------------------------------------------------
check("service-worker scope has no duplicate declarations", () => {
  const sources = [
    "extension/sse.js",
    "extension/engines/claude.js",
    "extension/engines/qwen.js",
    "extension/engines/googleai.js",
    "extension/engines/hark.js",
    "extension/bridge.js",
  ].map(read);
  assert.doesNotThrow(() => new Function(sources.join("\n;\n")));
});

check("all four engines load into one extension scope", () => {
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    WebSocket,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    crypto,
    fetch,
    URL,
    FormData,
    File,
    AbortController,
    chrome: {
      action: { setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {} },
      storage: { local: { get: async () => ({}) }, session: { get: async () => ({}), set: async () => {} } },
      runtime: { getManifest: () => ({ version: "2.0.0" }) },
      alarms: { get: async () => null, create: () => {} },
      declarativeNetRequest: { updateDynamicRules: async () => {} },
    },
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const file of [
    "extension/sse.js",
    "extension/engines/claude.js",
    "extension/engines/qwen.js",
    "extension/engines/googleai.js",
    "extension/engines/hark.js",
    "extension/bridge.js",
  ]) {
    vm.runInContext(read(file), sandbox, { filename: file });
  }
  for (const engine of ["ClaudeEngine", "QwenEngine", "GoogleAiEngine", "HarkEngine"]) {
    assert.equal(typeof sandbox[engine].ask, "function", engine + ".ask missing");
  }
  assert.equal(typeof sandbox.KorsanBridge.connect, "function");
  assert.equal(typeof sandbox.KorsanBridge.providers, "function");
});

check("DNR rule ids do not collide", () => {
  assert.match(read("extension/engines/claude.js"), /const CLAUDE_DNR_RULE_IDS\s*=\s*\[1\]/);
  assert.match(read("extension/engines/qwen.js"), /const QWEN_DNR_RULE_IDS\s*=\s*\[101,\s*102\]/);
  assert.match(read("extension/engines/qwen.js"), /id:\s*101,/);
  assert.match(read("extension/engines/qwen.js"), /id:\s*102,/);
});

check("manifest covers every provider host", () => {
  const manifest = JSON.parse(read("extension/manifest.json"));
  const hosts = manifest.host_permissions.join(" ");
  for (const host of ["claude.ai", "qwen.ai", "qwen.com", "hark.com", "google.com", "127.0.0.1"]) {
    assert.ok(hosts.includes(host), "missing host permission " + host);
  }
  for (const permission of ["alarms", "cookies", "declarativeNetRequest", "storage", "tabs"]) {
    assert.ok(manifest.permissions.includes(permission), "missing permission " + permission);
  }
});

// ---------------------------------------------------------------------------
// 2. Boot the real MCP server and a fake extension, then drive every tool.
// ---------------------------------------------------------------------------
const child = spawn(process.execPath, [path.join(root, "mcp", "server.mjs")], {
  env: { ...process.env, KORSAN_MCP_PORT: String(PORT), KORSAN_MCP_HOME: home },
  stdio: ["pipe", "pipe", "pipe"],
});

let stderr = "";
child.stderr.setEncoding("utf8");
child.stderr.on("data", (chunk) => { stderr += chunk; });

let nextId = 1;
const pending = new Map();
let stdoutBuffer = "";
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  stdoutBuffer += chunk;
  let index;
  while ((index = stdoutBuffer.indexOf("\n")) >= 0) {
    const line = stdoutBuffer.slice(0, index).trim();
    stdoutBuffer = stdoutBuffer.slice(index + 1);
    if (!line) continue;
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    const entry = pending.get(message.id);
    if (!entry) continue;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  }
});

function rpc(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      reject(new Error("MCP timeout: " + method));
    }, 20000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

function tool(name, args) {
  return rpc("tools/call", { name, arguments: args });
}

async function waitForBridge() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch("http://127.0.0.1:" + PORT + "/health");
      if (response.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("bridge never started:\n" + stderr);
}

// Real extension bridge in a VM, with stub engines. This exercises the actual
// provider dispatch and the ok:false -> JSON-RPC error mapping.
let claudeMode = "ok";
let seen = [];
const sockets = [];
let bridgeContext = null;

class TrackedWebSocket extends WebSocket {
  constructor(url) {
    super(url);
    sockets.push(this);
  }
}

function stubEngines() {
  const record = (provider, op) => seen.push(provider + "." + op);
  return {
    ClaudeEngine: {
      ask: async () => {
        record("claude", "ask");
        if (claudeMode === "quota") return { ok: false, error: "Claude quota reached; resets in 3h.", code: "quota" };
        if (claudeMode === "code") {
          return {
            text: JSON.stringify({ summary: "added a.ts", files: [{ path: "src/a.ts", content: "export const a = 1;\n", complete: true }] }),
            chatId: "chat-code", parentId: "p-code", mode: "thinking", model: "claude-sonnet-5-5", elapsedMs: 5,
          };
        }
        return { text: "PLAN FROM CLAUDE", chatId: "chat-1", parentId: "p-1", mode: "thinking", model: "claude-sonnet-5-5", elapsedMs: 5 };
      },
      status: async () => ({ loggedIn: true, busy: false }),
      models: async () => ["claude-sonnet-5-5"],
      stop: async () => ({ ok: true, stopped: true }),
      unblock: async () => ({ ok: true, message: "refreshed the open tab" }),
      diagnostics: async () => ({ ok: true }),
    },
    QwenEngine: {
      ask: async () => ({ text: "QWEN FALLBACK ANSWER", chatId: "qchat-1", parentId: "qp-1", mode: "thinking", model: "qwen4-max", elapsedMs: 4 }),
      status: async () => ({ loggedIn: true, busy: false }),
      models: async () => ["qwen4-max"],
      stop: async () => ({ ok: true, stopped: true }),
      unblock: async () => ({ ok: true, message: "refreshed the Qwen tab" }),
      diagnostics: async () => ({ ok: true }),
    },
    HarkEngine: {
      ask: async (args) => {
        record("hark", "ask");
        if (!args.prompt) return { ok: false, error: "Prompt is empty" };
        return { text: "HARK DID THE BROWSER WORK", conversationId: "conv-1", elapsedMs: 9 };
      },
      status: async () => ({ connected: true, loggedIn: true, busy: false }),
      stop: async () => ({ ok: true, stopped: true }),
    },
    GoogleAiEngine: {
      ask: async (args) => {
        record("googleai", "ask");
        if (!args.prompt) return { ok: false, error: "Prompt is empty" };
        return {
          ok: true,
          answer: "WEB ANSWER",
          citations: [{ url: "https://example.com/src" }],
          images: [{ url: "https://example.com/x.png", kind: "source-thumbnail" }],
          threadId: "gthread-1",
          mstk: "gmstk-1",
          elapsedMs: 7,
        };
      },
      status: async () => ({ mode: "api", busy: false, last: null }),
      stop: async () => ({ ok: true, stopped: true }),
      fetchImage: async () => ({ ok: true, url: "https://example.com/x.png", mimeType: "image/png", size: 3, base64: Buffer.from([137, 80, 78]).toString("base64") }),
    },
  };
}

async function startFakeExtension() {
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    WebSocket: TrackedWebSocket,
    chrome: {
      action: {
        setBadgeBackgroundColor: async () => {},
        setBadgeText: async () => {},
      },
      storage: {
        local: { get: async () => ({ korsanBridgePort: PORT }) },
        session: { get: async () => ({}), set: async () => {} },
      },
      runtime: { getManifest: () => ({ version: "2.0.0" }) },
      alarms: { get: async () => null, create: () => {} },
    },
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read("extension/bridge.js"), sandbox, { filename: "extension/bridge.js" });
  Object.assign(sandbox, stubEngines());
  bridgeContext = sandbox;
  await sandbox.KorsanBridge.connect();
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (sandbox.KorsanBridge.status().connected) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("merged extension bridge did not connect: " + JSON.stringify(sandbox.KorsanBridge.status()));
}

check("MCP handshake announces korsan-mcp", async () => {
  const init = await rpc("initialize", { protocolVersion: "2025-06-18" });
  assert.equal(init.serverInfo.name, "korsan-mcp");
  assert.match(init.instructions, /Claude/);
  assert.match(init.instructions, /fallback/i);
});

check("tools/list exposes the merged tool surface", async () => {
  const listed = await rpc("tools/list", {});
  const names = listed.tools.map((item) => item.name).sort();
  assert.deepEqual(names, [
    "korsan_agent",
    "korsan_image",
    "korsan_models",
    "korsan_prompt",
    "korsan_reply",
    "korsan_status",
    "korsan_stop",
    "korsan_unblock",
    "korsan_web",
  ]);
  const prompt = listed.tools.find((item) => item.name === "korsan_prompt");
  assert.ok(prompt.inputSchema.properties.attachments, "korsan_prompt must accept attachments");
  assert.ok(prompt.inputSchema.properties.contract.enum.includes("code"), "contract must include code");
});

let claudeThread = null;

check("status reports all four providers", async () => {
  const result = await tool("korsan_status", {});
  assert.equal(result.structuredContent.bridge.extension_connected, true);
  assert.deepEqual(result.structuredContent.connected_providers.sort(), ["claude", "googleai", "hark", "qwen"]);
});

check("korsan_prompt uses Claude and stores a thread", async () => {
  const result = await tool("korsan_prompt", { task: "make a plan", contract: "none", timeout_ms: 30000 });
  assert.equal(result.structuredContent.provider, "claude");
  assert.match(result.content[0].text, /PLAN FROM CLAUDE/);
  assert.match(result.content[0].text, /provider: claude/);
  claudeThread = result.structuredContent.thread_id;
  assert.match(claudeThread, /^kor-/);
});

check("korsan_reply continues the same Claude thread", async () => {
  const result = await tool("korsan_reply", { thread_id: claudeThread, message: "step 1 failed", timeout_ms: 30000 });
  assert.equal(result.structuredContent.provider, "claude");
  assert.equal(result.structuredContent.thread_id, claudeThread);
  assert.ok(seen.includes("claude.ask"));
});

check("korsan_prompt drops to Qwen when Claude is unavailable", async () => {
  claudeMode = "quota";
  const result = await tool("korsan_prompt", { task: "plan again", contract: "none", timeout_ms: 30000 });
  assert.equal(result.structuredContent.provider, "qwen");
  assert.equal(result.structuredContent.fallback.from, "claude");
  assert.equal(result.structuredContent.fallback.to, "qwen");
  assert.equal(result.structuredContent.fallback.code, "quota");
  assert.match(result.content[0].text, /QWEN FALLBACK ANSWER/);
  assert.match(result.content[0].text, /fallback: claude -> qwen/);
});

check("fallback can be disabled", async () => {
  const result = await tool("korsan_prompt", { task: "plan again", contract: "none", fallback: false, timeout_ms: 30000 });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.code, "quota");
  assert.match(result.content[0].text, /quota/i);
  claudeMode = "ok";
});

check("explicit qwen stays on Qwen and never reuses a Claude chat id", async () => {
  const fresh = await tool("korsan_prompt", { task: "qwen only", contract: "none", provider: "qwen", timeout_ms: 30000 });
  assert.equal(fresh.structuredContent.provider, "qwen");
  const reused = await tool("korsan_prompt", {
    task: "continue on qwen",
    contract: "none",
    provider: "qwen",
    thread_id: claudeThread,
    timeout_ms: 30000,
  });
  assert.equal(reused.structuredContent.provider, "qwen");
  assert.notEqual(reused.structuredContent.thread_id, claudeThread);
});

check("contract:code returns complete files", async () => {
  claudeMode = "code";
  const result = await tool("korsan_prompt", {
    task: "fix this file",
    attachments: [path.join(root, "package.json")],
    contract: "code",
    timeout_ms: 30000,
  });
  assert.equal(result.structuredContent.contract_ok, true);
  assert.equal(result.structuredContent.result.files[0].path, "src/a.ts");
  assert.match(result.structuredContent.result.files[0].content, /export const a/);
  claudeMode = "ok";
});

check("korsan_web returns a Google AI answer, sources and images", async () => {
  const result = await tool("korsan_web", { prompt: "what changed today", timeout_ms: 30000 });
  assert.match(result.content[0].text, /WEB ANSWER/);
  assert.equal(result.structuredContent.sources[0].url, "https://example.com/src");
  assert.equal(result.structuredContent.images[0].url, "https://example.com/x.png");
  assert.match(result.structuredContent.thread_id, /^kor-/);
});

check("korsan_reply routes a Google AI thread back to Google AI", async () => {
  const web = await tool("korsan_web", { prompt: "more detail", timeout_ms: 30000 });
  const result = await tool("korsan_reply", { thread_id: web.structuredContent.thread_id, message: "and sources?", timeout_ms: 30000 });
  assert.match(result.content[0].text, /WEB ANSWER/);
  assert.ok(seen.filter((entry) => entry === "googleai.ask").length >= 2);
});

check("korsan_agent delegates to Hark and returns the conversation id", async () => {
  const result = await tool("korsan_agent", { task: "open the site and check the price", timeout_ms: 30000 });
  assert.match(result.content[0].text, /HARK DID THE BROWSER WORK/);
  assert.equal(result.structuredContent.conversation_id, "conv-1");
  assert.equal(result.structuredContent.provider, "hark");
});

check("korsan_image returns MCP image content", async () => {
  const result = await tool("korsan_image", { url: "https://example.com/x.png" });
  assert.equal(result.content[0].type, "image");
  assert.equal(result.content[0].mimeType, "image/png");
});

check("korsan_image reads a local image file", async () => {
  const local = path.join(root, "extension", "icons", "icon16.png");
  const result = await tool("korsan_image", { url: local });
  assert.equal(result.content[0].type, "image");
  assert.equal(result.content[0].mimeType, "image/png");
  assert.equal(result.structuredContent.path, local);

  const viaFileUrl = await tool("korsan_image", { url: pathToFileURL(local).href });
  assert.equal(viaFileUrl.content[0].mimeType, "image/png");

  const viaRelative = await tool("korsan_image", { url: path.join("icons", "icon16.png"), cwd: path.join(root, "extension") });
  assert.equal(viaRelative.structuredContent.path, local);
});

check("korsan_image reads multiple local images", async () => {
  const first = path.join(root, "extension", "icons", "icon16.png");
  const second = path.join(root, "extension", "icons", "icon48.png");
  const result = await tool("korsan_image", { images: [first, second] });
  assert.equal(result.content.filter((item) => item.type === "image").length, 2);
  assert.equal(result.structuredContent.count, 2);
  assert.equal(result.structuredContent.images.length, 2);

  const mixed = await tool("korsan_image", { url: "https://example.com/x.png", images: [first] });
  assert.equal(mixed.structuredContent.count, 2);
});

check("korsan_image rejects too many or oversized images", async () => {
  const local = path.join(root, "extension", "icons", "icon16.png");
  const tooMany = await tool("korsan_image", { images: Array(LIMITS.maxAttachments + 1).fill(local) });
  assert.equal(tooMany.isError, true);
  assert.match(tooMany.structuredContent.error, /At most 5 images/);

  const tooBig = path.join(home, "too-big.png");
  const fd = fs.openSync(tooBig, "w");
  fs.ftruncateSync(fd, LIMITS.maxAttachmentBytes + 1);
  fs.closeSync(fd);
  const oversized = await tool("korsan_image", { url: tooBig });
  assert.equal(oversized.isError, true);
  assert.match(oversized.structuredContent.error, /larger than 20 MB/);
});

check("korsan_unblock and korsan_stop reach the right provider", async () => {
  const unblock = await tool("korsan_unblock", { provider: "qwen" });
  assert.match(unblock.content[0].text, /Qwen tab/);
  const stop = await tool("korsan_stop", { provider: "all" });
  for (const provider of ["claude", "qwen", "hark", "googleai"]) {
    assert.equal(stop.structuredContent.stop[provider].ok, true);
  }
});

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------
let failed = 0;

async function main() {
  await waitForBridge();
  await startFakeExtension();
  for (const { name, fn } of checks) {
    try {
      await fn();
      console.log("  ok  " + name);
    } catch (err) {
      failed += 1;
      console.error("  FAIL " + name + "\n       " + String((err && err.message) || err).replace(/\n/g, "\n       "));
    }
  }
  if (failed > 0 && stderr.trim()) console.error("\n[server stderr]\n" + stderr.trim());
  console.log("\n" + (checks.length - failed) + "/" + checks.length + " checks passed");
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    failed += 1;
    console.error("smoke test crashed: " + String((err && err.message) || err));
    if (stderr.trim()) console.error(stderr);
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const openSocket of sockets) {
      try { openSocket.close(); } catch {}
    }
    try { child.stdin.end(); } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
    try { child.kill(); } catch {}
    try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
    // The merged bridge keeps its 20s heartbeat by design; this test process is
    // finished, so exit once the cleanup above has flushed. unref() means a
    // fully idle loop still exits naturally with the right code.
    setTimeout(() => process.exit(process.exitCode || 0), 100).unref();
  });
