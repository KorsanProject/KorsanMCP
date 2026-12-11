/* Brave Leo engine (Ask Brave).
 *
 * Uses the signed-in Brave Search session in this browser profile. No tab is
 * created, reused, or required, and no cookies are exported.
 *
 * Verified request shape from Brave Search web traffic (HAR + live page):
 *   GET  /ask/__data.json?q=...&x-sveltekit-invalidated=11
 *        SvelteKit page data (devalue-encoded): search settings for the
 *        tap/v1 calls plus a single-use signed token {q, nonce, sig}.
 *   GET  /api/tap/v1/new?<settings>&symmetric_key=...&source=home
 *        &q=<token.q>&nonce=<token.nonce>&sig=<token.sig>[&enable_research=true]
 *        -> {id} conversation. symmetric_key is a client-generated AES-GCM
 *        256 key (JWK `k`, 43 base64url chars), exactly like the web UI.
 *   POST /api/tap/v1/stream?<settings>[&enable_research=true]
 *        JSON {id, query, symmetric_key, is_edit:false}
 *   POST /api/tap/v1/stream_multimodal?<settings>   (image or document turn)
 *        FormData id, query, symmetric_key, is_edit, image_file +
 *        thumbnail_file (JPEG resized like the UI: image max 1000px,
 *        thumbnail max 256px) or document_file.
 *   POST /api/tap/v1/run_tool?symmetric_key=...&live_conversation=<id>
 *        Resolves an `augment_with_*` tool_use event from the stream.
 *
 * The stream is NDJSON (one JSON object per line), not SSE `data:` frames:
 * text_delta / text_start / text_stop, initial_response and rag sources,
 * augment_with_inline_citation, augment_with_* tool_use enrichments,
 * thinking_*, research_* (deep research), followups and usage. The answer
 * text is the concatenation of text_delta.delta. `enable_inline_entities`
 * is deliberately not sent, so entity names stay in the text instead of
 * `****` placeholders. A rotated conversation id can arrive in the
 * X-Conversation response header and is adopted for the next turn.
 *
 * Document uploads sit behind Brave's tapDocumentUpload experimental flag
 * (verified server-side: no cookie enables it). When the flag is off, text
 * documents are inlined into the prompt instead, and binary documents fail
 * with a clear brave_document_disabled error instead of Brave's generic
 * HTTP 400 page.
 *
 * Extras beyond the web UI flow: quote/query_type turns (contextual
 * explain/search, regenerate, elaboration), goggles, hl override, optional
 * auto-follow-up, settings caching for follow-up turns, a stream stall
 * timeout with partial answers, limited run_tool concurrency, direct SERP
 * search over the /search|news|images|videos __data routes, a probe/
 * diagnostics surface, and resuming web-UI conversations imported by
 * brave-sync.js (app.tapConversations + app.conversationKeys). Conversation
 * symmetric keys are persisted in extension storage (not in the MCP
 * server's thread file) and never leave the engine except to older servers.
 */

const BRAVE_ENGINE_BUILD = 'brave-leo-2';
const BRAVE_ORIGIN = 'https://search.brave.com';
const BRAVE_CDN_ORIGIN = 'https://cdn.search.brave.com';
const BRAVE_DNR_RULE_IDS = [501];
const BRAVE_MAX_RAW_EVENTS = 60;
const BRAVE_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const BRAVE_IMAGE_MAX_DIMENSION = 1000;
const BRAVE_THUMBNAIL_MAX_DIMENSION = 256;
const BRAVE_STALL_MS = 120000;
const BRAVE_TOOL_CONCURRENCY = 4;
const BRAVE_KEY_STORAGE_KEY = 'braveConversationKeys';
const BRAVE_IMPORT_STORAGE_KEY = 'braveImportedConversations';
const BRAVE_QUERY_TYPES = new Set([
  'ai_answer', 'answer_with_ai_follow_up', 'answer_with_ai_elaborate', 'normal',
  'contextual_ask', 'contextual_explain', 'contextual_search', 'infobox_action',
  'regenerate_answer', 'inline_entity', 'openai', 'board',
]);
const BRAVE_TEXT_DOC_MIMES = ['text/', 'application/json', 'application/xml'];
const BRAVE_TEXT_DOC_EXTENSIONS = ['.txt', '.md', '.csv', '.json', '.html', '.htm', '.log', '.xml', '.yaml', '.yml', '.ini', '.toml'];
// Page-data keys -> tap/v1 query parameter names, mirroring Brave's own
// settings builder (searchLang -> language, forceSafesearch -> 0/1, ...).
const BRAVE_PARAM_MAP = [
  ['searchLang', 'language'],
  ['country', 'country'],
  ['language', 'ui_lang'],
  ['safesearch', 'safesearch'],
  ['forceSafesearch', 'force_safesearch'],
  ['units', 'units_of_measurement'],
  ['useLocation', 'use_location'],
  ['geoLocation', 'geoloc'],
  ['premiumCookieName', 'premium_cookie_name'],
  ['premiumCookieValue', 'premium_cookie_value'],
  ['askV2', 'enable_ask_v2'],
  ['askV2FullReasoning', 'enable_ask_v2_show_full_reasoning'],
];

let braveBusy = false;
let braveStopRequested = false;
let braveAbort = null;
let braveLast = null;
let braveLastPatch = null;
let braveLastEvents = [];
let braveCurrent = null;
let braveDnrInstalled = false;
let braveDnrState = 'unknown';
let braveDocumentUpload = null;
let braveLastPageData = null;
let braveSerpVersion = null;
let braveQueuedCount = 0;
let braveQueueGeneration = 0;
let braveIdlePromise = Promise.resolve();
let braveIdleResolve = null;
const braveTokenTotals = { promptTokens: 0, completionTokens: 0, reasoningTokens: 0, asks: 0 };
const BRAVE_KNOWN_EVENT_TYPES = new Set([
  'text_delta', 'text_start', 'text_stop', 'thinking_start', 'thinking_delta',
  'thinking_summary', 'reasoning_progress', 'initial_response', 'rag',
  'research_start', 'research', 'research_stop', 'deep_research',
  'augment_with_inline_citation', 'inline_entity', 'followups', 'usage',
  'debug_labels', 'goggles', 'error',
]);
const braveSessions = new Map();

function braveErrorText(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') return value.message || value.error || value.code || JSON.stringify(value);
  return String(value || 'Unknown Brave Leo error');
}

function braveCodedError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function bravePushEvent(type, payload = {}) {
  const event = { type, at: Date.now(), ...payload };
  braveLastPatch = event;
  braveLastEvents.push(event);
  if (braveLastEvents.length > BRAVE_MAX_RAW_EVENTS) braveLastEvents.splice(0, braveLastEvents.length - BRAVE_MAX_RAW_EVENTS);
}

