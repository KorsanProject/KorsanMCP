#!/usr/bin/env node
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { Bridge } from "./lib/bridge.mjs";
import { readAttachments, readFiles, shapeAttachments } from "./lib/files.mjs";
import { pcDesktopTools } from "./lib/pc-desktop.mjs";
import { pcFileTools, pcWorkspace } from "./lib/pc-files.mjs";
import { HTTP_PROTOCOLS, listenPcHttp } from "./lib/pc-http.mjs";
import { pcCommandTools } from "./lib/pc-jobs.mjs";
import { ToolError } from "./lib/tool-error.mjs";
import { getThread, listThreads, putThread, threadCount } from "./lib/threads.mjs";
import { CONTRACT_NAMES, parseContract, repairMessage } from "../shared/contracts.mjs";
import { agentTask, CLIENT_INSTRUCTIONS, firstMessage, followUpMessage, PC_FILE_ROUTING, WEB_TOOL_ROUTING, webTask } from "../shared/prompt.mjs";
import {
  DEFAULTS,
  EFFORTS,
  LIMITS,
  MODELS,
  MODES,
  PORT,
  PROTOCOL_VERSION,
  THINKING_MODES,
  VERSION,
} from "../shared/protocol.mjs";
import {
  FALLBACK_CODES,
  NO_FALLBACK_CODES,
  PROVIDER_INFO,
  hintFor,
} from "./lib/providers.mjs";
import { checkForUpdate, korsanHome } from "./lib/update.mjs";

const LOG_LEVELS = { debug: 0, info: 1, notice: 1, warning: 2, error: 3, critical: 3, alert: 3, emergency: 3 };
let logLevel = "info";
const log = (message, level = "info") => {
  if ((LOG_LEVELS[level] ?? 1) < (LOG_LEVELS[logLevel] ?? 1)) return;
  process.stderr.write("[korsan-mcp] " + message + "\n");
};
const bridge = new Bridge({ port: PORT, log });
let activeProgressToken = null;
bridge.onProgress = (evt) => {
  noteTaskProgress(evt);
  if (activeProgressToken === null || activeProgressToken === undefined) return;
  const params = { progressToken: activeProgressToken, progress: Number(evt.progress) || 0 };
  if (evt.total !== null && evt.total !== undefined) params.total = evt.total;
  if (evt.message) params.message = String(evt.message).slice(0, 300);
  try {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params }) + "\n");
  } catch { /* progress is cosmetic */ }
};
// Server -> client requests over stdio (sampling, roots). The HTTP
// transport has no interactive client, so these helpers stay inert there:
// they check the transport that is currently executing the tool call.
const clientLink = {
  capabilities: null,
  nextId: 0,
  pending: new Map(),
  rootsPromise: null,
};
let activeTransport = null;

function sendClientRequest(method, params, { timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const id = "korsan-client-" + (++clientLink.nextId);
    const timer = setTimeout(() => {
      if (clientLink.pending.delete(id)) reject(new Error("Client did not respond to " + method + " in time."));
    }, timeoutMs);
    timer.unref?.();
    clientLink.pending.set(id, { resolve, reject, timer });
    try {
      send({ jsonrpc: "2.0", id, method, params });
    } catch (err) {
      clearTimeout(timer);
      clientLink.pending.delete(id);
      reject(err);
    }
  });
}

function handleClientResponse(message) {
  const entry = clientLink.pending.get(message.id);
  if (!entry) return false;
  clientLink.pending.delete(message.id);
  clearTimeout(entry.timer);
  if (message.error) entry.reject(new Error(String(message.error.message || "Client request failed.")));
  else entry.resolve(message.result);
  return true;
}

function samplingText(content) {
  if (typeof content === "string") return content.trim();
  const blocks = Array.isArray(content) ? content : [content];
  return blocks
    .map((block) => (typeof block === "string" ? block : block && block.type === "text" && typeof block.text === "string" ? block.text : ""))
    .join("")
    .trim();
}

// Ask the MCP client's own model to check a result. Capability-gated:
// returns null (silently skipped) when the client declared no sampling
// capability or the request fails for any reason.
async function sampleWithClient({ systemPrompt, prompt, maxTokens = 800 } = {}) {
  if (activeTransport !== STDIO || !clientLink.capabilities?.sampling || typeof clientLink.capabilities.sampling !== "object") return null;
  try {
    const result = await sendClientRequest("sampling/createMessage", {
      messages: [{ role: "user", content: { type: "text", text: String(prompt || "").slice(0, 16000) } }],
      ...(systemPrompt ? { systemPrompt: String(systemPrompt).slice(0, 4000) } : {}),
      maxTokens,
    }, { timeoutMs: 120000 });
    return samplingText(result?.content) || null;
  } catch {
    return null;
  }
}

// Without KORSAN_PC_ROOT, derive the PC shared folder from the client's
// declared roots: <first file root>/.korsan-shared. The dedicated
// subfolder keeps the shared-folder invariants (no workspace files in
// .trash/logs, no collisions) while still anchoring it to the workspace
// the client granted. Resolved once and cached; any failure falls back
// to the home-based default in pcWorkspace.
async function resolveClientSharedRoot() {
  if (activeTransport !== STDIO || !clientLink.capabilities?.roots) return null;
  if (!clientLink.rootsPromise) {
    clientLink.rootsPromise = (async () => {
      const result = await sendClientRequest("roots/list", {}, { timeoutMs: 5000 });
      const roots = Array.isArray(result?.roots) ? result.roots : [];
      for (const root of roots) {
        const uri = root?.uri;
        if (typeof uri !== "string" || !uri.startsWith("file:")) continue;
        try {
          return path.join(fileURLToPath(uri), ".korsan-shared");
        } catch { /* try the next root */ }
      }
      return null;
    })().catch(() => null);
  }
  return clientLink.rootsPromise;
}

const STORE_TRANSCRIPTS = process.env.KORSAN_STORE_TRANSCRIPTS === "1";
let braveRateFailures = 0;
let braveCoolDownUntil = 0;
const workspace = pcWorkspace({ rootProvider: resolveClientSharedRoot });
const pcFiles = pcFileTools(workspace);
const pcCommands = pcCommandTools(workspace);
const pcDesktop = pcDesktopTools(workspace);
let bridgeReady = false;
let bridgeError = null;
let bridgeReadyPromise = null;

// Concurrent tools share a startup attempt. A later call can retry a failed bind.
function ensureBridge() {
  if (bridgeReady) return Promise.resolve(true);
  if (!bridgeReadyPromise) {
    bridgeReadyPromise = bridge.start()
      .then((role) => {
        bridgeReady = true;
        bridgeError = null;
        log("ready as " + role + " on port " + PORT);
        return true;
      })
      .catch((err) => {
        bridgeError = String((err && err.message) || err);
        log("bridge failed: " + bridgeError);
        return false;
      })
      .finally(() => { bridgeReadyPromise = null; });
  }
  return bridgeReadyPromise;
}

