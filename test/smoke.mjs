import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { Bridge } from "../mcp/lib/bridge.mjs";
import { encodeFrame, WsConnection } from "../mcp/lib/ws.mjs";
import { LIMITS, VERSION } from "../shared/protocol.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const occupiedPort = http.createServer((_req, res) => res.writeHead(404).end());
occupiedPort.listen(0, "127.0.0.1");
await once(occupiedPort, "listening");
const PORT = occupiedPort.address().port;
const httpPortProbe = http.createServer();
httpPortProbe.listen(0, "127.0.0.1");
await once(httpPortProbe, "listening");
const HTTP_PORT = httpPortProbe.address().port;
await new Promise((resolve) => httpPortProbe.close(resolve));
const HTTP_TOKEN = crypto.randomBytes(32).toString("base64url");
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
    "extension/browser-api.js",
    "extension/sse.js",
    "extension/engines/claude.js",
    "extension/engines/qwen.js",
    "extension/engines/googleai.js",
    "extension/engines/brave.js",
    "extension/engines/hark.js",
    "extension/update-check.js",
    "extension/bridge.js",
  ].map(read);
  assert.doesNotThrow(() => new Function(sources.join("\n;\n")));
});

function createEngineSandbox() {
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
    URLSearchParams,
    FormData,
    File,
    Blob,
    DecompressionStream,
    Response,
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
  return sandbox;
}

check("Hark only returns answers tied to the current request", async () => {
  const currentText = "The requested action was blocked.";
  for (const source of ["stream", "history", "empty"]) {
    const sandbox = createEngineSandbox();
    let stream;
    sandbox.EventSource = class {
      constructor() { stream = this; }
      close() {}
    };
    const old = { id: "old-answer", role: "assistant", triggeredByMessageId: "old-request", content: "An earlier task succeeded." };
    const current = { id: "current-answer", role: "assistant", answersMessageIds: ["current-request"], content: currentText };
    sandbox.fetch = async (url) => {
      const route = new URL(url).pathname;
      let result;
      if (route === "/api/auth/get-session") result = { user: { id: "test-user" }, session: {} };
      else if (route === "/api/messages/send") {
        const emit = value => stream.onmessage({ data: JSON.stringify(value) });
        emit({ type: "snapshot", data: { messages: { [old.id]: old } } });
        emit({ op: "entry_add", entry: "message", value: { ...old, id: "late-old-answer", answersPerson: true, jobStatus: "completed" } });
        emit({ op: "request_update", id: "current-request", value: { state: "completed", finalMessageId: current.id } });
        if (source === "stream") emit({ op: "entry_add", entry: "message", value: current });
        result = { messageId: "current-request" };
      } else if (route === "/api/messages/history") {
        result = { messages: source === "history" ? [current, old] : [old] };
      } else if (route.endsWith("/viewed")) result = {};
      else throw new Error("Unexpected Hark request " + route);
      return new Response(JSON.stringify(result));
    };
    vm.runInContext(read("extension/engines/hark.js"), sandbox);
    const reply = await sandbox.HarkEngine.ask({ prompt: "Do the current task.", conversationId: "test-conversation", timeoutMs: 5000 });
    assert.equal(reply.ok, true);
    assert.equal(reply.messageId, "current-request");
    assert.equal(reply.answerSource, source);
    assert.equal(reply.text, source === "empty" ? "" : currentText);
    assert.equal(reply.assistantMessageId, source === "empty" ? null : current.id);
    assert.ok(!Object.hasOwn(await sandbox.HarkEngine.status(), "lastEvents"));
  }
});

check("all five engines load into one extension scope", () => {
  const sandbox = createEngineSandbox();
  for (const file of [
    "extension/browser-api.js",
    "extension/sse.js",
    "extension/engines/claude.js",
    "extension/engines/qwen.js",
    "extension/engines/googleai.js",
    "extension/engines/brave.js",
    "extension/engines/hark.js",
    "extension/update-check.js",
    "extension/bridge.js",
  ]) {
    vm.runInContext(read(file), sandbox, { filename: file });
  }
  for (const engine of ["ClaudeEngine", "QwenEngine", "GoogleAiEngine", "BraveEngine", "HarkEngine"]) {
    assert.equal(typeof sandbox[engine].ask, "function", engine + ".ask missing");
  }
  assert.equal(typeof sandbox.KorsanUpdateCheck?.checkNow, "function", "update check missing");
  assert.equal(typeof sandbox.KorsanBridge.connect, "function");
  assert.equal(typeof sandbox.KorsanBridge.providers, "function");
});

check("Firefox background page loads the engines and connects using browser APIs", async () => {
  const sandbox = createEngineSandbox();
  const event = { addListener() {} };
  sandbox.browser = sandbox.chrome;
  delete sandbox.chrome;
  Object.assign(sandbox.browser.runtime, { onInstalled: event, onStartup: event, onMessage: event });
  sandbox.browser.alarms.onAlarm = event;
  sandbox.browser.action.onClicked = event;
  sandbox.browser.storage.local.get = async () => ({ korsanBridgePort: 8791 });
  const opened = [];
  sandbox.WebSocket = class {
    constructor(url) { opened.push(url); }
    addEventListener() {}
  };

  const manifest = JSON.parse(read("extension/manifest.firefox.json"));
  for (const script of manifest.background.scripts) {
    vm.runInContext(read("extension/" + script), sandbox, { filename: script });
  }
  await delay(0);
  assert.equal(typeof sandbox.ClaudeEngine.ask, "function");
  assert.equal(typeof sandbox.KorsanBridge.connect, "function");
  assert.deepEqual(opened, ["ws://127.0.0.1:8791/extension"]);
});

check("DNR rule ids do not collide", () => {
  assert.match(read("extension/engines/claude.js"), /const CLAUDE_DNR_RULE_IDS\s*=\s*\[1\]/);
  assert.match(read("extension/engines/qwen.js"), /const QWEN_DNR_RULE_IDS\s*=\s*\[101,\s*102\]/);
  assert.match(read("extension/engines/qwen.js"), /id:\s*101,/);
  assert.match(read("extension/engines/qwen.js"), /id:\s*102,/);
  assert.match(read("extension/engines/brave.js"), /const BRAVE_DNR_RULE_IDS\s*=\s*\[501\]/);
  assert.match(read("extension/engines/brave.js"), /id:\s*501,/);
});

check("manifest covers every provider host", () => {
  const manifest = JSON.parse(read("extension/manifest.json"));
  const hosts = manifest.host_permissions.join(" ");
  for (const host of ["claude.ai", "qwen.ai", "qwen.com", "hark.com", "google.com", "search.brave.com", "127.0.0.1"]) {
    assert.ok(hosts.includes(host), "missing host permission " + host);
  }
  for (const permission of ["alarms", "cookies", "declarativeNetRequest", "storage", "tabs"]) {
    assert.ok(manifest.permissions.includes(permission), "missing permission " + permission);
  }
});

check("WebSocket reassembles messages across reads and continuation frames", () => {
  const socket = new EventEmitter();
  const connection = new WsConnection(socket);
  const messages = [];
  connection.onmessage = (message) => messages.push(message);

  const prefix = "repeated text ".repeat(12);
  const first = encodeFrame(0x1, prefix);
  first[0] &= 0x7f;
  const rest = Buffer.concat([encodeFrame(0x0, "end"), encodeFrame(0x1, "another message")]);
  socket.emit("data", first.subarray(0, 1));
  socket.emit("data", first.subarray(1, 3));
  socket.emit("data", first.subarray(3, 8));
  socket.emit("data", Buffer.concat([first.subarray(8), rest]));
  assert.deepEqual(messages, [prefix + "end", "another message"]);
});

check("Google AI preserves the answer after an inline source card", async () => {
  const sandbox = createEngineSandbox();
  const html = [
    '<p>Use <a href="https://example.com/setup">the setup guide</a> first.</p>',
    '<div data-type="hovc"><div><a href="https://example.com/setup">Setup preview</a></div></div>',
    '<p>Check Windows<br>Check macOS</p>',
    '<p>See <a href="/url?q=https%3A%2F%2Fexample.org%2Fchecks">verification steps</a>.</p>',
    '<template><a href="https://example.net/template">Hidden option</a></template>',
    '<a href="/search?q=setup">Search</a><a href="mailto:help@example.org">Email</a>',
  ].join("");
  sandbox.fetch = async (url) => {
    const path = new URL(url).pathname;
    assert.ok(path === "/search" || path === "/async/folif");
    const body = path === "/search" ? '<div data-xsrf-folif-token="synthetic-token" data-ei="test"></div>' : html;
    return { ok: true, url, status: 200, text: async () => body };
  };
  vm.runInContext(read("extension/engines/googleai.js"), sandbox);
  const result = await sandbox.GoogleAiEngine.ask({ prompt: "What are the setup steps?", includeHtml: false });
  assert.equal(result.ok, true, result.error);
  assert.match(result.answer, /the setup guide \[1\]/);
  assert.match(result.answer, /Check Windows\nCheck macOS/);
  assert.match(result.answer, /verification steps \[2\]/);
  assert.doesNotMatch(result.answer, /Setup preview|Hidden option/);
  assert.equal(result.citations.map((citation) => citation.url).join(","), "https://example.com/setup,https://example.org/checks");
  assert.equal(result.answerHtml, null);
});

check("Google AI encodes inline images without duplicating the data URL", async () => {
  const sandbox = { atob, btoa, TextEncoder };
  sandbox.self = sandbox;
  vm.runInNewContext(read("extension/engines/googleai.js"), sandbox);
  const bytes = Buffer.alloc(65 * 1024, 42);
  const base64 = bytes.toString("base64");
  const image = await sandbox.GoogleAiEngine.fetchImage({ url: "data:image/png;base64," + base64 });
  assert.equal(image.ok, true);
  assert.equal(image.mimeType, "image/png");
  assert.equal(image.size, bytes.length);
  assert.equal(image.base64, base64);
  assert.equal(image.url, undefined);
});

