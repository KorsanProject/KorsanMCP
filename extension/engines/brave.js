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
 * Document uploads sit behind Brave's tapDocumentUpload experimental flag;
 * when the flag is off for this session the engine fails with a clear error
 * instead of forwarding Brave's generic HTTP 400 page.
 */

const BRAVE_ENGINE_BUILD = 'brave-leo-1';
const BRAVE_ORIGIN = 'https://search.brave.com';
const BRAVE_DNR_RULE_IDS = [501];
const BRAVE_MAX_RAW_EVENTS = 60;
const BRAVE_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const BRAVE_IMAGE_MAX_DIMENSION = 1000;
const BRAVE_THUMBNAIL_MAX_DIMENSION = 256;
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
let braveDocumentUpload = null;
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
  if (!korsanBrowser.declarativeNetRequest) return;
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
  } catch {
    // Headers can still be offered through fetch(); Brave may reject the
    // extension origin, which surfaces as a normal HTTP error below.
    braveDnrInstalled = false;
  }
}

async function braveFetch(url, { method = 'GET', body = null, signal = null, accept = '*/*', contentType = null, referer = BRAVE_ORIGIN + '/ask' } = {}) {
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
    credentials: 'include',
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

async function braveFetchPageData(query, signal) {
  const url = BRAVE_ORIGIN + '/ask/__data.json?q=' + encodeURIComponent(query) + '&x-sveltekit-invalidated=11';
  const response = await braveFetch(url, { signal, accept: '*/*' });
  const text = await response.text();
  if (!response.ok) throw braveHttpError(response.status, text);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Brave Leo returned a non-JSON page-data response (HTTP ' + response.status + ').');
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
  if (!Object.keys(merged).length) throw new Error('Brave Leo page data had no settings node.');
  if (merged.experimentalFlags && typeof merged.experimentalFlags === 'object') {
    braveDocumentUpload = merged.experimentalFlags.tapDocumentUpload === true;
  }
  return merged;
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

async function braveNewConversation(query, { symmetricKey, research, pageData, signal }) {
  if (!pageData || !pageData.token) {
    throw new Error('Brave Leo did not return a signed search token for this question. Open ' + BRAVE_ORIGIN + '/ask in the bridge browser, load a question there once, then retry.');
  }
  const params = braveBuildParams(pageData);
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
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mimeType || 'application/octet-stream' }));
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
        if (braveIsHttpUrl(item.url)) braveAddCitation(bag, { title: item.title || item.name, url: item.url, snippet: item.description || item.snippet });
        const imageUrl = typeof item.img === 'string' ? item.img
          : typeof item.image === 'string' ? item.image
          : item.thumbnail && typeof item.thumbnail.src === 'string' ? item.thumbnail.src
          : typeof item.src === 'string' ? item.src
          : null;
        if (imageUrl && (key === 'images' || item.img || item.thumbnail)) {
          braveAddImage(bag, { url: imageUrl, alt: item.title || item.alt || '', kind: 'enrichment-image' });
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
    types: {},
    lines: 0,
  };
}