function pick(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

function clampTimeout(value, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.min(LIMITS.maxTimeoutMs, Math.max(LIMITS.minTimeoutMs, Math.round(number)));
}

function newThreadId() {
  return "kor-" + crypto.randomUUID().slice(0, 8);
}

function resolvePaths(paths, cwd) {
  const list = Array.isArray(paths) ? paths : [];
  if (!cwd) return list;
  return list.map((item) => (path.isAbsolute(item) ? item : path.resolve(cwd, item)));
}

function providerModel(provider, result) {
  return (result && result.model) || (PROVIDER_INFO[provider] && PROVIDER_INFO[provider].model) || provider;
}

async function askEngine(provider, payload, timeoutMs) {
  if (!(await ensureBridge())) {
    throw new ToolError("The KorsanMCP bridge is not running: " + (bridgeError || "starting up"), "no_extension");
  }
  try {
    return await bridge.rpc(provider, "ask", payload, timeoutMs);
  } catch (err) {
    const wrapped = new ToolError(String((err && err.message) || err), (err && err.code) || "upstream");
    if (err && err.captchaUrl) wrapped.captchaUrl = err.captchaUrl;
    if (err && err.detail) wrapped.detail = err.detail;
    throw wrapped;
  }
}

function promptPayload(provider, { prompt, mode, webSearch, thread, timeoutMs, effort, thinking, runJs, attachments, research }) {
  const payload = {
    prompt,
    mode: mode || "auto",
    webSearch: webSearch !== false,
    thread: thread || null,
    timeoutMs,
  };
  if (provider === "claude") {
    payload.effort = EFFORTS.includes(effort) ? effort : "";
    payload.thinking = THINKING_MODES.includes(thinking) ? thinking : "";
    payload.runJs = runJs === true;
    payload.attachments = attachments || [];
    payload.research = research || null;
  } else if (provider === "qwen") {
    payload.attachments = attachments || [];
    payload.research = research || null;
  }
  return payload;
}

// One prompt on one provider, with a single contract-repair pass in the same
// thread so a malformed JSON answer does not silently reach the caller.
async function askWithContract(provider, options) {
  const { prompt, mode, webSearch, thread, timeoutMs, effort, thinking, runJs, attachments, contract } = options;
  let result = await askEngine(
    provider,
    promptPayload(provider, { prompt, mode, webSearch, thread, timeoutMs, effort, thinking, runJs, attachments }),
    timeoutMs + 30000,
  );
  let parsed = contract === "none" ? null : parseContract(contract, result.text);
  let retried = false;
  if (contract !== "none" && !parsed.ok) {
    retried = true;
    try {
      const second = await askEngine(provider, promptPayload(provider, {
        prompt: repairMessage(contract, parsed.errors),
        mode,
        webSearch: false,
        thread: { chatId: result.chatId, parentId: result.parentId },
        timeoutMs,
        effort,
        thinking,
        runJs: false,
      }), timeoutMs + 30000);
      result = second;
      parsed = parseContract(contract, second.text);
    } catch (err) {
      log("contract repair failed: " + ((err && err.message) || err));
    }
  }
  return { result, parsed, retried };
}

function answerText(result, parsed, contract) {
  if (contract !== "none" && parsed && parsed.ok) return JSON.stringify(parsed.value, null, 2);
  return String((result && result.text) || "").trim();
}

function footer(meta) {
  const parts = [
    "provider: " + meta.provider,
    "model: " + meta.model,
    meta.threadId ? "thread_id: " + meta.threadId : null,
    meta.mode ? "mode: " + meta.mode : null,
    meta.contract && meta.contract !== "none"
      ? "contract: " + meta.contract + (meta.parsed && !meta.parsed.ok ? " (invalid, raw text)" : "")
      : null,
    meta.effort ? "effort: " + meta.effort : null,
    meta.thinking ? "thinking: " + meta.thinking : null,
    meta.retried ? "contract repaired on a second pass" : null,
    meta.fallback ? "fallback: claude -> qwen (" + meta.fallback.code + ")" : null,
    meta.recovered ? "browser check recovered by refreshing the tab" : null,
    meta.attachments && meta.attachments.length ? "attachments: " + meta.attachments.join(", ") : null,
    meta.retrievedAt ? "retrieved_at: " + meta.retrievedAt : null,
    meta.url ? "chat: " + meta.url : null,
  ].filter(Boolean);
  return "[" + parts.join(" | ") + "]";
}

function structured(meta, result, pack, attachPack) {
  return {
    answer: String((result && result.text) || ""),
    provider: meta.provider,
    model: meta.model,
    contract: meta.contract,
    contract_ok: meta.contract === "none" ? true : Boolean(meta.parsed && meta.parsed.ok),
    contract_errors: meta.parsed && !meta.parsed.ok ? meta.parsed.errors : null,
    result: meta.parsed && meta.parsed.ok ? meta.parsed.value : null,
    retried: Boolean(meta.retried),
    thread_id: meta.threadId,
    chat_id: (result && result.chatId) || null,
    mode: (result && result.mode) || meta.mode || null,
    effort: (result && result.effort) || meta.effort || null,
    thinking: (result && result.thinking) || meta.thinking || null,
    run_js: Boolean(meta.runJs),
    elapsed_ms: (result && result.elapsedMs) || 0,
    url: (result && result.url) || null,
    fallback: meta.fallback || null,
    files: pack ? pack.included.map((item) => item.path) : [],
    skipped_files: pack ? pack.skipped : [],
    attachments: attachPack ? attachPack.included.map((item) => ({ path: item.path, name: item.name, mime: item.mime, size: item.size })) : [],
    skipped_attachments: attachPack ? attachPack.skipped : [],
    sandbox_files: (result && result.attachments) || [],
    recovered: Boolean(result && result.recovered),
  };
}

// The core turn shared by korsan_prompt and korsan_reply. Handles provider
// order, automatic fallback, contract repair, thread persistence and output.
async function runTurn(options) {
  const {
    task,
    context,
    contract,
    mode,
    effort,
    thinking,
    runJs,
    webSearch,
    timeoutMs,
    thread,
    providerOrder,
    replyMode,
  } = options;

  const requestedFiles = Array.isArray(options.files) ? options.files.filter((item) => typeof item === "string" && item.trim()) : [];
  const pack = await readFiles(resolvePaths(options.files, options.cwd));
  if (requestedFiles.length > 0 && pack.included.length === 0) {
    const detail = pack.skipped.map((item) => item.path + " (" + item.reason + ")").join("; ");
    throw new ToolError(
      "None of the " + requestedFiles.length + " requested file(s) could be read, so nothing was sent: " + detail,
      "files",
    );
  }
  const requestedAttachments = Array.isArray(options.attachments)
    ? options.attachments.filter((item) => typeof item === "string" && item.trim())
    : [];
  const attachPack = await readAttachments(resolvePaths(options.attachments, options.cwd));
  if (requestedAttachments.length > 0 && attachPack.included.length === 0) {
    const detail = attachPack.skipped.map((item) => item.path + " (" + item.reason + ")").join("; ");
    throw new ToolError(
      "None of the " + requestedAttachments.length + " requested attachment(s) could be read, so nothing was sent: " + detail,
      "attachments",
    );
  }

  const skippedNote = pack.skipped.length
    ? "\n\n[FILES SKIPPED]\n" + pack.skipped.map((item) => "- " + item.path + ": " + item.reason).join("\n")
    : "";

  let lastError = null;
  let fallback = null;
  let activeThread = thread;
  let isFollowUp = Boolean(replyMode || activeThread);

  for (let index = 0; index < providerOrder.length; index += 1) {
    const provider = providerOrder[index];
    if (provider === "claude" || provider === "qwen") {
      let attemptTask = task;
      if (fallback && activeThread && activeThread.provider !== provider) {
        // A different provider cannot see the original chat: start clean and say so.
        activeThread = null;
        isFollowUp = false;
        attemptTask = "[NOTE] This continues a conversation that started on Claude, which is unavailable. "
          + "Its earlier turns are not visible to you. Work from the request below.\n\n" + task;
      }
      const basePrompt = isFollowUp
        ? followUpMessage({ message: attemptTask, context, filesBlock: pack.block, contract })
        : firstMessage({ task: attemptTask, context, filesBlock: pack.block, contract });
      const prompt = basePrompt + skippedNote;
      try {
        const { result, parsed, retried } = await askWithContract(provider, {
          prompt,
          mode,
          webSearch,
          thread: activeThread ? { chatId: activeThread.chatId, parentId: activeThread.parentId } : null,
          timeoutMs,
          effort,
          thinking,
          runJs,
          attachments: shapeAttachments(attachPack.included, provider),
          contract,
        });
        const threadId = activeThread ? activeThread.id : newThreadId();
        await putThread({
          id: threadId,
          provider,
          chatId: result.chatId,
          parentId: result.parentId,
          model: providerModel(provider, result),
          mode,
          turns: (activeThread ? activeThread.turns : 0) + 1,
          lastContract: contract,
          createdAt: activeThread ? activeThread.createdAt : Date.now(),
          updatedAt: Date.now(),
        });
        const meta = {
          provider,
          model: providerModel(provider, result),
          threadId,
          mode,
          effort: result.effort || effort || null,
          thinking: result.thinking || thinking || null,
          runJs,
          contract,
          parsed,
          retried,
          fallback,
          recovered: Boolean(result && result.recovered),
          attachments: attachPack.included.map((item) => item.name),
          url: result.url,
        };
        return {
          content: [{ type: "text", text: answerText(result, parsed, contract) + "\n\n" + footer(meta) }],
          structuredContent: structured(meta, result, pack, attachPack),
        };
      } catch (err) {
        lastError = err;
        const canFallback = index < providerOrder.length - 1
          && err instanceof ToolError
          && FALLBACK_CODES.has(err.code)
          && !NO_FALLBACK_CODES.has(err.code);
        if (!canFallback) throw err;
        fallback = {
          from: provider,
          to: providerOrder[index + 1],
          code: err.code,
          message: String(err.message || err).slice(0, 400),
        };
        log("provider " + provider + " failed (" + err.code + "), falling back to " + providerOrder[index + 1]);
        continue;
      }
    }
    throw new ToolError("Provider " + provider + " is not a prompt provider.", "protocol");
  }
  throw lastError || new ToolError("No provider could answer.", "upstream");
}

function promptOrder(provider, fallbackEnabled) {
  if (provider === "qwen") return ["qwen"];
  if (provider === "claude") return fallbackEnabled ? ["claude", "qwen"] : ["claude"];
  // auto
  return fallbackEnabled ? ["claude", "qwen"] : ["claude"];
}

async function runPrompt(args) {
  const task = String(args.task || "").trim();
  if (!task) throw new ToolError("task is required");
  const raw = args.raw === true;
  const contract = raw ? "none" : pick(args.contract, CONTRACT_NAMES, DEFAULTS.contract);
  const provider = pick(args.provider, ["auto", "claude", "qwen"], "auto");
  const fallbackEnabled = args.fallback !== false;
  const mode = pick(args.mode, MODES, DEFAULTS.mode);
  const timeoutMs = clampTimeout(args.timeout_ms, DEFAULTS.thinkTimeoutMs);
  let thread = null;
  if (args.thread_id) {
    thread = await getThread(String(args.thread_id));
    if (!thread) {
      throw new ToolError("Unknown thread_id " + args.thread_id + ". Start a new thread with korsan_prompt without thread_id.", "protocol");
    }
  }
  // A thread remembers its provider. `auto` follows it; an explicit provider
  // wins, and then the old chat id is dropped because it belongs elsewhere.
  let order;
  if (provider === "auto") {
    if (thread && thread.provider !== "claude" && thread.provider !== "qwen") {
      throw new ToolError("Thread " + thread.id + " belongs to " + thread.provider + ". Use korsan_reply to continue it.");
    }
    order = promptOrder(thread?.provider || "auto", fallbackEnabled);
  } else {
    order = promptOrder(provider, fallbackEnabled);
    if (thread && thread.provider !== provider) thread = null;
  }
  return runTurn({
    task,
    context: args.context,
    files: args.files,
    attachments: args.attachments,
    cwd: args.cwd,
    contract,
    mode,
    effort: raw ? "" : args.effort,
    thinking: raw ? "" : args.thinking,
    runJs: raw ? false : args.run_js === true,
    webSearch: args.web_search !== false,
    timeoutMs,
    thread,
    providerOrder: order,
    replyMode: Boolean(thread),
  });
}

async function runConsult({ task, context = "", need = "advice" }) {
  if (typeof task !== "string" || !task.trim()) throw new ToolError("task is required");
  if (typeof context !== "string") throw new ToolError("context must be text");
  if (need === "web") {
    const prompt = context.trim() ? task.trim() + "\n\n[CONTEXT]\n" + context.trim() : task;
    return runWeb({ prompt, include_html: false, timeout_ms: DEFAULTS.webTimeoutMs });
  }
  if (need !== "advice") throw new ToolError("need must be advice or web");
  const question = task.trim() + "\n\nGive a concise recommendation and one way to verify it.";
  return runPrompt({ task: question, context, mode: "auto", contract: "none", web_search: false });
}

async function runReply(args) {
  const threadId = String(args.thread_id || "").trim();
  const message = String(args.message || "").trim();
  if (!threadId) throw new ToolError("thread_id is required");
  if (!message) throw new ToolError("message is required");
  let thread = await getThread(threadId);
  if (!thread) thread = await resolveExternalBraveThread(threadId);
  if (!thread) throw new ToolError("Unknown thread_id " + threadId + ".", "protocol");
  if (thread.provider === "googleai" || thread.provider === "brave") {
    const migrate = args.migrate === true && args.provider && args.provider !== thread.provider;
    return runWeb({
      prompt: message,
      provider: migrate ? args.provider : thread.provider,
      migrate,
      thread_id: thread.id,
      attachments: args.attachments,
      cwd: args.cwd,
      deep: args.deep,
      hl: args.hl,
      include_html: args.include_html,
      quote: args.quote,
      query_type: args.query_type,
      quote_context: args.quote_context,
      edit: args.edit,
      auto_followup: args.auto_followup,
      verify_citations: args.verify_citations,
      timeout_ms: args.timeout_ms,
    });
  }
  const contract = pick(args.contract, CONTRACT_NAMES, "none");
  const timeoutMs = clampTimeout(args.timeout_ms, DEFAULTS.thinkTimeoutMs);
  const fallbackEnabled = args.fallback !== false;
  const order = promptOrder(thread.provider, fallbackEnabled);
  return runTurn({
    task: message,
    context: args.context,
    files: args.files,
    attachments: args.attachments,
    cwd: args.cwd,
    contract,
    mode: args.mode || thread.mode || DEFAULTS.mode,
    effort: args.effort,
    thinking: args.thinking,
    runJs: args.run_js === true,
    webSearch: args.web_search !== false,
    timeoutMs,
    thread,
    providerOrder: order,
    replyMode: true,
  });
}

// A Brave conversation started in the web UI can be adopted as a thread:
// the extension's brave-sync content script imports its id (and symmetric
// key, which stays in extension storage) and the threads op lists it.
async function resolveExternalBraveThread(id) {
  const externalId = String(id || "").trim();
  if (!/^[0-9a-f]{32}$/i.test(externalId)) return null;
  if (!(await ensureBridge())) return null;
  try {
    const out = await bridge.rpc("brave", "threads", {}, 30000);
    const list = out && Array.isArray(out.threads) ? out.threads : [];
    const found = list.find((item) => String(item.id || "").toLowerCase() === externalId.toLowerCase());
    if (!found) return null;
    const record = {
      id: newThreadId(),
      provider: "brave",
      chatId: externalId,
      parentId: null,
      model: MODELS.brave,
      mode: "web",
      webSettings: { deep: false, hl: null, includeHtml: false },
      turns: 0,
      lastContract: "none",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await putThread(record);
    return record;
  } catch {
    return null;
  }
}

function pickAutoWebProvider(args) {
  const prompt = String(args.prompt || args.question || "").toLowerCase();
  const deep = args.deep === true || args.research === true;
  const hasAttachments = (Array.isArray(args.attachments) ? args.attachments.length : 0) + (Array.isArray(args.images) ? args.images.length : 0) > 0;
  if (hasAttachments && /source|origin|where|reverse|identify|nereden|kaynak|bul/.test(prompt)) return "brave";
  if (deep && /research|compare|pros and cons|araştır|karşılaştır/.test(prompt)) return "brave";
  return "googleai";
}

// Web providers (Google AI Mode, Brave Leo): fresh web answers with
// citations, image description/source. `provider` defaults to Google AI
// Mode for new threads and to the thread's own provider for follow-ups.
// The thread record stores provider-specific continuation state in
// parentId (Google AI's mstk). Brave Leo symmetric keys deliberately stay
// in extension storage, not in threads.json; parentId is still accepted on
// the way in for threads created by older versions.
async function runWebProvider(explicitProvider, args) {
  let thread = args.thread_id ? await getThread(String(args.thread_id)) : null;
  if (args.thread_id && !thread && (explicitProvider === "brave" || !explicitProvider)) {
    thread = await resolveExternalBraveThread(String(args.thread_id));
  }
  if (args.thread_id && !thread) throw new ToolError("Unknown thread_id " + args.thread_id + ".", "protocol");
  let migratedFrom = null;
  let migratedTranscript = null;
  if (thread && explicitProvider && explicitProvider !== thread.provider) {
    if (args.migrate !== true) {
      throw new ToolError("Thread " + thread.id + " belongs to " + thread.provider + "; korsan_reply continues it there, or pass migrate:true with provider " + explicitProvider + " to restart it on " + explicitProvider + ".", "protocol");
    }
    migratedFrom = thread.provider;
    migratedTranscript = Array.isArray(thread.transcript) ? thread.transcript : null;
    thread = null;
  }
  const provider = explicitProvider || thread?.provider || "googleai";
  const prompt = String(args.prompt || args.question || "").trim();
  if (!prompt) throw new ToolError("prompt is required");
  const migratedContext = migratedTranscript && migratedTranscript.length
    ? "[Continuing a conversation that started on " + migratedFrom + ". Previous exchange:\n"
      + migratedTranscript.slice(-2).map((entry) => (entry.role === "user" ? "User: " : migratedFrom + ": ") + String(entry.text || "").slice(0, 1000)).join("\n")
      + "\n]\n\n"
    : migratedFrom
      ? "[Continuing a conversation that started on " + migratedFrom + "; its earlier turns are not visible here.]\n\n"
      : "";
  const taskPrompt = migratedContext + prompt;
  const requestedTimeout = args.timeout_ms === undefined ? null : clampTimeout(args.timeout_ms, DEFAULTS.webTimeoutMs);
  const images = Array.isArray(args.images) ? args.images : [];
  const attachments = Array.isArray(args.attachments) ? args.attachments : [];
  const requested = [...attachments, ...images];
  const pack = await readAttachments(resolvePaths(requested, args.cwd));
  if (requested.length > 0 && pack.included.length === 0) {
    const detail = pack.skipped.map((item) => item.path + " (" + item.reason + ")").join("; ");
    throw new ToolError("None of the " + requested.length + " image/attachment(s) could be read: " + detail, "attachments");
  }
  const deep = args.deep === undefined && args.research === undefined
    ? thread?.webSettings?.deep === true
    : args.deep === true || args.research === true;
  const hl = String(args.hl ?? "").trim() || thread?.webSettings?.hl || null;
  const includeHtml = (args.include_html ?? thread?.webSettings?.includeHtml) !== false;
  const payload = provider === "brave"
    ? {
      prompt: webTask(taskPrompt, { deep }),
      threadId: thread ? thread.chatId : null,
      conversationId: thread ? thread.chatId : null,
      symmetricKey: thread ? thread.parentId : null,
      attachments: shapeAttachments(pack.included, "brave"),
      research: deep,
      deepSearch: deep,
      quote: args.quote ? String(args.quote) : null,
      queryType: args.query_type ? String(args.query_type) : null,
      quoteContext: args.quote_context ? String(args.quote_context) : null,
      isEdit: args.edit === true,
      gogglesId: args.goggles_id ? String(args.goggles_id) : null,
      hl,
      autoFollowup: args.auto_followup === true,
      shareLink: args.share_link === true,
      url: args.url ? String(args.url) : null,
      timeoutMs: requestedTimeout,
    }
    : {
      prompt: webTask(taskPrompt, { deep }),
      threadId: thread ? thread.chatId : null,
      conversationId: thread ? thread.chatId : null,
      mstk: thread ? thread.parentId : null,
      hl,
      attachments: shapeAttachments(pack.included, "googleai"),
      research: deep,
      deepSearch: deep,
      includeHtml,
      timeoutMs: requestedTimeout,
    };
  if (provider === "brave" && Date.now() < braveCoolDownUntil) {
    throw new ToolError("Brave Leo is cooling down after repeated rate-limit errors. Retry after " + Math.ceil((braveCoolDownUntil - Date.now()) / 1000) + "s.", "brave_rate_limited");
  }
  let result;
  if (!(await ensureBridge())) {
    throw new ToolError("The KorsanMCP bridge is not running: " + (bridgeError || "starting up"), "no_extension");
  }
  try {
    result = await bridge.rpc(provider, "ask", payload, requestedTimeout ? requestedTimeout + 30000 : 0);
    if (provider === "brave") {
      braveRateFailures = 0;
      braveCoolDownUntil = 0;
    }
  } catch (err) {
    if (provider === "brave" && err && (err.code === "brave_challenge" || err.code === "brave_rate_limited")) {
      braveRateFailures += 1;
      if (braveRateFailures >= 3) {
        braveCoolDownUntil = Date.now() + 60000;
        braveRateFailures = 0;
      }
    }
    const wrapped = new ToolError(String((err && err.message) || err), (err && err.code) || "upstream");
    if (err && err.detail) wrapped.detail = err.detail;
    throw wrapped;
  }
  const retrievedAt = new Date().toISOString();
  const answer = String(result.answer || result.text || "").trim();
  const citations = result.citations || result.sources || [];
  if (provider === "brave" && args.verify_citations === true && citations.length) {
    await Promise.all(citations.slice(0, 20).map(async (citation) => {
      if (!citation || typeof citation !== "object" || !citation.url) return;
      try {
        const check = await fetch(citation.url, {
          method: "HEAD",
          redirect: "follow",
          signal: AbortSignal.timeout(5000),
          headers: { "user-agent": "KorsanMCP citation check" },
        });
        citation.alive = check.status < 400;
        citation.httpStatus = check.status;
      } catch {
        citation.alive = false;
        citation.httpStatus = null;
      }
    }));
  }
  const imagesOut = result.images || [];
  const threadId = thread ? thread.id : newThreadId();
  const chatId = result.threadId || result.conversationId || thread?.chatId || null;
  const answerHtml = includeHtml ? result.answerHtml || result.raw || null : null;
  const record = {
    id: threadId,
    provider,
    chatId,
    // Brave symmetric keys stay in extension storage (see header comment);
    // only Google AI's mstk is persisted in the thread record.
    parentId: provider === "brave"
      ? null
      : result.mstk || (thread && chatId === thread.chatId ? thread.parentId : null),
    model: MODELS[provider],
    mode: "web",
    webSettings: provider === "brave"
      ? { deep, hl, includeHtml: false }
      : { deep, hl: result.hl || hl, includeHtml },
    turns: (thread ? thread.turns : 0) + 1,
    lastContract: "none",
    createdAt: thread ? thread.createdAt : Date.now(),
    updatedAt: Date.now(),
    ...(STORE_TRANSCRIPTS
      ? { transcript: [...(thread?.transcript || []), { role: "user", text: prompt.slice(0, 2000), at: Date.now() }, { role: "provider", text: answer.slice(0, 8000), at: Date.now() }].slice(-20) }
      : thread?.transcript ? { transcript: thread.transcript } : {}),
  };
  await putThread(record);
  // Brave answers already end with markdown source links; only append the
  // sources the answer did not link to. Google AI Mode keeps the full list.
  const listedCitations = provider === "brave"
    ? citations.filter((item) => {
      const url = item && (item.url || item.href);
      return !url || !answer.includes(String(url));
    })
    : citations;
  const sourcesBlock = listedCitations.length
    ? "\n\nSources:\n" + listedCitations.map((item, index) => {
      const url = item.url || item.href || item;
      const title = typeof item.title === "string" ? item.title.replace(/\s+/g, " ").trim() : "";
      return (index + 1) + ". " + (title && title !== url ? title + " — " : "") + url;
    }).join("\n")
    : "";
  const meta = {
    provider,
    model: MODELS[provider],
    threadId,
    mode: "web",
    contract: "none",
    parsed: null,
    retrievedAt,
    url: result.url,
  };
  const text = answer || (answerHtml
    ? "(No answer text was extracted. Provider HTML is available in structuredContent.)"
    : "(No answer text was extracted from the provider response.)");
  return {
    content: [{ type: "text", text: text + sourcesBlock + "\n\n" + footer(meta) }],
    structuredContent: {
      answer,
      provider,
      answer_source: result.answerSource || null,
      citations,
      sources: citations,
      images: imagesOut,
      generated_images: result.generatedImages || [],
      answer_html: answerHtml,
      thread_id: threadId,
      google_thread_id: provider === "googleai" ? chatId : null,
      brave_conversation_id: provider === "brave" ? chatId : null,
      followups: result.followups || [],
      followup_answer: result.followupAnswer || null,
      thinking_summary: result.thinkingSummary || null,
      thinking: typeof result.thinking === "string" && result.thinking ? result.thinking.slice(0, 4000) : null,
      research_queries: result.researchQueries || [],
      research_steps: result.researchSteps || [],
      usage: result.usage || null,
      enrichments: result.enrichments || [],
      migrated_from: migratedFrom,
      entities: result.entities || [],
      brave_share_url: result.shareUrl || null,
      timings: result.timings || null,
      retrieved_at: retrievedAt,
      elapsed_ms: result.elapsedMs || 0,
      url: result.url || null,
      attachments: pack.included.map((item) => item.name),
      skipped_attachments: pack.skipped,
    },
  };
}

async function runWebBoth(args) {
  if (args.thread_id) {
    throw new ToolError("provider 'both' starts two new threads and cannot continue an existing thread. Continue one side with korsan_reply and the thread_id returned for it.", "protocol");
  }
  const settled = await Promise.allSettled([
    runWebProvider("googleai", { ...args, provider: "googleai" }),
    runWebProvider("brave", { ...args, provider: "brave" }),
  ]);
  const [googleSettled, braveSettled] = settled;
  if (googleSettled.status === "rejected" && braveSettled.status === "rejected") throw googleSettled.reason;
  const google = googleSettled.status === "fulfilled" ? googleSettled.value.structuredContent : null;
  const brave = braveSettled.status === "fulfilled" ? braveSettled.value.structuredContent : null;
  const errors = [];
  if (googleSettled.status === "rejected") errors.push({ provider: "googleai", error: String((googleSettled.reason && googleSettled.reason.message) || googleSettled.reason), code: (googleSettled.reason && googleSettled.reason.code) || null });
  if (braveSettled.status === "rejected") errors.push({ provider: "brave", error: String((braveSettled.reason && braveSettled.reason.message) || braveSettled.reason), code: (braveSettled.reason && braveSettled.reason.code) || null });
  const seenUrls = new Set();
  const citations = [];
  for (const citation of [...(google?.citations || []), ...(brave?.citations || [])]) {
    const url = citation && citation.url;
    if (url && seenUrls.has(url)) continue;
    if (url) seenUrls.add(url);
    citations.push(citation);
  }
  const googleUrls = new Set((google?.citations || []).map((citation) => citation && citation.url).filter(Boolean));
  const consensusUrls = (brave?.citations || []).map((citation) => citation && citation.url).filter((url) => url && googleUrls.has(url));
  const sections = [];
  if (google) sections.push("## Google AI Mode\n\n" + (google.answer || ""));
  if (brave) sections.push("## Brave Leo\n\n" + (brave.answer || ""));
  if (consensusUrls.length) {
    sections.push("## Consensus (cited by both)\n\n" + consensusUrls.slice(0, 10).map((url) => "- " + url).join("\n"));
  }
  if (errors.length) sections.push("Provider errors:\n" + errors.map((item) => "- " + item.provider + ": " + item.error).join("\n"));
  const retrievedAt = brave?.retrieved_at || google?.retrieved_at || new Date().toISOString();
  return {
    content: [{
      type: "text",
      text: sections.join("\n\n---\n\n")
        + "\n\n[provider: both | google_thread_id: " + (google?.thread_id || "none") + " | brave_thread_id: " + (brave?.thread_id || "none") + " | retrieved_at: " + retrievedAt + "]",
    }],
    structuredContent: {
      answer: sections.join("\n\n---\n\n"),
      provider: "both",
      citations,
      sources: citations,
      images: [...(google?.images || []), ...(brave?.images || [])],
      threads: { googleai: google?.thread_id || null, brave: brave?.thread_id || null },
      consensus_urls: consensusUrls,
      googleai: google,
      brave,
      google_thread_id: google?.google_thread_id || null,
      brave_conversation_id: brave?.brave_conversation_id || null,
      thread_id: null,
      retrieved_at: retrievedAt,
      errors,
    },
  };
}

async function runWebRace(args) {
  if (args.thread_id) {
    throw new ToolError("provider 'race' starts two new threads and cannot continue an existing thread. Continue one side with korsan_reply and the thread_id returned for it.", "protocol");
  }
  const wrap = (promise, provider) => promise.then(
    (value) => ({ provider, value }),
    (error) => ({ provider, error }),
  );
  const googleWrapped = wrap(runWebProvider("googleai", { ...args, provider: "googleai" }), "googleai");
  const braveWrapped = wrap(runWebProvider("brave", { ...args, provider: "brave" }), "brave");
  googleWrapped.catch(() => {});
  braveWrapped.catch(() => {});
  const first = await Promise.race([googleWrapped, braveWrapped]);
  let winner = first;
  if (!winner.value) {
    winner = await (first.provider === "googleai" ? braveWrapped : googleWrapped);
  }
  if (!winner.value) throw first.error;
  const value = winner.value;
  return {
    content: [{
      type: "text",
      text: String(value.content?.[0]?.text || "")
        + "\n\n[race winner: " + winner.provider + "; the other provider's turn may still finish in the background]",
    }],
    structuredContent: { ...value.structuredContent, race: { winner: winner.provider, mode: "race" } },
  };
}

async function withClientVerification(args, result) {
  const structured = result?.structuredContent;
  if (!structured?.answer) return result;
  const sources = (structured.citations || structured.sources || [])
    .slice(0, 20)
    .map((item) => (item && (item.url || item.href)) || String(item || ""))
    .filter(Boolean)
    .join("\n");
  const verification = await sampleWithClient({
    systemPrompt: "You are verifying a web research answer on behalf of the user. Be concise and specific.",
    prompt: [
      "Question: " + String(args.prompt || "").slice(0, 2000),
      "",
      "Answer to verify:",
      String(structured.answer).slice(0, 8000),
      "",
      "Cited sources:",
      sources || "(none)",
      "",
      "Reply with: VERIFIED or UNVERIFIED up front, then 1-3 short bullets naming any unsupported or wrong claims. If the answer is fine, say so briefly.",
    ].join("\n"),
  });
  if (!verification) return result;
  const content = Array.isArray(result.content) ? result.content : [];
  const nextContent = content.map((item, index) => index === 0 && item?.type === "text"
    ? { ...item, text: String(item.text || "") + "\n\nClient verification (sampling): " + verification }
    : item);
  return {
    ...result,
    content: nextContent.length ? nextContent : [{ type: "text", text: "Client verification (sampling): " + verification }],
    structuredContent: { ...structured, client_verification: { via: "sampling/createMessage", text: verification } },
  };
}

async function runWeb(args) {
  const requested = args.provider;
  if (requested !== undefined && !["googleai", "brave", "auto", "both", "race"].includes(requested)) {
    throw new ToolError("provider must be googleai, brave, auto, both, or race.", "protocol");
  }
  let result;
  if (requested === "both") result = await runWebBoth(args);
  else if (requested === "race") result = await runWebRace(args);
  else {
    const explicit = requested === "auto" ? pickAutoWebProvider(args) : requested;
    result = await runWebProvider(explicit, args);
  }
  return args.verify_with_client === true ? withClientVerification(args, result) : result;
}

const braveSearchCache = new Map();
const BRAVE_SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;

async function runBraveSearch(args) {
  const query = String(args.query || args.prompt || "").trim();
  if (!query) throw new ToolError("query is required");
  const vertical = pick(args.type || args.vertical, ["web", "news", "images", "videos"], "web");
  const count = Math.min(50, Math.max(1, Number(args.count) || 20));
  const freshness = args.freshness ? String(args.freshness) : null;
  if (freshness && !["pd", "pw", "pm", "py", "at"].includes(freshness) && !/^\d{4}-\d{2}-\d{2}to\d{4}-\d{2}-\d{2}$/.test(freshness)) {
    throw new ToolError("freshness must be pd, pw, pm, py, at, or YYYY-MM-DDtoYYYY-MM-DD.", "protocol");
  }
  const country = args.country ? String(args.country).toLowerCase() : null;
  if (country && !/^[a-z]{2}$/.test(country)) throw new ToolError("country must be a two-letter code such as us or tr.", "protocol");
  const safesearch = args.safesearch ? pick(String(args.safesearch), ["off", "moderate", "strict"], "moderate") : null;
  const offset = Math.min(9, Math.max(0, Math.trunc(Number(args.offset) || 0)));
  const extraSnippets = args.extra_snippets === true;
  const cacheKey = JSON.stringify({ query, vertical, count, freshness, country, safesearch, offset, extraSnippets });
  if (args.fresh !== true) {
    const hit = braveSearchCache.get(cacheKey);
    if (hit && Date.now() - hit.at < BRAVE_SEARCH_CACHE_TTL_MS) {
      return { content: hit.value.content, structuredContent: { ...hit.value.structuredContent, cached: true } };
    }
  }
  if (!(await ensureBridge())) {
    throw new ToolError("The KorsanMCP bridge is not running: " + (bridgeError || "starting up"), "no_extension");
  }
  let result;
  try {
    result = await bridge.rpc("brave", "search", { query, vertical, count, freshness, country, safesearch, offset, extraSnippets }, 90000);
  } catch (err) {
    throw new ToolError(String((err && err.message) || err), (err && err.code) || "upstream");
  }
  if (!result || result.ok === false) {
    throw new ToolError((result && result.error) || "Brave Search returned no result.", (result && result.code) || "upstream");
  }
  const retrievedAt = new Date().toISOString();
  const results = Array.isArray(result.results) ? result.results : [];
  const lines = results.map((item, index) => {
    const head = (index + 1) + ". " + (item.title || item.url);
    const snippet = item.snippet ? "\n   " + String(item.snippet).replace(/\s+/g, " ").trim() : "";
    return head + "\n   " + (item.url || "") + snippet;
  });
  const value = {
    content: [{ type: "text", text: (lines.join("\n") || "(no results)") + "\n\n[provider: brave | search: " + vertical + " | query: " + query + " | retrieved_at: " + retrievedAt + "]" }],
    structuredContent: {
      query,
      type: vertical,
      vertical,
      results,
      freshness,
      country,
      safesearch,
      offset,
      url: result.url || null,
      retrieved_at: retrievedAt,
      elapsed_ms: result.elapsedMs || 0,
      cached: false,
    },
  };
  braveSearchCache.delete(cacheKey);
  braveSearchCache.set(cacheKey, { at: Date.now(), value });
  while (braveSearchCache.size > 100) {
    braveSearchCache.delete(braveSearchCache.keys().next().value);
  }
  return value;
}

function redactMcpPathTokens(text) {
  return text.replace(/((?:https?:\/\/)?[^\s/"'<>]+\/mcp\/)[A-Za-z0-9_-]{16,}/gi, "$1[redacted]");
}

function harkTaskOutcome(text) {
  const marker = /(?:^|\r?\n)KORSAN_TASK_STATUS:[ \t]*(completed|blocked|partial)[ \t]*$/i.exec(text);
  const answer = redactMcpPathTokens((marker ? text.slice(0, marker.index) : text).trim());
  const forbidden = /\b(?:POST|GET)\s+[^\s"'<>]*\/mcp(?:\/[^\s"'<>]*)?\s*:\s*(?:HTTP\s+)?(?:403|Forbidden)\b/i.test(answer);
  const reported = marker?.[1].toLowerCase();
  if (forbidden || reported === "blocked") return { answer, status: "blocked", code: forbidden ? "hark_mcp_forbidden" : "hark_task_blocked" };
  if (reported === "partial") return { answer, status: "partial" };
  return { answer, status: reported === "completed" && answer ? "reported_complete" : "unverified" };
}

// Hark processes browser and file tasks in its own environment.
async function runAgent(args) {
  const task = String(args.task || args.prompt || "").trim();
  if (!task) throw new ToolError("task is required");
  const attachments = Array.isArray(args.attachments) ? args.attachments : [];
  const pack = await readAttachments(resolvePaths(attachments, args.cwd));
  if (attachments.length > 0 && pack.included.length === 0) {
    const detail = pack.skipped.map((item) => item.path + " (" + item.reason + ")").join("; ");
    throw new ToolError("None of the " + attachments.length + " attachment(s) could be read: " + detail, "attachments");
  }
  const timeoutMs = args.timeout_ms === undefined ? 0 : clampTimeout(args.timeout_ms, DEFAULTS.agentTimeoutMs);
  if (!(await ensureBridge())) {
    throw new ToolError("The KorsanMCP bridge is not running: " + (bridgeError || "starting up"), "no_extension");
  }
  let result;
  try {
    result = await bridge.rpc("hark", "ask", {
      prompt: agentTask(task),
      conversationId: args.conversation_id ? String(args.conversation_id) : null,
      attachments: shapeAttachments(pack.included, "hark"),
      timeoutMs: timeoutMs || null,
    }, timeoutMs ? timeoutMs + 30000 : 0);
  } catch (err) {
    throw new ToolError(redactMcpPathTokens(String((err && err.message) || err)), (err && err.code) || "upstream");
  }
  const { answer, status, code } = harkTaskOutcome(String(result.text || result.answer || "").trim());
  const report = {
    blocked: "Hark task blocked. Report the failure from this request.",
    partial: "Hark reports partial progress for this request.",
    reported_complete: "Hark reports completion. Verify the result of this request before confirming success.",
    unverified: "Hark task completion is unverified for this request.",
  };
  const failure = code ? errorResult(new ToolError(answer || report.blocked, code)) : null;
  const meta = { provider: "hark", model: MODELS.hark, mode: "agent", contract: "none", parsed: null, url: result.url };
  return {
    ...failure,
    content: [{ type: "text", text: [report[status], answer, footer(meta)].filter(Boolean).join("\n\n") }],
    structuredContent: {
      ...failure?.structuredContent,
      answer,
      provider: "hark",
      task_status: status,
      completion_verified: false,
      answer_source: result.answerSource || null,
      conversation_id: result.conversationId || args.conversation_id || null,
      message_id: result.messageId || null,
      assistant_message_id: result.assistantMessageId || null,
      url: result.url || null,
      elapsed_ms: result.elapsedMs || 0,
      attachments: pack.included.map((item) => item.name),
      skipped_attachments: pack.skipped,
    },
  };
}

async function runImage(args) {
  const raw = [];
  if (args.url !== undefined && args.url !== null) raw.push(String(args.url).trim());
  if (Array.isArray(args.images)) {
    for (const item of args.images) raw.push(String(item || "").trim());
  }
  const list = raw.filter(Boolean);
  if (!list.length) throw new ToolError("url or images is required");
  if (list.length > LIMITS.maxAttachments) {
    throw new ToolError("At most " + LIMITS.maxAttachments + " images per call.", "protocol");
  }

  const cwd = args.cwd ? String(args.cwd) : process.cwd();
  const inputs = list.map((input) => {
    const isRemote = /^(https?:|data:image\/)/i.test(input);
    const isFileUrl = /^file:/i.test(input);
    if (!isRemote && !isFileUrl && /^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
      throw new ToolError("Unsupported image URL scheme: " + input + "; use http(s), data:image, file:// or a local path.", "protocol");
    }
    if (isRemote) return { kind: "remote", url: input };

    let localPath = input;
    if (isFileUrl) {
      try {
        localPath = fileURLToPath(input);
      } catch (err) {
        throw new ToolError("Invalid file:// URL: " + input, "attachments");
      }
    }
    const absolute = path.isAbsolute(localPath) ? path.normalize(localPath) : path.resolve(cwd, localPath);
    return { kind: "local", path: absolute };
  });

  const localPaths = inputs.filter((item) => item.kind === "local").map((item) => item.path);
  const localPack = localPaths.length
    ? await readAttachments(localPaths)
    : { included: [], skipped: [], bytes: 0 };
  const localByPath = new Map(localPack.included.map((item) => [item.path, item]));

  const images = [];
  let totalBytes = 0;
  let bridgeChecked = false;

  function addImage(image) {
    totalBytes += image.size;
    if (totalBytes > LIMITS.maxAttachmentTotalBytes) {
      throw new ToolError("Image payload exceeds " + Math.round(LIMITS.maxAttachmentTotalBytes / (1024 * 1024)) + " MB total.", "attachments");
    }
    images.push(image);
  }

  for (const input of inputs) {
    if (input.kind === "local") {
      const item = localByPath.get(input.path);
      if (!item) {
        const skipped = localPack.skipped.find((entry) => entry.path === input.path);
        const reason = (skipped && skipped.reason) || "could not read the file";
        throw new ToolError("Could not read image " + input.path + ": " + reason, "attachments");
      }
      if (!/^image\//i.test(item.mime)) {
        throw new ToolError("Not an image file: " + input.path + " (" + item.mime + ")", "attachments");
      }
      addImage({ path: item.path, url: null, mimeType: item.mime, size: item.size, base64: item.base64 });
      continue;
    }

    if (!bridgeChecked) {
      if (!(await ensureBridge())) {
        throw new ToolError("The KorsanMCP bridge is not running: " + (bridgeError || "starting up"), "no_extension");
      }
      bridgeChecked = true;
    }
    const result = await bridge.rpc("googleai", "fetchImage", { url: input.url }, 30000);
    if (!result || result.ok === false || typeof result.base64 !== "string" || !result.base64) {
      throw new ToolError((result && result.error) || "Could not fetch the image: " + input.url, "upstream");
    }
    const mimeType = result.mimeType || "application/octet-stream";
    if (!/^image\//i.test(mimeType)) {
      throw new ToolError("Not an image: " + input.url + " (" + mimeType + ")", "upstream");
    }
    const size = Buffer.byteLength(result.base64, "base64");
    if (size > LIMITS.maxAttachmentBytes) {
      throw new ToolError("Image exceeds " + Math.round(LIMITS.maxAttachmentBytes / (1024 * 1024)) + " MB.", "attachments");
    }
    addImage({ path: null, url: result.url || input.url, mimeType, size, base64: result.base64 });
  }

  const summary = images.map(({ base64, ...rest }) => rest);
  const content = images.map((image) => ({ type: "image", data: image.base64, mimeType: image.mimeType }));
  content.push({ type: "text", text: JSON.stringify(summary.length === 1 ? summary[0] : { count: summary.length, images: summary }) });
  const structuredContent = summary.length === 1
    ? { ...summary[0], count: 1, images: summary }
    : { count: summary.length, images: summary };
  return { content, structuredContent };
}

function readUpdateCheckState() {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(korsanHome(), "update-check.json"), "utf8"));
    if (!state || typeof state !== "object") return null;
    return {
      checked_at: typeof state.lastCheckedAt === "number" ? new Date(state.lastCheckedAt).toISOString() : null,
      latest_version: typeof state.latestVersion === "string" ? state.latestVersion : null,
      update_available: state.updateAvailable === true,
      source: "mcp-daily-check",
    };
  } catch {
    return null;
  }
}

async function runStatus(args = {}) {
  await ensureBridge().catch(() => {});
  const status = await bridge.describe();
  if (bridgeError) status.last_error = bridgeError;
  const providers = {};
  if (status.extension_connected) {
    await Promise.all(Object.keys(PROVIDER_INFO).map(async (provider) => {
      try {
        const engine = await bridge.rpc(provider, "status", {}, 20000);
        if (provider === "hark" && engine && typeof engine === "object") {
          const keys = ["ok", "mode", "engineBuild", "origin", "apiBase", "connected", "loggedIn", "authError", "busy", "error", "code"];
          providers.hark = Object.fromEntries(keys.flatMap(key => {
            const value = engine[key];
            if (typeof value === "string") return [[key, redactMcpPathTokens(value)]];
            return typeof value === "boolean" || value === null ? [[key, value]] : [];
          }));
        } else {
          providers[provider] = engine && typeof engine === "object" ? engine : { raw: engine };
        }
      } catch (err) {
        providers[provider] = { error: String((err && err.message) || err), code: (err && err.code) || "upstream" };
      }
    }));
    if (args.probe === true && providers.brave && !providers.brave.error) {
      try {
        providers.brave.probe = await bridge.rpc("brave", "probe", {}, 45000);
      } catch (err) {
        providers.brave.probe = { error: String((err && err.message) || err), code: (err && err.code) || "upstream" };
      }
    }
  }
  const payload = {
    bridge: status,
    providers,
    connected_providers: Object.entries(providers)
      .filter(([, value]) => value && !value.error)
      .map(([key]) => key),
    threads: await threadCount(),
    models: MODELS,
    node: process.version,
    server_version: VERSION,
    port: PORT,
    update_check: readUpdateCheckState(),
  };
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

async function runModels(args) {
  const requested = pick(args.provider, ["all", "claude", "qwen"], "all");
  const targets = requested === "all" ? ["claude", "qwen"] : [requested];
  if (!(await ensureBridge())) throw new ToolError("The bridge is not running: " + (bridgeError || "starting up"), "no_extension");
  const out = {};
  for (const provider of targets) {
    try {
      const models = await bridge.rpc(provider, "models", {}, 30000);
      const list = Array.isArray(models) ? models : [];
      out[provider] = { models: list, preferred: MODELS[provider], available: list.includes(MODELS[provider]) };
    } catch (err) {
      out[provider] = { error: String((err && err.message) || err), code: (err && err.code) || "upstream" };
    }
  }
  const text = Object.entries(out)
    .map(([provider, value]) => provider + ": " + (value.error ? "error: " + value.error : value.models.join(", ") || "(none)"))
    .join("\n");
  return { content: [{ type: "text", text }], structuredContent: out };
}

async function runUnblock(args) {
  const provider = args.provider ?? "claude";
  if (provider !== "claude" && provider !== "qwen" && provider !== "brave") {
    throw new ToolError("korsan_unblock supports Claude, Qwen, and Brave Leo browser checks.", "protocol");
  }
  if (!(await ensureBridge())) throw new ToolError("The bridge is not running: " + (bridgeError || "starting up"), "no_extension");
  const result = await bridge.rpc(provider, "unblock", { url: args.url || "" }, 30000);
  if (!result || result.ok === false) {
    throw new ToolError((result && (result.error || result.message)) || "The extension could not refresh the tab.", (result && result.code) || "upstream");
  }
  const text = (result && (result.message || result.opened)) || JSON.stringify(result);
  return { content: [{ type: "text", text }], structuredContent: { provider, unblock: result } };
}

async function runStop(args) {
  const requested = pick(args.provider, ["all", "claude", "qwen", "hark", "googleai", "brave"], "all");
  const targets = requested === "all" ? Object.keys(PROVIDER_INFO) : [requested];
  if (!(await ensureBridge())) throw new ToolError("The bridge is not running.", "no_extension");
  const out = {};
  for (const provider of targets) {
    try {
      out[provider] = await bridge.rpc(provider, "stop", {}, 10000);
    } catch (err) {
      out[provider] = { ok: false, error: String((err && err.message) || err) };
    }
  }
  return { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: { stop: out } };
}

const TOOLS = [
  {
    name: "korsan_consult",
    title: "Get a second opinion or check current sources",
    description: [
      "Call this when you are stuck, unsure of the next step, or need an independent check. Send the goal in task and any errors or attempts in context.",
      "The default asks Claude with Qwen fallback. Set need to web when the answer requires current sources. Continue with korsan_reply and the returned thread_id.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", minLength: 1, description: "The question or decision you need help with." },
        context: { type: "string", description: "Relevant evidence, exact error, and what you already tried." },
        need: { type: "string", enum: ["advice", "web"], default: "advice", description: "Use advice for a second opinion or web for current facts and sources." },
      },
      required: ["task"],
    },
  },
  {
    name: "korsan_prompt",
    title: "Ask the prompter what to do (Claude, Qwen fallback)",
    description: [
      "Ask Claude Sonnet 5.5 through the user's signed-in session for an independent engineering plan, decision, debugging suggestion, code review, or rewritten file.",
      "If Claude is unavailable (quota, captcha, timeout, signed-out, busy), it automatically retries on Qwen4-Max and says so in the footer; set fallback:false to disable.",
      "Pass file paths in `files` for inline text context, or in `attachments` to upload the real file; use contract:'code' with an attachment to have the prompter return complete rewritten files.",
      "Use the returned thread_id with korsan_reply to continue the same conversation after you act on the answer.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", minLength: 3, description: "What must be decided, planned, reviewed or written, addressed to a senior engineer. Include the goal and the constraints." },
        context: { type: "string", description: "Current state: what you tried, exact error text, relevant snippets, environment facts." },
        files: { type: "array", items: { type: "string" }, description: "Absolute file paths to inline as text context (relative paths resolve against cwd). The server reads and truncates them; if none can be read the call fails." },
        attachments: { type: "array", items: { type: "string" }, description: "Absolute file paths to upload as real attachments (code, PDFs, images). Max 5 files, 20 MB each, 50 MB total." },
        cwd: { type: "string", description: "Base directory for relative file paths." },
        provider: { type: "string", enum: ["auto", "claude", "qwen"], default: "auto", description: "auto = Claude with Qwen fallback. claude = Claude with Qwen fallback. qwen = Qwen only." },
        fallback: { type: "boolean", default: true, description: "When Claude is unavailable, retry the same task on Qwen. Set false to fail instead." },
        mode: { type: "string", enum: MODES, default: DEFAULTS.mode, description: "thinking = deeper reasoning, auto = model decides, fast = quickest." },
        effort: { type: "string", enum: EFFORTS, description: "Claude effort: low, medium, high, xhigh, max. Overrides the effort implied by mode." },
        thinking: { type: "string", enum: THINKING_MODES, description: "Claude thinking mode: off or auto." },
        run_js: { type: "boolean", default: false, description: "Give Claude its sandbox tools (repl + artifacts) to execute JavaScript while answering." },
        contract: { type: "string", enum: CONTRACT_NAMES, default: DEFAULTS.contract, description: "plan = steps with verification, decision = one choice with rationale, checklist = short checks, review = pass/fail on a diff, code = complete rewritten files, none = free text." },
        raw: { type: "boolean", default: false, description: "Send only `task` verbatim: no advisor system prompt, no wrapper, no context/files, no contract." },
        thread_id: { type: "string", description: "Continue an existing prompter thread from a previous call." },
        web_search: { type: "boolean", default: true, description: "Allow a web search while answering." },
        timeout_ms: { type: "integer", minimum: LIMITS.minTimeoutMs, maximum: LIMITS.maxTimeoutMs, description: "How long the provider may take." },
      },
      required: ["task"],
    },
  },
  {
    name: "korsan_reply",
    title: "Continue the prompter thread",
    description: "Send a follow-up to the same thread: report a failure, ask for a correction, or request the next step. The provider is taken from the thread, so a Claude thread stays on Claude, a Google AI thread stays on Google AI, and a Brave Leo thread stays on Brave Leo. Claude threads still fall back to Qwen when Claude is unavailable.",
    inputSchema: {
      type: "object",
      properties: {
        thread_id: { type: "string", description: "Thread id returned by korsan_consult, korsan_prompt, or korsan_web." },
        message: { type: "string", minLength: 1, description: "What happened, the exact error, or the follow-up question." },
        context: { type: "string", description: "Extra state if needed." },
        files: { type: "array", items: { type: "string" }, description: "Extra files to inline as text context." },
        attachments: { type: "array", items: { type: "string" }, description: "Extra files to upload as real attachments." },
        cwd: { type: "string", description: "Base directory for relative file paths." },
        contract: { type: "string", enum: CONTRACT_NAMES, default: "none", description: "Response contract; none keeps free text." },
        mode: { type: "string", enum: MODES, description: "Override the mode for this turn." },
        effort: { type: "string", enum: EFFORTS, description: "Override the Claude effort level for this turn." },
        thinking: { type: "string", enum: THINKING_MODES, description: "Override the Claude thinking mode for this turn." },
        run_js: { type: "boolean", default: false, description: "Enable Claude's sandbox tools for this turn." },
        fallback: { type: "boolean", default: true, description: "Allow the automatic Qwen fallback when Claude is unavailable." },
        web_search: { type: "boolean", default: true, description: "Allow a web search for this follow-up." },
        deep: { type: "boolean", description: "Web providers only. Set the research depth for this thread (Brave Leo deep research when provider is brave)." },
        hl: { type: "string", description: "Set the thread language, such as tr or en (Google AI Mode hl; Brave Leo language/ui_lang)." },
        include_html: { type: "boolean", description: "Google AI Mode only. Set false for a compact answer with sources and images." },
        provider: { type: "string", enum: ["googleai", "brave"], description: "Web threads only, with migrate:true. Restart this thread on the given provider." },
        migrate: { type: "boolean", description: "Web threads only. With provider, restart this thread on that provider instead of continuing it." },
        quote: { type: "string", description: "Brave Leo threads only. Selected text to ask about." },
        query_type: { type: "string", enum: ["ai_answer", "answer_with_ai_follow_up", "answer_with_ai_elaborate", "normal", "contextual_ask", "contextual_explain", "contextual_search", "infobox_action", "regenerate_answer", "inline_entity", "openai", "board"], description: "Brave Leo threads only. Brave query type for this turn." },
        quote_context: { type: "string", description: "Brave Leo threads only. Surrounding context for quote." },
        edit: { type: "boolean", description: "Brave Leo threads only. Send as an edit of the last turn." },
        auto_followup: { type: "boolean", description: "Brave Leo threads only. Also ask the model's first suggested follow-up in the same conversation." },
        verify_citations: { type: "boolean", description: "Brave Leo threads only. HEAD-check up to 20 cited sources and annotate alive/httpStatus." },
        timeout_ms: { type: "integer", minimum: LIMITS.minTimeoutMs, maximum: LIMITS.maxTimeoutMs },
      },
      required: ["thread_id", "message"],
    },
  },
  {
    name: "korsan_web",
    title: "Search current web sources or read an image (Google AI Mode or Brave Leo)",
    description: [
      "Get a text answer, source URLs, and image links through a signed-in web AI session. The result includes `retrieved_at` in UTC.",
      ...WEB_TOOL_ROUTING,
      "Set `provider: 'brave'` to use Brave Leo (Ask Brave) instead of Google AI Mode; Brave answers also carry follow-up questions and enrichment results, and `deep: true` requests Brave deep research. `provider: 'auto'` picks Brave for image-source and deep-research questions and Google AI Mode otherwise; `provider: 'both'` asks both and merges sources (two fresh threads, continue either side with korsan_reply). Brave Leo accepts at most one image or document per turn (images are resized like the Brave web UI); text documents are inlined automatically while Brave's tapDocumentUpload flag is off. Google AI Mode accepts up to 5 attachments. A Brave conversation id started in the web UI (32 hex chars, imported by the extension) can be passed as thread_id to continue it.",
      "Use `deep: true` for thorough research. Continue with `korsan_reply` and the returned `thread_id`.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", minLength: 3, description: "The web question or what the provider should read, describe, or identify in the attached images." },
        provider: { type: "string", enum: ["googleai", "brave", "auto", "both", "race"], default: "googleai", description: "googleai = Google AI Mode (default). brave = Brave Leo (Ask Brave), with followups/enrichments in the result and deep-research support. auto = Brave for image-source/deep-research questions, Google AI otherwise. both = ask both providers and merge (returns both thread ids; thread_id must be omitted). race = ask both, return the first successful answer (the other keeps running in the background)." },
        verify_citations: { type: "boolean", description: "Brave Leo only. HEAD-check up to 20 cited sources and annotate each citation with alive/httpStatus." },
        verify_with_client: { type: "boolean", description: "After answering, ask the MCP client's own model (sampling/createMessage) to verify the answer against its sources. Requires the client to declare the sampling capability; silently skipped otherwise. The verdict lands in client_verification." },
        quote: { type: "string", description: "Brave Leo only. Selected text to ask about (contextual explain/search). Pair with query_type." },
        query_type: { type: "string", enum: ["ai_answer", "answer_with_ai_follow_up", "answer_with_ai_elaborate", "normal", "contextual_ask", "contextual_explain", "contextual_search", "infobox_action", "regenerate_answer", "inline_entity", "openai", "board"], description: "Brave Leo only. Brave query type for this turn (for example contextual_explain with quote, or regenerate_answer to redo the last answer)." },
        quote_context: { type: "string", description: "Brave Leo only. Surrounding context for quote." },
        edit: { type: "boolean", description: "Brave Leo only. Send as an edit of the last turn (is_edit)." },
        goggles_id: { type: "string", description: "Brave Leo only. Brave goggles id to apply to this conversation." },
        auto_followup: { type: "boolean", description: "Brave Leo only. After answering, also ask the model's first suggested follow-up in the same conversation (result in followup_answer; costs a second Leo turn)." },
        migrate: { type: "boolean", description: "Restart the given thread_id on `provider` instead of erroring (earlier turns are not visible to the new provider; the prompt says so)." },
        share_link: { type: "boolean", description: "Brave Leo only. Include brave_share_url (contains the conversation key fragment) in the result so a human can open the conversation." },
        url: { type: "string", description: "Brave Leo only. Page URL to summarize/ask about; appended to the prompt as the page reference." },
        images: { type: "array", items: { type: "string" }, description: "Local image paths for the provider to analyze and explain in text. Set cwd for relative paths. Brave Leo: one image per turn." },
        attachments: { type: "array", items: { type: "string" }, description: "Absolute local file paths to attach. Max 5 for Google AI Mode; Brave Leo takes one image (max 10 MB) or one document per turn." },
        cwd: { type: "string", description: "Base directory for relative paths." },
        deep: { type: "boolean", description: "Request more detailed research (Google AI Mode research prompt, or Brave Leo deep research). Follow-ups inherit the thread setting." },
        hl: { type: "string", description: "Google AI Mode only. UI language such as tr or en. Follow-ups inherit the thread language." },
        include_html: { type: "boolean", description: "Google AI Mode only. Include raw provider HTML. Set false for a compact result. Follow-ups inherit the thread setting." },
        thread_id: { type: "string", description: "Continue a web thread returned by a previous korsan_web call. The thread's provider is kept." },
        timeout_ms: { type: "integer", minimum: LIMITS.minTimeoutMs, maximum: LIMITS.maxTimeoutMs, description: "Optional cap; by default it waits for the answer." },
      },
      required: ["prompt"],
    },
  },
  {
    name: "korsan_agent",
    title: "Delegate to Hark, an agentic AI with its own VM and browser",
    description: [
      "Hand a task to Hark: an agentic assistant that works inside its own sandboxed computer/VM with real internet access, tools, and file handling.",
      "Use it when the task needs something a text model cannot do: open and inspect real sites, run something in a scratch machine, download/convert files, or complete a multi-step web workflow.",
      "Attach local files with `attachments` to send them to Hark. Use local PC Bridge tools for tasks on the user’s desktop.",
      "Use the returned task_status and evidence for this request. Report blocked or partial work accurately. A completed provider reply represents Hark’s report and requires verification before a success claim.",
      "Do not use it for ordinary planning or code review; korsan_prompt is faster and cheaper.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", minLength: 3, description: "The task for the Hark agent, including what to produce and how to verify it." },
        attachments: { type: "array", items: { type: "string" }, description: "Absolute local file paths to upload and attach (max 5, 20 MB each, 50 MB total)." },
        cwd: { type: "string", description: "Base directory for relative paths." },
        conversation_id: { type: "string", description: "Existing Hark conversation UUID. Omit to use the current main conversation." },
        timeout_ms: { type: "integer", minimum: 10000, maximum: LIMITS.maxTimeoutMs, description: "Optional last-resort cap. By default it waits until Hark answers." },
      },
      required: ["task"],
    },
  },
  {
    name: "korsan_image",
    title: "Return image data for models with vision",
    description: "Return one or more images as MCP image content. Use `url` for one image or `images` for several. Each item can be an http(s)/data:image URL, a local path, or a file:// URL. For a text description, transcription, or source lookup of a local image, pass its path to `korsan_web` in `images`.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", minLength: 1, description: "A single image: http(s)/data:image URL, a local image path, or a file:// URL." },
        images: { type: "array", items: { type: "string", minLength: 1 }, minItems: 1, maxItems: LIMITS.maxAttachments, description: "Several images to read together, e.g. local screenshots to compare. Local paths, file:// URLs, or http(s)/data:image URLs." },
        cwd: { type: "string", description: "Base directory for relative local image paths." },
      },
      anyOf: [{ required: ["url"] }, { required: ["images"] }],
    },
  },
  {
    name: "korsan_search",
    title: "Direct Brave Search results (web, news, images, videos)",
    description: "Search Brave directly (no AI answer) through the signed-in browser session and return ranked results with titles, URLs and snippets. Use korsan_web for a synthesized answer with sources; use this when you want the raw result list, a specific vertical, or image thumbnails.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1, description: "Search query. Brave operators work inside the query: \"exact phrase\", -term, site:example.com, filetype:pdf." },
        type: { type: "string", enum: ["web", "news", "images", "videos"], default: "web", description: "Brave vertical to search." },
        count: { type: "integer", minimum: 1, maximum: 50, default: 20, description: "Maximum results to return." },
        freshness: { type: "string", description: "Time filter: pd (day), pw (week), pm (month), py (year), at (any), or a custom YYYY-MM-DDtoYYYY-MM-DD range." },
        country: { type: "string", description: "Two-letter country code such as us or tr." },
        safesearch: { type: "string", enum: ["off", "moderate", "strict"], description: "SafeSearch level for this query." },
        offset: { type: "integer", minimum: 0, maximum: 9, default: 0, description: "Result page offset (0-based, max 9)." },
        extra_snippets: { type: "boolean", description: "Request up to 5 extra excerpts per result when Brave provides them." },
        fresh: { type: "boolean", description: "Bypass the 5-minute in-memory result cache." },
      },
      required: ["query"],
    },
  },
  {
    name: "korsan_status",
    title: "Connection and provider status",
    description: "Check provider connections, sign-in, and busy state. Use the result of the current action to determine whether a task completed. With probe:true, also run a live Brave Leo session probe (country, paid tier, document-upload flag, SERP version).",
    inputSchema: { type: "object", properties: { probe: { type: "boolean", description: "Also probe the Brave Leo session live (one page-data request; reports country/paid/flags/SERP version)." } } },
  },
  {
    name: "korsan_models",
    title: "List provider models",
    description: "List the model ids the signed-in Claude and Qwen accounts can use. Useful when the preferred model is unavailable.",
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: ["all", "claude", "qwen"], default: "all" },
      },
    },
  },
  {
    name: "korsan_unblock",
    title: "Recover from a captcha / browser check",
    description: "After a Claude, Qwen, or Brave Leo `risk`/challenge error, refresh that provider’s open tab for its browser check. For Brave, an open https://search.brave.com/ask tab is reloaded (open one first if needed). Pass captcha_url from the same failed provider if available.",
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: ["claude", "qwen", "brave"], default: "claude" },
        url: { type: "string", description: "URL or captcha_url from the failed call. Used as context; no tab is opened." },
      },
    },
  },
  {
    name: "korsan_stop",
    title: "Stop running calls",
    description: "Abort the request currently running on one provider, or on all of them.",
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: ["all", "claude", "qwen", "hark", "googleai", "brave"], default: "all" },
      },
    },
  },
  ...pcFiles.tools,
  ...pcCommands.tools,
  ...pcDesktop.tools,
];

