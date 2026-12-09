"use strict";

// Claude web endpoints and client fingerprint. The HAR (Dec 2026) shows the
// completion request is authenticated by the `sessionKey` cookie only; there is
// no bearer token. The client headers are cosmetic but the web app sends them,
// so mirroring them keeps the request indistinguishable from the real UI.
const CLAUDE_ORIGIN = "https://claude.ai";
const CLAUDE_MODEL = "claude-sonnet-5-5";
const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];
const THINKING_MODES = ["off", "auto"];
const BUILTIN_TOOLS = {
  web_search: { type: "web_search_v0", name: "web_search" },
  artifacts: { type: "artifacts_v0", name: "artifacts" },
  repl: { type: "repl_v0", name: "repl" },
};
const CLIENT = {
  platform: "web_claude_ai",
  version: "1.0.0",
  build: "1796204167",
  sha: "2b4f74e89ffb06bc037de0fd9ebc9b01dd1fe0a4",
  capabilities: [
    "mfa_sms_v1",
    "mfa_email_v1",
    "plugin_reach_v2",
    "saved_notice_line_v1",
    "greeting_timed_line_v1",
    "tawny_sandpiper_v1",
    "reply_cards_v1",
    "builtin_tool_card_v1",
  ].join(", "),
};
const CLAUDE_DNR_RULE_IDS = [1];

const state = {
  dnrFingerprint: "",
  orgId: null,
  orgAt: 0,
  models: [],
  modelsAt: 0,
  deviceId: null,
  anonymousId: null,
  activityId: null,
  activityAt: 0,
  busy: false,
  abort: null,
  stopRequested: false,
  last: null,
  lastError: null,
  frames: [],
};

function noteFrame(entry) {
  state.frames.push(Object.assign({ at: Date.now() }, entry));
  if (state.frames.length > 80) state.frames.shift();
}

function uuid() {
  try {
    return crypto.randomUUID();
  } catch {
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === "x" ? r : ((r & 3) | 8);
      return v.toString(16);
    });
  }
}

function errorText(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (value.message) return String(value.message);
  if (value.detail) return String(value.detail);
  if (value.error && value.error.message) return String(value.error.message);
  if (value.data && value.data.message) return String(value.data.message);
  try {
    return JSON.stringify(value).slice(0, 500);
  } catch {
    return String(value);
  }
}

function isHtml(text) {
  return /^\s*</.test(String(text || "")) || /<html[\s>]/i.test(String(text || "").slice(0, 500));
}

function classify(err) {
  const message = errorText(err);
  if (/cloudflare|just a moment|checking your browser|cf-challenge|challenge-platform|captcha|verify you are human|attention required/i.test(message)) {
    return { code: "risk", error: message };
  }
  if (/\b401\b|unauthorized|sessionkey|session expired|invalid session|sign in|login required|authentication_error/i.test(message)) {
    return { code: "auth", error: message };
  }
  if (/\b429\b|rate.?limit|too many requests/i.test(message)) {
    return { code: "quota", error: message };
  }
  if (/usage limit|message limit|limit reached|exceeded_limit|out of messages|upgrade your (plan|membership)/i.test(message)) {
    return { code: "quota", error: message };
  }
  if (/model .{0,40}(not|un)available|unknown model|invalid model|not supported for|model_not_found/i.test(message)) {
    return { code: "model", error: message };
  }
  if (/effort|thinking_mode|invalid request|bad request|\b400\b/i.test(message)) {
    return { code: "parameter", error: message };
  }
  if (/abort|timed? ?out|did not answer/i.test(message)) {
    return { code: "timeout", error: message };
  }
  return { code: "upstream", error: message };
}

async function stored(defaults) {
  try {
    return await korsanBrowser.storage.local.get(defaults);
  } catch {
    return defaults;
  }
}

async function putStorage(values) {
  try {
    await korsanBrowser.storage.local.set(values);
  } catch {
    // Cosmetic ids only; losing them is harmless.
  }
}

async function browserCookies() {
  try {
    return await korsanBrowser.cookies.getAll({ domain: "claude.ai" });
  } catch {
    return [];
  }
}

function cookieValue(cookies, name) {
  const row = (cookies || []).find((item) => String(item.name || "") === name);
  return row ? String(row.value || "") : "";
}