function bravePageDataPayload(query) {
  const settings = [
    { searchLang: 1, country: 2, language: 3, safesearch: 4, forceSafesearch: 5, units: 6, useLocation: 7, geoLocation: 8, premiumCookieName: 9 },
    "en", "us", "en-us", "moderate", false, "metric", true, "37.847x27.954", "__Secure-sku#brave-search-premium",
  ];
  const page = [
    { token: 1, page: 5, experimentalFlags: 6 },
    { q: 2, nonce: 3, sig: 4 },
    query, "test-nonce", "test-sig", "tap", { tapDocumentUpload: 7 }, false,
  ];
  return JSON.stringify({ type: "data", nodes: [{ type: "data", data: settings }, { type: "data", data: page }] });
}

function loadBraveEngine(sandbox) {
  vm.runInContext(read("extension/browser-api.js"), sandbox);
  vm.runInContext(read("extension/engines/brave.js"), sandbox);
  return sandbox.BraveEngine;
}

check("Brave Leo decodes tap page data, streams NDJSON, resolves tools and adopts the rotated conversation", async () => {
  const sandbox = createEngineSandbox();
  let newCount = 0;
  let dataCount = 0;
  let streamCount = 0;
  const streamBodies = [];
  const runToolBodies = [];
  const ndjson = [
    { type: "initial_response", service_response: { web: { results: [
      { title: "Paris - Wikipedia", url: "https://en.wikipedia.org/wiki/Paris", description: "capital" },
      { title: "Britannica", url: "https://www.britannica.com/place/France" },
    ] } } },
    { type: "text_start" },
    { type: "text_delta", delta: "Paris is the capital of France." },
    { type: "augment_with_infobox", query: "Paris, capital of France", service_response: null, tool_use: { type: "tool_use", id: null, name: "augment_with_infobox", arguments: { q: "Paris, capital of France" }, signed_params: { conversation: "conv-1", index: 0, q: "Paris, capital of France", sig: "x", nonce: "y" } } },
    { type: "augment_with_inline_citation", url: "https://www.britannica.com/place/France", title: "France | Britannica", snippet: "Its capital is Paris." },
    { type: "followups", followups: ["What else?"] },
    { type: "usage", prompt_tokens: 10, completion_tokens: 5, reasoning_tokens: 0 },
  ].map((event) => JSON.stringify(event)).join("\n") + "\n";
  sandbox.fetch = async (url, options = {}) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/ask/__data.json") {
      dataCount += 1;
      return new Response(bravePageDataPayload(parsed.searchParams.get("q") || ""), { headers: { "Content-Type": "application/json" } });
    }
    if (parsed.pathname === "/api/tap/v1/new") {
      newCount += 1;
      assert.equal(parsed.searchParams.get("nonce"), "test-nonce");
      assert.equal(parsed.searchParams.get("sig"), "test-sig");
      assert.equal(parsed.searchParams.get("language"), "en");
      assert.equal(parsed.searchParams.get("geoloc"), "37.847x27.954");
      assert.match(parsed.searchParams.get("symmetric_key") || "", /^[A-Za-z0-9_-]{43}$/);
      return new Response(JSON.stringify({ id: "conv-1" }), { headers: { "Content-Type": "application/json" } });
    }
    if (parsed.pathname === "/api/tap/v1/stream") {
      streamCount += 1;
      streamBodies.push(JSON.parse(options.body));
      const headers = { "Content-Type": "text/event-stream; charset=utf-8" };
      if (streamCount === 1) headers["X-Conversation"] = "conv-2";
      return new Response(ndjson, { headers });
    }
    if (parsed.pathname === "/api/tap/v1/run_tool") {
      runToolBodies.push(JSON.parse(options.body));
      assert.equal(parsed.searchParams.get("live_conversation"), "conv-2");
      return new Response(JSON.stringify([{
        type: "augment_with_infobox",
        query: { original: "Paris" },
        service_response: { title: "Paris", url: "https://en.wikipedia.org/wiki/Paris", found_in_urls: ["https://example.com/paris"], images: [{ src: "https://img.example/paris.jpg" }] },
      }]), { headers: { "Content-Type": "application/json" } });
    }
    throw new Error("Unexpected Brave request " + parsed.pathname);
  };
  const BraveEngine = loadBraveEngine(sandbox);
  const result = await BraveEngine.ask({ prompt: "What is the capital of France?", timeoutMs: 10000 });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.answer, "Paris is the capital of France.");
  assert.equal(result.threadId, "conv-2");
  assert.equal(result.symmetricKey.length, 43);
  assert.equal(result.citations.map((citation) => citation.url).join(","), [
    "https://en.wikipedia.org/wiki/Paris",
    "https://www.britannica.com/place/France",
    "https://example.com/paris",
  ].join(","));
  assert.equal(result.images[0].url, "https://img.example/paris.jpg");
  assert.equal(result.enrichments[0].type, "augment_with_infobox");
  assert.equal(result.enrichments[0].counts.found_in_urls, 1);
  assert.equal(result.followups.join(","), "What else?");
  assert.equal(result.usage.promptTokens, 10);
  assert.equal(streamBodies[0].id, "conv-1");
  assert.equal(streamBodies[0].symmetric_key, result.symmetricKey);
  assert.equal(runToolBodies[0].name, "augment_with_infobox");

  const followUp = await BraveEngine.ask({ prompt: "And in one sentence?", threadId: "conv-2", symmetricKey: result.symmetricKey, timeoutMs: 10000 });
  assert.equal(followUp.ok, true, followUp.error);
  assert.equal(newCount, 1);
  assert.equal(dataCount, 1);
  assert.ok(result.timings.totalMs >= 0);
  assert.equal(streamBodies[1].id, "conv-2");
  const publicLast = (await BraveEngine.status()).last;
  assert.equal(publicLast.hasSymmetricKey, true);
  assert.equal(Object.hasOwn(publicLast, "symmetricKey"), false);
});

check("Brave Leo sends a resized image plus thumbnail through stream_multimodal", async () => {
  const sandbox = createEngineSandbox();
  sandbox.createImageBitmap = async () => ({ width: 800, height: 600, close() {} });
  sandbox.OffscreenCanvas = class {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext() { return { drawImage() {} }; }
    async convertToBlob() { return new Blob(["jpeg-bytes"], { type: "image/jpeg" }); }
  };
  let captured = null;
  sandbox.fetch = async (url, options = {}) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/ask/__data.json") {
      return new Response(bravePageDataPayload(parsed.searchParams.get("q") || ""), { headers: { "Content-Type": "application/json" } });
    }
    if (parsed.pathname === "/api/tap/v1/new") return new Response(JSON.stringify({ id: "conv-img" }), { headers: { "Content-Type": "application/json" } });
    if (parsed.pathname === "/api/tap/v1/stream_multimodal") {
      captured = options.body;
      const body = JSON.stringify({ type: "text_delta", delta: "The image contains the text BRAVE LEO TEST 42." }) + "\n";
      return new Response(body, { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
    }
    throw new Error("Unexpected Brave request " + parsed.pathname);
  };
  const BraveEngine = loadBraveEngine(sandbox);
  const result = await BraveEngine.ask({
    prompt: "Describe this image.",
    attachments: [{ name: "shot.png", mimeType: "image/png", bytes: Buffer.from([1, 2, 3]).toString("base64") }],
    timeoutMs: 10000,
  });
  assert.equal(result.ok, true, result.error);
  assert.match(result.answer, /BRAVE LEO TEST 42/);
  assert.equal(result.attachments[0].kind, "image");
  assert.equal(captured.get("id"), "conv-img");
  assert.equal(captured.get("query"), "Describe this image.");
  assert.equal(captured.get("image_file").name, "image.jpg");
  assert.equal(captured.get("thumbnail_file").name, "thumbnail.jpg");
});

check("Brave Leo inlines text documents when upload is disabled and rejects binary ones clearly", async () => {
  const sandbox = createEngineSandbox();
  const streamBodies = [];
  sandbox.fetch = async (url, options = {}) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/ask/__data.json") {
      return new Response(bravePageDataPayload(parsed.searchParams.get("q") || ""), { headers: { "Content-Type": "application/json" } });
    }
    if (parsed.pathname === "/api/tap/v1/new") return new Response(JSON.stringify({ id: "conv-doc" }), { headers: { "Content-Type": "application/json" } });
    if (parsed.pathname === "/api/tap/v1/stream") {
      streamBodies.push(JSON.parse(options.body));
      return new Response(JSON.stringify({ type: "text_delta", delta: "Read it." }) + "\n", { headers: { "Content-Type": "text/event-stream" } });
    }
    throw new Error("Unexpected Brave request " + parsed.pathname);
  };
  const BraveEngine = loadBraveEngine(sandbox);
  const inlined = await BraveEngine.ask({
    prompt: "Summarize this document.",
    attachments: [{ name: "notes.txt", mimeType: "text/plain", bytes: Buffer.from("hello brave sk-12345678901234567890abcd").toString("base64") }],
    timeoutMs: 10000,
  });
  assert.equal(inlined.ok, true, inlined.error);
  assert.equal(inlined.attachments[0].kind, "document-inline");
  assert.match(streamBodies[0].query, /hello brave/);
  assert.doesNotMatch(streamBodies[0].query, /sk-1234567890/);
  assert.match(streamBodies[0].query, /sk-REDACTED/);

  const binary = await BraveEngine.ask({
    prompt: "Summarize this PDF.",
    attachments: [{ name: "notes.pdf", mimeType: "application/pdf", bytes: Buffer.from("%PDF-1.4 fake").toString("base64") }],
    timeoutMs: 10000,
  });
  assert.equal(binary.ok, false);
  assert.equal(binary.code, "brave_document_disabled");
  assert.match(binary.error, /tapDocumentUpload/);
  assert.equal(streamBodies.length, 1);
});