let chain = Promise.resolve();

function serial(task) {
  const run = chain.then(task, task);
  chain = run.then(() => {}, () => {});
  return run;
}

const HANDLERS = {
  korsan_consult: (args) => serial(() => runConsult(args)),
  korsan_prompt: (args) => serial(() => runPrompt(args)),
  korsan_reply: (args) => serial(() => runReply(args)),
  korsan_web: (args) => serial(() => runWeb(args)),
  korsan_agent: (args) => serial(() => runAgent(args)),
  korsan_image: (args) => runImage(args),
  korsan_status: (args) => runStatus(args),
  korsan_search: (args) => serial(() => runBraveSearch(args)),
  korsan_models: (args) => runModels(args),
  korsan_unblock: (args) => runUnblock(args),
  korsan_stop: (args) => runStop(args),
  ...pcFiles.handlers,
  ...pcCommands.handlers,
  ...pcDesktop.handlers,
};

function errorResult(err) {
  const message = String((err && err.message) || err);
  if (/unknown bridge op/i.test(message) || /unknown provider/i.test(message)) {
    return {
      isError: true,
      content: [{ type: "text", text: "korsan-mcp error: " + message + "\n\n" + hintFor("extension_outdated") }],
      structuredContent: {
        error: message,
        code: "extension_outdated",
        hint: hintFor("extension_outdated"),
        captcha_url: null,
        detail: null,
      },
    };
  }
  const code = (err && err.code) || "upstream";
  const hint = (err && err.hint) || hintFor(code) || null;
  const captchaUrl = (err && err.captchaUrl) || null;
  const text = "korsan-mcp error: " + message
    + (captchaUrl ? "\n\nCaptcha page: " + captchaUrl : "")
    + (hint ? "\n\n" + hint : "");
  return {
    isError: true,
    content: [{ type: "text", text }],
    structuredContent: {
      error: message,
      code,
      hint,
      captcha_url: captchaUrl,
      detail: (err && err.detail) || null,
    },
  };
}

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function reply(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function replyError(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

// Tool annotations (MCP hints for client UX/safety prompts) and loose
// output schemas. Schemas intentionally allow additional properties so
// provider result shapes can evolve without breaking strict clients.
const TOOL_ANNOTATIONS = {
  korsan_consult: { readOnlyHint: true, openWorldHint: true },
  korsan_prompt: { openWorldHint: true },
  korsan_reply: { openWorldHint: true },
  korsan_web: { readOnlyHint: true, openWorldHint: true },
  korsan_search: { readOnlyHint: true, openWorldHint: true },
  korsan_agent: { openWorldHint: true },
  korsan_image: { readOnlyHint: true, openWorldHint: true },
  korsan_status: { readOnlyHint: true },
  korsan_models: { readOnlyHint: true, openWorldHint: true },
  korsan_unblock: { openWorldHint: true },
  korsan_stop: {},
};
function pcToolAnnotation(name) {
  if (/^(pc_read|pc_list|pc_search|pc_job_status|pc_screenshot)/.test(name)) return { readOnlyHint: true };
  if (name === "pc_delete_file") return { destructiveHint: true, idempotentHint: true };
  if (/^(pc_write_file|pc_append_file|pc_mkdir|pc_move_file)/.test(name)) return { destructiveHint: true };
  if (/^(pc_run_command|pc_run_background)$/.test(name)) return { destructiveHint: true, openWorldHint: true };
  if (/^(pc_type_text|pc_mouse|pc_key_press)/.test(name)) return { destructiveHint: true };
  return {};
}
const LOOSE_OUTPUT_SCHEMA = { type: "object", additionalProperties: true };
const TOOL_OUTPUT_SCHEMAS = {
  korsan_status: {
    type: "object",
    properties: {
      bridge: { type: "object" },
      providers: { type: "object" },
      connected_providers: { type: "array", items: { type: "string" } },
      threads: { type: "number" },
      models: { type: "object" },
      node: { type: "string" },
      server_version: { type: "string" },
      port: { type: "number" },
      update_check: { type: ["object", "null"] },
    },
    additionalProperties: true,
  },
  korsan_search: {
    type: "object",
    properties: {
      query: { type: "string" },
      type: { type: "string" },
      vertical: { type: "string" },
      results: {
        type: "array",
        items: {
          type: "object",
          properties: { title: { type: "string" }, url: { type: "string" } },
          additionalProperties: true,
        },
      },
      url: { type: ["string", "null"] },
      retrieved_at: { type: "string" },
      elapsed_ms: { type: "number" },
      cached: { type: "boolean" },
    },
    additionalProperties: true,
  },
  korsan_web: {
    type: "object",
    properties: {
      answer: { type: "string" },
      provider: { type: "string" },
      citations: { type: "array" },
      sources: { type: "array" },
      images: { type: "array" },
      followups: { type: "array" },
      thread_id: { type: ["string", "null"] },
      google_thread_id: { type: ["string", "null"] },
      brave_conversation_id: { type: ["string", "null"] },
      retrieved_at: { type: "string" },
    },
    additionalProperties: true,
  },
};
for (const tool of TOOLS) {
  const annotations = TOOL_ANNOTATIONS[tool.name] || (tool.name.startsWith("pc_") ? pcToolAnnotation(tool.name) : null);
  if (annotations) tool.annotations = annotations;
  tool.outputSchema = TOOL_OUTPUT_SCHEMAS[tool.name] || LOOSE_OUTPUT_SCHEMA;
}

const STDIO = { tools: TOOLS, handlers: HANDLERS, instructions: CLIENT_INSTRUCTIONS };
const PC_HTTP = {
  // File tools plus the two read-only web tools (status/search). Ask/prompt
  // tools stay stdio-only: the HTTP listener is a deliberately small surface.
  tools: [...pcFiles.tools, TOOLS.find((tool) => tool.name === "korsan_status"), TOOLS.find((tool) => tool.name === "korsan_search")].filter(Boolean),
  handlers: { ...pcFiles.handlers, korsan_status: HANDLERS.korsan_status, korsan_search: HANDLERS.korsan_search },
  instructions: PC_FILE_ROUTING,
  protocols: HTTP_PROTOCOLS,
};

const RESOURCES = [
  { uri: "korsan://status", name: "KorsanMCP status", description: "Bridge and provider status as JSON.", mimeType: "application/json" },
  { uri: "korsan://threads", name: "KorsanMCP threads", description: "Stored thread index (ids, providers, turn counts).", mimeType: "application/json" },
];

const PROMPTS = [
  { name: "brave_research_verify", description: "Research a question with Brave Leo and verify its claims against sources.", arguments: [{ name: "question", description: "Question to research", required: true }] },
  { name: "compare_web_providers", description: "Ask Google AI Mode and Brave Leo the same question and compare.", arguments: [{ name: "question", description: "Question to ask both providers", required: true }] },
];

// MCP Tasks extension (io.modelcontextprotocol/tasks): when the client
// declares the extension in its per-request capabilities, long-running
// provider tools return a task handle immediately and run in the
// background; the client polls tasks/get for the final tool result.
// Clients that do not declare it keep the exact old blocking behavior.
// Tasks are in-memory with a 1h TTL — the server is a local stdio
// process, so durability across restarts is not promised.
const TASKS = new Map();
const TASK_TTL_MS = 60 * 60 * 1000;
const TASK_POLL_INTERVAL_MS = 1000;
const TASK_ELIGIBLE_TOOLS = new Set(["korsan_web", "korsan_reply", "korsan_consult", "korsan_prompt", "korsan_agent"]);

function clientWantsTasks(params) {
  return Boolean(params?._meta?.["io.modelcontextprotocol/clientCapabilities"]?.extensions?.["io.modelcontextprotocol/tasks"]);
}

function taskView(task) {
  const view = {
    resultType: "task",
    taskId: task.taskId,
    status: task.status,
    createdAt: task.createdAt,
    lastUpdatedAt: task.lastUpdatedAt,
    ttlMs: task.ttlMs,
    pollIntervalMs: task.pollIntervalMs,
  };
  if (task.statusMessage) view.statusMessage = task.statusMessage;
  if (task.status === "completed") view.result = task.result;
  if (task.status === "failed") view.error = task.error;
  if (task.status === "input_required" && task.inputRequests) view.inputRequests = task.inputRequests;
  return view;
}

function noteTaskProgress(evt) {
  if (!evt) return;
  const message = evt.message ? String(evt.message).slice(0, 300) : null;
  for (const task of TASKS.values()) {
    if (task.status !== "working") continue;
    task.lastUpdatedAt = new Date().toISOString();
    if (message) task.statusMessage = message;
  }
}

function createTask(toolName, args, transport, params) {
  const now = new Date().toISOString();
  const task = {
    taskId: crypto.randomUUID(),
    toolName,
    args,
    status: "working",
    statusMessage: "The operation is now in progress.",
    createdAt: now,
    lastUpdatedAt: now,
    ttlMs: TASK_TTL_MS,
    pollIntervalMs: TASK_POLL_INTERVAL_MS,
    result: null,
    error: null,
    inputRequests: null,
    timer: null,
    promise: null,
  };
  TASKS.set(task.taskId, task);
  task.timer = setTimeout(() => { TASKS.delete(task.taskId); }, TASK_TTL_MS);
  task.timer.unref?.();
  const handler = transport.handlers[toolName];
  task.promise = (async () => {
    const previousTransport = activeTransport;
    const previousToken = activeProgressToken;
    activeTransport = transport;
    activeProgressToken = params?._meta?.progressToken ?? null;
    try {
      const result = await handler(args);
      if (task.status === "working") {
        task.status = "completed";
        task.result = result;
        task.statusMessage = null;
        task.lastUpdatedAt = new Date().toISOString();
      }
    } catch (err) {
      if (task.status === "working") {
        task.lastUpdatedAt = new Date().toISOString();
        if (err instanceof ToolError) {
          // Tool errors are completed tasks carrying an isError result,
          // exactly like the blocking path; "failed" is for JSON-RPC
          // level failures of the execution itself.
          task.status = "completed";
          task.result = errorResult(err);
        } else {
          log("task " + toolName + " failed: " + ((err && err.stack) || err), "error");
          task.status = "failed";
          task.error = { code: -32603, message: String((err && err.message) || err) };
        }
        task.statusMessage = null;
      }
    } finally {
      activeTransport = previousTransport;
      activeProgressToken = previousToken;
    }
  })();
  task.promise.catch(() => {});
  return task;
}

function cancelTask(task) {
  if (["completed", "failed", "cancelled"].includes(task.status)) return task;
  task.status = "cancelled";
  task.statusMessage = "Cancelled by client.";
  task.lastUpdatedAt = new Date().toISOString();
  const requested = task.args?.provider;
  const targets = task.toolName === "korsan_web" && ["googleai", "brave"].includes(requested)
    ? [requested]
    : Object.keys(PROVIDER_INFO);
  for (const provider of targets) {
    bridge.rpc(provider, "stop", {}, 10000).catch(() => {});
  }
  return task;
}

function liveTask(taskId) {
  const task = TASKS.get(taskId);
  if (!task) return null;
  if (Date.now() - Date.parse(task.createdAt) > task.ttlMs) {
    TASKS.delete(taskId);
    return null;
  }
  return task;
}

function handleCancelledRequest(params) {
  const requestId = params && params.requestId !== undefined ? String(params.requestId) : "?";
  log("client cancelled request " + requestId + "; stopping running provider calls", "warning");
  for (const provider of Object.keys(PROVIDER_INFO)) {
    bridge.rpc(provider, "stop", {}, 10000).catch(() => {});
  }
}

async function handleRequest(message, transport = STDIO) {
  const { id, method, params } = message;
  const isStdio = transport === STDIO;
  if (method === "initialize") {
    const requested = params?.protocolVersion;
    const protocolVersion = !transport.protocols || transport.protocols.includes(requested) ? requested : undefined;
    if (isStdio && params?.capabilities && typeof params.capabilities === "object") {
      clientLink.capabilities = params.capabilities;
    }
    return reply(id, {
      protocolVersion: protocolVersion || PROTOCOL_VERSION,
      capabilities: isStdio
        ? { tools: { listChanged: false }, resources: {}, prompts: {}, logging: {}, extensions: { "io.modelcontextprotocol/tasks": {} } }
        : { tools: { listChanged: false } },
      serverInfo: { name: "korsan-mcp", version: VERSION },
      instructions: transport.instructions,
    });
  }
  if (method === "ping") {
    return reply(id, {});
  }
  if (method === "logging/setLevel") {
    const level = String((params && params.level) || "");
    if (Object.hasOwn(LOG_LEVELS, level)) logLevel = level;
    return reply(id, {});
  }
  if (method === "tools/list") {
    return reply(id, { tools: transport.tools });
  }
  if (method === "tasks/get" || method === "tasks/cancel" || method === "tasks/update") {
    if (!isStdio) return replyError(id, -32601, "Method not found: " + method);
    const taskId = String((params && params.taskId) || "");
    const task = liveTask(taskId);
    if (!task) return replyError(id, -32602, "Unknown task: " + taskId);
    if (method === "tasks/get") return reply(id, taskView(task));
    if (method === "tasks/cancel") return reply(id, taskView(cancelTask(task)));
    // tasks/update answers inputRequests; this server never enters
    // input_required (sampling goes through direct server requests),
    // so the ack is an empty result for any live task.
    return reply(id, {});
  }
  if (method === "tools/call") {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    if (typeof name !== "string" || !Object.hasOwn(transport.handlers, name)) {
      return replyError(id, -32602, "Unknown tool: " + (typeof name === "string" ? name : ""));
    }
    if (isStdio && TASK_ELIGIBLE_TOOLS.has(name) && clientWantsTasks(params)) {
      return reply(id, taskView(createTask(name, args, transport, params)));
    }
    const previousToken = activeProgressToken;
    const previousTransport = activeTransport;
    activeProgressToken = params?._meta?.progressToken ?? null;
    activeTransport = transport;
    try {
      try {
        return reply(id, await transport.handlers[name](args));
      } catch (err) {
        if (!(err instanceof ToolError)) log("tool " + name + " failed: " + ((err && err.stack) || err), "error");
        return reply(id, errorResult(err));
      }
    } finally {
      activeProgressToken = previousToken;
      activeTransport = previousTransport;
    }
  }
  if (method === "resources/list") {
    return reply(id, { resources: isStdio ? RESOURCES : [] });
  }
  if (method === "resources/read") {
    const uri = String((params && params.uri) || "");
    if (!isStdio || !RESOURCES.some((resource) => resource.uri === uri)) {
      return replyError(id, -32602, "Unknown resource: " + uri);
    }
    try {
      if (uri === "korsan://status") {
        const out = await runStatus({});
        return reply(id, { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(out.structuredContent, null, 2) }] });
      }
      const threads = await listThreads(50);
      return reply(id, { contents: [{ uri, mimeType: "application/json", text: JSON.stringify({ threads }, null, 2) }] });
    } catch (err) {
      return replyError(id, -32603, String((err && err.message) || err));
    }
  }
  if (method === "prompts/list") {
    return reply(id, { prompts: isStdio ? PROMPTS : [] });
  }
  if (method === "prompts/get") {
    const name = String((params && params.name) || "");
    const question = String((params?.arguments?.question) || "").trim();
    if (!question) return replyError(id, -32602, "arguments.question is required");
    if (name === "brave_research_verify") {
      return reply(id, { messages: [{ role: "user", content: { type: "text", text: "Use korsan_web with provider \"brave\" to research this question, then verify each material claim against its cited sources: " + question } }] });
    }
    if (name === "compare_web_providers") {
      return reply(id, { messages: [{ role: "user", content: { type: "text", text: "Use korsan_web with provider \"both\" to ask Google AI Mode and Brave Leo the same question, then compare where they agree and disagree: " + question } }] });
    }
    return replyError(id, -32602, "Unknown prompt: " + name);
  }
  return replyError(id, -32601, "Method not found: " + method);
}