function cookieHeader(cookies) {
  return (cookies || [])
    .slice()
    .sort((a, b) => String(b.path || "/").length - String(a.path || "/").length || String(a.name).localeCompare(String(b.name)))
    .map((item) => item.name + "=" + item.value)
    .join("; ");
}

function hasLogin(cookies) {
  return (cookies || []).some((item) => /^sessionKey(V3)?$/i.test(String(item.name || "")) && String(item.value || "").length > 0);
}

async function deviceIds(cookies) {
  const values = await stored({ claudeDeviceId: "", claudeAnonymousId: "" });
  let device = cookieValue(cookies, "anthropic-device-id") || String(values.claudeDeviceId || "");
  if (!device) {
    device = uuid();
    await putStorage({ claudeDeviceId: device });
  }
  let anonymous = cookieValue(cookies, "anthropic-anonymous-id") || String(values.claudeAnonymousId || "");
  if (!anonymous) {
    anonymous = "claude_com.v1." + uuid();
    await putStorage({ claudeAnonymousId: anonymous });
  }
  state.deviceId = device;
  state.anonymousId = anonymous;
  if (!state.activityId || Date.now() - state.activityAt > 30 * 60 * 1000) {
    state.activityId = uuid();
    state.activityAt = Date.now();
  }
  return { device, anonymous, activity: state.activityId };
}

async function installDnr(force = false) {
  const cookies = await browserCookies();
  const ids = await deviceIds(cookies);
  const cookie = cookieHeader(cookies);
  const fingerprint = [cookie, ids.device, ids.anonymous, ids.activity].join("|");
  if (!force && fingerprint === state.dnrFingerprint) return;
  if (!korsanBrowser.declarativeNetRequest) throw new Error("declarativeNetRequest is unavailable in this Chrome build");
  // Cookie is intentionally NOT set via DNR: Chrome only allows append for Cookie,
  // and appending risks duplicates. Extension fetch with credentials:"include" and
  // host_permissions already sends the profile's claude.ai cookies.
  const headers = [
    { header: "origin", operation: "set", value: CLAUDE_ORIGIN },
    { header: "referer", operation: "set", value: CLAUDE_ORIGIN + "/new" },
    { header: "accept-language", operation: "set", value: "en-US,en;q=0.9" },
    { header: "anthropic-client-platform", operation: "set", value: CLIENT.platform },
    { header: "anthropic-client-version", operation: "set", value: CLIENT.version },
    { header: "anthropic-client-build", operation: "set", value: CLIENT.build },
    { header: "anthropic-client-sha", operation: "set", value: CLIENT.sha },
    { header: "anthropic-client-capabilities", operation: "set", value: CLIENT.capabilities },
    { header: "anthropic-device-id", operation: "set", value: ids.device },
    { header: "anthropic-anonymous-id", operation: "set", value: ids.anonymous },
    { header: "x-activity-session-id", operation: "set", value: ids.activity },
  ];
  const rules = [{
    id: 1,
    priority: 1,
    action: { type: "modifyHeaders", requestHeaders: headers },
    condition: { urlFilter: "||claude.ai/", resourceTypes: ["xmlhttprequest", "other"] },
  }];
  try {
    await korsanBrowser.declarativeNetRequest.updateDynamicRules({ removeRuleIds: CLAUDE_DNR_RULE_IDS, addRules: rules });
    state.dnrFingerprint = fingerprint;
  } catch (err) {
    state.dnrFingerprint = "";
    throw new Error("Could not install Claude request headers: " + errorText(err));
  }
}

async function claudeFetch(url, options = {}) {
  await installDnr();
  const headers = {
    accept: options.accept || "application/json, text/plain, */*",
    "accept-language": "en-US,en;q=0.9",
    "anthropic-client-platform": CLIENT.platform,
    "anthropic-client-version": CLIENT.version,
    "anthropic-client-build": CLIENT.build,
    "anthropic-client-sha": CLIENT.sha,
    "anthropic-client-capabilities": CLIENT.capabilities,
  };
  if (state.deviceId) headers["anthropic-device-id"] = state.deviceId;
  if (state.anonymousId) headers["anthropic-anonymous-id"] = state.anonymousId;
  if (state.activityId) headers["x-activity-session-id"] = state.activityId;
  const isForm = options.form instanceof FormData;
  if (!isForm && options.body !== undefined && options.body !== null) headers["content-type"] = "application/json";
  return fetch(url, {
    method: options.method || "GET",
    headers,
    body: isForm
      ? options.form
      : (options.body === undefined || options.body === null ? undefined : JSON.stringify(options.body)),
    credentials: "include",
    cache: "no-store",
    signal: options.signal || undefined,
  });
}