function braveBase64ToBytes(base64) {
  let normalized = String(base64 || '');
  if (normalized.includes(',')) normalized = normalized.slice(normalized.indexOf(',') + 1);
  normalized = normalized.replace(/-/g, '+').replace(/_/g, '/');
  normalized += '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function braveBytesToBase64Url(bytes) {
  let binary = '';
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  for (let i = 0; i < data.length; i += 1) binary += String.fromCharCode(data[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function braveAttachmentBytes(attachment) {
  if (attachment.bytes instanceof Uint8Array) return attachment.bytes;
  if (attachment.bytes instanceof ArrayBuffer) return new Uint8Array(attachment.bytes);
  if (attachment.data instanceof Uint8Array) return attachment.data;
  if (attachment.data instanceof ArrayBuffer) return new Uint8Array(attachment.data);
  if (typeof attachment.bytes === 'string') return braveBase64ToBytes(attachment.bytes);
  if (typeof attachment.data === 'string') return braveBase64ToBytes(attachment.data);
  if (typeof attachment.base64 === 'string') return braveBase64ToBytes(attachment.base64);
  return new Uint8Array(0);
}

function braveSafeFileName(attachment, fallback) {
  const raw = String(attachment.name || attachment.filename || fallback || 'file')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim();
  return (raw || fallback || 'file').slice(0, 255);
}

function braveStripTags(html) {
  return String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

async function braveInstallDnr() {
  if (braveDnrInstalled) return;
  braveDnrInstalled = true;
  if (!korsanBrowser.declarativeNetRequest) { braveDnrState = 'unavailable'; return; }
  try {
    await korsanBrowser.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: BRAVE_DNR_RULE_IDS,
      addRules: [{
        id: 501,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [
            { header: 'origin', operation: 'set', value: BRAVE_ORIGIN },
            { header: 'referer', operation: 'set', value: BRAVE_ORIGIN + '/ask' },
            { header: 'sec-fetch-site', operation: 'set', value: 'same-origin' },
            { header: 'sec-fetch-mode', operation: 'set', value: 'cors' },
            { header: 'sec-fetch-dest', operation: 'set', value: 'empty' },
          ],
        },
        condition: { urlFilter: '||search.brave.com/', resourceTypes: ['xmlhttprequest', 'other'] },
      }],
    });
    braveDnrState = 'installed';
  } catch {
    // Headers can still be offered through fetch(); Brave may reject the
    // extension origin, which surfaces as a normal HTTP error below.
    braveDnrInstalled = false;
    braveDnrState = 'failed';
  }
}

async function braveStorageGet(key) {
  try {
    if (!korsanBrowser.storage?.local?.get) return null;
    const stored = await korsanBrowser.storage.local.get(key);
    return stored && stored[key] !== undefined ? stored[key] : null;
  } catch {
    return null;
  }
}

async function braveStorageSet(patch) {
  try {
    if (korsanBrowser.storage?.local?.set) await korsanBrowser.storage.local.set(patch);
  } catch {
    // Persistence is best effort; in-memory sessions still work.
  }
}

async function braveStoreConversationKey(conversationId, symmetricKey) {
  if (!conversationId || !symmetricKey) return;
  const existing = await braveStorageGet(BRAVE_KEY_STORAGE_KEY);
  const keys = existing && typeof existing === 'object' ? { ...existing } : {};
  keys[String(conversationId)] = String(symmetricKey);
  const ids = Object.keys(keys);
  if (ids.length > 200) {
    for (const stale of ids.slice(0, ids.length - 200)) delete keys[stale];
  }
  await braveStorageSet({ [BRAVE_KEY_STORAGE_KEY]: keys });
}

async function braveLoadConversationKey(conversationId) {
  if (!conversationId) return null;
  const existing = await braveStorageGet(BRAVE_KEY_STORAGE_KEY);
  const value = existing && typeof existing === 'object' ? existing[String(conversationId)] : null;
  return typeof value === 'string' && value ? value : null;
}

async function braveFetch(url, { method = 'GET', body = null, signal = null, accept = '*/*', contentType = null, referer = BRAVE_ORIGIN + '/ask', credentials = 'include' } = {}) {
  await braveInstallDnr();
  const headers = {
    accept,
    'accept-language': 'en-US,en;q=0.9',
    referer,
    origin: BRAVE_ORIGIN,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'cors',
    'sec-fetch-dest': 'empty',
  };
  if (contentType) headers['content-type'] = contentType;
  return fetch(url, {
    method,
    headers,
    body: body === null ? undefined : body,
    credentials,
    signal: signal || undefined,
    redirect: 'follow',
    cache: 'no-store',
  });
}

function braveHttpError(status, bodyText) {
  let parsed = null;
  try { parsed = JSON.parse(bodyText); } catch { /* HTML error page */ }
  if (status === 429) {
    if (parsed && parsed.set_token) {
      return braveCodedError(
        'Brave Leo rate-limited this session and asked for a browser check (HTTP 429 with a challenge token). Open ' + BRAVE_ORIGIN + '/ask in the browser that runs Korsan MCP Bridge, complete the check or ask a question there, then retry.',
        'brave_challenge',
      );
    }
    return braveCodedError('Brave Leo rate-limited this session (HTTP 429). Wait a little and retry.', 'brave_rate_limited');
  }
  const snippet = braveStripTags(bodyText).slice(0, 220);
  const err = braveCodedError('Brave Leo HTTP ' + status + (snippet ? ': ' + snippet : ''), 'upstream');
  err.httpStatus = status;
  return err;
}

/* Minimal devalue unflatten for SvelteKit __data.json payloads. Values are
 * stored once in an array; objects map keys to indexes, arrays hold indexes,
 * and negative codes stand for undefined/NaN/Infinity/-0/null. Tagged arrays
 * (Date, RegExp, Map, Set) are revived defensively. */
function braveUnflatten(values) {
  if (!Array.isArray(values)) return values;
  const memo = new Map();
  function reviveIndex(index) {
    if (typeof index !== 'number') return index;
    if (index === -1) return undefined;
    if (index === -2) return NaN;
    if (index === -3) return Infinity;
    if (index === -4) return -Infinity;
    if (index === -5) return -0;
    if (index === -6) return null;
    if (memo.has(index)) return memo.get(index);
    const value = values[index];
    if (Array.isArray(value)) {
      const tag = value[0];
      if (tag === 'Date' && typeof value[1] === 'string') {
        const date = new Date(value[1]);
        memo.set(index, date);
        return date;
      }
      if (tag === 'RegExp' && typeof value[1] === 'string') {
        const re = new RegExp(value[1], typeof value[2] === 'string' ? value[2] : '');
        memo.set(index, re);
        return re;
      }
      if (tag === 'Map' && Array.isArray(value[1])) {
        const map = new Map();
        memo.set(index, map);
        const flat = value[1];
        for (let i = 0; i + 1 < flat.length; i += 2) map.set(reviveIndex(flat[i]), reviveIndex(flat[i + 1]));
        return map;
      }
      if (tag === 'Set' && Array.isArray(value[1])) {
        const set = new Set();
        memo.set(index, set);
        for (const item of value[1]) set.add(reviveIndex(item));
        return set;
      }
      const out = [];
      memo.set(index, out);
      for (const item of value) out.push(typeof item === 'number' ? reviveIndex(item) : item);
      return out;
    }
    if (value && typeof value === 'object') {
      const out = {};
      memo.set(index, out);
      for (const [key, ref] of Object.entries(value)) {
        if (typeof ref === 'number') out[key] = reviveIndex(ref);
        else if (Array.isArray(ref)) out[key] = ref.map((item) => (typeof item === 'number' ? reviveIndex(item) : item));
        else out[key] = ref;
      }
      return out;
    }
    memo.set(index, value);
    return value;
  }
  return reviveIndex(0);
}

async function braveFetchDataJson(pathAndQuery, signal) {
  const url = pathAndQuery.startsWith('http') ? pathAndQuery : BRAVE_ORIGIN + pathAndQuery;
  const response = await braveFetch(url, { signal, accept: '*/*' });
  const text = await response.text();
  if (!response.ok) throw braveHttpError(response.status, text);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Brave returned a non-JSON page-data response (HTTP ' + response.status + ').');
  }
  const merged = {};
  for (const node of parsed.nodes || []) {
    if (!node || node.type !== 'data' || !Array.isArray(node.data)) continue;
    try {
      Object.assign(merged, braveUnflatten(node.data));
    } catch {
      // A node this engine cannot decode must not hide the others.
    }
  }
  if (!Object.keys(merged).length) throw new Error('Brave page data had no settings node.');
  return merged;
}

async function braveFetchPageData(query, signal) {
  const merged = await braveFetchDataJson('/ask/__data.json?q=' + encodeURIComponent(query) + '&x-sveltekit-invalidated=11', signal);
  if (merged.experimentalFlags && typeof merged.experimentalFlags === 'object') {
    braveDocumentUpload = merged.experimentalFlags.tapDocumentUpload === true;
  }
  braveLastPageData = {
    paid: merged.paid === true,
    country: typeof merged.country === 'string' ? merged.country : null,
    documentUploadEnabled: braveDocumentUpload,
    experimentalFlags: merged.experimentalFlags && typeof merged.experimentalFlags === 'object' ? merged.experimentalFlags : null,
    at: Date.now(),
  };
  return merged;
}

function braveApplyParamOverrides(params, { hl = null, gogglesId = null } = {}) {
  if (hl) {
    const parts = String(hl).toLowerCase().split('-');
    const lang = parts[0] || 'en';
    const region = parts[1] || lang;
    params.set('language', lang);
    params.set('ui_lang', lang + '-' + region);
  }
  if (gogglesId) params.set('goggles_id', String(gogglesId));
  return params;
}

function braveBuildParams(data) {
  const params = new URLSearchParams();
  for (const [from, to] of BRAVE_PARAM_MAP) {
    if (!data || data[from] === undefined) continue;
    let value = data[from];
    if (value === false) value = '0';
    else if (value === true) value = '1';
    else if (typeof value === 'number') value = String(value);
    if (typeof value === 'string') params.set(to, value);
  }
  return params;
}

function bravePickSettings(data) {
  const settings = {};
  for (const [from] of BRAVE_PARAM_MAP) {
    if (data && data[from] !== undefined) settings[from] = data[from];
  }
  return settings;
}

async function braveNewSymmetricKey() {
  try {
    if (crypto.subtle) {
      const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
      const jwk = await crypto.subtle.exportKey('jwk', key);
      if (jwk && typeof jwk.k === 'string' && jwk.k) return jwk.k;
    }
  } catch {
    // Fall through to random bytes; the format (32 bytes, base64url) matches.
  }
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return braveBytesToBase64Url(bytes);
}