// Daily update check, on by default: at most once per 24h, look up the
// latest GitHub release and log one line when a newer version exists.
// Never blocks startup. Opt out with KORSAN_UPDATE_CHECK=0.
// KORSAN_AUTO_UPDATE=1 additionally spawns `setup update --auto`
// detached so the update applies in the background (git/app installs;
// the extension reload stays deferred to the next repair/doctor).
// The last result is persisted to update-check.json and surfaced by
// korsan_status as update_check.
async function scheduleOptInUpdateCheck() {
  if (process.env.KORSAN_UPDATE_CHECK === "0") return;
  try {
    const home = korsanHome();
    const stateFile = path.join(home, "update-check.json");
    let state = {};
    try { state = JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { /* first run */ }
    const DAY_MS = 24 * 3600 * 1000;
    if (state.lastCheckedAt && Date.now() - state.lastCheckedAt < DAY_MS) return;
    const result = await checkForUpdate(VERSION, process.env.KORSAN_UPDATE_BASE_URL || undefined);
    try {
      fs.mkdirSync(home, { recursive: true });
      fs.writeFileSync(stateFile, JSON.stringify({
        lastCheckedAt: Date.now(),
        latestVersion: result.ok ? result.latestVersion : null,
        updateAvailable: result.ok ? result.updateAvailable === true : false,
      }), "utf8");
    } catch { /* state is best-effort */ }
    if (result.ok && result.updateAvailable) {
      if (process.env.KORSAN_AUTO_UPDATE === "1") {
        log("Update available: " + result.latestVersion + " (installed " + VERSION + ") — auto-updating in the background", "warning");
        try {
          const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "setup", "update", "--auto"], {
            detached: true,
            stdio: "ignore",
          });
          child.on("error", () => {});
          child.unref();
        } catch { /* auto-update is best-effort */ }
      } else {
        log("Update available: " + result.latestVersion + " (installed " + VERSION + ") — run: korsan-mcp setup update", "warning");
      }
    }
  } catch { /* network/timing must never break startup */ }
}