function safeUploadName(name) {
  const base = String(name || "file")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/^\.+/, "")
    .trim();
  return (base || "file").slice(0, 180);
}

function decodeBase64(value) {
  const binary = atob(String(value || ""));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function isTextType(type) {
  return /^text\//.test(type)
    || type === "application/json"
    || type === "application/xml"
    || type === "image/svg+xml";
}

async function uploadAttachment(org, chatId, file) {
  const name = safeUploadName(file && file.name);
  const type = String((file && file.type) || "application/octet-stream");
  const bytes = decodeBase64(file && file.base64);
  let extracted = typeof (file && file.text) === "string" ? file.text : "";
  if (!extracted && isTextType(type)) extracted = new TextDecoder().decode(bytes);
  const form = new FormData();
  form.append("file", new File([bytes], name, { type }));
  form.append("client_upload_id", uuid());
  form.append("reuse_first_upload", "true");
  const path = "/api/organizations/" + encodeURIComponent(org)
    + "/conversations/" + encodeURIComponent(chatId) + "/wiggle/upload-file";
  const response = await claudeFetch(CLAUDE_ORIGIN + path, { method: "POST", form, accept: "*/*" });
  const raw = await response.text().catch(() => "");
  let json = null;
  try { json = raw ? JSON.parse(raw) : null; } catch { json = null; }
  if (!response.ok) throw httpError(response.status, path, raw, json);
  const info = json && (json.file || json.data || json);
  return {
    file_name: name,
    file_type: type,
    file_size: bytes.length,
    extracted_content: extracted,
    origin: "user_upload",
    kind: "file",
    path: (info && info.path) || ("/mnt/user-data/uploads/" + name),
    file_uuid: (info && (info.file_uuid || info.uuid)) || uuid(),
  };
}

function httpError(status, path, raw, json) {
  const detail = json ? errorText(json) : String(raw || "").slice(0, 400);
  const err = new Error("Claude HTTP " + status + " (" + path + "): " + (detail || "empty response"));
  if (isHtml(raw)) err.html = true;
  return err;
}

async function claudeJson(path, options = {}) {
  const response = await claudeFetch(CLAUDE_ORIGIN + path, options);
  const raw = await response.text();
  let json = null;
  try {
    json = raw ? JSON.parse(raw) : null;
  } catch {
    json = null;
  }
  if (!response.ok) throw httpError(response.status, path, raw, json);
  if (!json) {
    if (isHtml(raw)) throw new Error("Claude returned an HTML challenge instead of JSON (" + path + "): " + raw.slice(0, 240));
    throw new Error("Claude returned non-JSON content (" + response.status + ", " + path + "): " + raw.slice(0, 240));
  }
  if (json && (json.error || json.type === "error")) throw new Error(errorText(json));
  return json;
}

async function organizationId(force = false) {
  if (!force && state.orgId && Date.now() - state.orgAt < 6 * 60 * 60 * 1000) return state.orgId;
  const json = await claudeJson("/api/organizations", { accept: "application/json" });
  const list = Array.isArray(json)
    ? json
    : (Array.isArray(json && json.data) ? json.data : (Array.isArray(json && json.organizations) ? json.organizations : []));
  const first = list.find((row) => row && (row.uuid || row.id)) || (json && json.uuid ? json : null);
  if (!first) throw new Error("Claude returned no organization for this session: " + errorText(json));
  state.orgId = String(first.uuid || first.id);
  state.orgAt = Date.now();
  return state.orgId;
}

async function availableModels(force = false) {
  if (!force && state.models.length && Date.now() - state.modelsAt < 10 * 60 * 1000) return state.models;
  const org = await organizationId();
  const path = "/edge-api/bootstrap/" + encodeURIComponent(org)
    + "/app_start?statsig_hashing_algorithm=djb2&growthbook_format=sdk&cache_bust=1&include_system_prompts=false";
  try {
    const json = await claudeJson(path, { accept: "application/json" });
    const root = json && (json.claude_ai_available_models || (json.data && json.data.claude_ai_available_models));
    const rows = root && Array.isArray(root.models) ? root.models : [];
    const ids = [];
    for (const row of rows) {
      const id = row && (row.model_id || row.id);
      if (id && !ids.includes(String(id))) ids.push(String(id));
    }
    if (ids.length) {
      state.models = ids;
      state.modelsAt = Date.now();
    }
    return ids;
  } catch {
    return state.models.slice();
  }
}

async function authContext() {
  const cookies = await browserCookies();
  if (!hasLogin(cookies)) {
    throw Object.assign(new Error("No claude.ai sessionKey cookie was found. Open https://claude.ai once and sign in; after that the advisor stays fully in the background."), { code: "auth" });
  }
  await installDnr();
  const org = await organizationId();
  return { cookies, org };
}

function timezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function locale() {
  try {
    return (globalThis.navigator && globalThis.navigator.language) || "en-US";
  } catch {
    return "en-US";
  }
}

function modeSettings(mode) {
  if (mode === "fast") return { effort: "low", thinking_mode: "off" };
  if (mode === "thinking") return { effort: "medium", thinking_mode: "auto" };
  return { effort: "medium", thinking_mode: "auto" };
}

function turnSettings({ mode, effort, thinking, safe }) {
  if (safe) return { effort: "medium", thinking_mode: "auto" };
  const base = modeSettings(mode);
  return {
    effort: EFFORT_LEVELS.includes(effort) ? effort : base.effort,
    thinking_mode: THINKING_MODES.includes(thinking) ? thinking : base.thinking_mode,
  };
}

function turnTools({ webSearch, runJs, safe }) {
  if (safe) return [];
  const tools = [];
  if (webSearch) tools.push(BUILTIN_TOOLS.web_search);
  if (runJs) {
    tools.push(BUILTIN_TOOLS.artifacts);
    tools.push(BUILTIN_TOOLS.repl);
  }
  return tools;
}

function completionBody({ prompt, model, mode, webSearch, parentId, safe, attachments, effort, thinking, runJs }) {
  const settings = turnSettings({ mode, effort, thinking, safe });
  const body = {
    prompt,
    timezone: timezone(),
    locale: locale(),
    model,
    effort: settings.effort,
    thinking_mode: settings.thinking_mode,
    turn_message_uuids: {
      human_message_uuid: uuid(),
      assistant_message_uuid: uuid(),
    },
    attachments: Array.isArray(attachments) ? attachments : [],
    files: [],
    sync_sources: [],
    completion_request_id: uuid(),
    rendering_mode: "messages",
    tools: turnTools({ webSearch, runJs, safe }),
  };
  if (parentId) {
    body.parent_message_uuid = parentId;
  } else {
    body.create_conversation_params = {
      name: "",
      model,
      include_conversation_preferences: true,
      paprika_mode: "auto",
      compass_mode: null,
      tool_search_mode: "auto",
      is_temporary: false,
      chat_memory_mode: "enabled",
      enabled_imagine: true,
    };
  }
  return body;
}

function noteLimit(limit) {
  if (!limit) return null;
  const windows = limit.windows || {};
  const row = {};
  for (const [key, value] of Object.entries(windows)) {
    if (!value) continue;
    row[key] = {
      status: value.status || "",
      utilization: typeof value.utilization === "number" ? value.utilization : null,
      resets_at: value.resets_at || null,
    };
  }
  return Object.keys(row).length ? row : null;
}

async function readCompletion(response, controller, timeoutMs, path) {
  if (!response.ok) {
    const raw = await response.text().catch(() => "");
    let json = null;
    try { json = raw ? JSON.parse(raw) : null; } catch { json = null; }
    throw httpError(response.status, path, raw, json);
  }
  const contentType = String(response.headers.get("content-type") || "");
  if (!/text\/event-stream|text\/plain/i.test(contentType)) {
    const raw = await response.text().catch(() => "");
    if (isHtml(raw)) {
      throw new Error("Claude returned an HTML/Cloudflare page instead of a stream: " + raw.slice(0, 300));
    }
    throw new Error("Claude returned " + (contentType || "an unknown response") + " instead of a stream: " + raw.slice(0, 300));
  }
  let timedOut = false;
  let timer = null;
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      try { controller.abort(new Error("Claude did not answer within " + Math.round(timeoutMs / 1000) + "s.")); } catch { /* already aborted */ }
    }, timeoutMs);
  }
  const parser = self.ClaudeSse.createCompletionStream({ onEvent: (entry) => noteFrame(entry) });
  try {
    const reader = response.body && response.body.getReader();
    if (!reader) throw new Error("Claude returned no response stream");
    const decoder = new TextDecoder();
    while (!state.stopRequested) {
      const chunk = await reader.read();
      if (chunk.done) break;
      parser.push(decoder.decode(chunk.value, { stream: true }));
    }
    parser.push(decoder.decode());
  } finally {
    if (timer) clearTimeout(timer);
  }
  const result = parser.end();
  if (result.error) throw new Error("Claude stream error: " + result.error);
  if (state.stopRequested) {
    throw Object.assign(new Error("Stopped."), { code: "stopped" });
  }
  if (timedOut) {
    throw Object.assign(new Error("Claude did not answer within " + Math.round(timeoutMs / 1000) + "s."), { code: "timeout" });
  }
  if (!result.text || !result.finished) {
    throw new Error(result.text
      ? "Claude stream ended before the message_stop frame."
      : "Claude produced no answer text.");
  }
  return {
    text: result.text,
    messageUuid: result.messageUuid,
    stopReason: result.stopReason,
    limit: noteLimit(result.limit),
  };
}