async function braveNewConversation(query, { symmetricKey, research, pageData, signal, hl = null, gogglesId = null }) {
  if (!pageData || !pageData.token) {
    throw new Error('Brave Leo did not return a signed search token for this question. Open ' + BRAVE_ORIGIN + '/ask in the bridge browser, load a question there once, then retry.');
  }
  const params = braveApplyParamOverrides(braveBuildParams(pageData), { hl, gogglesId });
  params.set('symmetric_key', symmetricKey);
  params.set('source', 'home');
  if (research) params.set('enable_research', 'true');
  params.set('q', String(pageData.token.q ?? query));
  params.set('nonce', String(pageData.token.nonce ?? ''));
  params.set('sig', String(pageData.token.sig ?? ''));
  const url = BRAVE_ORIGIN + '/api/tap/v1/new?' + params.toString();
  const response = await braveFetch(url, { signal, accept: 'application/json' });
  const text = await response.text();
  if (!response.ok) throw braveHttpError(response.status, text);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Brave Leo conversation creation returned non-JSON (HTTP ' + response.status + ').');
  }
  if (!parsed || !parsed.id) throw new Error('Brave Leo conversation creation returned no id: ' + text.slice(0, 220));
  return String(parsed.id);
}

async function braveConvertImageToJpeg(bytes, mimeType, maxDimension, quality) {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') {
    throw new Error('Brave Leo image upload needs canvas image conversion, which this browser does not expose to the extension worker.');
  }
  const sourceBlob = new Blob([bytes], { type: mimeType || 'application/octet-stream' });
  let bitmap;
  try {
    bitmap = await createImageBitmap(sourceBlob, { imageOrientation: 'from-image' });
  } catch {
    bitmap = await createImageBitmap(sourceBlob);
  }
  try {
    const width = bitmap.width || 1;
    const height = bitmap.height || 1;
    const scale = Math.min(1, maxDimension / Math.max(1, Math.max(width, height)));
    const outWidth = Math.max(1, Math.round(width * scale));
    const outHeight = Math.max(1, Math.round(height * scale));
    const canvas = new OffscreenCanvas(outWidth, outHeight);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Brave Leo could not get a canvas context to resize the image.');
    context.drawImage(bitmap, 0, 0, outWidth, outHeight);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    if (bitmap.close) bitmap.close();
  }
}

async function braveDecodeBitmap(bytes, mimeType) {
  const sourceBlob = new Blob([bytes], { type: mimeType || 'application/octet-stream' });
  try {
    return await createImageBitmap(sourceBlob, { imageOrientation: 'from-image' });
  } catch {
    return createImageBitmap(sourceBlob);
  }
}

// Brave Leo reads only one image per turn (extra image_file fields are
// ignored by the model, verified live), so several images are composed
// into one labeled contact sheet and sent as a single image.
async function braveMakeContactSheet(attachments) {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') {
    throw new Error('Brave Leo contact-sheet creation needs canvas image conversion, which this browser does not expose to the extension worker.');
  }
  const count = attachments.length;
  const columns = Math.min(3, Math.ceil(Math.sqrt(count)));
  const rows = Math.ceil(count / columns);
  const tile = 512;
  const labelHeight = 36;
  const canvas = new OffscreenCanvas(columns * tile, rows * (tile + labelHeight));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Brave Leo could not get a canvas context for the contact sheet.');
  context.fillStyle = '#222222';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.font = '20px sans-serif';
  for (let index = 0; index < count; index += 1) {
    const attachment = attachments[index];
    const mime = String(attachment.mimeType || attachment.mime || '').toLowerCase();
    const bytes = braveAttachmentBytes(attachment);
    if (!bytes.length) throw new Error('Attachment is empty: ' + braveSafeFileName(attachment, 'image'));
    if (bytes.length > BRAVE_MAX_IMAGE_BYTES) throw new Error('Brave Leo image uploads are limited to 10 MB per image: ' + braveSafeFileName(attachment, 'image'));
    const bitmap = await braveDecodeBitmap(bytes, mime);
    try {
      const col = index % columns;
      const row = Math.floor(index / columns);
      const x = col * tile;
      const y = row * (tile + labelHeight);
      const scale = Math.min(tile / Math.max(1, bitmap.width || 1), tile / Math.max(1, bitmap.height || 1));
      const w = Math.max(1, Math.round((bitmap.width || 1) * scale));
      const h = Math.max(1, Math.round((bitmap.height || 1) * scale));
      context.drawImage(bitmap, x + Math.round((tile - w) / 2), y + Math.round((tile - h) / 2), w, h);
      context.fillStyle = '#ffffff';
      context.fillText('Image ' + (index + 1), x + 8, y + tile + 24);
      context.fillStyle = '#222222';
    } finally {
      if (bitmap.close) bitmap.close();
    }
  }
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
  return new Uint8Array(await blob.arrayBuffer());
}

function bravePdfUnescape(text) {
  return String(text || '')
    .replace(/\\([nrtbf()\\])/g, (match, ch) => ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[ch] || ch))
    .replace(/\\([0-7]{1,3})/g, (match, octal) => String.fromCharCode(parseInt(octal, 8)));
}

// Best-effort PDF text extraction for the document-upload fallback:
// pulls Tj/TJ strings out of (optionally FlateDecode-inflated) content
// streams. Good enough for Leo to read simple documents; returns '' when
// nothing readable is found.
async function braveExtractPdfText(bytes) {
  try {
    // TextDecoder('latin1') is windows-1252 in the Encoding spec and would
    // corrupt compressed streams; map bytes to code points directly instead.
    let raw = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      raw += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((match) => match[1]);
    let text = '';
    for (const streamText of streams) {
      let decoded = streamText;
      if (typeof DecompressionStream === 'function') {
        try {
          const streamBytes = Uint8Array.from(streamText, (ch) => ch.charCodeAt(0) & 0xff);
          const inflated = new Blob([streamBytes]).stream().pipeThrough(new DecompressionStream('deflate'));
          decoded = await new Response(inflated).text();
        } catch {
          decoded = streamText;
        }
      }
      const parts = [];
      for (const match of decoded.matchAll(/\((?:\\.|[^()\\])*\)\s*Tj/g)) parts.push(match[0]);
      for (const match of decoded.matchAll(/\[((?:\\.|[^[\]\\])*)\]\s*TJ/g)) {
        for (const inner of match[1].matchAll(/\((?:\\.|[^()\\])*\)/g)) parts.push(inner[0]);
      }
      for (const part of parts) {
        const close = part.lastIndexOf(')');
        if (close > 0) text += bravePdfUnescape(part.slice(1, close)) + ' ';
      }
      if (text.length > 60000) break;
    }
    return text.replace(/[ \t]+/g, ' ').trim().slice(0, 60000);
  } catch {
    return '';
  }
}

function braveRedactSecrets(text) {
  return String(text || '')
    .replace(/\bsk-ant-sid\d+-[A-Za-z0-9_-]{20,}/g, 'sk-ant-sid-REDACTED')
    .replace(/\bsk-[A-Za-z0-9_-]{20,}/g, 'sk-REDACTED')
    .replace(/\bghp_[A-Za-z0-9]{20,}/g, 'ghp-REDACTED')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}/g, 'github_pat_REDACTED')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, 'AKIA-REDACTED')
    .replace(/\bAIza[0-9A-Za-z_-]{30,}/g, 'AIza-REDACTED')
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, 'xox-REDACTED');
}