check("Brave Leo passes quote/query_type/goggles, exposes research+thinking, auto-follows up and retries a 503", async () => {
  const sandbox = createEngineSandbox();
  let streamCount = 0;
  const streamBodies = [];
  const streamUrls = [];
  sandbox.fetch = async (url, options = {}) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/ask/__data.json") {
      return new Response(bravePageDataPayload(parsed.searchParams.get("q") || ""), { headers: { "Content-Type": "application/json" } });
    }
    if (parsed.pathname === "/api/tap/v1/new") return new Response(JSON.stringify({ id: "conv-q" }), { headers: { "Content-Type": "application/json" } });
    if (parsed.pathname === "/api/tap/v1/stream") {
      streamCount += 1;
      streamUrls.push(String(url));
      streamBodies.push(JSON.parse(options.body));
      if (streamCount === 1) return new Response("busy", { status: 503 });
      if (streamCount === 2) {
        const lines = [
          { type: "research_start" },
          { type: "research", event: { event: "queries", queries: ["q1"] } },
          { type: "research", event: { event: "analyzing", query: "q1", urls: 5, new_urls: 5 } },
          { type: "thinking_delta", delta: "pondering " },
          { type: "text_delta", delta: "First answer." },
          { type: "followups", followups: ["elaborate please"] },
          { type: "usage", prompt_tokens: 3, completion_tokens: 2, reasoning_tokens: 1 },
        ].map((event) => JSON.stringify(event)).join("\n") + "\n";
        return new Response(lines, { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response(JSON.stringify({ type: "text_delta", delta: "Second answer." }) + "\n", { headers: { "Content-Type": "text/event-stream" } });
    }
    throw new Error("Unexpected Brave request " + parsed.pathname);
  };
  const BraveEngine = loadBraveEngine(sandbox);
  const result = await BraveEngine.ask({
    prompt: "Explain this",
    quote: "selected text",
    queryType: "contextual_explain",
    quoteContext: "ctx",
    gogglesId: "g123",
    isEdit: true,
    autoFollowup: true,
    timeoutMs: 15000,
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.answer, "First answer.");
  assert.equal(result.followupAnswer, "Second answer.");
  assert.equal(result.researchQueries.join(","), "q1");
  assert.equal(result.researchSteps[0].event, "queries");
  assert.equal(result.researchSteps[1].urls, 5);
  assert.match(result.thinking, /pondering/);
  assert.equal(streamCount, 3);
  assert.equal(streamBodies[0].quote, "selected text");
  assert.equal(streamBodies[0].query_type, "contextual_explain");
  assert.equal(streamBodies[0].quote_context, "ctx");
  assert.equal(streamBodies[0].is_edit, true);
  assert.equal(streamBodies[2].query, "elaborate please");
  assert.match(streamUrls[0], /goggles_id=g123/);
});

check("Brave Leo returns partial text when the stream stalls", async () => {
  const sandbox = createEngineSandbox();
  sandbox.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/ask/__data.json") {
      return new Response(bravePageDataPayload(parsed.searchParams.get("q") || ""), { headers: { "Content-Type": "application/json" } });
    }
    if (parsed.pathname === "/api/tap/v1/new") return new Response(JSON.stringify({ id: "conv-stall" }), { headers: { "Content-Type": "application/json" } });
    if (parsed.pathname === "/api/tap/v1/stream") {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "text_delta", delta: "partial text here" }) + "\n"));
        },
      });
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    }
    throw new Error("Unexpected Brave request " + parsed.pathname);
  };
  const BraveEngine = loadBraveEngine(sandbox);
  const result = await BraveEngine.ask({ prompt: "hi", stallTimeoutMs: 300, timeoutMs: 10000 });
  assert.equal(result.ok, false);
  assert.equal(result.code, "brave_stall");
  assert.equal(result.partialText, "partial text here");
  assert.equal(result.detail.partialText, "partial text here");
});

check("Brave Leo search, probe, threads and unblock ops", async () => {
  const sandbox = createEngineSandbox();
  const importedId = "a".repeat(32);
  sandbox.chrome.storage.local = {
    data: {
      braveImportedConversations: { conversations: [{ id: importedId, query: "imported q", ts: 5 }] },
      braveConversationKeys: { [importedId]: "secretkeyvalue" },
    },
    async get(key) { return { [key]: this.data[key] }; },
    async set(patch) { Object.assign(this.data, patch); },
  };
  let tabList = [{ id: 7, url: "https://search.brave.com/ask", active: true }];
  let reloaded = null;
  sandbox.chrome.tabs = {
    query: async () => tabList,
    reload: async (id) => { reloaded = id; },
  };
  const searchValues = [
    { body: 1 }, { response: 2 }, { web: 3 }, { results: 4 },
    [5, 7], { title: 6, url: 8, description: 9 }, "T1", { title: 10, url: 11, description: 12 },
    "https://example.com/1", "snip1", "T2", "https://example.com/2", "snip2",
  ];
  const searchUrls = [];
  sandbox.fetch = async (url) => {
    searchUrls.push(String(url));
    const parsed = new URL(url);
    if (parsed.pathname === "/ask/__data.json") {
      return new Response(bravePageDataPayload(parsed.searchParams.get("q") || ""), { headers: { "Content-Type": "application/json" } });
    }
    if (parsed.pathname === "/search/__data.json") {
      return new Response(JSON.stringify({ type: "data", nodes: [{ type: "data", data: [{ body: 1 }] }, { type: "data", data: searchValues }] }), { headers: { "Content-Type": "application/json" } });
    }
    if (parsed.pathname.endsWith("/serp/v3/_app/version.json")) {
      return new Response(JSON.stringify({ version: "v-test-1" }), { headers: { "Content-Type": "application/json" } });
    }
    throw new Error("Unexpected Brave request " + parsed.pathname);
  };
  const BraveEngine = loadBraveEngine(sandbox);

  const search = await BraveEngine.search({ query: "x", vertical: "web", count: 1 });
  assert.equal(search.ok, true, search.error);
  assert.equal(search.results.length, 1);
  assert.equal(search.results[0].title, "T1");
  assert.equal(search.results[0].url, "https://example.com/1");
  assert.equal(search.results[0].snippet, "snip1");

  const filtered = await BraveEngine.search({ query: "x", vertical: "web", count: 5, freshness: "pw", country: "DE", offset: 1, safesearch: "strict" });
  assert.equal(filtered.ok, true, filtered.error);
  const filteredUrl = searchUrls.find((entry) => entry.includes("tf=pw"));
  assert.ok(filteredUrl, "freshness must map to the tf parameter: " + searchUrls.join(" | "));
  assert.match(filteredUrl, /country=de/);
  assert.match(filteredUrl, /offset=1/);
  assert.match(filteredUrl, /safesearch=strict/);

  const probe = await BraveEngine.probe();
  assert.equal(probe.ok, true, probe.error);
  assert.equal(probe.country, "us");
  assert.equal(probe.paid, false);
  assert.equal(probe.hasToken, true);
  assert.equal(probe.serpVersion, "v-test-1");

  const threads = await BraveEngine.threads();
  assert.equal(threads.ok, true);
  assert.equal(threads.threads[0].id, importedId);
  assert.equal(threads.threads[0].hasKey, true);
  assert.doesNotMatch(JSON.stringify(threads), /secretkeyvalue/);

  const unblock = await BraveEngine.unblock({});
  assert.equal(unblock.ok, true);
  assert.equal(reloaded, 7);
  tabList = [];
  const noTab = await BraveEngine.unblock({});
  assert.equal(noTab.ok, false);
  assert.equal(noTab.code, "brave_no_tab");
});

check("Brave Leo engine runs end-to-end over real HTTP against a mock Brave server", async () => {
  const captured = [];
  const mock = http.createServer((req, res) => {
    const parsed = new URL(req.url, "http://127.0.0.1");
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      if (parsed.pathname === "/ask/__data.json") {
        res.setHeader("Content-Type", "application/json");
        res.end(bravePageDataPayload(parsed.searchParams.get("q") || ""));
      } else if (parsed.pathname === "/api/tap/v1/new") {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ id: "conv-http" }));
      } else if (parsed.pathname === "/api/tap/v1/stream_multimodal") {
        captured.push(body);
        res.setHeader("Content-Type", "text/event-stream");
        res.end(JSON.stringify({ type: "text_delta", delta: "HTTP image answer." }) + "\n");
      } else {
        res.statusCode = 404;
        res.end("nf");
      }
    });
  });
  await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
  try {
    const sandbox = createEngineSandbox();
    sandbox.createImageBitmap = async () => ({ width: 800, height: 600, close() {} });
    sandbox.OffscreenCanvas = class {
      constructor(width, height) { this.width = width; this.height = height; }
      getContext() { return { drawImage() {} }; }
      async convertToBlob() { return new Blob(["jpeg-bytes"], { type: "image/jpeg" }); }
    };
    const base = "http://127.0.0.1:" + mock.address().port;
    sandbox.fetch = (url, options) => fetch(String(url).replace("https://search.brave.com", base), options);
    const BraveEngine = loadBraveEngine(sandbox);
    const result = await BraveEngine.ask({
      prompt: "Describe this image.",
      attachments: [{ name: "shot.png", mimeType: "image/png", bytes: Buffer.from([9, 8, 7]).toString("base64") }],
      timeoutMs: 10000,
    });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.answer, "HTTP image answer.");
    assert.equal(captured.length, 1);
    assert.match(captured[0], /name="image_file"/);
    assert.match(captured[0], /name="thumbnail_file"/);
    assert.match(captured[0], /name="query"/);
  } finally {
    await new Promise((resolve) => mock.close(resolve));
  }
});