async function latestAssistantUuid(org, chatId, signal) {
  try {
    const path = "/api/organizations/" + encodeURIComponent(org) + "/chat_conversations/" + encodeURIComponent(chatId)
      + "?tree=true&rendering_mode=messages&render_all_tools=true&include_inline_comparison=true&renders_source_card=true&consistency=eventual";
    const json = await claudeJson(path, { signal, accept: "application/json" });
    if (json && json.current_leaf_message_uuid) return String(json.current_leaf_message_uuid);
    const messages = Array.isArray(json && json.chat_messages) ? json.chat_messages : [];
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const row = messages[index];
      if (row && (row.sender === "assistant" || row.role === "assistant") && row.uuid) return String(row.uuid);
    }
  } catch {
    // The parent is recoverable on the next turn from the conversation itself.
  }
  return "";
}

async function runTurn({ org, chatId, parentId, prompt, model, mode, webSearch, effort, thinking, runJs, attachments, uploadCache, signal, timeoutMs, safe }) {
  const path = "/api/organizations/" + encodeURIComponent(org) + "/chat_conversations/" + encodeURIComponent(chatId) + "/completion";
  let uploaded = [];
  if (Array.isArray(attachments) && attachments.length) {
    if (uploadCache.has(chatId)) {
      uploaded = uploadCache.get(chatId);
    } else {
      for (const file of attachments) {
        uploaded.push(await uploadAttachment(org, chatId, file));
      }
      uploadCache.set(chatId, uploaded);
    }
  }
  const body = completionBody({ prompt, model, mode, webSearch, parentId, safe, attachments: uploaded, effort, thinking, runJs });
  const response = await claudeFetch(CLAUDE_ORIGIN + path, {
    method: "POST",
    accept: "text/event-stream",
    body,
    signal,
  });
  const stream = await readCompletion(response, state.abort, timeoutMs, path);
  const assistantUuid = stream.messageUuid || await latestAssistantUuid(org, chatId, signal);
  return {
    text: stream.text,
    chatId,
    parentId: assistantUuid,
    orgId: org,
    model,
    mode,
    effort: body.effort,
    thinking: body.thinking_mode,
    attachments: uploaded.map((item) => ({
      name: item.file_name,
      path: item.path,
      file_uuid: item.file_uuid,
      size: item.file_size,
    })),
    stopReason: stream.stopReason,
    limit: stream.limit,
  };
}

