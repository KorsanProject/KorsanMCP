"use strict";

const QWEN_MODEL = "qwen4-max";
const QWEN_VERSION_FALLBACK = "0.4.4";
// qwen.com's UI runs on www.qwen.com but its API lives on chat.qwen.com.
// qwen.ai serves both from chat.qwen.ai. The signed-in cookie domain decides;
// the site override can force one.
const QWEN_PROFILES = [
  { id: "qwen-com", webOrigin: "https://www.qwen.com", chatOrigin: "https://chat.qwen.com", authOrigin: "https://auth.qwen.com", cookieDomain: /(^|\.)qwen\.com$/ },
  { id: "qwen-ai", webOrigin: "https://chat.qwen.ai", chatOrigin: "https://chat.qwen.ai", authOrigin: "https://auth.qwen.ai", cookieDomain: /(^|\.)qwen\.ai$/ },
];
let qwenProfile = QWEN_PROFILES[0];
let qwenProfileReady = false;
const QWEN_DNR_RULE_IDS = [101, 102];

let qwenVersion = QWEN_VERSION_FALLBACK;
let qwenAccessToken = null;
let qwenAccessTokenAt = 0;
let qwenDnrFingerprint = "";
let qwenBusy = false;
let qwenAbort = null;
let qwenStopRequested = false;
let qwenLast = null;
let qwenLastError = null;
let qwenProgress = null;
const qwenFrames = [];

function qwenNoteFrame(entry) {
  qwenFrames.push(Object.assign({ at: Date.now() }, entry));
  if (qwenFrames.length > 80) qwenFrames.shift();
}

function qwenExtraText(extra) {
  try {
    return JSON.stringify(extra).slice(0, 600);
  } catch {
    return String(extra);
  }
}

// The answer can also be read back from the stored chat when the SSE connection
// stalls: Qwen keeps generating server-side even if the browser stream goes quiet.
function qwenStoredText(row) {
  const content = row && row.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === "string" ? part : (part && (part.text || part.content)) || "")).join("");
  }
  if (content && typeof content === "object") {
    if (typeof content.content === "string") return content.content;
    if (typeof content.text === "string") return content.text;
    if (Array.isArray(content.content)) {
      return content.content.map((part) => (typeof part === "string" ? part : (part && (part.text || part.content)) || "")).join("");
    }
    if (Array.isArray(content.parts)) {
      return content.parts.map((part) => (typeof part === "string" ? part : (part && (part.text || part.content)) || "")).join("");
    }
  }
  if (row && typeof row.text === "string") return row.text;
  if (row && row.meta && typeof row.meta.content === "string") return row.meta.content;
  return "";
}

const qwenEncoder = new TextEncoder();