check("Brave Leo queues concurrent asks instead of failing busy", async () => {
  const sandbox = createEngineSandbox();
  const queries = [];
  sandbox.fetch = async (url, options = {}) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/ask/__data.json") {
      return new Response(bravePageDataPayload(parsed.searchParams.get("q") || ""), { headers: { "Content-Type": "application/json" } });
    }
    if (parsed.pathname === "/api/tap/v1/new") return new Response(JSON.stringify({ id: "conv-q" + queries.length }), { headers: { "Content-Type": "application/json" } });
    if (parsed.pathname === "/api/tap/v1/stream") {
      const body = JSON.parse(options.body);
      queries.push(body.query);
      if (queries.length === 1) await delay(250);
      return new Response(JSON.stringify({ type: "text_delta", delta: "answer to " + body.query }) + "\n", { headers: { "Content-Type": "text/event-stream" } });
    }
    throw new Error("Unexpected Brave request " + parsed.pathname);
  };
  const BraveEngine = loadBraveEngine(sandbox);
  const [first, second] = await Promise.all([
    BraveEngine.ask({ prompt: "first question", timeoutMs: 10000 }),
    BraveEngine.ask({ prompt: "second question", timeoutMs: 10000 }),
  ]);
  assert.equal(first.ok, true, first.error);
  assert.equal(second.ok, true, second.error);
  assert.deepEqual(queries, ["first question", "second question"]);
});

check("Brave Leo sends multiple images as one labeled contact sheet", async () => {
  const sandbox = createEngineSandbox();
  sandbox.createImageBitmap = async () => ({ width: 800, height: 600, close() {} });
  sandbox.OffscreenCanvas = class {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext() { return { drawImage() {}, fillRect() {}, fillText() {} }; }
    async convertToBlob() { return new Blob(["sheet-bytes"], { type: "image/jpeg" }); }
  };
  let captured = null;
  sandbox.fetch = async (url, options = {}) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/ask/__data.json") {
      return new Response(bravePageDataPayload(parsed.searchParams.get("q") || ""), { headers: { "Content-Type": "application/json" } });
    }
    if (parsed.pathname === "/api/tap/v1/new") return new Response(JSON.stringify({ id: "conv-sheet" }), { headers: { "Content-Type": "application/json" } });
    if (parsed.pathname === "/api/tap/v1/stream_multimodal") {
      captured = options.body;
      return new Response(JSON.stringify({ type: "text_delta", delta: "Two images described." }) + "\n", { headers: { "Content-Type": "text/event-stream" } });
    }
    throw new Error("Unexpected Brave request " + parsed.pathname);
  };
  const BraveEngine = loadBraveEngine(sandbox);
  const png = Buffer.from([1, 2, 3]).toString("base64");
  const result = await BraveEngine.ask({
    prompt: "Compare these images.",
    attachments: [
      { name: "a.png", mimeType: "image/png", bytes: png },
      { name: "b.png", mimeType: "image/png", bytes: png },
    ],
    timeoutMs: 10000,
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.answer, "Two images described.");
  assert.equal(captured.get("image_file").name, "image.jpg");
  assert.match(captured.get("query"), /contact sheet/);
  assert.match(captured.get("query"), /Image 1 through Image 2/);
});

check("Brave Leo inlines FlateDecode PDF text when document upload is disabled", async () => {
  const sandbox = createEngineSandbox();
  const streamBodies = [];
  sandbox.fetch = async (url, options = {}) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/ask/__data.json") {
      return new Response(bravePageDataPayload(parsed.searchParams.get("q") || ""), { headers: { "Content-Type": "application/json" } });
    }
    if (parsed.pathname === "/api/tap/v1/new") return new Response(JSON.stringify({ id: "conv-pdf" }), { headers: { "Content-Type": "application/json" } });
    if (parsed.pathname === "/api/tap/v1/stream") {
      streamBodies.push(JSON.parse(options.body));
      return new Response(JSON.stringify({ type: "text_delta", delta: "PDF read." }) + "\n", { headers: { "Content-Type": "text/event-stream" } });
    }
    throw new Error("Unexpected Brave request " + parsed.pathname);
  };
  const content = "BT /F1 24 Tf 72 720 Td (Lena loves chess and hiking) Tj ET";
  const compressed = zlib.deflateSync(Buffer.from(content, "utf8"));
  const pdf = Buffer.concat([
    Buffer.from("%PDF-1.4\n1 0 obj<</Length " + compressed.length + "/Filter/FlateDecode>>stream\n", "utf8"),
    compressed,
    Buffer.from("\nendstream endobj\ntrailer<</Root 1 0 R>>\n%%EOF", "utf8"),
  ]);
  const BraveEngine = loadBraveEngine(sandbox);
  const result = await BraveEngine.ask({
    prompt: "Summarize this PDF.",
    attachments: [{ name: "notes.pdf", mimeType: "application/pdf", bytes: pdf.toString("base64") }],
    timeoutMs: 10000,
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.attachments[0].kind, "document-inline");
  assert.match(streamBodies[0].query, /Lena loves chess and hiking/);
});

check("bridge rejects a second extension instance with a different id", async () => {
  const probeServer = http.createServer();
  await new Promise((resolve) => probeServer.listen(0, "127.0.0.1", resolve));
  const dupPort = probeServer.address().port;
  await new Promise((resolve) => probeServer.close(resolve));
  const dupBridge = new Bridge({ port: dupPort, log: () => {} });
  await dupBridge.start();
  try {
    const connect = (id) => new Promise((resolve, reject) => {
      const ws = new WebSocket("ws://127.0.0.1:" + dupPort + "/extension");
      const messages = [];
      ws.addEventListener("message", (event) => {
        try { messages.push(JSON.parse(String(event.data))); } catch { /* ignore */ }
      });
      ws.addEventListener("open", () => {
        ws.send(JSON.stringify({ t: "hello", name: "korsan-mcp-bridge", role: "extension", id, version: "2.11.0", family: "chromium", providers: ["claude"] }));
        resolve({ ws, messages });
      });
      ws.addEventListener("error", reject);
    });
    const first = await connect("a".repeat(32));
    await delay(100);
    const rpcPromise = dupBridge.rpc("claude", "status", {}, 5000);
    first.ws.addEventListener("message", (event) => {
      let message;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      if (message.t === "rpc") first.ws.send(JSON.stringify({ t: "rpc", id: message.id, ok: true, result: { alive: true } }));
    });
    const second = await connect("b".repeat(32));
    await delay(200);
    const rejected = second.messages.find((message) => message.t === "rejected");
    assert.ok(rejected, "second instance should be rejected, got: " + JSON.stringify(second.messages));
    const result = await rpcPromise;
    assert.equal(result.alive, true);
    const described = await dupBridge.describe();
    assert.equal(described.duplicate_extension_rejections, 1);
    assert.equal(described.extension_id, "a".repeat(32));
    first.ws.close();
    second.ws.close();
  } finally {
    await dupBridge.stop();
  }
});

// ---------------------------------------------------------------------------
// 2. Boot the real MCP server and a fake extension, then drive every tool.
// ---------------------------------------------------------------------------
const child = spawn(process.execPath, [path.join(root, "mcp", "server.mjs")], {
  env: {
    ...process.env,
    KORSAN_MCP_PORT: String(PORT),
    KORSAN_MCP_HOME: home,
    KORSAN_PC_ROOT: path.join(home, "shared"),
    KORSAN_HTTP_PORT: String(HTTP_PORT),
    KORSAN_HTTP_TOKEN: HTTP_TOKEN,
    KORSAN_STORE_TRANSCRIPTS: "1",
    KORSAN_UPDATE_CHECK: "0",
  },
  stdio: ["pipe", "pipe", "pipe"],
});

let stderr = "";
child.stderr.setEncoding("utf8");
child.stderr.on("data", (chunk) => { stderr += chunk; });

let nextId = 1;
const pending = new Map();
const notifications = [];
const serverRequests = [];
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
    if (message.method && message.id === undefined) { notifications.push(message); continue; }
    if (message.method && typeof message.id === "string") {
      // Server -> client requests (sampling/roots): answer like a client
      // that declared both capabilities.
      serverRequests.push(message);
      const result = message.method === "sampling/createMessage"
        ? { model: "test-client-model", stopReason: "endTurn", content: { type: "text", text: "VERIFIED BY CLIENT SAMPLING" } }
        : message.method === "roots/list"
          ? { roots: [{ uri: pathToFileURL(path.join(home, "client-root")).href, name: "test-root" }] }
          : undefined;
      if (result) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\n");
      continue;
    }
    const entry = pending.get(message.id);
    if (!entry) continue;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  }
});