function startServer() {
  void scheduleOptInUpdateCheck();
  const http = listenPcHttp({
    log,
    dispatch: (message) => message.id === undefined ? undefined : handleRequest(message, PC_HTTP),
  });
  process.on("exit", pcCommands.stop);
  if (!process.argv.includes("--daemon")) {
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on("line", (line) => {
      const text = line.trim();
      if (!text) return;
      let message;
      try {
        message = JSON.parse(text);
      } catch {
        send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        return;
      }
      if (!message || typeof message !== "object") return;
      if (message.id === undefined || message.id === null) {
        if (message.method === "notifications/cancelled") handleCancelledRequest(message.params);
        if (message.method === "notifications/roots/list_changed") clientLink.rootsPromise = null;
        return;
      }
      // Responses to our own sampling/roots requests arrive here.
      if (message.method === undefined && handleClientResponse(message)) return;
      handleRequest(message).then(send, (err) => send(replyError(message.id, -32603, String((err && err.message) || err))));
    });

    rl.on("close", () => {
      bridge.stop();
      http?.close();
      process.exit(0);
    });
  }

  process.on("uncaughtException", (err) => log("uncaught: " + ((err && err.stack) || err)));
  process.on("unhandledRejection", (err) => log("unhandled: " + ((err && err.stack) || err)));

  void ensureBridge();
}