async function wakeChallenge() {
  // Never open a tab. Only reload a claude.ai tab the user already has so the
  // browser can renew Cloudflare's cf_clearance cookie, then retry once.
  if (!korsanBrowser.tabs || !korsanBrowser.tabs.query) return false;
  try {
    const tabs = await korsanBrowser.tabs.query({ url: "https://claude.ai/*" });
    const tab = (tabs || []).find((item) => item && item.id);
    if (!tab) return false;
    await korsanBrowser.tabs.reload(tab.id);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    state.dnrFingerprint = "";
    state.orgId = null;
    state.orgAt = 0;
    return true;
  } catch {
    return false;
  }
}

async function claudeAsk(args = {}) {
  const prompt = String(args.prompt || "").trim();
  if (!prompt) return { ok: false, error: "prompt is empty", code: "protocol" };
  if (state.busy) return { ok: false, error: "Another Claude request is already running.", code: "busy" };
  state.busy = true;
  state.stopRequested = false;
  const started = Date.now();
  const controller = new AbortController();
  state.abort = controller;
  const mode = args.mode === "fast" || args.mode === "thinking" ? args.mode : "auto";
  const webSearch = args.webSearch !== false;
  const runJs = args.runJs === true;
  const effort = EFFORT_LEVELS.includes(args.effort) ? args.effort : "";
  const thinking = THINKING_MODES.includes(args.thinking) ? args.thinking : "";
  const attachments = Array.isArray(args.attachments)
    ? args.attachments.filter((item) => item && typeof item.base64 === "string" && item.base64)
    : [];
  const uploadCache = new Map();
  const timeoutMs = Number(args.timeoutMs) > 0 ? Number(args.timeoutMs) : 0;
  const thread = args.thread && args.thread.chatId
    ? { chatId: String(args.thread.chatId), parentId: String(args.thread.parentId || "") }
    : null;
  let model = String(args.model || "").trim() || CLAUDE_MODEL;
  try {
    const { org } = await authContext();
    let chatId = thread ? thread.chatId : uuid();
    let parentId = thread ? thread.parentId : "";
    let recovered = false;
    let safe = false;
    let modelRetry = false;
    let authRetry = false;
    let lastError = null;

    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const result = await runTurn({
          org,
          chatId,
          parentId,
          prompt,
          model,
          mode,
          webSearch,
          effort,
          thinking,
          runJs,
          attachments,
          uploadCache,
          safe,
          timeoutMs,
          signal: controller.signal,
        });
        const payload = {
          ok: true,
          text: result.text,
          chatId: result.chatId,
          parentId: result.parentId,
          orgId: result.orgId,
          mode,
          model: result.model,
          effort: result.effort,
          thinking: result.thinking,
          runJs,
          attachments: result.attachments || [],
          elapsedMs: Date.now() - started,
          url: CLAUDE_ORIGIN + "/chat/" + result.chatId,
          recovered,
          finished: true,
          limit: result.limit || null,
          stopReason: result.stopReason || "",
        };
        state.last = payload;
        return payload;
      } catch (err) {
        lastError = err;
        if (state.stopRequested) throw Object.assign(new Error("Stopped."), { code: "stopped" });
        const info = classify(err);
        if (info.code === "auth" && !authRetry) {
          authRetry = true;
          state.dnrFingerprint = "";
          state.orgId = null;
          state.orgAt = 0;
          continue;
        }
        if (info.code === "risk" && !recovered) {
          recovered = await wakeChallenge();
          if (recovered) continue;
        }
        if (info.code === "model" && !modelRetry) {
          modelRetry = true;
          const known = await availableModels(true);
          const alt = known.find((id) => id !== model);
          if (alt) {
            model = alt;
            if (!thread) chatId = uuid();
            continue;
          }
        }
        if (info.code === "parameter" && !safe) {
          safe = true;
          if (!thread) chatId = uuid();
          continue;
        }
        throw err;
      }
    }
    throw lastError || new Error("Claude did not answer.");
  } catch (err) {
    state.lastError = String((err && err.message) || err);
    const info = classify(err);
    if (state.stopRequested || info.code === "stopped") return { ok: false, error: "Stopped.", code: "stopped" };
    if (info.code === "risk") {
      return {
        ok: false,
        code: "risk",
        error: "Claude/Cloudflare blocked this request with a browser check.",
        detail: String(info.error).slice(0, 800),
        elapsedMs: Date.now() - started,
      };
    }
    return { ok: false, error: info.error || String((err && err.message) || err), code: info.code, elapsedMs: Date.now() - started };
  } finally {
    state.abort = null;
    state.busy = false;
    state.stopRequested = false;
  }
}