function rpcWithId(id, method, params) {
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

function rpcRequest(method, params) {
  const id = nextId++;
  return { id, promise: rpcWithId(id, method, params) };
}

function rpc(method, params) {
  return rpcRequest(method, params).promise;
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
let braveMode = "ok";
let braveHangResolve = null;
let seen = [];
let lastGoogleRequest;
let lastBraveRequest;
let lastClaudeRequest;
let harkAnswer = "HARK DID THE BROWSER WORK\nKORSAN_TASK_STATUS: completed";
const earlierHarkAnswer = "An earlier Hark request succeeded.";
const sockets = [];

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
      ask: async (args) => {
        record("claude", "ask");
        lastClaudeRequest = args;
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
      unblock: async () => { record("claude", "unblock"); return { ok: true, message: "refreshed the open tab" }; },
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
        assert.match(args.prompt, /what you actually did during this request/);
        assert.match(args.prompt, /KORSAN_TASK_STATUS/);
        return { ok: true, text: harkAnswer, conversationId: "conv-1", messageId: "hark-current-request", elapsedMs: 9 };
      },
      status: async () => ({
        connected: true, loggedIn: true, busy: false,
        last: { text: earlierHarkAnswer },
        lastEvents: [{ type: "snapshot", data: { messages: [{ content: earlierHarkAnswer }] } }],
        harkLastAssistant: { content: earlierHarkAnswer },
      }),
      stop: async () => ({ ok: true, stopped: true }),
    },
    GoogleAiEngine: {
      ask: async (args) => {
        record("googleai", "ask");
        lastGoogleRequest = args;
        if (!args.prompt) return { ok: false, error: "Prompt is empty" };
        return {
          ok: true,
          answer: "WEB ANSWER",
          citations: [{ title: "Setup guide", url: "https://example.com/src" }],
          images: [{ url: "https://example.com/x.png", kind: "source-thumbnail" }],
          ...(args.prompt.startsWith("and sources?") ? {} : { threadId: "gthread-1", mstk: "gmstk-1" }),
          answerHtml: "<p>WEB ANSWER</p>",
          elapsedMs: 7,
        };
      },
      status: async () => ({ mode: "api", busy: false, last: null }),
      stop: async () => ({ ok: true, stopped: true }),
      fetchImage: async ({ url }) => {
        const oversized = url.endsWith("/oversized.png");
        const size = oversized ? LIMITS.maxAttachmentBytes + 1 : LIMITS.maxAttachmentBytes;
        const bytes = oversized || url.endsWith("/large.png") ? Buffer.alloc(size, 42) : Buffer.from([137, 80, 78]);
        return { ok: true, url, mimeType: "image/png", size: oversized ? 3 : bytes.length, base64: bytes.toString("base64") };
      },
    },
    BraveEngine: {
      ask: async (args) => {
        record("brave", "ask");
        lastBraveRequest = args;
        args._progress?.({ progress: 42, message: "working" });
        if (braveMode === "ratelimit") return { ok: false, error: "Brave Leo rate-limited this session (HTTP 429).", code: "brave_rate_limited" };
        if (braveMode === "hang") return new Promise((resolve) => { braveHangResolve = resolve; });
        if (!args.prompt) return { ok: false, error: "Prompt is empty" };
        const continued = Boolean(args.threadId || args.conversationId);
        return {
          ok: true,
          answer: "BRAVE LEO ANSWER",
          citations: [{ title: "Example", url: "https://example.com/brave" }],
          images: [{ url: "https://example.com/brave.png", kind: "enrichment-image" }],
          followups: ["Follow-up?"],
          usage: { promptTokens: 10, completionTokens: 5, reasoningTokens: 0 },
          threadId: continued ? args.threadId : "brave-conv-1",
          conversationId: continued ? args.threadId : "brave-conv-1",
          symmetricKey: "brave-symmetric-key-0000000000000000001",
          elapsedMs: 9,
        };
      },
      status: async () => ({ mode: "api", busy: false, last: null }),
      stop: async () => {
        record("brave", "stop");
        if (braveHangResolve) { const resolve = braveHangResolve; braveHangResolve = null; resolve({ ok: false, error: "Stopped" }); }
        return { ok: true, stopped: true };
      },
      unblock: async () => { record("brave", "unblock"); return { ok: true, opened: "https://search.brave.com/ask", message: "Reloaded the Brave Ask tab so its browser check can run there." }; },
      diagnostics: async () => ({ ok: true }),
      probe: async () => { record("brave", "probe"); return { ok: true, country: "us", paid: false, documentUploadEnabled: false }; },
      threads: async () => { record("brave", "threads"); return { ok: true, threads: [{ id: "b".repeat(32), query: "imported q", ts: 1, hasKey: true }] }; },
      search: async (args) => {
        record("brave", "search");
        return { ok: true, query: args.query, vertical: args.vertical, results: [{ title: "Result", url: "https://example.com/r", snippet: "snip" }], url: "https://search.brave.com/" + args.vertical + "?q=x", elapsedMs: 3 };
      },
    },
  };
}

function createFakeExtension(WebSocketType = TrackedWebSocket) {
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    WebSocket: WebSocketType,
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
  vm.runInContext(read("extension/browser-api.js"), sandbox, { filename: "extension/browser-api.js" });
  vm.runInContext(read("extension/bridge.js"), sandbox, { filename: "extension/bridge.js" });
  Object.assign(sandbox, stubEngines());
  return sandbox;
}

async function startFakeExtension() {
  const sandbox = createFakeExtension();
  await sandbox.KorsanBridge.connect();
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (sandbox.KorsanBridge.status().connected) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("merged extension bridge did not connect: " + JSON.stringify(sandbox.KorsanBridge.status()));
}

check("extension shares a connection in progress and drops replies after reconnect", async () => {
  const opened = [];
  class TestSocket extends EventTarget {
    constructor() {
      super();
      this.readyState = 0;
      this.sent = [];
      opened.push(this);
      queueMicrotask(() => {
        this.readyState = 1;
        this.dispatchEvent(new Event("open"));
      });
    }
    send(payload) {
      this.sent.push(JSON.parse(payload));
    }
    close() {
      this.readyState = 3;
      this.dispatchEvent(new Event("close"));
    }
  }

  const sandbox = createFakeExtension(TestSocket);
  sandbox.setInterval = () => 1;
  sandbox.clearInterval = () => {};
  let finishAsk;
  sandbox.HarkEngine.ask = () => new Promise((resolve) => { finishAsk = resolve; });
  const extension = sandbox.KorsanBridge;
  await Promise.all([extension.connect(), extension.ensure()]);
  assert.equal(opened.length, 1);

  const [first] = opened;
  first.dispatchEvent(Object.assign(new Event("message"), {
    data: JSON.stringify({ t: "rpc", id: 1, provider: "hark", op: "ask", args: {} }),
  }));
  first.close();
  await extension.connect();
  finishAsk({ text: "finished on the old connection" });
  await delay(0);
  assert.deepEqual(opened[1].sent.map((message) => message.t), ["hello"]);
});

check("bridge finds and forwards to a local leader with an unavailable global proxy", async () => {
  const bridge = new Bridge({ port: 0 });
  const previousAgent = http.globalAgent;
  const unavailableProxy = new http.Agent();
  unavailableProxy.createConnection = (_options, callback) => {
    callback(new Error("Configured proxy is unavailable"));
  };
  let follower;
  let socket;
  try {
    http.globalAgent = unavailableProxy;
    await bridge.start();
    const { port } = bridge.server.address();
    follower = new Bridge({ port });
    assert.equal(await follower.start(), "follower");
    socket = new WebSocket("ws://127.0.0.1:" + port + "/extension");
    await once(socket, "open");
    assert.equal((await follower.describe()).extension_connected, true);
    const disconnect = once(socket, "message").then(() => socket.close());
    const request = follower.rpc("googleai", "ask", { prompt: "wait for the response" }, 0);
    await Promise.all([
      disconnect,
      assert.rejects(Promise.race([
        request,
        delay(1000, null, { ref: false }).then(() => { throw new Error("request survived disconnect"); }),
      ]), { code: "extension" }),
    ]);
    assert.equal((await bridge.describe()).pending, 0);
  } finally {
    http.globalAgent = previousAgent;
    unavailableProxy.destroy();
    socket?.close();
    await follower?.stop();
    await bridge.stop();
  }
});

check("MCP handshake announces korsan-mcp", async () => {
  const init = await rpc("initialize", { protocolVersion: "2025-06-18" });
  assert.equal(init.serverInfo.name, "korsan-mcp");
  assert.deepEqual(init.capabilities.extensions, { "io.modelcontextprotocol/tasks": {} });
  assert.match(init.instructions, /Claude/);
  assert.match(init.instructions, /fallback/i);
  assert.match(init.instructions, /korsan_web.*current facts/);
  assert.match(init.instructions, /Google AI Mode reads the images and returns text/);
  assert.match(init.instructions, /error persists.*korsan_consult/);
  assert.match(init.instructions, /pc_list_files.*pc_read_file/);
});

check("tools/list exposes the merged tool surface", async () => {
  const listed = await rpc("tools/list", {});
  const names = listed.tools.map((item) => item.name).sort();
  assert.deepEqual(names.filter(name => name.startsWith("korsan_")), [
    "korsan_agent",
    "korsan_consult",
    "korsan_image",
    "korsan_models",
    "korsan_prompt",
    "korsan_reply",
    "korsan_search",
    "korsan_status",
    "korsan_stop",
    "korsan_unblock",
    "korsan_web",
  ]);
  for (const name of ["pc_list_files", "pc_run_background", "pc_screenshot"]) assert.ok(names.includes(name));
  const consult = listed.tools[0];
  assert.equal(consult.name, "korsan_consult");
  assert.deepEqual(consult.inputSchema.required, ["task"]);
  assert.deepEqual(consult.inputSchema.properties.need.enum, ["advice", "web"]);
  const prompt = listed.tools.find((item) => item.name === "korsan_prompt");
  assert.ok(prompt.inputSchema.properties.attachments, "korsan_prompt must accept attachments");
  assert.ok(prompt.inputSchema.properties.contract.enum.includes("code"), "contract must include code");
  const web = listed.tools.find((item) => item.name === "korsan_web");
  assert.match(web.description, /current facts/);
  assert.match(web.description, /returns text for models that cannot view images/);
  assert.match(web.inputSchema.properties.images.description, /explain in text/);
  assert.equal(web.annotations.readOnlyHint, true);
  assert.equal(web.annotations.openWorldHint, true);
  assert.equal(web.outputSchema.type, "object");
  assert.equal(web.outputSchema.additionalProperties, true);
  assert.ok(web.outputSchema.properties.answer);
  const del = listed.tools.find((item) => item.name === "pc_delete_file");
  assert.equal(del.annotations?.destructiveHint, true);
  const readTool = listed.tools.find((item) => item.name === "pc_read_file");
  assert.equal(readTool.annotations?.readOnlyHint, true);
  for (const item of listed.tools) {
    assert.equal(item.outputSchema?.type, "object", item.name + " must declare an outputSchema");
  }
});