async function runCliCall(argv) {
  const toolName = argv[0];
  const rest = argv.slice(1);
  const asText = rest.includes("--text");
  const jsonArg = rest.find((arg) => arg !== "--text" && !arg.startsWith("--"));
  let rawArgs = "{}";
  if (jsonArg !== undefined) {
    rawArgs = jsonArg;
  } else if (!process.stdin.isTTY) {
    rawArgs = await new Promise((resolve) => {
      let data = "";
      process.stdin.on("data", (chunk) => { data += chunk; });
      process.stdin.on("end", () => resolve(data));
    });
  }
  if (!toolName) {
    console.error("Usage: korsan-mcp call <tool> [jsonArgs] [--text]");
    return 2;
  }
  let argsObject;
  try {
    argsObject = JSON.parse(rawArgs || "{}");
  } catch {
    console.error("call: arguments must be a JSON object");
    return 2;
  }
  const response = await handleRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: toolName, arguments: argsObject },
  });
  await bridge.stop().catch(() => {});
  pcCommands.stop();
  if (response.error) {
    console.log(JSON.stringify(response.error, null, 2));
    return 1;
  }
  const result = response.result;
  if (asText && result && Array.isArray(result.content)) {
    console.log(result.content.map((item) => item.text || "").join("\n"));
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
  return result && result.isError ? 1 : 0;
}

if (process.argv[2] === "setup") {
  const { runSetup } = await import("./setup.mjs");
  process.exitCode = await runSetup(process.argv.slice(3));
} else if (process.argv[2] === "call") {
  process.exitCode = await runCliCall(process.argv.slice(3));
  // The bridge/HTTP listeners keep the loop alive; exit explicitly after
  // stdout has had a chance to flush.
  setTimeout(() => process.exit(process.exitCode || 0), 50);
} else {
  startServer();
}