async function claudeStatus() {
  let loggedIn = false;
  let authError = null;
  let org = null;
  try {
    const cookies = await browserCookies();
    if (!hasLogin(cookies)) {
      authError = "No claude.ai sessionKey cookie in this Chrome profile.";
    } else {
      await installDnr();
      org = await organizationId();
      loggedIn = Boolean(org);
    }
  } catch (err) {
    authError = errorText(err);
  }
  return {
    ok: true,
    mode: "web",
    loggedIn,
    authError,
    orgId: org,
    model: state.last && state.last.model ? state.last.model : CLAUDE_MODEL,
    busy: state.busy,
    last: state.last,
    models: state.models.length,
  };
}

async function claudeModels() {
  try {
    const cookies = await browserCookies();
    if (!hasLogin(cookies)) throw new Error("No claude.ai sessionKey cookie in this Chrome profile.");
    await installDnr();
    const ids = await availableModels(true);
    const list = ids.length ? ids.slice() : [];
    if (!list.includes(CLAUDE_MODEL)) list.unshift(CLAUDE_MODEL);
    return list;
  } catch {
    return [CLAUDE_MODEL];
  }
}

async function claudeStop() {
  const running = state.busy;
  state.stopRequested = true;
  if (state.abort) {
    try { state.abort.abort(new Error("Stopped")); } catch { /* already aborted */ }
  }
  return { ok: true, stopped: running };
}