function braveHandleEvent(ev, bag) {
  if (!ev || typeof ev !== 'object') return;
  const type = String(ev.type || '');
  bag.types[type] = (bag.types[type] || 0) + 1;
  if (type === 'text_delta' && typeof ev.delta === 'string') bag.text += ev.delta;
  else if (type === 'thinking_summary' && ev.summary) bag.thinkingSummary = String(ev.summary);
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

async function braveStreamTurn({ conversationId, symmetricKey, query, params, research, signal, formData }) {
  const bag = braveNewBag();
  const streamParams = new URLSearchParams(params);
  if (research) streamParams.set('enable_research', 'true');
  const isMultimodal = Boolean(formData);
  const url = BRAVE_ORIGIN + (isMultimodal ? '/api/tap/v1/stream_multimodal?' : '/api/tap/v1/stream?') + streamParams.toString();
  const referer = BRAVE_ORIGIN + '/ask?q=' + encodeURIComponent(query) + '&conversation=' + encodeURIComponent(conversationId);
  const response = await braveFetch(url, {
    method: 'POST',
    signal,
    accept: 'application/json',
    contentType: isMultimodal ? null : 'application/json',
    referer,
    body: isMultimodal ? formData : JSON.stringify({ id: conversationId, query, symmetric_key: symmetricKey, is_edit: false }),
  });
  if (!response.ok || !response.body) {
    const bodyText = await response.text().catch(() => '');
    throw braveHttpError(response.status || 0, bodyText);
  }
  const xConversation = response.headers.get('x-conversation');
  const pendingTools = [];
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const handleLine = (line) => {
    const trimmed = String(line || '').trim();
    if (!trimmed) return;
    let ev;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      return;
    }
    bag.lines += 1;
    braveHandleEvent(ev, bag);
    if (ev && typeof ev === 'object' && ev.tool_use && !ev.service_response) {
      pendingTools.push(braveRunTool(ev.tool_use, {
        symmetricKey,
        liveConversation: xConversation || conversationId,
        signal,
        bag,
      }));
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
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
  await Promise.allSettled(pendingTools);
  if (bag.error && !bag.text) throw new Error('Brave Leo stream error: ' + bag.error);
  let answer = bag.text;
  if (bag.entities.length && answer.includes('****')) {
    let entityIndex = 0;
    answer = answer.replaceAll('****', () => (entityIndex < bag.entities.length ? bag.entities[entityIndex++].name : '**'));
  }
  return { bag, answer: answer.trim(), xConversation: xConversation ? String(xConversation) : null };
}

function bravePublicLast(result) {
  if (!result) return null;
  const { symmetricKey, ...rest } = result;
  return { ...rest, hasSymmetricKey: Boolean(symmetricKey) };
}

async function braveAsk({ prompt, threadId = null, conversationId = null, symmetricKey = null, timeoutMs = null, attachments = [], research = false, deepSearch = false } = {}) {
  const text = String(prompt || '').trim();
  const attachmentList = Array.isArray(attachments) ? attachments.filter(Boolean) : attachments ? [attachments] : [];
  if (!text && !attachmentList.length) return { ok: false, error: 'Prompt is empty' };
  if (braveBusy) return { ok: false, error: 'A Brave Leo query is already running' };
  if (attachmentList.length > 1) {
    return { ok: false, error: 'Brave Leo accepts one image or one document per turn. Send a single attachment.', code: 'attachments' };
  }

  braveBusy = true;
  braveStopRequested = false;
  const started = Date.now();
  const controller = new AbortController();
  braveAbort = controller;
  let timer = null;
  let timedOut = false;
  const researchMode = Boolean(research || deepSearch);
  const key = threadId ? String(threadId) : conversationId ? String(conversationId) : null;
  braveCurrent = { threadId: key, started };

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
    if (key && !session) {
      return {
        ok: false,
        code: 'protocol',
        error: 'Brave Leo thread ' + key + ' has no stored symmetric key in this extension session. Start a new korsan_web thread with provider brave instead of continuing it.',
        elapsedMs: Date.now() - started,
      };
    }
    const followUp = Boolean(session);

    const attachment = attachmentList[0] || null;
    const attachmentMime = attachment ? String(attachment.mimeType || attachment.mime || '').toLowerCase() : '';
    const isImage = Boolean(attachment && attachmentMime.startsWith('image/'));
    const attachmentBytes = attachment ? braveAttachmentBytes(attachment) : null;
    if (attachment && !attachmentBytes.length) throw new Error('Attachment is empty: ' + braveSafeFileName(attachment, 'attachment'));
    if (isImage && attachmentBytes.length > BRAVE_MAX_IMAGE_BYTES) {
      throw new Error('Brave Leo image uploads are limited to 10 MB (the web UI limit): ' + braveSafeFileName(attachment, 'image'));
    }

    // Fresh page data carries the settings, the single-use token for a new
    // conversation, and the document-upload flag. A resumed thread can fall
    // back to its stored settings if this fetch fails for a non-auth reason.
    let pageData = null;
    try {
      pageData = await braveFetchPageData(text || 'image', controller.signal);
    } catch (err) {
      if (followUp && session.settings && !(err && err.code === 'brave_challenge')) {
        pageData = { ...session.settings };
      } else {
        throw err;
      }
    }
    if (braveStopRequested) return { ok: false, error: 'Stopped', elapsedMs: Date.now() - started };

    if (attachment && !isImage && pageData && pageData.experimentalFlags && pageData.experimentalFlags.tapDocumentUpload === false) {
      return {
        ok: false,
        code: 'brave_document_disabled',
        error: 'Brave Leo document upload is disabled for this session (experimental flag tapDocumentUpload is off, so Brave rejects document_file with HTTP 400). Enable document upload on search.brave.com/ask for this profile, or send the content as text or as an image instead.',
        elapsedMs: Date.now() - started,
      };
    }

    let currentSymmetricKey = session ? session.symmetricKey : null;
    let currentParams = braveBuildParams(pageData);
    let currentId = session ? session.conversationId : null;
    if (!currentId) {
      currentSymmetricKey = await braveNewSymmetricKey();
      currentId = await braveNewConversation(text, {
        symmetricKey: currentSymmetricKey,
        research: researchMode,
        pageData,
        signal: controller.signal,
      });
    }
    if (braveStopRequested) return { ok: false, error: 'Stopped', elapsedMs: Date.now() - started };

    const buildForm = async () => {
      const form = new FormData();
      form.append('id', currentId);
      form.append('query', text);
      form.append('symmetric_key', currentSymmetricKey);
      form.append('is_edit', 'false');
      let uploaded = null;
      if (attachment && isImage) {
        const imageJpeg = await braveConvertImageToJpeg(attachmentBytes, attachmentMime, BRAVE_IMAGE_MAX_DIMENSION, 0.92);
        const thumbnailJpeg = await braveConvertImageToJpeg(attachmentBytes, attachmentMime, BRAVE_THUMBNAIL_MAX_DIMENSION, 0.85);
        form.append('image_file', new Blob([imageJpeg], { type: 'image/jpeg' }), 'image.jpg');
        form.append('thumbnail_file', new Blob([thumbnailJpeg], { type: 'image/jpeg' }), 'thumbnail.jpg');
        uploaded = { name: braveSafeFileName(attachment, 'image'), mimeType: attachmentMime, size: attachmentBytes.length, kind: 'image' };
      } else if (attachment) {
        form.append('document_file', new Blob([attachmentBytes], { type: attachmentMime || 'application/octet-stream' }), braveSafeFileName(attachment, 'document'));
        uploaded = { name: braveSafeFileName(attachment, 'document'), mimeType: attachmentMime || 'application/octet-stream', size: attachmentBytes.length, kind: 'document' };
      }
      return { form, uploaded };
    };

    let attempt = await buildForm();
    let streamed;
    try {
      streamed = await braveStreamTurn({
        conversationId: currentId,
        symmetricKey: currentSymmetricKey,
        query: text,
        params: currentParams,
        research: researchMode,
        signal: controller.signal,
        formData: attachment ? attempt.form : null,
      });
    } catch (err) {
      // The web UI treats a 404 stream as an expired conversation and starts
      // a fresh one with the same question. Do the same once for follow-ups.
      if (!(followUp && err && err.httpStatus === 404)) throw err;
      currentSymmetricKey = await braveNewSymmetricKey();
      currentId = await braveNewConversation(text, {
        symmetricKey: currentSymmetricKey,
        research: researchMode,
        pageData,
        signal: controller.signal,
      });
      attempt = await buildForm();
      streamed = await braveStreamTurn({
        conversationId: currentId,
        symmetricKey: currentSymmetricKey,
        query: text,
        params: currentParams,
        research: researchMode,
        signal: controller.signal,
        formData: attachment ? attempt.form : null,
      });
    }
    if (braveStopRequested) return { ok: false, error: 'Stopped', elapsedMs: Date.now() - started };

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

    const bag = streamed.bag;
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
      usage: bag.usage,
      thinkingSummary: bag.thinkingSummary,
      attachments: attempt.uploaded ? [attempt.uploaded] : [],
      attachmentCount: attempt.uploaded ? 1 : 0,
      research: researchMode,
      researchMode: researchMode ? 'brave-leo-deep-research' : null,
      threadId: convId,
      conversationId: convId,
      symmetricKey: currentSymmetricKey,
      sessionKey: convId,
      url: BRAVE_ORIGIN + '/ask?q=' + encodeURIComponent(text) + '&conversation=' + encodeURIComponent(convId),
      origin: BRAVE_ORIGIN,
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
    if (braveStopRequested) {
      const result = { ok: false, error: 'Stopped', elapsedMs: Date.now() - started };
      braveLast = result;
      return result;
    }
    if (timedOut) {
      const result = { ok: false, error: 'Brave Leo did not answer within ' + Math.round(timeoutMs / 1000) + 's.', code: 'timeout', elapsedMs: Date.now() - started };
      braveLast = result;
      return result;
    }
    if (attachmentList.length && err && err.httpStatus === 400 && attachmentList[0] && !String(attachmentList[0].mimeType || attachmentList[0].mime || '').toLowerCase().startsWith('image/')) {
      err.message = 'Brave Leo rejected the document upload (HTTP 400). Document upload is behind Brave\'s tapDocumentUpload experimental flag for this session; enable it on search.brave.com/ask or send the content as text instead.';
      err.code = 'brave_document_disabled';
    }
    const result = {
      ok: false,
      error: braveErrorText(err),
      ...(err && err.code ? { code: String(err.code) } : {}),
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
  }
}

async function braveStop() {
  const wasRunning = braveBusy;
  braveStopRequested = true;
  if (braveAbort) braveAbort.abort(new Error('Stopped'));
  return { ok: true, stopped: wasRunning };
}

async function braveStatus() {
  return {
    mode: 'api',
    engineBuild: BRAVE_ENGINE_BUILD,
    origin: BRAVE_ORIGIN,
    surface: 'Brave Leo (Ask Brave)',
    // Brave Search has no Leo login of its own; the session is the browser
    // profile's Brave Search cookies. No stable probe is used.
    loggedIn: null,
    documentUploadEnabled: braveDocumentUpload,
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
};