function braveIsHttpUrl(value) {
  if (typeof value !== 'string' || !value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function braveAddCitation(bag, citation) {
  const url = citation && citation.url;
  if (!braveIsHttpUrl(url) || bag.citationUrls.has(url)) return;
  bag.citationUrls.add(url);
  if (bag.citations.length < 60) {
    bag.citations.push({
      title: typeof citation.title === 'string' && citation.title ? citation.title : null,
      url,
      ...(citation.snippet ? { snippet: String(citation.snippet).slice(0, 400) } : {}),
    });
  }
}

function braveAddImage(bag, image) {
  const url = image && image.url;
  if (!braveIsHttpUrl(url) || bag.imageUrls.has(url)) return;
  bag.imageUrls.add(url);
  if (bag.images.length < 20) {
    bag.images.push({ url, alt: typeof image.alt === 'string' ? image.alt : '', kind: image.kind || 'image' });
  }
}

function braveCollectServiceResults(serviceResponse, label, bag) {
  if (!serviceResponse || typeof serviceResponse !== 'object') return;
  const counts = {};
  if (braveIsHttpUrl(serviceResponse.url)) {
    braveAddCitation(bag, { title: serviceResponse.title, url: serviceResponse.url });
  }
  for (const [key, value] of Object.entries(serviceResponse)) {
    const results = value && Array.isArray(value.results) ? value.results
      : (key === 'results' || key === 'images') && Array.isArray(value) ? value
      : null;
    if (results) {
      counts[key] = results.length;
      for (const item of results) {
        if (!item || typeof item !== 'object') continue;
        const pageUrl = item.properties && braveIsHttpUrl(item.properties.url) ? item.properties.url : item.url;
        if (braveIsHttpUrl(pageUrl)) braveAddCitation(bag, { title: item.title || item.name, url: pageUrl, snippet: item.description || item.snippet });
        const imageUrl = typeof item.img === 'string' ? item.img
          : typeof item.image === 'string' ? item.image
          : item.thumbnail && typeof item.thumbnail.src === 'string' ? item.thumbnail.src
          : typeof item.src === 'string' ? item.src
          : null;
        if (imageUrl && (key === 'images' || label.includes('images') || item.img || item.thumbnail)) {
          braveAddImage(bag, { url: imageUrl, alt: item.title || item.alt || '', kind: label.includes('images') ? 'similar-image' : 'enrichment-image' });
        }
      }
      continue;
    }
    if (key === 'found_in_urls' && Array.isArray(value)) {
      counts[key] = value.length;
      for (const url of value) braveAddCitation(bag, { url });
      continue;
    }
    if (key === 'images' && Array.isArray(value)) {
      counts[key] = value.length;
      for (const item of value) {
        if (typeof item === 'string') braveAddImage(bag, { url: item, kind: 'enrichment-image' });
        else if (item && typeof item === 'object') {
          const imageUrl = item.src || item.url || (item.thumbnail && item.thumbnail.src);
          if (imageUrl) braveAddImage(bag, { url: imageUrl, alt: item.alt || item.title || '', kind: 'enrichment-image' });
        }
      }
    }
  }
  if (Object.keys(counts).length) bag.enrichmentCounts.push({ label, counts });
}

function braveNewBag() {
  return {
    text: '',
    thinking: '',
    thinkingSummary: null,
    citations: [],
    citationUrls: new Set(),
    images: [],
    imageUrls: new Set(),
    enrichments: [],
    enrichmentCounts: [],
    entities: [],
    followups: null,
    usage: null,
    error: null,
    researchQueries: [],
    researchSteps: [],
    types: {},
    lines: 0,
  };
}

function braveHandleEvent(ev, bag) {
  if (!ev || typeof ev !== 'object') return;
  const type = String(ev.type || '');
  bag.types[type] = (bag.types[type] || 0) + 1;
  if (type === 'text_delta' && typeof ev.delta === 'string') bag.text += ev.delta;
  else if (type === 'thinking_delta' && typeof ev.delta === 'string' && bag.thinking.length < 8000) bag.thinking += ev.delta;
  else if (type === 'thinking_summary' && ev.summary) bag.thinkingSummary = String(ev.summary);
  else if (type === 'research' && ev.event && typeof ev.event === 'object') {
    const inner = ev.event;
    const step = { event: String(inner.event || '') };
    if (Array.isArray(inner.queries)) { bag.researchQueries.push(...inner.queries.map((q) => String(q))); step.queries = inner.queries.map((q) => String(q)); }
    if (inner.query) step.query = String(inner.query);
    if (typeof inner.urls === 'number') step.urls = inner.urls;
    if (typeof inner.new_urls === 'number') step.newUrls = inner.new_urls;
    if (bag.researchSteps.length < 30) bag.researchSteps.push(step);
  }
  else if (type === 'inline_entity' && ev.name) bag.entities.push({ name: String(ev.name), about: ev.about ? String(ev.about) : null });
  else if (type === 'augment_with_inline_citation') braveAddCitation(bag, { title: ev.title, url: ev.url, snippet: ev.snippet });
  else if (type === 'initial_response') braveCollectServiceResults(ev.service_response, 'initial_response', bag);
  else if (type === 'rag') {
    for (const url of ev.urls || []) braveAddCitation(bag, { url });
    if (Array.isArray(ev.queries) && ev.queries.length) bag.enrichmentCounts.push({ label: 'rag', counts: { queries: ev.queries.length } });
  } else if (type === 'followups' && Array.isArray(ev.followups)) {
    bag.followups = ev.followups.map((item) => String(item)).filter(Boolean);
  } else if (type === 'usage') {
    bag.usage = {
      promptTokens: typeof ev.prompt_tokens === 'number' ? ev.prompt_tokens : null,
      completionTokens: typeof ev.completion_tokens === 'number' ? ev.completion_tokens : null,
      reasoningTokens: typeof ev.reasoning_tokens === 'number' ? ev.reasoning_tokens : null,
    };
    braveTokenTotals.asks += 1;
    if (typeof ev.prompt_tokens === 'number') braveTokenTotals.promptTokens += ev.prompt_tokens;
    if (typeof ev.completion_tokens === 'number') braveTokenTotals.completionTokens += ev.completion_tokens;
    if (typeof ev.reasoning_tokens === 'number') braveTokenTotals.reasoningTokens += ev.reasoning_tokens;
  } else if (type === 'error' || ev.error) {
    bag.error = braveErrorText(ev.error || ev);
  }
  if (ev.service_response && type !== 'initial_response') braveCollectServiceResults(ev.service_response, type, bag);
}

async function braveRunTool(toolUse, { symmetricKey, liveConversation, signal, bag }) {
  const name = String(toolUse.name || toolUse.id || 'tool');
  const summary = { type: name, counts: {}, urls: [] };
  try {
    if (signal && signal.aborted) return;
    const params = new URLSearchParams({ symmetric_key: symmetricKey, live_conversation: liveConversation });
    const response = await braveFetch(BRAVE_ORIGIN + '/api/tap/v1/run_tool?' + params.toString(), {
      method: 'POST',
      signal,
      accept: 'application/json',
      contentType: 'application/json',
      body: JSON.stringify({ ...toolUse, id: name, name }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error('run_tool HTTP ' + response.status);
    const parsed = JSON.parse(text);
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    if (first && typeof first === 'object') {
      if (first.query && typeof first.query === 'object') summary.query = first.query.original || null;
      else if (typeof first.query === 'string') summary.query = first.query;
      const before = bag.citations.length;
      const imageBefore = bag.images.length;
      braveCollectServiceResults(first.service_response, name, bag);
      const countsEntry = bag.enrichmentCounts[bag.enrichmentCounts.length - 1];
      if (countsEntry && countsEntry.label === name) summary.counts = countsEntry.counts;
      summary.urls = bag.citations.slice(before, before + 5).map((citation) => citation.url);
      summary.images = bag.images.slice(imageBefore, imageBefore + 5).map((image) => image.url);
    }
  } catch (err) {
    if (signal && signal.aborted) return;
    summary.error = braveErrorText(err).slice(0, 200);
    bravePushEvent('tool_error', { tool: name, message: summary.error });
  }
  bag.enrichments.push(summary);
}

async function braveStreamTurn({ conversationId, symmetricKey, query, params, research, signal, formData, quote = null, queryType = null, quoteContext = null, isEdit = false, stallTimeoutMs = BRAVE_STALL_MS, onProgress = null }) {
  const bag = braveNewBag();
  const streamParams = new URLSearchParams(params);
  if (research) streamParams.set('enable_research', 'true');
  const isMultimodal = Boolean(formData);
  const url = BRAVE_ORIGIN + (isMultimodal ? '/api/tap/v1/stream_multimodal?' : '/api/tap/v1/stream?') + streamParams.toString();
  const referer = BRAVE_ORIGIN + '/ask?q=' + encodeURIComponent(query) + '&conversation=' + encodeURIComponent(conversationId);
  let response;
  try {
    response = await braveFetch(url, {
      method: 'POST',
      signal,
      accept: 'application/json',
      contentType: isMultimodal ? null : 'application/json',
      referer,
      body: isMultimodal ? formData : JSON.stringify({
        id: conversationId,
        query,
        symmetric_key: symmetricKey,
        ...(quote ? { quote } : {}),
        ...(queryType ? { query_type: queryType } : {}),
        ...(quoteContext ? { quote_context: quoteContext } : {}),
        is_edit: Boolean(isEdit),
      }),
    });
  } catch (err) {
    if (err && typeof err === 'object') err.bag = bag;
    throw err;
  }
  if (!response.ok || !response.body) {
    const bodyText = await response.text().catch(() => '');
    const err = braveHttpError(response.status || 0, bodyText);
    err.bag = bag;
    throw err;
  }
  const xConversation = response.headers.get('x-conversation');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  // Bounded run_tool concurrency: enrichments resolve like the web UI mounts
  // them, but a chatty stream must not fan out unbounded requests.
  const toolQueue = [];
  let toolActive = 0;
  const pendingTools = [];
  const scheduleTool = (toolUse) => {
    toolQueue.push(toolUse);
    const pump = () => {
      while (toolActive < BRAVE_TOOL_CONCURRENCY && toolQueue.length) {
        const next = toolQueue.shift();
        toolActive += 1;
        pendingTools.push(braveRunTool(next, {
          symmetricKey,
          liveConversation: xConversation || conversationId,
          signal,
          bag,
        }).finally(() => {
          toolActive -= 1;
          try { onProgress?.({ progress: 40, message: 'enrichment resolved' }); } catch { /* progress is cosmetic */ }
          pump();
        }));
      }
    };
    pump();
  };
  let streamingNotified = false;
  const handleLine = (line) => {
    const trimmed = String(line || '').trim();
    if (!trimmed) return;
    if (!streamingNotified) {
      streamingNotified = true;
      try { onProgress?.({ progress: 30, message: 'streaming' }); } catch { /* progress is cosmetic */ }
    }
    let ev;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      return;
    }
    bag.lines += 1;
    braveHandleEvent(ev, bag);
    if (ev && typeof ev === 'object' && ev.tool_use && !ev.service_response) scheduleTool(ev.tool_use);
  };
  const readWithStallTimeout = async () => {
    if (!stallTimeoutMs || stallTimeoutMs <= 0) return reader.read();
    let stallTimer = null;
    try {
      return await Promise.race([
        reader.read(),
        new Promise((_, reject) => {
          stallTimer = setTimeout(() => {
            const err = braveCodedError('Brave Leo stream stalled: no data for ' + Math.round(stallTimeoutMs / 1000) + 's.', 'brave_stall');
            err.bag = bag;
            reject(err);
          }, stallTimeoutMs);
        }),
      ]);
    } finally {
      if (stallTimer) clearTimeout(stallTimer);
    }
  };
  try {
    for (;;) {
      const { done, value } = await readWithStallTimeout();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        handleLine(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) handleLine(buffer);
  } catch (err) {
    try { await reader.cancel(); } catch { /* already closed */ }
    if (err && typeof err === 'object' && !err.bag) err.bag = bag;
    throw err;
  }
  await Promise.allSettled(pendingTools);
  if (bag.error && !bag.text) {
    const err = new Error('Brave Leo stream error: ' + bag.error);
    err.bag = bag;
    throw err;
  }
  let answer = bag.text;
  if (bag.entities.length && answer.includes('****')) {
    let entityIndex = 0;
    answer = answer.replaceAll('****', () => (entityIndex < bag.entities.length ? bag.entities[entityIndex++].name : '**'));
  }
  answer = answer.trim();
  if (!answer && bag.citations.length) {
    // Contextual search turns return sources without prose; surface the top
    // results as the answer instead of an empty string.
    answer = bag.citations.slice(0, 10)
      .map((citation, index) => (index + 1) + '. ' + (citation.title ? citation.title + ' — ' : '') + citation.url)
      .join('\n');
  }
  return { bag, answer, xConversation: xConversation ? String(xConversation) : null };
}

function braveMergeBags(target, source) {
  for (const citation of source.citations) braveAddCitation(target, citation);
  for (const image of source.images) braveAddImage(target, image);
  target.enrichments.push(...source.enrichments);
  target.enrichmentCounts.push(...source.enrichmentCounts);
  target.researchQueries.push(...source.researchQueries);
  target.researchSteps.push(...source.researchSteps);
  target.thinking += source.thinking;
  if (source.thinkingSummary) target.thinkingSummary = source.thinkingSummary;
  if (source.followups) target.followups = source.followups;
  if (source.usage) target.usage = source.usage;
  target.lines += source.lines;
  for (const [type, count] of Object.entries(source.types)) target.types[type] = (target.types[type] || 0) + count;
}

function bravePublicLast(result) {
  if (!result) return null;
  const { symmetricKey, ...rest } = result;
  return { ...rest, hasSymmetricKey: Boolean(symmetricKey) };
}

function braveIsTextDocument(attachment, mimeType) {
  const mime = String(mimeType || '').toLowerCase();
  if (BRAVE_TEXT_DOC_MIMES.some((prefix) => mime.startsWith(prefix))) return true;
  const name = String(attachment.name || attachment.filename || '').toLowerCase();
  return BRAVE_TEXT_DOC_EXTENSIONS.some((ext) => name.endsWith(ext));
}

// Serialize asks with a short FIFO queue: concurrent callers wait for the
// running turn instead of failing with "busy" (the MCP server serializes
// too, so this mainly smooths direct bridge calls). korsan_stop cancels
// waiters via the queue generation.
async function braveAsk(args = {}) {
  if (!braveBusy) return braveAskInternal(args);
  if (braveQueuedCount >= 2) {
    return { ok: false, error: 'Brave Leo is busy and its queue is full (2 waiting). Retry shortly.', code: 'busy' };
  }
  braveQueuedCount += 1;
  const generation = braveQueueGeneration;
  const waitFor = braveIdlePromise;
  try {
    await waitFor;
  } finally {
    braveQueuedCount -= 1;
  }
  if (generation !== braveQueueGeneration) return { ok: false, error: 'Stopped', code: 'stopped' };
  return braveAsk(args);
}

async function braveAskInternal({ prompt, threadId = null, conversationId = null, symmetricKey = null, timeoutMs = null, attachments = [], research = false, deepSearch = false, quote = null, queryType = null, quoteContext = null, isEdit = false, gogglesId = null, hl = null, autoFollowup = false, shareLink = false, url = null, stallTimeoutMs = null, _progress = null } = {}) {
  let text = String(prompt || '').trim();
  if (url) text = (text ? text + '\n\nPage: ' : 'Summarize this page: ') + String(url);
  const attachmentList = Array.isArray(attachments) ? attachments.filter(Boolean) : attachments ? [attachments] : [];
  if (!text && !attachmentList.length && !quote) return { ok: false, error: 'Prompt is empty' };
  if (queryType && !BRAVE_QUERY_TYPES.has(String(queryType))) {
    return { ok: false, error: 'Unknown Brave query_type: ' + queryType + '. Allowed: ' + [...BRAVE_QUERY_TYPES].join(', ') + '.', code: 'protocol' };
  }
  if (braveBusy) return { ok: false, error: 'A Brave Leo query is already running' };

  braveBusy = true;
  braveIdlePromise = new Promise((resolve) => { braveIdleResolve = resolve; });
  braveStopRequested = false;
  const started = Date.now();
  const emitProgress = (payload) => { try { _progress?.(payload); } catch { /* progress is cosmetic */ } };
  const controller = new AbortController();
  braveAbort = controller;
  let timer = null;
  let timedOut = false;
  const researchMode = Boolean(research || deepSearch);
  const key = threadId ? String(threadId) : conversationId ? String(conversationId) : null;
  braveCurrent = { threadId: key, started };
  let documentUploadAttempted = false;

  try {
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error('Brave Leo timeout'));
      }, timeoutMs);
    }

    let session = key ? braveSessions.get(key) : null;
    if (!session && key && symmetricKey) {
      session = { conversationId: key, symmetricKey: String(symmetricKey), settings: null, flags: null, research: researchMode };
    }
    if (!session && key) {
      const storedKey = await braveLoadConversationKey(key);
      if (storedKey) session = { conversationId: key, symmetricKey: storedKey, settings: null, flags: null, research: researchMode };
    }
    if (key && !session) {
      return {
        ok: false,
        code: 'protocol',
        error: 'Brave Leo thread ' + key + ' has no stored symmetric key in this extension session. Start a new korsan_web thread with provider brave instead of continuing it.',
        elapsedMs: Date.now() - started,
      };
    }
    const followUp = Boolean(session);

    let attachment = attachmentList[0] || null;
    let attachmentMime = attachment ? String(attachment.mimeType || attachment.mime || '').toLowerCase() : '';
    let isImage = Boolean(attachment && attachmentMime.startsWith('image/'));
    let attachmentBytes = attachment ? braveAttachmentBytes(attachment) : null;
    if (attachmentList.length > 1) {
      const allImages = attachmentList.every((item) => String(item.mimeType || item.mime || '').toLowerCase().startsWith('image/'));
      if (!allImages) {
        return { ok: false, error: 'Brave Leo accepts one image or one document per turn. Multiple attachments are supported only when every attachment is an image (sent as one labeled contact sheet).', code: 'attachments' };
      }
      for (const item of attachmentList) {
        const mime = String(item.mimeType || item.mime || '').toLowerCase();
        if (['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence'].includes(mime)) {
          throw new Error('Brave Leo cannot decode HEIC in this browser. Convert the image to JPEG or PNG first, then retry.');
        }
      }
      const sheet = await braveMakeContactSheet(attachmentList);
      attachment = { name: 'contact-sheet.jpg', mimeType: 'image/jpeg', bytes: sheet };
      attachmentMime = 'image/jpeg';
      isImage = true;
      attachmentBytes = sheet;
      text = (text ? text + '\n\n' : '') + '[' + attachmentList.length + ' images attached as one contact sheet, arranged left to right, top to bottom in reading order. Refer to them as Image 1 through Image ' + attachmentList.length + '.]';
    }
    if (attachment && !attachmentBytes.length) throw new Error('Attachment is empty: ' + braveSafeFileName(attachment, 'attachment'));
    if (isImage && attachmentBytes.length > BRAVE_MAX_IMAGE_BYTES) {
      throw new Error('Brave Leo image uploads are limited to 10 MB (the web UI limit): ' + braveSafeFileName(attachment, 'image'));
    }
    if (attachment && ['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence'].includes(attachmentMime)) {
      throw new Error('Brave Leo cannot decode HEIC in this browser. Convert the image to JPEG or PNG first (for example with korsan_image read as MCP image content is not enough — use a converter), then retry.');
    }

    // Fresh page data carries the settings, the single-use token for a new
    // conversation, and the document-upload flag. Follow-up turns reuse the
    // session's stored settings (no request, no token needed); a 422 from
    // Brave refreshes them below. A resumed thread can also fall back to
    // its stored settings if this fetch fails for a non-auth reason.
    const timings = { pageDataMs: 0, newConversationMs: 0, streamMs: 0 };
    let pageData = null;
    let usedCachedSettings = false;
    if (followUp && session.settings) {
      pageData = { ...session.settings, experimentalFlags: session.flags || undefined };
      usedCachedSettings = true;
    } else {
      const pageStarted = Date.now();
      try {
        pageData = await braveFetchPageData(text || 'image', controller.signal);
      } catch (err) {
        if (followUp && session.settings && !(err && err.code === 'brave_challenge')) {
          pageData = { ...session.settings, experimentalFlags: session.flags || undefined };
          usedCachedSettings = true;
        } else {
          throw err;
        }
      }
      timings.pageDataMs = Date.now() - pageStarted;
    }
    if (braveStopRequested) return { ok: false, error: 'Stopped', elapsedMs: Date.now() - started };

    // Document upload is flag-gated server-side. Text-like documents are
    // inlined into the prompt instead of failing; binary documents (PDF,
    // DOCX, ...) get a clear brave_document_disabled error.
    let effectiveAttachment = attachment;
    let inlinedDocument = null;
    emitProgress({ progress: 10, message: 'page data ready' });
    if (attachment && !isImage && pageData && pageData.experimentalFlags && pageData.experimentalFlags.tapDocumentUpload === false) {
      let inlineText = null;
      if (braveIsTextDocument(attachment, attachmentMime)) {
        inlineText = new TextDecoder().decode(attachmentBytes).slice(0, 60000);
      } else if (attachmentMime === 'application/pdf' || braveSafeFileName(attachment, '').toLowerCase().endsWith('.pdf')) {
        const extracted = await braveExtractPdfText(attachmentBytes);
        if (extracted) inlineText = extracted;
      }
      if (inlineText !== null) {
        const decoded = braveRedactSecrets(inlineText).slice(0, 60000);
        inlinedDocument = { name: braveSafeFileName(attachment, 'document'), mimeType: attachmentMime || 'text/plain', size: attachmentBytes.length, kind: 'document-inline' };
        text = (text ? text + '\n\n' : '') + '[Attached document: ' + inlinedDocument.name + ']\n' + decoded;
        effectiveAttachment = null;
        // A new conversation's signed token is bound to the query it was
        // issued for; refresh page data so token.q matches the inlined text.
        if (!followUp) {
          pageData = await braveFetchPageData(text || 'image', controller.signal);
        }
      } else {
        return {
          ok: false,
          code: 'brave_document_disabled',
          error: 'Brave Leo document upload is disabled for this session (experimental flag tapDocumentUpload is off, so Brave rejects document_file with HTTP 400). Text and readable PDF documents are inlined automatically; for this binary document, convert it to text or send its contents as prompt text instead.',
          elapsedMs: Date.now() - started,
        };
      }
    }

    let currentSymmetricKey = session ? session.symmetricKey : null;
    let currentParams = braveApplyParamOverrides(braveBuildParams(pageData), { hl, gogglesId });
    let currentId = session ? session.conversationId : null;
    if (!currentId) {
      const newStarted = Date.now();
      currentSymmetricKey = await braveNewSymmetricKey();
      const createConversation = () => braveNewConversation(text, {
        symmetricKey: currentSymmetricKey,
        research: researchMode,
        pageData,
        signal: controller.signal,
        hl,
        gogglesId,
      });
      try {
        currentId = await createConversation();
      } catch (err) {
        // A stale/rejected signed token gets one fresh-token retry.
        if (!err || ![400, 401, 403, 422].includes(err.httpStatus)) throw err;
        pageData = await braveFetchPageData(text || 'image', controller.signal);
        currentParams = braveApplyParamOverrides(braveBuildParams(pageData), { hl, gogglesId });
        currentId = await createConversation();
      }
      timings.newConversationMs = Date.now() - newStarted;
      await braveStoreConversationKey(currentId, currentSymmetricKey);
      emitProgress({ progress: 20, message: 'conversation ready' });
    }
    if (braveStopRequested) return { ok: false, error: 'Stopped', elapsedMs: Date.now() - started };

    const buildForm = async () => {
      const form = new FormData();
      form.append('id', currentId);
      form.append('query', text);
      form.append('symmetric_key', currentSymmetricKey);
      if (quote) form.append('quote', String(quote));
      if (queryType) form.append('query_type', String(queryType));
      if (quoteContext) form.append('quote_context', String(quoteContext));
      form.append('is_edit', String(Boolean(isEdit)));
      let uploaded = null;
      if (effectiveAttachment && isImage) {
        const imageJpeg = await braveConvertImageToJpeg(attachmentBytes, attachmentMime, BRAVE_IMAGE_MAX_DIMENSION, 0.92);
        const thumbnailJpeg = await braveConvertImageToJpeg(attachmentBytes, attachmentMime, BRAVE_THUMBNAIL_MAX_DIMENSION, 0.85);
        form.append('image_file', new Blob([imageJpeg], { type: 'image/jpeg' }), 'image.jpg');
        form.append('thumbnail_file', new Blob([thumbnailJpeg], { type: 'image/jpeg' }), 'thumbnail.jpg');
        uploaded = { name: braveSafeFileName(effectiveAttachment, 'image'), mimeType: attachmentMime, size: attachmentBytes.length, kind: 'image' };
      } else if (effectiveAttachment) {
        documentUploadAttempted = true;
        form.append('document_file', new Blob([attachmentBytes], { type: attachmentMime || 'application/octet-stream' }), braveSafeFileName(effectiveAttachment, 'document'));
        uploaded = { name: braveSafeFileName(effectiveAttachment, 'document'), mimeType: attachmentMime || 'application/octet-stream', size: attachmentBytes.length, kind: 'document' };
      }
      return { form, uploaded };
    };

    let attempt = { form: null, uploaded: null };
    let streamed = null;
    let reminted = false;
    let refreshed = false;
    let retriedTransient = false;
    const streamStarted = Date.now();
    for (;;) {
      attempt = effectiveAttachment ? await buildForm() : { form: null, uploaded: null };
      try {
        streamed = await braveStreamTurn({
          conversationId: currentId,
          symmetricKey: currentSymmetricKey,
          query: text,
          params: currentParams,
          research: researchMode,
          signal: controller.signal,
          formData: effectiveAttachment ? attempt.form : null,
          quote,
          queryType,
          quoteContext,
          isEdit,
          stallTimeoutMs: stallTimeoutMs ?? BRAVE_STALL_MS,
          onProgress: emitProgress,
        });
        break;
      } catch (err) {
        // The web UI treats a 404 stream as an expired conversation and starts
        // a fresh one with the same question. Do the same once for follow-ups.
        if (followUp && err && err.httpStatus === 404 && !reminted) {
          reminted = true;
          // The token from the first page-data fetch is single-use and was
          // already consumed, so minting a fresh conversation needs a new one.
          pageData = await braveFetchPageData(text || 'image', controller.signal);
          currentParams = braveApplyParamOverrides(braveBuildParams(pageData), { hl, gogglesId });
          usedCachedSettings = false;
          currentSymmetricKey = await braveNewSymmetricKey();
          currentId = await braveNewConversation(text, {
            symmetricKey: currentSymmetricKey,
            research: researchMode,
            pageData,
            signal: controller.signal,
            hl,
            gogglesId,
          });
          await braveStoreConversationKey(currentId, currentSymmetricKey);
          continue;
        }
        // Cached settings can go stale (user changed Brave settings); a 422
        // refreshes page data once and retries with fresh params.
        if (err && err.httpStatus === 422 && usedCachedSettings && !refreshed) {
          refreshed = true;
          pageData = await braveFetchPageData(text || 'image', controller.signal);
          currentParams = braveApplyParamOverrides(braveBuildParams(pageData), { hl, gogglesId });
          usedCachedSettings = false;
          continue;
        }
        if (err && [502, 503, 504].includes(err.httpStatus) && !retriedTransient) {
          retriedTransient = true;
          await new Promise((resolve) => setTimeout(resolve, 800));
          continue;
        }
        throw err;
      }
    }
    timings.streamMs = Date.now() - streamStarted;
    if (braveStopRequested) return { ok: false, error: 'Stopped', elapsedMs: Date.now() - started };

    // Optional auto-follow-up: ask the model's own suggested follow-up in the
    // same conversation and merge its sources into this result.
    let followupAnswer = null;
    if (autoFollowup && !effectiveAttachment && streamed.bag.followups && streamed.bag.followups[0] && !braveStopRequested) {
      try {
        const followUpStreamed = await braveStreamTurn({
          conversationId: streamed.xConversation || currentId,
          symmetricKey: currentSymmetricKey,
          query: streamed.bag.followups[0],
          params: currentParams,
          research: researchMode,
          signal: controller.signal,
          stallTimeoutMs: stallTimeoutMs ?? BRAVE_STALL_MS,
          onProgress: emitProgress,
        });
        followupAnswer = followUpStreamed.answer;
        braveMergeBags(streamed.bag, followUpStreamed.bag);
        if (followUpStreamed.xConversation) streamed = { ...streamed, xConversation: followUpStreamed.xConversation };
      } catch {
        followupAnswer = null;
      }
    }

    const convId = streamed.xConversation || currentId;
    const settings = bravePickSettings(pageData);
    const nextSession = {
      conversationId: convId,
      symmetricKey: currentSymmetricKey,
      settings: Object.keys(settings).length ? settings : session?.settings || null,
      flags: pageData?.experimentalFlags || session?.flags || null,
      research: researchMode,
    };
    braveSessions.set(convId, nextSession);
    if (key && key !== convId) braveSessions.set(key, nextSession);
    await braveStoreConversationKey(convId, currentSymmetricKey);

    const bag = streamed.bag;
    const askUrl = BRAVE_ORIGIN + '/ask?q=' + encodeURIComponent(text) + '&conversation=' + encodeURIComponent(convId);
    const uploadedList = attempt.uploaded ? [attempt.uploaded] : inlinedDocument ? [inlinedDocument] : [];
    const result = {
      ok: true,
      answer: streamed.answer,
      text: streamed.answer,
      citations: bag.citations,
      sources: bag.citations,
      images: bag.images,
      enrichments: bag.enrichments,
      enrichmentCounts: bag.enrichmentCounts,
      followups: bag.followups || [],
      followupAnswer,
      usage: bag.usage,
      thinking: bag.thinking ? bag.thinking.slice(0, 4000) : null,
      thinkingSummary: bag.thinkingSummary,
      entities: bag.entities,
      eventTypes: bag.types,
      researchQueries: bag.researchQueries,
      researchSteps: bag.researchSteps,
      attachments: uploadedList,
      attachmentCount: uploadedList.length,
      research: researchMode,
      researchMode: researchMode ? 'brave-leo-deep-research' : null,
      threadId: convId,
      conversationId: convId,
      symmetricKey: currentSymmetricKey,
      sessionKey: convId,
      url: askUrl,
      shareUrl: shareLink ? askUrl + '#' + currentSymmetricKey : null,
      origin: BRAVE_ORIGIN,
      timings: { ...timings, totalMs: Date.now() - started },
      elapsedMs: Date.now() - started,
    };
    bravePushEvent('stream', {
      lines: bag.lines,
      textLength: streamed.answer.length,
      citationCount: bag.citations.length,
      imageCount: bag.images.length,
      toolCount: bag.enrichments.length,
      research: researchMode,
      adoptedConversation: Boolean(streamed.xConversation),
    });
    braveLast = result;
    return result;
  } catch (err) {
    const partialText = err && err.bag && err.bag.text ? String(err.bag.text).trim() : '';
    const partialFields = partialText ? { partialText, detail: { partialText } } : {};
    if (braveStopRequested) {
      const result = { ok: false, error: 'Stopped', ...partialFields, elapsedMs: Date.now() - started };
      braveLast = result;
      return result;
    }
    if (timedOut) {
      const result = { ok: false, error: 'Brave Leo did not answer within ' + Math.round(timeoutMs / 1000) + 's.', code: 'timeout', ...partialFields, elapsedMs: Date.now() - started };
      braveLast = result;
      return result;
    }
    if (documentUploadAttempted && err && err.httpStatus === 400) {
      err.message = 'Brave Leo rejected the document upload (HTTP 400). Document upload is behind Brave\'s tapDocumentUpload experimental flag for this session; text documents are inlined automatically, so send binary documents as extracted text instead.';
      err.code = 'brave_document_disabled';
    }
    const result = {
      ok: false,
      error: braveErrorText(err),
      ...(err && err.code ? { code: String(err.code) } : {}),
      ...(err && err.code === 'brave_stall' ? partialFields : {}),
      elapsedMs: Date.now() - started,
    };
    bravePushEvent('error', { message: result.error, code: result.code || null });
    braveLast = result;
    return result;
  } finally {
    if (timer) clearTimeout(timer);
    braveAbort = null;
    braveBusy = false;
    braveStopRequested = false;
    braveCurrent = null;
    const idleResolve = braveIdleResolve;
    braveIdleResolve = null;
    braveIdlePromise = Promise.resolve();
    if (idleResolve) idleResolve();
  }
}

async function braveStop() {
  const wasRunning = braveBusy;
  braveQueueGeneration += 1;
  braveStopRequested = true;
  if (braveAbort) braveAbort.abort(new Error('Stopped'));
  return { ok: true, stopped: wasRunning };
}

async function braveCookieSummary() {
  try {
    if (!korsanBrowser.cookies?.getAll) return { available: false, count: null, names: [], sessionInitialized: null };
    const cookies = await korsanBrowser.cookies.getAll({ url: BRAVE_ORIGIN });
    const names = cookies.map((cookie) => cookie.name).sort();
    return { available: true, count: cookies.length, names, sessionInitialized: cookies.length > 0 };
  } catch {
    return { available: false, count: null, names: [], sessionInitialized: null };
  }
}

function braveNormalizeSerpItem(item, vertical) {
  let url = typeof item.url === 'string' ? item.url : item.properties && typeof item.properties.url === 'string' ? item.properties.url : '';
  if (url.startsWith('/')) url = BRAVE_ORIGIN + url;
  const title = item.title || item.name || item.full_title || url;
  const snippet = item.description || item.snippet || '';
  return {
    title: String(title),
    url,
    ...(snippet ? { snippet: braveStripTags(String(snippet)).slice(0, 400) } : {}),
    ...(item.thumbnail && typeof item.thumbnail.src === 'string' ? { thumbnail: item.thumbnail.src } : {}),
    ...(Array.isArray(item.extra_snippets) && item.extra_snippets.length ? { extraSnippets: item.extra_snippets.slice(0, 5).map((snippet) => braveStripTags(String(snippet)).slice(0, 300)) } : {}),
    ...(item.age ? { age: String(item.age) } : {}),
    ...(item.source ? { source: String(item.source && item.source.name ? item.source.name : item.source) } : {}),
    kind: vertical,
  };
}

function braveFindSerpResults(merged, vertical) {
  const candidates = [];
  const push = (arr) => { if (Array.isArray(arr) && arr.length) candidates.push(arr); };
  if (vertical === 'news') {
    push(merged.response?.news?.results);
    push(merged.body?.response?.news?.results);
  } else if (vertical === 'web') {
    push(merged.body?.response?.web?.results);
    push(merged.response?.web?.results);
  } else {
    push(merged.body?.response?.results);
    push(merged.response?.results);
  }
  if (candidates.length) return candidates[0];
  // Generic fallback for Brave markup changes: first array of url-bearing
  // objects anywhere in the decoded payload (skipping settings/i18n trees).
  let found = null;
  const seen = new Set();
  const walk = (obj, depth) => {
    if (found || depth > 7 || obj === null || typeof obj !== 'object' || seen.has(obj)) return;
    seen.add(obj);
    if (Array.isArray(obj)) {
      const first = obj[0];
      if (first && typeof first === 'object' && (first.url || first.title || first.name || (first.properties && first.properties.url))) {
        found = obj;
        return;
      }
      obj.slice(0, 4).forEach((item) => walk(item, depth + 1));
      return;
    }
    for (const [key, value] of Object.entries(obj)) {
      if (key === 'i18n' || key === 'userAgent' || key === 'flags') continue;
      walk(value, depth + 1);
      if (found) return;
    }
  };
  walk(merged, 0);
  return found || [];
}

async function braveSearch({ query, vertical = 'web', count = 20, freshness = null, country = null, safesearch = null, offset = 0, extraSnippets = false } = {}) {
  const text = String(query || '').trim();
  if (!text) return { ok: false, error: 'Query is empty' };
  const kind = String(vertical || 'web').toLowerCase();
  if (!['web', 'news', 'images', 'videos'].includes(kind)) {
    return { ok: false, error: 'vertical must be web, news, images, or videos', code: 'protocol' };
  }
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Brave search timeout')), 60000);
  try {
    const routeName = kind === 'web' ? 'search' : kind;
    const params = new URLSearchParams({
      q: text,
      source: kind,
      'x-sveltekit-invalidated': '11',
    });
    // The SERP __data route honors Brave's tf time-filter parameter
    // (verified live: freshness= is ignored, tf=pw/pm/py/pd works).
    if (freshness && freshness !== 'at') params.set('tf', String(freshness));
    if (country) params.set('country', String(country).toLowerCase());
    if (safesearch) params.set('safesearch', String(safesearch));
    if (Number(offset) > 0) params.set('offset', String(Math.min(9, Math.trunc(Number(offset)) || 0)));
    if (extraSnippets === true) params.set('extra_snippets', 'true');
    const path = '/' + routeName + '/__data.json?' + params.toString();
    const merged = await braveFetchDataJson(path, controller.signal);
    const limit = Math.min(50, Math.max(1, Number(count) || 20));
    const results = braveFindSerpResults(merged, kind)
      .map((item) => braveNormalizeSerpItem(item, kind))
      .filter((item) => item.url && item.title)
      .slice(0, limit);
    return {
      ok: true,
      query: text,
      vertical: kind,
      results,
      url: BRAVE_ORIGIN + '/' + kind + '?q=' + encodeURIComponent(text),
      elapsedMs: Date.now() - started,
    };
  } catch (err) {
    return {
      ok: false,
      error: braveErrorText(err),
      ...(err && err.code ? { code: String(err.code) } : {}),
      elapsedMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function braveSerpVersionProbe() {
  if (braveSerpVersion) return braveSerpVersion;
  try {
    // Public CDN asset with ACAO:* — credentialed reads are CORS-blocked.
    const response = await braveFetch(BRAVE_CDN_ORIGIN + '/serp/v3/_app/version.json', { accept: 'application/json', credentials: 'omit' });
    const text = await response.text();
    try {
      const parsed = JSON.parse(text);
      braveSerpVersion = String(parsed.version || text).slice(0, 100);
    } catch {
      braveSerpVersion = text.trim().slice(0, 100);
    }
  } catch {
    braveSerpVersion = null;
  }
  return braveSerpVersion;
}

async function braveProbe() {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Brave probe timeout')), 30000);
  try {
    const pageData = await braveFetchPageData('health check', controller.signal);
    return {
      ok: true,
      engineBuild: BRAVE_ENGINE_BUILD,
      at: Date.now(),
      elapsedMs: Date.now() - started,
      country: braveLastPageData?.country ?? null,
      paid: braveLastPageData?.paid ?? null,
      documentUploadEnabled: braveDocumentUpload,
      experimentalFlags: braveLastPageData?.experimentalFlags ?? null,
      hasToken: Boolean(pageData.token),
      dnrInstalled: braveDnrState,
      serpVersion: await braveSerpVersionProbe(),
      sessionCookies: await braveCookieSummary(),
    };
  } catch (err) {
    return {
      ok: false,
      error: braveErrorText(err),
      ...(err && err.code ? { code: String(err.code) } : {}),
      engineBuild: BRAVE_ENGINE_BUILD,
      dnrInstalled: braveDnrState,
      documentUploadEnabled: braveDocumentUpload,
      lastPageData: braveLastPageData,
      elapsedMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function braveDiagnostics() {
  return {
    ok: true,
    engineBuild: BRAVE_ENGINE_BUILD,
    origin: BRAVE_ORIGIN,
    dnrInstalled: braveDnrState,
    documentUploadEnabled: braveDocumentUpload,
    busy: braveBusy,
    sessions: braveSessions.size,
    lastPageData: braveLastPageData,
    serpVersion: braveSerpVersion,
    lastError: braveLast && braveLast.ok === false ? braveLast.error : null,
    lastEvents: braveLastEvents.slice(-10),
    current: braveCurrent ? { threadId: braveCurrent.threadId || null, started: braveCurrent.started } : null,
  };
}

async function braveUnblock({ url = null } = {}) {
  try {
    if (!korsanBrowser.tabs?.query || !korsanBrowser.tabs?.reload) {
      return { ok: false, error: 'The tabs API is unavailable in this browser.', code: 'extension' };
    }
    const tabs = await korsanBrowser.tabs.query({ url: 'https://search.brave.com/ask*' });
    let target = null;
    if (url) target = tabs.find((tab) => tab.url === url) || null;
    target = target || tabs.find((tab) => tab.active) || tabs[0] || null;
    if (!target || target.id === undefined || target.id === null) {
      return {
        ok: false,
        error: 'No open Brave Ask tab found. Open ' + BRAVE_ORIGIN + '/ask in this browser first, complete the browser check there, then retry.',
        code: 'brave_no_tab',
      };
    }
    await korsanBrowser.tabs.reload(target.id);
    return { ok: true, opened: target.url || null, tabId: target.id, message: 'Reloaded the Brave Ask tab so its browser check can run there.' };
  } catch (err) {
    return { ok: false, error: braveErrorText(err) };
  }
}

async function braveThreads() {
  const imported = await braveStorageGet(BRAVE_IMPORT_STORAGE_KEY);
  const keys = await braveStorageGet(BRAVE_KEY_STORAGE_KEY);
  const byId = new Map();
  const list = imported && Array.isArray(imported.conversations) ? imported.conversations : [];
  for (const item of list) {
    if (!item || !item.id) continue;
    const id = String(item.id);
    byId.set(id, {
      id,
      query: String(item.query || ''),
      ts: typeof item.ts === 'number' ? item.ts : null,
      hasKey: Boolean(keys && typeof keys === 'object' && keys[id]),
    });
  }
  if (keys && typeof keys === 'object') {
    for (const id of Object.keys(keys)) {
      if (!byId.has(id)) byId.set(id, { id, query: '', ts: null, hasKey: true });
    }
  }
  return {
    ok: true,
    threads: [...byId.values()].sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 100),
  };
}

async function braveStatus() {
  return {
    mode: 'api',
    engineBuild: BRAVE_ENGINE_BUILD,
    origin: BRAVE_ORIGIN,
    surface: 'Brave Leo (Ask Brave)',
    // Brave Search has no Leo login of its own; the session is the browser
    // profile's Brave Search cookies. Cookie names (never values) tell
    // whether a Brave Search session was ever initialized in this profile.
    loggedIn: null,
    paid: braveLastPageData?.paid ?? null,
    country: braveLastPageData?.country ?? null,
    documentUploadEnabled: braveDocumentUpload,
    dnrInstalled: braveDnrState,
    serpVersion: braveSerpVersion,
    tokenTotals: { ...braveTokenTotals },
    unknownEventTypes: braveLast && braveLast.eventTypes
      ? Object.keys(braveLast.eventTypes).filter((type) => !BRAVE_KNOWN_EVENT_TYPES.has(type) && !type.startsWith('augment_with_'))
      : [],
    sessionCookies: await braveCookieSummary(),
    busy: braveBusy,
    last: bravePublicLast(braveLast),
    lastPatch: braveLastPatch,
    lastEvents: braveLastEvents,
    sessions: braveSessions.size,
    current: braveCurrent ? { threadId: braveCurrent.threadId || null, started: braveCurrent.started } : null,
  };
}

self.BraveEngine = {
  ask: braveAsk,
  status: braveStatus,
  stop: braveStop,
  unblock: braveUnblock,
  diagnostics: braveDiagnostics,
  probe: braveProbe,
  threads: braveThreads,
  search: braveSearch,
};