function qwenUuid() {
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

function qwenUtcStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

function qwenUriEncode(value, keepSlash) {
  let out = "";
  for (const byte of qwenEncoder.encode(String(value))) {
    const ch = String.fromCharCode(byte);
    if (/[A-Za-z0-9_\-.~]/.test(ch) || (keepSlash && ch === "/")) out += ch;
    else out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

function qwenHex(buffer) {
  return Array.from(new Uint8Array(buffer)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function qwenSha256Hex(text) {
  return qwenHex(await crypto.subtle.digest("SHA-256", qwenEncoder.encode(text)));
}

async function qwenHmac(key, text) {
  const raw = typeof key === "string" ? qwenEncoder.encode(key) : key;
  const cryptoKey = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", cryptoKey, qwenEncoder.encode(text));
}

function qwenDecodeBase64(base64) {
  const clean = String(base64 || "").replace(/\s/g, "");
  if (!clean) return new Uint8Array(0);
  const parts = [];
  let total = 0;
  for (let i = 0; i < clean.length; i += 32768) {
    const binary = atob(clean.slice(i, i + 32768));
    const bytes = new Uint8Array(binary.length);
    for (let j = 0; j < binary.length; j += 1) bytes[j] = binary.charCodeAt(j);
    parts.push(bytes);
    total += bytes.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function qwenMimeFor(name, mime) {
  if (mime) return String(mime);
  const ext = String(name || "").split(".").pop().toLowerCase();
  if (["jpg", "jpeg"].includes(ext)) return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "gif") return "image/gif";
  if (ext === "webp") return "image/webp";
  if (ext === "bmp") return "image/bmp";
  if (ext === "pdf") return "application/pdf";
  if (ext === "txt") return "text/plain";
  if (ext === "md") return "text/markdown";
  if (ext === "csv") return "text/csv";
  if (ext === "json") return "application/json";
  if (["doc", "docx"].includes(ext)) return "application/msword";
  if (["ppt", "pptx"].includes(ext)) return "application/vnd.ms-powerpoint";
  if (["xls", "xlsx"].includes(ext)) return "application/vnd.ms-excel";
  if (ext === "mp3") return "audio/mpeg";
  if (ext === "wav") return "audio/wav";
  if (ext === "m4a") return "audio/mp4";
  if (ext === "aac") return "audio/aac";
  if (["mp4", "mov", "avi", "mkv"].includes(ext)) return `video/${ext === "mkv" ? "x-matroska" : ext}`;
  return "application/octet-stream";
}

function qwenFiletype(mime) {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "file";
}

function qwenFileClass(filetype) {
  if (filetype === "image") return "vision";
  if (filetype === "file") return "document";
  return filetype;
}

function qwenTimezone() {
  try {
    // The site sends Date.toString() here, not an IANA zone name.
    return new Date().toString();
  } catch {
    return "UTC";
  }
}

function qwenErrorText(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (value.details) return String(value.details);
  if (value.message) return String(value.message);
  if (value.error && value.error.message) return String(value.error.message);
  if (value.data && value.data.message) return String(value.data.message);
  try {
    return JSON.stringify(value).slice(0, 400);
  } catch {
    return String(value);
  }
}

function qwenClassify(err) {
  const message = qwenErrorText(err);
  if (/punish|captcha|rgv\s*587/i.test(message)) return { code: "risk", error: message };
  if (/\b401\b|unauthorized|token has expired|sign in|login is not valid/i.test(message)) {
    return { code: "auth", error: message };
  }
  if (/reached (today'?s|your) [^.]*limit|switch to another model|upgrade your membership/i.test(message)) {
    return { code: "model_limit", error: message };
  }
  if (/quota|limit reached/i.test(message)) return { code: "quota", error: message };
  if (/already running/i.test(message)) return { code: "busy", error: message };
  if (/abort|timed? ?out|did not answer within|stalled/i.test(message)) return { code: "timeout", error: message };
  return { code: "upstream", error: message };
}

async function qwenCookiesFor(profile = qwenProfile) {
  try {
    const all = await korsanBrowser.cookies.getAll({});
    return all.filter((cookie) => profile.cookieDomain.test(String(cookie.domain || "")));
  } catch {
    return [];
  }
}

async function qwenCookieHeader(profile = qwenProfile) {
  return (await qwenCookiesFor(profile)).map((cookie) => cookie.name + "=" + cookie.value).join("; ");
}

function qwenHasLogin(cookies) {
  return cookies.some((cookie) => /^(auth-session|refresh_token|token)$/i.test(String(cookie.name || "")));
}

async function qwenPickProfile(force = false) {
  if (qwenProfileReady && !force) return qwenProfile;
  let site = "auto";
  try {
    const stored = await korsanBrowser.storage.local.get({ qwenSite: "auto" });
    site = String(stored.qwenSite || "auto");
  } catch {
    // Storage may be unavailable during startup; auto detection still works.
  }
  let selected = QWEN_PROFILES.find((profile) => profile.id === site) || null;
  if (!selected) {
    const found = [];
    for (const profile of QWEN_PROFILES) {
      const cookies = await qwenCookiesFor(profile);
      found.push({ profile, login: qwenHasLogin(cookies), count: cookies.length });
    }
    const loggedIn = found.find((entry) => entry.login);
    const withCookies = found.find((entry) => entry.count > 0);
    selected = (loggedIn || withCookies || found[0]).profile;
  }
  if (selected !== qwenProfile) {
    qwenProfile = selected;
    qwenDnrFingerprint = "";
    qwenAccessToken = null;
    qwenAccessTokenAt = 0;
    qwenVersion = QWEN_VERSION_FALLBACK;
  }
  qwenProfileReady = true;
  return qwenProfile;
}

async function qwenInstallDnr(force = false) {
  const cookie = await qwenCookieHeader();
  const fingerprint = qwenProfile.chatOrigin + "|" + cookie + "|" + qwenVersion;
  if (!force && fingerprint === qwenDnrFingerprint) return;
  qwenDnrFingerprint = fingerprint;
  if (!korsanBrowser.declarativeNetRequest) return;
  const common = [
    { header: "cookie", operation: "set", value: cookie },
    { header: "origin", operation: "set", value: qwenProfile.webOrigin },
    { header: "referer", operation: "set", value: qwenProfile.webOrigin + "/" },
    { header: "sec-fetch-mode", operation: "set", value: "cors" },
    { header: "sec-fetch-dest", operation: "set", value: "empty" },
    { header: "version", operation: "set", value: qwenVersion },
    { header: "source", operation: "set", value: "web" },
    { header: "timezone", operation: "set", value: qwenTimezone() },
    { header: "x-accel-buffering", operation: "set", value: "no" },
  ];
  const rules = [
    {
      id: 101,
      priority: 1,
      action: {
        type: "modifyHeaders",
        requestHeaders: common.concat([
          { header: "sec-fetch-site", operation: "set", value: "same-site" },
          { header: "x-request-origin", operation: "set", value: qwenProfile.webOrigin },
        ]),
      },
      condition: { urlFilter: "||" + new URL(qwenProfile.authOrigin).host + "/", resourceTypes: ["xmlhttprequest"] },
    },
    {
      id: 102,
      priority: 1,
      action: {
        type: "modifyHeaders",
        requestHeaders: common.concat([
          { header: "sec-fetch-site", operation: "set", value: "same-origin" },
        ]),
      },
      condition: { urlFilter: "||" + new URL(qwenProfile.chatOrigin).host + "/", resourceTypes: ["xmlhttprequest"] },
    },
  ];
  try {
    await korsanBrowser.declarativeNetRequest.updateDynamicRules({ removeRuleIds: QWEN_DNR_RULE_IDS, addRules: rules });
  } catch (err) {
    qwenDnrFingerprint = "";
    throw new Error("Could not install Qwen request headers: " + qwenErrorText(err));
  }
}

async function qwenFetch(url, options = {}) {
  await qwenInstallDnr();
  const headers = {
    accept: options.accept || "application/json, text/plain, */*",
    "accept-language": "en-US,en;q=0.9",
    "x-request-id": qwenUuid(),
    "x-accel-buffering": "no",
    source: "web",
    timezone: qwenTimezone(),
    version: qwenVersion,
    "bx-v": "2.5.37",
  };
  if (options.body !== undefined && options.body !== null) headers["content-type"] = "application/json";
  if (options.bearer) headers.authorization = "Bearer " + options.bearer;
  if (String(url).startsWith(qwenProfile.authOrigin)) headers["x-request-origin"] = qwenProfile.webOrigin;
  return fetch(url, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined || options.body === null ? undefined : JSON.stringify(options.body),
    credentials: "include",
    signal: options.signal || undefined,
  });
}

async function qwenJson(url, options = {}) {
  const response = await qwenFetch(url, options);
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("Qwen returned a non-JSON response (" + response.status + "): " + text.slice(0, 180));
  }
  const actual = Number(response.headers.get("x-actual-status-code") || 0);
  if (!response.ok || actual >= 400) {
    let where = "";
    try {
      const parsed = new URL(url);
      where = " (" + String(options.method || "GET").toUpperCase() + " " + parsed.pathname + ")";
    } catch {
      where = "";
    }
    throw new Error("Qwen HTTP " + (actual >= 400 ? actual : response.status) + where + ": " + qwenErrorText(json));
  }
  if (json && (json.success === false || json.code === "unauthorized" || json.error || /unauthorized|token has expired/i.test(json.details || ""))) {
    throw new Error(qwenErrorText(json));
  }
  return json;
}

async function qwenGetAccessToken(force = false, signal = null) {
  if (!force && qwenAccessToken && Date.now() - qwenAccessTokenAt < 30 * 60 * 1000) return qwenAccessToken;
  const response = await qwenFetch(qwenProfile.authOrigin + "/api/v2/auths/refresh", {
    method: "GET",
    accept: "application/json",
    signal,
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("Qwen login is not valid in this Chrome profile. Open " + qwenProfile.webOrigin + " and sign in.");
  }
  const token = json && json.data && (json.data.access_token || json.data.token);
  if (!token) throw new Error(qwenErrorText(json) || "Qwen did not return an access token");
  qwenAccessToken = String(token);
  qwenAccessTokenAt = Date.now();
  return qwenAccessToken;
}

async function qwenRefreshVersion(token, signal = null) {
  try {
    const json = await qwenJson(qwenProfile.chatOrigin + "/api/v2/configs/", { bearer: token, signal });
    const root = json && typeof json === "object" ? json : {};
    const data = root.data && typeof root.data === "object" ? root.data : root;
    const inner = data.data && typeof data.data === "object" ? data.data : data;
    const found = inner.version || inner.frontend_version || inner.client_version || inner.web_version || inner.app_version || data.version;
    if (found && /^\d+\.\d+/.test(String(found)) && String(found) !== qwenVersion) {
      qwenVersion = String(found);
      qwenDnrFingerprint = "";
      await qwenInstallDnr(true);
    }
  } catch {
    // Keep the known-good fallback version.
  }
}

async function qwenAuth(signal = null) {
  await qwenPickProfile();
  await qwenInstallDnr();
  const token = await qwenGetAccessToken(false, signal);
  await qwenRefreshVersion(token, signal);
  return token;
}

async function qwenCreateChat(token, signal = null) {
  const json = await qwenJson(qwenProfile.chatOrigin + "/api/v2/chats/new", {
    method: "POST",
    bearer: token,
    signal,
    body: {
      title: "New Chat",
      models: [QWEN_MODEL],
      chat_mode: "normal",
      chat_type: "t2t",
      timestamp: Date.now(),
      project_id: "",
    },
  });
  const id = json && json.data && json.data.id;
  if (!id) throw new Error("Qwen did not create a chat: " + qwenErrorText(json));
  return String(id);
}

function qwenFeatureConfig(mode, webSearch, research) {
  const config = {
    output_schema: "phase",
    research_mode: research === "advanced" ? "deep_research_advanced" : (research ? "deep_research" : "normal"),
    auto_search: Boolean(webSearch),
  };
  if (mode === "fast") {
    return Object.assign(config, { thinking_enabled: false, auto_thinking: false, thinking_mode: "Fast" });
  }
  if (mode === "thinking") {
    return Object.assign(config, {
      thinking_enabled: true,
      auto_thinking: false,
      thinking_mode: "Thinking",
      thinking_format: "summary",
    });
  }
  return Object.assign(config, {
    thinking_enabled: true,
    auto_thinking: true,
    thinking_mode: "Auto",
    thinking_format: "summary",
  });
}

async function qwenOssPut(info, bytes, mime, signal = null) {
  const datetime = qwenUtcStamp();
  const date = datetime.slice(0, 8);
  const region = String(info.region || "").replace(/^oss-/, "");
  const scope = `${date}/${region}/oss/aliyun_v4_request`;
  const objectPath = String(info.file_path || "").replace(/^\/+/, "");
  const encodedPath = qwenUriEncode(objectPath, true);
  const headersToSign = {
    "content-type": mime,
    "x-oss-content-sha256": "UNSIGNED-PAYLOAD",
    "x-oss-date": datetime,
    "x-oss-security-token": String(info.security_token || ""),
  };
  const names = Object.keys(headersToSign).sort();
  const canonicalHeaders = names.map((name) => `${name}:${String(headersToSign[name]).trim()}\n`).join("");
  const bucket = String(info.bucketname || "");
  const canonicalRequest = `PUT\n/${bucket}/${encodedPath}\n\n${canonicalHeaders}\n\nUNSIGNED-PAYLOAD`;
  const stringToSign = `OSS4-HMAC-SHA256\n${datetime}\n${scope}\n${await qwenSha256Hex(canonicalRequest)}`;
  const kDate = await qwenHmac(`aliyun_v4${info.access_key_secret || ""}`, date);
  const kRegion = await qwenHmac(kDate, region);
  const kService = await qwenHmac(kRegion, "oss");
  const kSigning = await qwenHmac(kService, "aliyun_v4_request");
  const signature = qwenHex(await qwenHmac(kSigning, stringToSign));
  const endpoint = String(info.endpoint || "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (!bucket || !endpoint || !encodedPath) throw new Error("Qwen upload response is missing OSS location fields");
  const url = `https://${bucket}.${endpoint}/${encodedPath}`;
  const response = await fetch(url, {
    method: "PUT",
    headers: {
      authorization: `OSS4-HMAC-SHA256 Credential=${info.access_key_id}/${scope},Signature=${signature}`,
      "content-type": mime,
      "x-oss-date": datetime,
      "x-oss-content-sha256": "UNSIGNED-PAYLOAD",
      "x-oss-security-token": String(info.security_token || ""),
    },
    body: bytes,
    signal,
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 240);
    throw new Error(`Qwen file upload failed (${response.status}): ${detail}`);
  }
}

async function qwenParseFile(fileId, token, signal = null) {
  try {
    await qwenJson(qwenProfile.chatOrigin + "/api/v2/files/parse", {
      method: "POST",
      bearer: token,
      signal,
      body: { file_id: String(fileId) },
    });
  } catch {
    // Parse trigger is best-effort; some file types may not need it.
  }
}

async function qwenWaitFileParse(fileId, token, signal = null) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try {
      const json = await qwenJson(qwenProfile.chatOrigin + "/api/v2/files/parse/status", {
        method: "POST",
        bearer: token,
        signal,
        body: { file_id_list: [String(fileId)] },
      });
      const rows = (json && json.data) || [];
      const list = Array.isArray(rows) ? rows : (rows.files || rows.list || Object.values(rows));
      const row = (Array.isArray(list) ? list : []).find((item) => String(item.file_id || item.id || "") === String(fileId)) || (Array.isArray(list) ? list[0] : null);
      const status = String((row && (row.status || row.parse_status || (row.meta && row.meta.parse_meta && row.meta.parse_meta.parse_status))) || "").toLowerCase();
      if (!status || /success|done|completed|parsed|ready/.test(status)) return true;
      if (/fail|error/.test(status)) return false;
    } catch {
      // Polling is best-effort; proceed if status endpoint is unavailable.
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  return true;
}

async function qwenUploadAttachment(file, token, signal = null) {
  const name = String(file.name || "attachment").split(/[\\/]/).pop() || "attachment";
  const mime = qwenMimeFor(name, file.mime);
  const bytes = qwenDecodeBase64(file.bytes);
  if (!bytes.length) throw new Error(`${name} is empty`);
  const filetype = qwenFiletype(mime);

  const sts = await qwenJson(qwenProfile.chatOrigin + "/api/v2/files/getstsToken", {
    method: "POST",
    bearer: token,
    signal,
    body: { filename: name, filesize: String(bytes.length), filetype },
  });
  const info = sts && sts.data;
  if (!info || !info.access_key_id) throw new Error(`Qwen did not return upload credentials for ${name}`);

  await qwenOssPut(info, bytes, mime, signal);
  const fileId = String(info.file_id || qwenUuid());
  await qwenParseFile(fileId, token, signal);
  await qwenWaitFileParse(fileId, token, signal);

  const now = Date.now();
  return {
    type: filetype,
    file: {
      created_at: now,
      data: {},
      filename: name,
      hash: null,
      id: fileId,
      user_id: "",
      meta: { name, size: bytes.length, content_type: mime, parse_meta: { parse_status: "success" } },
      update_at: now,
    },
    id: fileId,
    url: String(info.file_url || ""),
    name,
    collection_name: "",
    progress: 0,
    status: "uploaded",
    greenNet: "success",
    size: bytes.length,
    error: "",
    itemId: qwenUuid(),
    file_type: mime,
    showType: filetype === "file" ? "file" : filetype,
    file_class: qwenFileClass(filetype),
    uploadTaskId: qwenUuid(),
  };
}

function qwenCompletionBody(params) {
  const seconds = Math.floor(Date.now() / 1000);
  const parent = params.parentId || "";
  return {
    stream: true,
    version: "2.1",
    incremental_output: true,
    chatId: params.chatId,
    parentId: parent,
    chat_id: params.chatId,
    chat_mode: params.research ? "deep_research" : "normal",
    model: QWEN_MODEL,
    parent_id: parent || null,
    timestamp: seconds,
    messages: [
      {
        id: null,
        fid: qwenUuid(),
        parentId: parent,
        childrenIds: [qwenUuid()],
        role: "user",
        content: params.prompt,
        user_action: "chat",
        files: Array.isArray(params.files) ? params.files : [],
        timestamp: seconds,
        models: [QWEN_MODEL],
        model: "",
        chat_type: "t2t",
        feature_config: qwenFeatureConfig(params.mode, params.webSearch, params.research),
        extra: { meta: { subChatType: "t2t" } },
        sub_chat_type: "t2t",
        parent_id: parent || null,
      },
    ],
  };
}

async function qwenReadAnswer(response, controller, timeoutMs) {
  let answer = "";
  let finalText = "";
  let responseId = "";
  let finished = false;
  let timer = null;
  let stallTimer = null;
  let lastChunkAt = Date.now();
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => controller.abort(new Error("Qwen did not answer within " + Math.round(timeoutMs / 1000) + "s.")), timeoutMs);
  }
  // A live Qwen stream sends frames every few seconds even while searching.
  // One silent minute means the SSE connection is dead; stop waiting and read
  // the stored answer instead.
  stallTimer = setInterval(() => {
    if (Date.now() - lastChunkAt > 60000) {
      controller.abort(new Error("Qwen stream stalled for " + Math.round((Date.now() - lastChunkAt) / 1000) + "s."));
    }
  }, 5000);
  try {
    const reader = response.body && response.body.getReader();
    if (!reader) throw new Error("Qwen returned no response stream");
    const decoder = new TextDecoder();
    let buffer = "";
    // Qwen keeps the SSE connection open after the finished frame; without this
    // the read blocks until the timeout even though the answer is complete.
    while (!qwenStopRequested && !finished) {
      const chunk = await reader.read();
      if (chunk.done) break;
      lastChunkAt = Date.now();
      if (qwenProgress) {
        qwenProgress.chunks += 1;
        qwenProgress.lastActivityAt = Date.now();
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line.startsWith("data:")) continue;
        const raw = line.slice(5).trim();
        if (!raw || raw === "[DONE]") continue;
        let frame = null;
        try {
          frame = JSON.parse(raw);
        } catch {
          continue;
        }
        if (frame["response.created"]) {
          const created = frame["response.created"];
          if (created && created.response_id) responseId = String(created.response_id);
        }
        if (frame.response_id && !responseId) responseId = String(frame.response_id);
        if (frame.error) throw new Error(qwenErrorText(frame.error));
        const delta = frame.choices && frame.choices[0] && frame.choices[0].delta;
        if (!delta) continue;
        if (qwenProgress) {
          qwenProgress.frames += 1;
          qwenProgress.lastFrameAt = Date.now();
          if (delta.phase) qwenProgress.phase = String(delta.phase);
          if (delta.status) qwenProgress.status = String(delta.status);
        }
        if (delta.extra) {
          const extraText = qwenExtraText(delta.extra);
          qwenNoteFrame({ kind: "extra", phase: delta.phase || "", keys: Object.keys(delta.extra).join(","), extra: extraText });
          // update_member is a membership/UI update, NOT a quota signal. Never fail on it;
          // a real block arrives as frame.error or as an answer stream that ends empty.
          if (delta.extra.error) throw new Error(qwenErrorText(delta.extra.error));
        }
        if (delta.phase === "answer" && delta.status === "typing") {
          answer += String(delta.content || "");
          if (qwenProgress) qwenProgress.answerChars = answer.length;
        }
        if (delta.phase === "answer" && delta.status === "finished") {
          finished = true;
          if (qwenProgress) qwenProgress.finished = true;
          // Qwen may attach the whole message (or a notice such as "You've reached
          // today's Qwen4-Max limit") to the finished frame without streaming it.
          finalText = String(delta.content || finalText || "");
        }
        if (delta.phase === "answer" && delta.status && delta.status !== "typing") {
          qwenNoteFrame({ kind: "phase", phase: delta.phase, status: delta.status });
        }
      }
    }
  } finally {
    if (timer) clearTimeout(timer);
    if (stallTimer) clearInterval(stallTimer);
  }
  if (!answer && finalText) answer = finalText;
  if (qwenProgress) {
    qwenProgress.answerChars = answer.length;
    qwenProgress.finished = finished;
    qwenProgress.endedAt = Date.now();
  }
  return { answer, responseId, finished };
}

async function qwenStoredAnswer(chatId, sinceMs, waitMs = 25000) {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    try {
      let token = qwenAccessToken;
      if (!token) token = await qwenGetAccessToken(true);
      const json = await qwenJson(qwenProfile.chatOrigin + "/api/v2/chats/" + chatId + "?direction=up&limit=10", { bearer: token });
      const messages = json && json.data && json.data.chat && json.data.chat.history && json.data.chat.history.messages;
      if (messages) {
        const entries = Array.isArray(messages) ? messages.map((row) => [row && row.id, row]) : Object.entries(messages);
        let best = null;
        for (const entry of entries) {
          const key = entry[0];
          const row = entry[1];
          if (!row || row.role !== "assistant") continue;
          const stamp = Number(row.timestamp || 0);
          const at = stamp > 1e12 ? stamp : stamp * 1000;
          if (at && at < sinceMs - 15000) continue;
          const text = qwenStoredText(row).trim();
          if (!text) continue;
          if (!best || at >= best.at) best = { at, text };
        }
        if (best) return best;
      }
    } catch {
      // The abort may leave the session briefly busy; keep polling.
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return null;
}

async function qwenLatestResponseId(chatId, token, signal) {
  try {
    const json = await qwenJson(qwenProfile.chatOrigin + "/api/v2/chats/" + chatId + "?direction=up&limit=10", {
      bearer: token,
      signal,
    });
    const messages = json && json.data && json.data.chat && json.data.chat.history && json.data.chat.history.messages;
    if (!messages) return "";
    const entries = Array.isArray(messages)
      ? messages.map((row) => [row && row.id, row])
      : Object.entries(messages);
    let best = null;
    for (const entry of entries) {
      const key = entry[0];
      const row = entry[1];
      if (!row || row.role !== "assistant") continue;
      const id = String((row && row.id) || key || "");
      if (!id) continue;
      const ts = Number(row.timestamp || 0);
      if (!best || ts >= best.ts) best = { id, ts };
    }
    return best ? best.id : "";
  } catch {
    return "";
  }
}

async function qwenRun(params) {
  const token = await qwenAuth(params.signal);
  const chatId = params.thread && params.thread.chatId ? params.thread.chatId : await qwenCreateChat(token, params.signal);
  const parentId = params.thread && params.thread.parentId ? params.thread.parentId : "";
  if (typeof params.onChat === "function") params.onChat(chatId);
  const url = qwenProfile.chatOrigin + "/api/v2/chat/completions?chat_id=" + encodeURIComponent(chatId);
  const response = await qwenFetch(url, {
    method: "POST",
    bearer: token,
    accept: "text/event-stream",
    signal: params.signal,
    body: qwenCompletionBody({
      chatId,
      parentId,
      prompt: params.prompt,
      mode: params.mode,
      webSearch: params.webSearch,
      research: params.research,
      files: params.files || [],
    }),
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 400);
    const actual = Number(response.headers.get("x-actual-status-code") || 0);
    throw new Error("Qwen completions HTTP " + (actual >= 400 ? actual : response.status) + ": " + detail);
  }
  const contentType = String(response.headers.get("content-type") || "");
  if (!/text\/event-stream|text\/plain/.test(contentType)) {
    const detail = (await response.text().catch(() => "")).slice(0, 400);
    throw new Error("Qwen returned " + (contentType || "an unknown response") + " instead of an answer stream: " + detail);
  }
  const stream = await qwenReadAnswer(response, params.controller, params.timeoutMs);
  if (!stream.answer || !stream.finished) {
    throw new Error(stream.answer
      ? "Qwen answer stream ended before the finished frame."
      : "Qwen produced no answer text.");
  }
  const responseId = stream.responseId || await qwenLatestResponseId(chatId, token, params.signal);
  return {
    text: stream.answer,
    chatId,
    parentId: responseId || "",
    url: qwenProfile.webOrigin + "/c/" + chatId,
  };
}

function qwenCaptchaUrl(message) {
  const match = String(message || "").match(/https:\/\/(?:www|chat)\.qwen\.(?:com|ai)[^"\\\s]+/);
  if (!match) return "";
  return match[0].replace(/&amp;/g, "&");
}

async function qwenWakeChallenge() {
  // An open Qwen tab can still hold a stale WAF cookie. Reloading the page makes it
  // re-run the JS challenge, which writes a fresh cookie; then retry with that cookie.
  if (!korsanBrowser.tabs || !korsanBrowser.tabs.query) return false;
  try {
    const tabs = await korsanBrowser.tabs.query({ url: qwenProfile.webOrigin + "/*" });
    const tab = tabs && tabs[0];
    // Never open a tab for a normal ask: recovery only reuses a tab that is
    // already open, otherwise the request stays fully in the background.
    if (!tab) return false;
    const loaded = new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        korsanBrowser.tabs.onUpdated.removeListener(listener);
        resolve();
      };
      const timer = setTimeout(done, 8000);
      function listener(tabId, info) {
        if (tabId === tab.id && info && info.status === "complete") done();
      }
      korsanBrowser.tabs.onUpdated.addListener(listener);
    });
    await korsanBrowser.tabs.reload(tab.id);
    await loaded;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    qwenDnrFingerprint = "";
    qwenAccessToken = null;
    qwenAccessTokenAt = 0;
    return true;
  } catch {
    return false;
  }
}

async function qwenAsk(args = {}) {
  const prompt = String(args.prompt || "").trim();
  if (!prompt) return { ok: false, error: "prompt is empty", code: "protocol" };
  if (qwenBusy) return { ok: false, error: "Another Qwen request is already running.", code: "busy" };
  qwenBusy = true;
  qwenStopRequested = false;
  const started = Date.now();
  qwenProgress = { startedAt: started, phase: "", status: "", chunks: 0, frames: 0, answerChars: 0, lastFrameAt: started, lastActivityAt: started, finished: false };
  const controller = new AbortController();
  qwenAbort = controller;
  const mode = args.mode === "fast" || args.mode === "thinking" ? args.mode : "auto";
  const research = args.research === "advanced" ? "advanced" : (args.research ? "normal" : null);
  const thread = args.thread && args.thread.chatId
    ? { chatId: String(args.thread.chatId), parentId: String(args.thread.parentId || "") }
    : null;
  const timeoutMs = Number(args.timeoutMs) > 0 ? Number(args.timeoutMs) : 0;
  const rawAttachments = Array.isArray(args.attachments) ? args.attachments : (Array.isArray(args.files) ? args.files : []);
  let lastChatId = "";
  try {
    let uploadedFiles = [];
    if (rawAttachments.length) {
      const token = await qwenAuth(controller.signal);
      for (const item of rawAttachments) {
        if (!item || typeof item !== "object") continue;
        const entry = await qwenUploadAttachment(item, token, controller.signal);
        uploadedFiles.push(entry);
      }
    }
    let result = null;
    let recovered = false;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        result = await qwenRun({
          prompt,
          mode,
          webSearch: args.webSearch !== false,
          research,
          thread,
          timeoutMs,
          controller,
          signal: controller.signal,
          files: uploadedFiles,
          onChat: (id) => { lastChatId = String(id || ""); },
        });
        break;
      } catch (err) {
        const info = qwenClassify(err);
        if (attempt === 0 && info.code === "auth") {
          qwenAccessToken = null;
          qwenAccessTokenAt = 0;
          qwenDnrFingerprint = "";
          continue;
        }
        if (!recovered && info.code === "risk") {
          recovered = await qwenWakeChallenge();
          if (recovered) continue;
        }
        throw err;
      }
    }
    const payload = {
      ok: true,
      text: result.text,
      chatId: result.chatId,
      parentId: result.parentId,
      mode,
      research,
      model: QWEN_MODEL,
      elapsedMs: Date.now() - started,
      url: result.url,
      recovered,
      finished: true,
      attachments: uploadedFiles.map((f) => ({ id: f.id, name: f.name, size: f.size, file_type: f.file_type })),
    };
    qwenLast = payload;
    qwenLastError = null;
    return payload;
  } catch (err) {
    qwenLastError = String((err && err.message) || err);
    if (qwenStopRequested) return { ok: false, error: "Stopped.", code: "stopped" };
    const info = qwenClassify(err);
    // A stalled SSE stream does not mean the answer is lost: the chat is usually
    // already stored server-side, so read it back before reporting a timeout.
    if (info.code === "timeout" && lastChatId) {
      const stored = await qwenStoredAnswer(lastChatId, started);
      if (stored) {
        const parent = await qwenLatestResponseId(lastChatId, qwenAccessToken, null);
        const payload = {
          ok: true,
          text: stored.text,
          chatId: lastChatId,
          parentId: parent || "",
          mode,
          research,
          model: QWEN_MODEL,
          elapsedMs: Date.now() - started,
          url: qwenProfile.webOrigin + "/c/" + lastChatId,
          recovered: true,
          recoveredFromTimeout: true,
          finished: true,
          attachments: [],
        };
        qwenLast = payload;
        qwenLastError = null;
        return payload;
      }
    }
    if (info.code === "risk") {
      return {
        ok: false,
        code: "risk",
        error: "Qwen risk-control blocked this request (RGV587 captcha).",
        detail: String(info.error).slice(0, 800),
        captchaUrl: qwenCaptchaUrl(info.error),
        elapsedMs: Date.now() - started,
      };
    }
    return { ok: false, error: info.error, code: info.code, elapsedMs: Date.now() - started };
  } finally {
    qwenAbort = null;
    qwenBusy = false;
    qwenStopRequested = false;
  }
}

async function qwenStatus() {
  let loggedIn = false;
  let authError = null;
  try {
    const token = await qwenAuth();
    const json = await qwenJson(qwenProfile.chatOrigin + "/api/v2/users/status", { method: "POST", bearer: token });
    loggedIn = Boolean(json && (json.data === true || (json.data && json.data.status)));
  } catch (err) {
    authError = qwenErrorText(err);
  }
  return {
    ok: true,
    mode: "web",
    loggedIn,
    authError,
    currentModel: QWEN_MODEL,
    site: qwenProfile.id,
    origin: qwenProfile.webOrigin,
    api: qwenProfile.chatOrigin,
    version: qwenVersion,
    busy: qwenBusy,
    progress: qwenProgress,
    last: qwenLast,
  };
}

async function qwenModels() {
  try {
    const token = await qwenAuth();
    const json = await qwenJson(qwenProfile.chatOrigin + "/api/v2/models/", { bearer: token });
    const rows = (json && json.data && (json.data.data || json.data.models)) || [];
    const models = [];
    for (const row of rows) {
      const id = row && (row.id || row.model || row.name);
      const sid = String(id || "");
      if (sid && /qwen-?4/i.test(sid) && !models.includes(sid)) models.push(sid);
    }
    if (!models.includes(QWEN_MODEL)) models.unshift(QWEN_MODEL);
    return models.length ? models : [QWEN_MODEL];
  } catch {
    return [QWEN_MODEL];
  }
}

async function qwenUnblock(args = {}) {
  const allowed = QWEN_PROFILES.some((profile) => {
    return typeof args.url === "string" && (args.url.startsWith(profile.webOrigin) || args.url.startsWith(profile.chatOrigin));
  });
  await qwenPickProfile();
  const target = allowed ? args.url : qwenProfile.webOrigin + "/";
  // The advisor runs inside the extension, so it never opens a tab. Recovery
  // only reuses a Qwen tab the user already has (refreshing it renews the WAF
  // cookie); otherwise it explains what to do without touching the browser UI.
  let tab = null;
  try {
    const tabs = await korsanBrowser.tabs.query({ url: qwenProfile.webOrigin + "/*" });
    tab = (tabs || []).find((item) => item && item.id) || null;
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
      message: "No Qwen tab is open, and none was created. Open " + qwenProfile.webOrigin + " yourself once, send one message and solve any slider there, then retry qwen_think. Normal advisor calls stay fully in the background.",
    };
  }
  try {
    await korsanBrowser.tabs.reload(tab.id);
  } catch {
    // The tab may have closed between the query and the reload.
  }
  qwenDnrFingerprint = "";
  qwenAccessToken = null;
  qwenAccessTokenAt = 0;
  return {
    ok: true,
    opened: null,
    refreshed: true,
    tabCreated: false,
    target,
    message: "Refreshed your open Qwen tab in the background. If a slider appears there, solve it once, then retry qwen_think.",
  };
}

async function qwenCaptures() {
  try {
    const value = await korsanBrowser.storage.local.get({ qaCapture: [] });
    return Array.isArray(value.qaCapture) ? value.qaCapture : [];
  } catch {
    return [];
  }
}

async function qwenDiagnostics() {
  await qwenPickProfile();
  const names = [];
  try {
    const all = await korsanBrowser.cookies.getAll({});
    for (const cookie of all) {
      if (qwenProfile.cookieDomain.test(String(cookie.domain || ""))) names.push(cookie.name);
    }
  } catch {
    // Report an empty list rather than failing diagnostics.
  }
  return {
    ok: true,
    version: qwenVersion,
    site: qwenProfile.id,
    origin: qwenProfile.webOrigin,
    api: qwenProfile.chatOrigin,
    cookieNames: names.sort(),
    frames: qwenFrames.slice(-40),
    progress: qwenProgress,
    lastError: qwenLastError,
    last: qwenLast,
    captures: await qwenCaptures(),
  };
}

/* Diagnostic-only: replay a request body (e.g. captured from the site) or list models.
 * Not used by the MCP tools; the bridge exposes it for troubleshooting. */
async function qwenProbe(args = {}) {
  const token = await qwenAuth();
  if (args.models) {
    const json = await qwenJson(qwenProfile.chatOrigin + "/api/v2/models", { bearer: token });
    const list = (json && json.data && json.data.data) || (json && json.data) || [];
    const models = Array.isArray(list)
      ? list.slice(0, 80).map((item) => ({
        id: item && item.id,
        name: item && (item.name || item.display_name),
        chat_type: item && (item.chat_type || (item.info && item.info.chat_type)),
        tags: item && item.tags,
      }))
      : list;
    return { ok: true, version: qwenVersion, models };
  }
  const chatId = await qwenCreateChat(token);
  const body = args.body && typeof args.body === "object"
    ? JSON.parse(JSON.stringify(args.body))
    : qwenCompletionBody({
      chatId,
      prompt: String(args.prompt || "hi"),
      mode: args.mode || "thinking",
      webSearch: true,
      research: null,
      files: [],
    });
  body.chatId = chatId;
  body.chat_id = chatId;
  const response = await qwenFetch(qwenProfile.chatOrigin + "/api/v2/chat/completions?chat_id=" + encodeURIComponent(chatId), {
    method: "POST",
    bearer: token,
    body,
    accept: "text/event-stream",
  });
  const text = await response.text();
  const allLines = text.split("\n").filter((line) => line.trim());
  return {
    ok: true,
    status: response.status,
    contentType: response.headers.get("content-type"),
    version: qwenVersion,
    chatId,
    lineCount: allLines.length,
    lines: allLines.slice(0, 30).map((line) => line.slice(0, 220)),
  };
}

async function qwenChats(args = {}) {
  const token = await qwenAuth();
  const page = Math.max(1, Number(args.page) || 1);
  const excludeProject = args.exclude_project !== false;
  const json = await qwenJson(qwenProfile.chatOrigin + "/api/v2/chats/?page=" + page + "&exclude_project=" + (excludeProject ? "true" : "false"), { bearer: token });
  return { ok: true, data: json && json.data !== undefined ? json.data : json };
}

async function qwenPinnedChats() {
  const token = await qwenAuth();
  const json = await qwenJson(qwenProfile.chatOrigin + "/api/v2/chats/pinned", { bearer: token });
  return { ok: true, data: json && json.data !== undefined ? json.data : json };
}

async function qwenLibrary(args = {}) {
  const token = await qwenAuth();
  const type = String(args.type || "all");
  const json = await qwenJson(qwenProfile.chatOrigin + "/api/v2/library/list?type=" + encodeURIComponent(type), { bearer: token });
  return { ok: true, data: json && json.data !== undefined ? json.data : json };
}

async function qwenSite(args = {}) {
  const valid = ["auto"].concat(QWEN_PROFILES.map((profile) => profile.id));
  if (typeof args.id === "string") {
    if (!valid.includes(args.id)) return { ok: false, error: "Unknown site: " + args.id, sites: valid };
    try {
      if (args.id === "auto") await korsanBrowser.storage.local.remove("qwenSite");
      else await korsanBrowser.storage.local.set({ qwenSite: args.id });
    } catch (err) {
      return { ok: false, error: qwenErrorText(err) };
    }
    qwenProfileReady = false;
    await qwenPickProfile(true);
  }
  return { ok: true, site: qwenProfile.id, origin: qwenProfile.webOrigin, api: qwenProfile.chatOrigin, sites: valid };
}

async function qwenStop() {
  const wasRunning = qwenBusy;
  qwenStopRequested = true;
  if (qwenAbort) qwenAbort.abort(new Error("Stopped"));
  return { ok: true, stopped: wasRunning };
}

self.QwenEngine = {
  ask: qwenAsk,
  status: qwenStatus,
  models: qwenModels,
  stop: qwenStop,
  unblock: qwenUnblock,
  diagnostics: qwenDiagnostics,
  probe: qwenProbe,
  site: qwenSite,
  chats: qwenChats,
  pinnedChats: qwenPinnedChats,
  library: qwenLibrary,
};