async function claudeUnblock(args = {}) {
  const allowed = typeof args.url === "string" && args.url.startsWith(CLAUDE_ORIGIN);
  const target = allowed ? args.url : CLAUDE_ORIGIN + "/new";
  let tab = null;
  try {
    if (korsanBrowser.tabs && korsanBrowser.tabs.query) {
      const tabs = await korsanBrowser.tabs.query({ url: "https://claude.ai/*" });
      tab = (tabs || []).find((item) => item && item.id) || null;
    }
  } catch {
    tab = null;
  }
  if (!tab) {
    return {
      ok: true,
      opened: null,
      refreshed: false,
      tabCreated: false,
      target,
      message: "No Claude tab is open, and none was created. Open https://claude.ai yourself once, sign in and pass any browser check, then retry claude_think. Normal advisor calls stay fully in the background.",
    };
  }
  try {
    await korsanBrowser.tabs.reload(tab.id);
  } catch {
    // The tab may have closed between the query and the reload.
  }
  state.dnrFingerprint = "";
  state.orgId = null;
  state.orgAt = 0;
  return {
    ok: true,
    opened: null,
    refreshed: true,
    tabCreated: false,
    target,
    message: "Refreshed your open Claude tab in the background. If a browser check appears there, pass it once, then retry claude_think.",
  };
}

async function claudeDiagnostics() {
  const names = [];
  let login = false;
  try {
    const cookies = await browserCookies();
    for (const cookie of cookies) names.push(String(cookie.name || ""));
    login = hasLogin(cookies);
  } catch {
    // Report what we have.
  }
  return {
    ok: true,
    loggedIn: login,
    cookieNames: names.sort(),
    orgId: state.orgId,
    model: CLAUDE_MODEL,
    models: state.models.slice(),
    frames: state.frames.slice(-40),
    lastError: state.lastError,
    last: state.last,
  };
}

/* Diagnostic-only: replay a captured body or list models. Not used by the MCP tools. */
async function claudeProbe(args = {}) {
  const cookies = await browserCookies();
  if (!hasLogin(cookies)) throw new Error("No claude.ai sessionKey cookie in this Chrome profile.");
  await installDnr();
  const org = await organizationId();
  if (args.models) {
    return { ok: true, orgId: org, models: await availableModels(true) };
  }
  const chatId = uuid();
  const body = args.body && typeof args.body === "object"
    ? JSON.parse(JSON.stringify(args.body))
    : completionBody({
      prompt: String(args.prompt || "hi"),
      model: CLAUDE_MODEL,
      mode: args.mode || "fast",
      webSearch: false,
      parentId: "",
      safe: false,
    });
  const path = "/api/organizations/" + encodeURIComponent(org) + "/chat_conversations/" + encodeURIComponent(chatId) + "/completion";
  const response = await claudeFetch(CLAUDE_ORIGIN + path, { method: "POST", accept: "text/event-stream", body });
  const text = await response.text();
  return {
    ok: true,
    status: response.status,
    contentType: response.headers.get("content-type"),
    orgId: org,
    chatId,
    lineCount: text.split("\n").filter((line) => line.trim()).length,
    lines: text.split("\n").filter((line) => line.trim()).slice(0, 30).map((line) => line.slice(0, 220)),
  };
}

self.ClaudeEngine = {
  ask: claudeAsk,
  status: claudeStatus,
  models: claudeModels,
  stop: claudeStop,
  unblock: claudeUnblock,
  diagnostics: claudeDiagnostics,
  probe: claudeProbe,
};