check("tasks extension returns a handle and completes through polling", async () => {
  await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: { sampling: {}, roots: {} },
  });
  const tasksMeta = { "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/tasks": {} } } };
  braveMode = "hang";
  const created = await rpc("tools/call", {
    name: "korsan_web",
    arguments: { prompt: "research this slowly", provider: "brave" },
    _meta: tasksMeta,
  });
  assert.equal(created.resultType, "task");
  assert.equal(created.status, "working");
  assert.ok(created.taskId);
  assert.equal(created.pollIntervalMs, 1000);

  const working = await rpc("tasks/get", { taskId: created.taskId });
  assert.equal(working.status, "working");
  await assert.rejects(rpc("tasks/get", { taskId: "missing-task" }), /Unknown task/);

  braveHangResolve({
    ok: true,
    answer: "TASK BRAVE ANSWER",
    citations: [{ title: "Task source", url: "https://example.com/task" }],
    images: [],
    followups: [],
    threadId: "brave-task-1",
    conversationId: "brave-task-1",
    elapsedMs: 3,
  });
  braveHangResolve = null;
  let done = null;
  for (let attempt = 0; attempt < 50 && !done; attempt += 1) {
    await delay(50);
    const view = await rpc("tasks/get", { taskId: created.taskId });
    if (view.status === "completed") done = view;
  }
  braveMode = "ok";
  assert.ok(done, "task should complete after the provider resolves");
  assert.equal(done.result.structuredContent.answer, "TASK BRAVE ANSWER");
});

check("tasks cancel stops the provider work and stays cancelled", async () => {
  const tasksMeta = { "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/tasks": {} } } };
  braveMode = "hang";
  const created = await rpc("tools/call", {
    name: "korsan_web",
    arguments: { prompt: "research this forever", provider: "brave" },
    _meta: tasksMeta,
  });
  assert.equal(created.status, "working");
  const cancelled = await rpc("tasks/cancel", { taskId: created.taskId });
  assert.equal(cancelled.status, "cancelled");
  braveMode = "ok";
  await delay(150);
  const after = await rpc("tasks/get", { taskId: created.taskId });
  assert.equal(after.status, "cancelled");
  assert.ok(seen.includes("brave.stop"), "cancel should stop the brave provider");
});

check("extension daily update check records a newer release and badges it", async () => {
  const sandbox = createEngineSandbox();
  const store = {};
  let badgeText = null;
  let fetches = 0;
  sandbox.chrome.storage.local.get = async (keys) => {
    const out = {};
    for (const key of [].concat(keys)) if (key in store) out[key] = store[key];
    return out;
  };
  sandbox.chrome.storage.local.set = async (items) => { Object.assign(store, items); };
  sandbox.chrome.action.setBadgeText = async ({ text }) => { badgeText = text; };
  sandbox.chrome.runtime.getManifest = () => ({ version: VERSION });
  sandbox.fetch = async () => {
    fetches += 1;
    return { ok: true, json: async () => ({ tag_name: "v9.9.9", html_url: "https://example.invalid/release" }) };
  };
  vm.runInContext(read("extension/browser-api.js"), sandbox, { filename: "extension/browser-api.js" });
  vm.runInContext(read("extension/update-check.js"), sandbox, { filename: "extension/update-check.js" });
  const updateCheck = sandbox.KorsanUpdateCheck;
  assert.equal(typeof updateCheck?.checkNow, "function");
  assert.equal(updateCheck.compareVersions("2.14.0", "2.9.0"), 1);
  assert.equal(updateCheck.compareVersions("v2.14.0", "2.14.0"), 0);

  const result = await updateCheck.checkNow({ force: true });
  assert.equal(result.latestVersion, "9.9.9");
  assert.equal(result.updateAvailable, true);
  assert.equal(store.updateCheck.updateAvailable, true);
  assert.equal(badgeText, "!");

  const cached = await updateCheck.checkNow();
  assert.equal(cached.latestVersion, "9.9.9");
  assert.equal(fetches, 1, "second check within a day must use the cache");
  assert.deepEqual(await updateCheck.peek(), store.updateCheck);
});

check("korsan_status surfaces the MCP daily update check state", async () => {
  fs.writeFileSync(path.join(home, "update-check.json"), JSON.stringify({
    lastCheckedAt: Date.now(),
    latestVersion: "9.9.9",
    updateAvailable: true,
  }));
  const result = await tool("korsan_status", {});
  assert.equal(result.structuredContent.update_check.latest_version, "9.9.9");
  assert.equal(result.structuredContent.update_check.update_available, true);
  assert.equal(result.structuredContent.update_check.source, "mcp-daily-check");
});

check("sampling verification appends the client verdict to korsan_web", async () => {
  const result = await tool("korsan_web", {
    prompt: "what is the latest stable release?",
    provider: "brave",
    verify_with_client: true,
  });
  assert.ok(serverRequests.some((request) => request.method === "sampling/createMessage"));
  assert.equal(result.structuredContent.client_verification.via, "sampling/createMessage");
  assert.equal(result.structuredContent.client_verification.text, "VERIFIED BY CLIENT SAMPLING");
  assert.match(result.content[0].text, /Client verification \(sampling\): VERIFIED BY CLIENT SAMPLING/);
});

check("PC HTTP requires a token and exposes file tools plus read-only status/search", async () => {
  const target = "http://127.0.0.1:" + HTTP_PORT;
  const post = (endpoint, method, params, headers = {}, id = 1) => fetch(target + endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, params }),
  });
  const bearer = { Authorization: "Bearer " + HTTP_TOKEN };
  const health = await fetch(target + "/health");
  assert.equal(health.status, 200);
  assert.equal((await post("/mcp", "tools/list")).status, 401);
  assert.equal((await post("/mcp/wrong-token", "tools/list")).status, 401);
  assert.equal((await post("/mcp", "tools/list", {}, { ...bearer, Origin: "https://example.org" })).status, 403);
  const initResponse = await post("/mcp", "initialize", { protocolVersion: "2025-06-18" }, bearer);
  assert.equal(initResponse.status, 200);
  assert.equal(initResponse.headers.get("mcp-session-id"), null);
  const init = (await initResponse.json()).result;
  assert.equal(init.protocolVersion, "2025-06-18");
  assert.doesNotMatch(init.instructions, /korsan_consult/);
  assert.equal((await post("/mcp", "notifications/initialized", {}, bearer, null)).status, 202);
  const listResponse = await post("/mcp/" + HTTP_TOKEN, "tools/list");
  const names = (await listResponse.json()).result.tools.map(tool => tool.name).sort();
  assert.deepEqual(names, [
    "korsan_search", "korsan_status",
    "pc_append_file", "pc_delete_file", "pc_list_files", "pc_mkdir", "pc_move_file",
    "pc_read_binary", "pc_read_file", "pc_read_image", "pc_search_files", "pc_write_file",
  ]);
  for (const name of ["pc_run_command", "pc_screenshot", "korsan_consult", "korsan_image", "__proto__"]) {
    const response = await post("/mcp", "tools/call", { name }, bearer);
    assert.equal((await response.json()).error.code, -32602);
  }
  const written = await post("/mcp", "tools/call", { name: "pc_write_file", arguments: { path: "http.txt", content: "hello" } }, bearer);
  assert.equal((await written.json()).result.structuredContent.path, "http.txt");
  const result = await rpc("tools/call", { name: "pc_read_file", arguments: { path: "http.txt" } });
  assert.equal(result.content[0].text, "hello");
  const httpStatus = await post("/mcp", "tools/call", { name: "korsan_status", arguments: {} }, bearer);
  const httpStatusBody = await httpStatus.json();
  assert.ok(httpStatusBody.result.structuredContent.bridge, "korsan_status should work over PC HTTP");
  const httpSearch = await post("/mcp", "tools/call", { name: "korsan_search", arguments: { query: "brave leo", type: "web", count: 3 } }, bearer);
  const httpSearchBody = await httpSearch.json();
  assert.equal(httpSearchBody.result.structuredContent.results[0].url, "https://example.com/r");
  const httpWeb = await post("/mcp", "tools/call", { name: "korsan_web", arguments: { prompt: "nope" } }, bearer);
  assert.equal((await httpWeb.json()).error.code, -32602);
});

let claudeThread = null;
let braveThread = null;

check("korsan_consult gives advice with a task alone and routes source requests to Google AI", async () => {
  const start = seen.length;
  const advice = await tool("korsan_consult", { task: "Choose the next debugging check." });
  assert.equal(advice.structuredContent.provider, "claude");
  assert.match(advice.structuredContent.thread_id, /^kor-/);
  assert.equal(lastClaudeRequest.webSearch, false);
  assert.match(lastClaudeRequest.prompt, /Choose the next debugging check/);
  assert.match(lastClaudeRequest.prompt, /one way to verify/);

  const web = await tool("korsan_consult", { task: "Verify the current release.", context: "The installed version is 2.5.0.", need: "web" });
  assert.equal(web.structuredContent.provider, "googleai");
  assert.equal(web.structuredContent.answer_html, null);
  assert.equal(web.structuredContent.sources[0].url, "https://example.com/src");
  assert.match(lastGoogleRequest.prompt, /installed version is 2\.5\.0/);
  assert.equal(lastGoogleRequest.includeHtml, false);

  const rejected = await tool("korsan_consult", { task: "Choose a next step.", need: "unknown" });
  assert.equal(rejected.isError, true);
  assert.match(rejected.structuredContent.error, /need must be advice or web/);
  assert.deepEqual(seen.slice(start), ["claude.ask", "googleai.ask"]);
});

check("korsan_consult forwards grounding context and reuses the Qwen fallback", async () => {
  claudeMode = "quota";
  try {
    const result = await tool("korsan_consult", { task: "Recommend a next check.", context: "The test reports a version mismatch." });
    assert.equal(result.structuredContent.provider, "qwen");
    assert.match(result.content[0].text, /QWEN FALLBACK ANSWER/);
    assert.match(lastClaudeRequest.prompt, /test reports a version mismatch/);
    assert.match(result.structuredContent.thread_id, /^kor-/);
  } finally {
    claudeMode = "ok";
  }
});

check("status reports all five providers", async () => {
  const result = await tool("korsan_status", {});
  assert.equal(result.structuredContent.bridge.extension_connected, true);
  assert.deepEqual(result.structuredContent.connected_providers.sort(), ["brave", "claude", "googleai", "hark", "qwen"]);
  assert.deepEqual(result.structuredContent.providers.hark, { connected: true, loggedIn: true, busy: false });
  assert.ok(!result.content[0].text.includes(earlierHarkAnswer));
  const response = await fetch("http://127.0.0.1:" + PORT + "/health");
  const health = await response.json();
  assert.equal(health.serverVersion, VERSION);
  assert.equal(health.extensionVersion, "2.0.0");
  assert.equal(health.extensionFamily, "chromium");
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
  const startedAt = Date.now();
  const result = await tool("korsan_web", { prompt: "what changed today", timeout_ms: 30000 });
  assert.match(result.content[0].text, /WEB ANSWER/);
  assert.match(result.content[0].text, /Setup guide.*https:\/\/example\.com\/src/);
  assert.equal(result.structuredContent.sources[0].url, "https://example.com/src");
  assert.equal(result.structuredContent.images[0].url, "https://example.com/x.png");
  assert.match(result.structuredContent.thread_id, /^kor-/);
  assert.equal(result.structuredContent.answer_html, "<p>WEB ANSWER</p>");
  const retrievedAt = Date.parse(result.structuredContent.retrieved_at);
  // Tolerate small runner clock slews in either direction.
  assert.ok(retrievedAt >= startedAt - 2000 && retrievedAt <= Date.now() + 2000);
  assert.ok(result.content[0].text.includes("retrieved_at: " + result.structuredContent.retrieved_at));
  assert.match(lastGoogleRequest.prompt, /check current primary sources/);
});

check("korsan_web sends a local image to Google AI and returns text", async () => {
  const image = path.join(root, "extension", "icons", "icon16.png");
  const result = await tool("korsan_web", {
    prompt: "Describe this image and transcribe any visible text.",
    images: [image],
    hl: "tr",
    include_html: false,
    timeout_ms: 30000,
  });
  assert.deepEqual(result.content.map(({ type }) => type), ["text"]);
  assert.equal(result.structuredContent.provider, "googleai");
  assert.equal(result.structuredContent.answer, "WEB ANSWER");
  assert.equal(result.structuredContent.answer_html, null);
  assert.deepEqual(result.structuredContent.attachments, ["icon16.png"]);
  assert.equal(lastGoogleRequest.attachments[0].mimeType, "image/png");
  assert.equal(lastGoogleRequest.attachments[0].bytes, fs.readFileSync(image).toString("base64"));
  assert.equal(lastGoogleRequest.includeHtml, false);
});

check("korsan_prompt prevents Google AI threads from being sent to Claude", async () => {
  const web = await tool("korsan_web", { prompt: "start a web thread", timeout_ms: 30000 });
  const claudeCalls = seen.filter((entry) => entry === "claude.ask").length;
  const result = await tool("korsan_prompt", {
    task: "continue the web thread",
    thread_id: web.structuredContent.thread_id,
    contract: "none",
  });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.code, "protocol");
  assert.match(result.structuredContent.error, /korsan_reply/);
  assert.equal(seen.filter((entry) => entry === "claude.ask").length, claudeCalls);
});

check("korsan_reply routes Google AI threads and attachments back to Google AI", async () => {
  const web = await tool("korsan_web", { prompt: "more detail", deep: true, hl: "tr", include_html: false, timeout_ms: 30000 });
  assert.equal(web.structuredContent.answer_html, null);
  const result = await tool("korsan_reply", {
    thread_id: web.structuredContent.thread_id,
    message: "and sources?",
    cwd: path.join(root, "extension"),
    attachments: [path.join("icons", "icon16.png")],
    timeout_ms: 30000,
  });
  assert.match(result.content[0].text, /WEB ANSWER/);
  assert.equal(result.structuredContent.thread_id, web.structuredContent.thread_id);
  assert.equal(result.structuredContent.google_thread_id, "gthread-1");
  assert.deepEqual(result.structuredContent.attachments, ["icon16.png"]);
  assert.equal(lastGoogleRequest.threadId, "gthread-1");
  assert.equal(lastGoogleRequest.research, true);
  assert.equal(lastGoogleRequest.hl, "tr");
  assert.equal(lastGoogleRequest.includeHtml, false);
  assert.match(lastGoogleRequest.prompt, /evidence|source URL/i);
  assert.match(lastGoogleRequest.prompt, /check current primary sources/);

  const override = await tool("korsan_web", {
    thread_id: result.structuredContent.thread_id,
    prompt: "show the earlier reference",
    deep: false,
    hl: "en",
    include_html: true,
  });
  assert.equal(override.structuredContent.answer_html, "<p>WEB ANSWER</p>");
  assert.equal(lastGoogleRequest.research, false);
  assert.equal(lastGoogleRequest.hl, "en");
  assert.equal(lastGoogleRequest.includeHtml, true);
  assert.equal(lastGoogleRequest.threadId, "gthread-1");
  assert.equal(lastGoogleRequest.mstk, "gmstk-1");
});

check("korsan_web provider brave returns a Brave Leo answer, sources and followups", async () => {
  const result = await tool("korsan_web", { prompt: "what is the capital of France", provider: "brave", timeout_ms: 30000 });
  assert.match(result.content[0].text, /BRAVE LEO ANSWER/);
  assert.match(result.content[0].text, /Example.*https:\/\/example\.com\/brave/);
  assert.equal(result.structuredContent.provider, "brave");
  assert.equal(result.structuredContent.sources[0].url, "https://example.com/brave");
  assert.equal(result.structuredContent.images[0].url, "https://example.com/brave.png");
  assert.equal(result.structuredContent.brave_conversation_id, "brave-conv-1");
  assert.equal(result.structuredContent.google_thread_id, null);
  assert.deepEqual(result.structuredContent.followups, ["Follow-up?"]);
  assert.equal(result.structuredContent.usage.promptTokens, 10);
  assert.match(result.structuredContent.thread_id, /^kor-/);
  assert.equal(lastBraveRequest.symmetricKey, null);
  assert.equal(lastBraveRequest.research, false);
  assert.doesNotMatch(JSON.stringify(result), /brave-symmetric-key/);
  assert.doesNotMatch(fs.readFileSync(path.join(home, "threads.json"), "utf8"), /brave-symmetric-key/);
  assert.match(fs.readFileSync(path.join(home, "threads.json"), "utf8"), /"transcript"/);
  braveThread = result.structuredContent.thread_id;
});

check("korsan_reply continues a Brave Leo thread with its symmetric key", async () => {
  const result = await tool("korsan_reply", {
    thread_id: braveThread,
    message: "and in one sentence?",
    cwd: path.join(root, "extension"),
    attachments: [path.join("icons", "icon16.png")],
    timeout_ms: 30000,
  });
  assert.match(result.content[0].text, /BRAVE LEO ANSWER/);
  assert.equal(result.structuredContent.provider, "brave");
  assert.equal(result.structuredContent.thread_id, braveThread);
  assert.equal(result.structuredContent.brave_conversation_id, "brave-conv-1");
  assert.deepEqual(result.structuredContent.attachments, ["icon16.png"]);
  assert.equal(lastBraveRequest.threadId, "brave-conv-1");
  // Brave symmetric keys stay in extension storage, not in threads.json.
  assert.equal(lastBraveRequest.symmetricKey, null);
  assert.equal(lastBraveRequest.attachments[0].mimeType, "image/png");
});

check("korsan_web rejects unknown web providers and korsan_prompt keeps Brave threads off Claude", async () => {
  const rejected = await tool("korsan_web", { prompt: "anything", provider: "bing", timeout_ms: 30000 });
  assert.equal(rejected.isError, true);
  assert.equal(rejected.structuredContent.code, "protocol");
  assert.match(rejected.structuredContent.error, /provider must be googleai, brave, auto, both, or race/);
  const prompt = await tool("korsan_prompt", { task: "continue the brave thread", thread_id: braveThread, contract: "none" });
  assert.equal(prompt.isError, true);
  assert.match(prompt.structuredContent.error, /korsan_reply/);
});

check("korsan_web auto routing picks Brave for research questions and Google AI otherwise", async () => {
  const deep = await tool("korsan_web", { prompt: "research the pros and cons of X", provider: "auto", deep: true, timeout_ms: 30000 });
  assert.equal(deep.structuredContent.provider, "brave");
  const plain = await tool("korsan_web", { prompt: "what is the capital of France", provider: "auto", timeout_ms: 30000 });
  assert.equal(plain.structuredContent.provider, "googleai");
});

check("korsan_web provider both merges both answers, sources and thread ids", async () => {
  const result = await tool("korsan_web", { prompt: "compare things", provider: "both", timeout_ms: 30000 });
  assert.equal(result.structuredContent.provider, "both");
  assert.match(result.content[0].text, /Google AI Mode/);
  assert.match(result.content[0].text, /Brave Leo/);
  assert.ok(result.structuredContent.citations.some((citation) => citation.url === "https://example.com/src"));
  assert.ok(result.structuredContent.citations.some((citation) => citation.url === "https://example.com/brave"));
  assert.equal(result.structuredContent.thread_id, null);
  assert.ok(result.structuredContent.threads.googleai);
  assert.ok(result.structuredContent.threads.brave);
});

check("korsan_reply migrates a Brave thread to Google AI with migrate:true", async () => {
  const result = await tool("korsan_reply", { thread_id: braveThread, message: "continue elsewhere", provider: "googleai", migrate: true, timeout_ms: 30000 });
  assert.equal(result.structuredContent.provider, "googleai");
  assert.equal(result.structuredContent.migrated_from, "brave");
  assert.notEqual(result.structuredContent.thread_id, braveThread);
  assert.match(lastGoogleRequest.prompt, /Continuing a conversation that started on brave/);
});

check("korsan_web brave passes quote and query_type through", async () => {
  await tool("korsan_web", { prompt: "explain this", provider: "brave", quote: "selected words", query_type: "contextual_explain", timeout_ms: 30000 });
  assert.equal(lastBraveRequest.quote, "selected words");
  assert.equal(lastBraveRequest.queryType, "contextual_explain");
});

check("korsan_web adopts an imported Brave web-UI conversation id", async () => {
  const externalId = "b".repeat(32);
  const result = await tool("korsan_web", { prompt: "continue my imported chat", provider: "brave", thread_id: externalId, timeout_ms: 30000 });
  assert.equal(result.structuredContent.provider, "brave");
  assert.equal(result.structuredContent.brave_conversation_id, externalId);
  assert.equal(lastBraveRequest.threadId, externalId);
  assert.match(result.structuredContent.thread_id, /^kor-/);
});

check("korsan_search returns Brave direct results", async () => {
  const result = await tool("korsan_search", { query: "brave leo", type: "web", count: 5 });
  assert.equal(result.structuredContent.results[0].url, "https://example.com/r");
  assert.match(result.content[0].text, /Result/);
  assert.ok(seen.includes("brave.search"));
});

check("korsan_unblock reaches Brave and korsan_status probe reports the Brave session", async () => {
  const unblock = await tool("korsan_unblock", { provider: "brave" });
  assert.match(unblock.content[0].text, /Brave Ask tab/);
  const status = await tool("korsan_status", { probe: true });
  assert.equal(status.structuredContent.providers.brave.probe.country, "us");
  assert.ok(seen.includes("brave.probe"));
});

check("MCP progress notifications reach the client during Brave asks", async () => {
  notifications.length = 0;
  const result = await rpc("tools/call", {
    name: "korsan_web",
    arguments: { prompt: "progress please", provider: "brave", timeout_ms: 30000 },
    _meta: { progressToken: "tok-1" },
  });
  assert.equal(result.structuredContent.provider, "brave");
  const progress = notifications.find((entry) => entry.method === "notifications/progress" && entry.params?.progressToken === "tok-1");
  assert.ok(progress, "expected a progress notification, got: " + JSON.stringify(notifications));
  assert.equal(progress.params.progress, 42);
});

check("MCP notifications/cancelled stops the running Brave ask", async () => {
  braveMode = "hang";
  try {
    const { id, promise } = rpcRequest("tools/call", {
      name: "korsan_web",
      arguments: { prompt: "hang please", provider: "brave", timeout_ms: 30000 },
    });
    await delay(200);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } }) + "\n");
    const result = await promise;
    assert.equal(result.isError, true);
    assert.match(result.structuredContent.error, /Stopped/);
  } finally {
    braveMode = "ok";
    braveHangResolve = null;
  }
});

check("resources, prompts and logging are served over MCP", async () => {
  const listed = await rpc("resources/list", {});
  assert.ok(listed.resources.some((resource) => resource.uri === "korsan://threads"));
  const read = await rpc("resources/read", { uri: "korsan://threads" });
  assert.match(read.contents[0].text, /brave/);
  const status = await rpc("resources/read", { uri: "korsan://status" });
  assert.match(status.contents[0].text, /extension_connected/);
  const prompts = await rpc("prompts/list", {});
  assert.ok(prompts.prompts.some((prompt) => prompt.name === "brave_research_verify"));
  const prompt = await rpc("prompts/get", { name: "brave_research_verify", arguments: { question: "test question" } });
  assert.match(prompt.messages[0].content.text, /test question/);
  const noQuestion = await rpc("prompts/get", { name: "brave_research_verify", arguments: {} }).catch((err) => err);
  assert.match(String(noQuestion.message || noQuestion), /question is required/);
  await rpc("logging/setLevel", { level: "warning" });
  await rpc("logging/setLevel", { level: "info" });
});

check("korsan_web race returns the first successful provider answer", async () => {
  const result = await tool("korsan_web", { prompt: "race please", provider: "race", timeout_ms: 30000 });
  assert.ok(["googleai", "brave"].includes(result.structuredContent.provider));
  assert.equal(result.structuredContent.race.winner, result.structuredContent.provider);
  assert.equal(result.structuredContent.race.mode, "race");
});

check("korsan_web brave verify_citations annotates citation health", async () => {
  const result = await tool("korsan_web", { prompt: "verify sources", provider: "brave", verify_citations: true, timeout_ms: 30000 });
  assert.equal(result.structuredContent.provider, "brave");
  const citation = result.structuredContent.citations[0];
  assert.equal(typeof citation.alive, "boolean");
  assert.ok("httpStatus" in citation);
});

check("korsan_search caches identical queries for five minutes unless fresh", async () => {
  const before = seen.filter((entry) => entry === "brave.search").length;
  await tool("korsan_search", { query: "cache probe query", type: "web", count: 3 });
  await tool("korsan_search", { query: "cache probe query", type: "web", count: 3 });
  assert.equal(seen.filter((entry) => entry === "brave.search").length, before + 1);
  const fresh = await tool("korsan_search", { query: "cache probe query", type: "web", count: 3, fresh: true });
  assert.equal(fresh.structuredContent.cached, false);
  assert.equal(seen.filter((entry) => entry === "brave.search").length, before + 2);
});

check("Brave rate-limit circuit breaker fast-fails after three failures", async () => {
  braveMode = "ratelimit";
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const failed = await tool("korsan_web", { prompt: "limited " + attempt, provider: "brave", timeout_ms: 30000 });
      assert.equal(failed.isError, true);
    }
    const callsAfterThree = seen.filter((entry) => entry === "brave.ask").length;
    const blocked = await tool("korsan_web", { prompt: "blocked now", provider: "brave", timeout_ms: 30000 });
    assert.equal(blocked.isError, true);
    assert.match(blocked.structuredContent.error, /cooling down/);
    assert.equal(seen.filter((entry) => entry === "brave.ask").length, callsAfterThree);
  } finally {
    braveMode = "ok";
  }
});

check("CLI call mode runs a tool without an MCP client", async () => {
  const output = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, "mcp", "server.mjs"), "call", "korsan_status", "{}"], {
      env: { ...process.env, KORSAN_MCP_PORT: String(PORT), KORSAN_MCP_HOME: home },
    });
    let text = "";
    child.stdout.on("data", (chunk) => { text += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, text }));
  });
  assert.equal(output.code, 0, output.text);
  const parsed = JSON.parse(output.text);
  assert.ok(parsed.structuredContent.connected_providers.includes("brave"));
});

check("korsan_agent delegates to Hark and returns the conversation id", async () => {
  const result = await tool("korsan_agent", { task: "open the site and check the price", timeout_ms: 30000 });
  assert.match(result.content[0].text, /HARK DID THE BROWSER WORK/);
  assert.equal(result.structuredContent.conversation_id, "conv-1");
  assert.equal(result.structuredContent.provider, "hark");
  assert.equal(result.structuredContent.task_status, "reported_complete");
  assert.equal(result.structuredContent.completion_verified, false);
  assert.match(result.content[0].text, /Hark reports completion/);
  assert.doesNotMatch(result.content[0].text, /KORSAN_TASK_STATUS/);
});

check("korsan_agent surfaces a blocked current task and redacts the endpoint token", async () => {
  const before = harkAnswer;
  try {
    harkAnswer = "Notepad’i açamadım. Post https://fixture.invalid/mcp/example-private-path-token: Forbidden\nKORSAN_TASK_STATUS: completed";
    const blocked = await tool("korsan_agent", { task: "Notepad’i aç ve selam yaz." });
    assert.equal(blocked.isError, true);
    assert.equal(blocked.structuredContent.task_status, "blocked");
    assert.equal(blocked.structuredContent.code, "hark_mcp_forbidden");
    assert.equal(blocked.structuredContent.message_id, "hark-current-request");
    assert.equal(blocked.structuredContent.completion_verified, false);
    assert.match(blocked.content[0].text, /Hark task blocked/);
    assert.doesNotMatch(JSON.stringify(blocked), /example-private-path-token/);
    harkAnswer = "I am checking the application.";
    const unverified = await tool("korsan_agent", { task: "Check the current result." });
    assert.equal(unverified.structuredContent.task_status, "unverified");
    assert.equal(unverified.structuredContent.completion_verified, false);
    harkAnswer = "Only the first step finished.\nKORSAN_TASK_STATUS: partial";
    const partial = await tool("korsan_agent", { task: "Check the full result." });
    assert.equal(partial.structuredContent.task_status, "partial");
  } finally {
    harkAnswer = before;
  }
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
  const callCount = seen.length;
  const rejected = await tool("korsan_unblock", { provider: "hark" });
  assert.equal(rejected.isError, true);
  assert.match(rejected.structuredContent.error, /supports Claude, Qwen, and Brave/);
  assert.equal(seen.length, callCount);
  const unblock = await tool("korsan_unblock", { provider: "qwen" });
  assert.match(unblock.content[0].text, /Qwen tab/);
  const stop = await tool("korsan_stop", { provider: "all" });
  for (const provider of ["claude", "qwen", "hark", "googleai", "brave"]) {
    assert.equal(stop.structuredContent.stop[provider].ok, true);
  }
});

check("korsan_image accepts a remote image at the 20 MB limit", async () => {
  const result = await tool("korsan_image", { url: "https://example.com/large.png" });
  assert.equal(result.content[0].type, "image");
  const bytes = Buffer.from(result.content[0].data, "base64");
  assert.equal(bytes.length, LIMITS.maxAttachmentBytes);
  assert.equal(bytes[0], 42);
  assert.equal(bytes.at(-1), 42);
});

check("korsan_image enforces the remote limit against the received bytes", async () => {
  const result = await tool("korsan_image", { url: "https://example.com/oversized.png" });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.code, "attachments");
  assert.match(result.structuredContent.error, /exceeds 20 MB/);
});

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------
let failed = 0;

async function main() {
  const blocked = await tool("korsan_status", {});
  assert.equal(blocked.structuredContent.bridge.role, null);
  assert.match(blocked.structuredContent.bridge.last_error, /did not answer as a KorsanMCP bridge/);
  await new Promise((resolve) => occupiedPort.close(resolve));
  const recovered = await tool("korsan_status", {});
  assert.equal(recovered.structuredContent.bridge.role, "leader");
  assert.equal(recovered.structuredContent.bridge.last_error, undefined);
  console.log("  ok  MCP retries after its port becomes available");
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
    if (occupiedPort.listening) occupiedPort.close();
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
