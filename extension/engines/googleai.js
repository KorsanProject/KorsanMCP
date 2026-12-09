/* Google AI engine.
 *
 * Uses the signed-in Google session in this Chrome profile. No tab is created,
 * reused, or required. No cookies are exported or written by this extension.
 *
 * Verified request shape from Google AI Mode web traffic + supplied HAR:
 *   GET /search?q=...&udm=50&aep=107&sclient=gws-wiz-modeless...
 *   GET /async/folif?ei=...&yv=3&udm=50&hl=...&stkp=...&cs=...&csuir=...
 *       &elrc=...&q=...&category=search-202&async=_fmt:adl,_xsrf:...
 *   POST /wizrpcui/_/WizRpcUi/data/batchexecute?rpcids=...&source-path=/search...
 *
 * Google AI Mode answers are HTML fragments (`_fmt:adl`), not stable JSON.
 * This engine preserves raw HTML, extracts best-effort text/citations, updates
 * `mstk`/thread/token state, and never invents answer text. The supplied HAR
 * did not include response bodies; exact answer-region parsing is defensive.
 */

const GOOGLEAI_ENGINE_BUILD = 'googleai-ai-mode-1';
const GOOGLEAI_ORIGIN = 'https://www.google.com';
const GOOGLEAI_HOST = 'www.google.com';
const GOOGLEAI_API_BASE = `${GOOGLEAI_ORIGIN}/async`;
const GOOGLEAI_UDM = '50';
const GOOGLEAI_ASYNC_FMT = '_fmt:adl';
const GOOGLEAI_MAX_RAW_EVENTS = 60;
const GOOGLEAI_LENS_ORIGIN = 'https://lensfrontend-pa.clients6.google.com';
const GOOGLEAI_LENS_CRUPLOAD = `${GOOGLEAI_LENS_ORIGIN}/v1/crupload`;
const GOOGLEAI_MAX_ATTACHMENTS = 5;
const GOOGLEAI_MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const GOOGLEAI_MAX_ATTACHMENT_TOTAL_BYTES = 50 * 1024 * 1024;
const GOOGLEAI_LINK = /<a(?=[\s>])((?:"[^"]*"|'[^']*'|[^"'<>])*)>([\s\S]*?)<\/a\s*>/gi;

let googleAiBusy = false;
let googleAiStopRequested = false;
let googleAiAbort = null;
let googleAiLast = null;
let googleAiLastPatch = null;
let googleAiLastEvents = [];
let googleAiCurrent = null;
let googleAiSessions = new Map();

function googleAiUuid() {
  return crypto.randomUUID();
}

function googleAiLanguage(override = null) {
  const raw = override || (typeof korsanBrowser !== 'undefined' && korsanBrowser.i18n && korsanBrowser.i18n.getUILanguage && korsanBrowser.i18n.getUILanguage()) || 'en';
  return String(raw || 'en').replace('_', '-');
}

function googleAiErrorText(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') return value.message || value.error || value.code || JSON.stringify(value);
  return String(value || 'Unknown Google AI error');
}

function googleAiSafeDecode(value) {
  if (value === null || value === undefined) return '';
  try {
    return decodeURIComponent(String(value));
  } catch {
    return String(value);
  }
}

function googleAiDecodeHtmlEntities(text) {
  const named = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", '#34': '"',
    laquo: '«', raquo: '»', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  };
  return String(text || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, entity) => {
    const key = entity.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(named, key)) return named[key];
    if (key.startsWith('#x')) {
      const code = parseInt(key.slice(2), 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (key.startsWith('#')) {
      const code = parseInt(key.slice(1), 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return match;
  });
}

function googleAiEscapeRegex(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function googleAiHtmlAttr(html, attr) {
  const re = new RegExp(`(?:^|\\s)${googleAiEscapeRegex(attr)}\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = String(html || '').match(re);
  if (!match) return '';
  return googleAiDecodeHtmlEntities(match[1] ?? match[2] ?? match[3] ?? '').trim();
}

function googleAiInlineToken(html, names) {
  for (const name of names) {
    const escaped = googleAiEscapeRegex(name);
    const patterns = [
      new RegExp(`["']${escaped}["']\\s*:\\s*["']([^"']+)["']`, 'i'),
      new RegExp(`["']${escaped}["']\\s*:\\s*([0-9]+)`, 'i'),
      new RegExp(`\\b${escaped}\\s*=\\s*["']([^"']+)["']`, 'i'),
    ];
    for (const re of patterns) {
      const match = String(html || '').match(re);
      if (match && match[1]) return googleAiDecodeHtmlEntities(match[1]).trim();
    }
  }
  return '';
}

function googleAiExtractAsyncXsrf(html) {
  const asyncAttr = googleAiHtmlAttr(html, 'async') || googleAiInlineToken(html, ['async']);
  const source = asyncAttr || String(html || '');
  const match = source.match(/_xsrf:([^,&"'\s]+)/i) || source.match(/_xsrf%3A([^,&"'\s]+)/i);
  return match ? googleAiSafeDecode(googleAiDecodeHtmlEntities(match[1])).trim() : '';
}

function googleAiStripTags(html) {
  return googleAiDecodeHtmlEntities(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function googleAiHtmlToText(html) {
  let out = String(html || '');
  out = out.replace(/<br\b[^>]*>/gi, '\n');
  out = out.replace(/<(img|input)\b[^>]*>/gi, ' ');
  out = out.replace(/<\/(p|div|section|article|header|footer|tr|li|ul|ol|h[1-6])>/gi, '\n');
  out = out.replace(/<li\b[^>]*>/gi, '\n- ');
  out = out.replace(/<h[1-6]\b[^>]*>/gi, '\n\n');
  out = out.replace(/<(td|th)\b[^>]*>/gi, ' ');
  out = out.replace(/<\/(td|th)>/gi, ' | ');
  out = out.replace(/<[^>]+>/g, ' ');
  out = googleAiDecodeHtmlEntities(out);
  return out
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .filter((line, index, lines) => line || (lines[index - 1] && lines[index + 1]))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function googleAiRemoveUiNoise(text) {
  const noise = /^(copy|copy link|share|good response|bad response|thumbs up|thumbs down|helpful|not helpful|related links|opens in new tab|in new tab|n sites|\d+\s+sites?|more|show more|show less|follow-ups?|follow up|regenerate|stop|search|close|copying code|copied|在新标签页中打开|相关链接|复制|分享|好的回答|不好的回答|\d+\s*个网站)$/i;
  return text
    .split('\n')
    .filter((line) => !noise.test(line.trim()))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function googleAiVisibleMarkup(html) {
  return String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/gi, ' ');
}

function googleAiRemoveControls(html) {
  const tags = /<(\/?)([a-z][\w:-]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^"'<>])*)>/gi;
  const voidTags = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;
  const parts = [];
  let cursor = 0;
  let control = null;

  // Source cards can appear between answer paragraphs. Remove a whole card
  // only after finding its closing tag, including any nested tags of its type.
  for (const match of html.matchAll(tags)) {
    const closing = match[1] === '/';
    const name = match[2].toLowerCase();
    const attrs = match[3];
    const selfClosing = voidTags.test(name) || /\/\s*$/.test(attrs);
    let start = match.index;

    if (control) {
      if (name !== control.name) continue;
      if (!closing) {
        if (!selfClosing) control.depth += 1;
        continue;
      }
      control.depth -= 1;
      if (control.depth > 0) continue;
      start = control.start;
      control = null;
    } else {
      if (closing) continue;
      const isControl = name === 'button'
        || googleAiHtmlAttr(attrs, 'data-type') === 'hovc'
        || /^\d+\s+sites?$/i.test(googleAiHtmlAttr(attrs, 'aria-label'))
        || /(?:^|\s)(?:N6Axvb|vIWmYe|zckduc)(?:\s|$)/.test(googleAiHtmlAttr(attrs, 'class'));
      if (!isControl) continue;
      if (!selfClosing) {
        control = { name, start, depth: 1 };
        continue;
      }
    }

    parts.push(html.slice(cursor, start), ' ');
    cursor = match.index + match[0].length;
  }
  parts.push(html.slice(cursor));
  return parts.join('');
}

function googleAiUnwrapGoogleUrl(href, baseUrl = GOOGLEAI_ORIGIN) {
  if (!href) return '';
  let url;
  try {
    url = new URL(href, baseUrl);
  } catch {
    return '';
  }
  if ((url.hostname === 'google.com' || url.hostname.endsWith('.google.com'))
    && (url.pathname === '/url' || url.pathname === '/goto')) {
    const target = url.searchParams.get('q') || url.searchParams.get('url') || '';
    if (target) {
      try {
        return new URL(target, baseUrl).toString();
      } catch {
        return target;
      }
    }
  }
  return url.toString();
}

function googleAiCitationUrl(attrs) {
  const href = googleAiHtmlAttr(attrs, 'href') || googleAiHtmlAttr(attrs, 'data-href');
  if (!href || href.startsWith('#')) return '';
  try {
    const url = new URL(googleAiUnwrapGoogleUrl(href));
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return '';
    if (/^(?:www\.)?google\.com$/i.test(url.hostname)
      && /^\/(?:search|setprefs|accounts|webhp|support|policies|intl|about)(?:\/|$)/i.test(url.pathname)) return '';
    if (/^(?:accounts|support|policies)\.google\.com$/i.test(url.hostname)) return '';
    return url.href;
  } catch {
    return '';
  }
}

function googleAiExtractCitations(html) {
  const out = [];
  const seen = new Set();
  for (const match of html.matchAll(GOOGLEAI_LINK)) {
    const attrs = match[1] || '';
    const url = googleAiCitationUrl(attrs);
    if (!url || seen.has(url)) continue;
    const title = googleAiStripTags(match[2]) || googleAiHtmlAttr(attrs, 'aria-label') || googleAiHtmlAttr(attrs, 'title') || url;
    seen.add(url);
    out.push({ title, url });
  }
  return out;
}

function googleAiExtractAnswerText(html, citations) {
  const positions = new Map(citations.map(({ url }, index) => [url, index + 1]));
  const answer = googleAiRemoveControls(html).replace(GOOGLEAI_LINK, (anchor, attrs, label) => {
    const position = positions.get(googleAiCitationUrl(attrs));
    return position ? label + ' [' + position + ']' : anchor;
  });
  return googleAiRemoveUiNoise(googleAiHtmlToText(answer));
}

function googleAiImageKind(url, alt = '') {
  const value = `${url} ${alt}`.toLowerCase();
  if (url.startsWith('data:image/')) return 'inline';
  if (value.includes('lens.usercontent.google.com/banana')) return 'generated';
  if (value.includes('lens.usercontent.google.com/image')) return 'uploaded';
  if (value.includes('favicon') || value.includes('faviconv2')) return 'favicon';
  if (value.includes('encrypted-tbn')) return 'source-thumbnail';
  if (value.includes('gstatic.com/images')) return 'icon';
  return 'image';
}

function googleAiExtractImages(html) {
  const out = [];
  const seen = new Set();
  const source = String(html || '');
  const candidates = [];
  const imgRe = /<img\b([^>]*)>/gi;
  let match;
  while ((match = imgRe.exec(source))) {
    const attrs = match[1] || '';
    candidates.push({
      attrs,
      alt: googleAiHtmlAttr(attrs, 'alt') || googleAiHtmlAttr(attrs, 'aria-label') || googleAiHtmlAttr(attrs, 'title') || '',
      width: Number(googleAiHtmlAttr(attrs, 'width')) || null,
      height: Number(googleAiHtmlAttr(attrs, 'height')) || null,
    });
  }
  // CSS background images and explicit data image attributes used by Google AI Mode.
  const urlRe = /(?:url\(\s*["']?|(?:data-image-url|data-image|data-src|data-url)\s*=\s*["'])([^)"'\s]+)(?:["']?\s*\)|["'])/gi;
  while ((match = urlRe.exec(source))) {
    candidates.push({ attrs: `src="${googleAiDecodeHtmlEntities(match[1])}"`, alt: '', width: null, height: null });
  }
  for (const item of candidates) {
    const attrs = item.attrs || '';
    let raw = googleAiHtmlAttr(attrs, 'src') || googleAiHtmlAttr(attrs, 'data-src') || googleAiHtmlAttr(attrs, 'data-image-url') || googleAiHtmlAttr(attrs, 'data-image') || googleAiHtmlAttr(attrs, 'data-url') || '';
    if (!raw) {
      const srcset = googleAiHtmlAttr(attrs, 'srcset') || googleAiHtmlAttr(attrs, 'data-srcset') || '';
      raw = srcset.split(',').map((part) => part.trim().split(/\s+/)[0]).filter(Boolean).pop() || '';
    }
    if (!raw) continue;
    let url = raw;
    if (!raw.startsWith('data:image/')) url = googleAiUnwrapGoogleUrl(raw, GOOGLEAI_ORIGIN);
    if (!url || seen.has(url)) continue;
    if (url.startsWith('blob:')) continue;
    seen.add(url);
    out.push({
      url,
      alt: item.alt || '',
      kind: googleAiImageKind(url, item.alt || ''),
      width: item.width,
      height: item.height,
    });
  }
  return out;
}

function googleAiPushEvent(type, payload = {}) {
  const event = { type, at: Date.now(), ...payload };
  googleAiLastPatch = event;
  googleAiLastEvents.push(event);
  if (googleAiLastEvents.length > GOOGLEAI_MAX_RAW_EVENTS) googleAiLastEvents.splice(0, googleAiLastEvents.length - GOOGLEAI_MAX_RAW_EVENTS);
}

function googleAiHeaders({ accept = '*/*', contentType = null, referer = `${GOOGLEAI_ORIGIN}/`, origin = null, secFetchSite = 'same-origin' } = {}) {
  const headers = {
    accept,
    'accept-language': 'en-US,en;q=0.9',
    'sec-fetch-site': secFetchSite,
    'sec-fetch-mode': 'cors',
    'sec-fetch-dest': 'empty',
    'x-same-domain': '1',
  };
  if (referer) headers.referer = referer;
  if (origin) headers.origin = origin;
  if (contentType) headers['content-type'] = contentType;
  return headers;
}

async function googleAiFetch(url, { method = 'GET', body = null, signal = null, accept = '*/*', contentType = null, referer = `${GOOGLEAI_ORIGIN}/`, origin = null, secFetchSite = 'same-origin' } = {}) {
  const response = await fetch(url, {
    method,
    headers: googleAiHeaders({ accept, contentType, referer, origin, secFetchSite }),
    body: body === null ? undefined : body,
    credentials: 'include',
    signal,
    redirect: 'follow',
    cache: 'no-store',
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Google HTTP ${response.status}: ${text.slice(0, 180)}`);
  return { text, response };
}

function googleAiBlockedReason(html, url = '') {
  const text = String(html || '');
  const href = String(url || '');
  if (/\/sorry\//i.test(href)) return 'blocked:sorry-url';
  if (/emsg=SG_REL|["']emsg["']\s*:\s*["']SG_REL["']|\bSG_REL\b/i.test(text)) return 'soft_block';
  const blockedPatterns = [
    ['unusual-traffic', /unusual traffic|detected unusual traffic|systems have detected unusual traffic/i],
    ['automated-requests', /automated requests from your computer network/i],
    ['type-characters', /type the characters you see below/i],
  ];
  for (const [name, re] of blockedPatterns) if (re.test(text)) return `blocked:${name}`;
  if (/accounts\.google\.com\/(ServiceLogin|signin\/v2\/identifier)/i.test(href)) return 'cookie_expired:redirect';
  if (/Sign in to continue|You need to sign in|You’re not signed in|You're not signed in|登录以继续|登录 Google 以继续/i.test(text)) return 'cookie_expired';
  return null;
}

function googleAiParseTokens(html, sourceUrl) {
  const base = new URL(sourceUrl || GOOGLEAI_ORIGIN, GOOGLEAI_ORIGIN);
  const query = base.searchParams;
  const blockedReason = googleAiBlockedReason(html, sourceUrl);
  const xsrfFolif =
    googleAiHtmlAttr(html, 'data-xsrf-folif-token') ||
    googleAiInlineToken(html, ['xsrf_folif', 'xsrfFolif', 'xsrf_folif_token', 'XsrfFolif']) ||
    googleAiExtractAsyncXsrf(html) ||
    '';
  const ei =
    googleAiHtmlAttr(html, 'data-ei') ||
    googleAiInlineToken(html, ['ei', 'eventId', 'event_id']) ||
    query.get('ei') ||
    '';
  const stkp =
    googleAiHtmlAttr(html, 'data-stkp') ||
    googleAiInlineToken(html, ['stkp']) ||
    query.get('stkp') ||
    '0';
  const elrc =
    googleAiHtmlAttr(html, 'data-elrc') ||
    googleAiHtmlAttr(html, 'data-ce-elrc') ||
    googleAiInlineToken(html, ['elrc']) ||
    query.get('elrc') ||
    '';
  const mstk =
    googleAiHtmlAttr(html, 'data-mstk') ||
    googleAiInlineToken(html, ['mstk']) ||
    query.get('mstk') ||
    '';
  const threadId =
    googleAiHtmlAttr(html, 'data-session-thread-id') ||
    googleAiHtmlAttr(html, 'data-thread-id') ||
    googleAiInlineToken(html, ['thread_id', 'threadId', 'session_thread_id']) ||
    '';
  return {
    blockedReason,
    xsrfFolif: googleAiSafeDecode(xsrfFolif),
    ei,
    stkp,
    elrc,
    mstk,
    threadId,
    ved: googleAiHtmlAttr(html, 'data-ved') || query.get('ved') || '',
    srtst: googleAiHtmlAttr(html, 'data-srtst') || query.get('srtst') || '',
    cs: query.get('cs') || '1',
    csuir: query.get('csuir') || '0',
    category: query.get('category') || 'search-202',
    garc: googleAiHtmlAttr(html, 'data-garc') || googleAiInlineToken(html, ['garc']) || '',
    xsrfFolwr: googleAiHtmlAttr(html, 'data-xsrf-folwr-token') || '',
    gsessionid: query.get('gsessionid') || googleAiHtmlAttr(html, 'data-gsessionid') || googleAiInlineToken(html, ['gsessionid', 'search_session_id', 'server_session_id']) || '',
    vsrid: query.get('vsrid') || googleAiHtmlAttr(html, 'data-vsrid') || googleAiInlineToken(html, ['vsrid', 'encoded_request_id']) || '',
    lnsMode: query.get('lns_mode') || googleAiHtmlAttr(html, 'data-lns-mode') || '',
    amc: query.get('amc') || '',
    vit: query.get('vit') || '',
  };
}

async function googleAiBootstrap(query, { hl, signal } = {}) {
  const params = new URLSearchParams({
    q: query,
    udm: GOOGLEAI_UDM,
    hl,
    aep: '107',
    sclient: 'gws-wiz-modeless',
  });
  const url = `${GOOGLEAI_ORIGIN}/search?${params.toString()}`;
  const { text, response } = await googleAiFetch(url, {
    signal,
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    referer: `${GOOGLEAI_ORIGIN}/`,
  });
  const tokens = googleAiParseTokens(text, response.url || url);
  googleAiPushEvent('bootstrap', {
    urlPath: new URL(response.url || url).pathname,
    status: response.status,
    bytes: text.length,
    hasXsrfFolif: Boolean(tokens.xsrfFolif),
    hasEi: Boolean(tokens.ei),
    hasElrc: Boolean(tokens.elrc),
    hasMstk: Boolean(tokens.mstk),
    blockedReason: tokens.blockedReason,
  });
  return { html: text, url: response.url || url, tokens };
}

function googleAiFolifUrl(query, tokens, { hl, followUp = false, mstk = null, cs = null, csuir = null } = {}) {
  const params = new URLSearchParams({
    ei: tokens.ei || '',
    yv: '3',
    udm: GOOGLEAI_UDM,
    hl,
    stkp: tokens.stkp || '0',
    cs: cs || tokens.cs || '1',
    csuir: csuir || tokens.csuir || '0',
    elrc: tokens.elrc || '',
    q: query,
    category: tokens.category || 'search-202',
    aep: '107',
    sclient: 'gws-wiz-modeless',
  });
  if (tokens.ved) params.set('ved', tokens.ved);
  if (tokens.srtst && !followUp) params.set('srtst', tokens.srtst);
  if (tokens.lnsMode) params.set('lns_mode', tokens.lnsMode);
  if (tokens.amc) params.set('amc', tokens.amc);
  if (tokens.vsrid) params.set('vsrid', tokens.vsrid);
  if (tokens.gsessionid) params.set('gsessionid', tokens.gsessionid);
  if (tokens.vit) params.set('vit', tokens.vit);
  if (followUp) {
    params.set('mstk', mstk || tokens.mstk || '');
    params.set('csui', '3');
    params.set('cs', cs || '0');
  }
  const xsrf = encodeURIComponent(tokens.xsrfFolif || '');
  const asyncValue = `${GOOGLEAI_ASYNC_FMT},_xsrf:${xsrf}`;
  return `${GOOGLEAI_API_BASE}/folif?${params.toString()}&async=${asyncValue}`;
}

function googleAiMergeTokens(previous, next) {
  return {
    ...previous,
    ...Object.fromEntries(Object.entries(next || {}).filter(([, value]) => value !== '' && value !== null && value !== undefined)),
  };
}

/* Minimal protobuf writer for Google Lens `LensOverlayServerRequest`.
 * Verified schema: Chromium `third_party/lens_server_proto/lens_overlay_server.proto`,
 * `lens_overlay_service_deps.proto`, `lens_overlay_image_data.proto`,
 * `lens_overlay_request_id.proto`, `lens_overlay_request_type.proto`.
 * Supplied updated HAR verifies POST /v1/crupload + application/x-protobuf.
 */
function googleAiProtoVarint(value) {
  let v = typeof value === 'bigint' ? value : BigInt(Math.max(0, Math.trunc(Number(value) || 0)));
  const bytes = [];
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v !== 0n) byte |= 0x80;
    bytes.push(byte);
  } while (v !== 0n);
  return Uint8Array.from(bytes);
}

function googleAiProtoConcat(parts) {
  const list = parts.filter(Boolean);
  const length = list.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of list) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function googleAiProtoKey(field, wire) {
  return googleAiProtoVarint((field << 3) | wire);
}

function googleAiProtoVarintField(field, value) {
  return googleAiProtoConcat([googleAiProtoKey(field, 0), googleAiProtoVarint(value)]);
}

function googleAiProtoBytesField(field, value) {
  const bytes = value instanceof Uint8Array ? value : new TextEncoder().encode(String(value || ''));
  return googleAiProtoConcat([googleAiProtoKey(field, 2), googleAiProtoVarint(bytes.length), bytes]);
}

function googleAiProtoStringField(field, value) {
  if (value === null || value === undefined || value === '') return new Uint8Array(0);
  return googleAiProtoBytesField(field, String(value));
}

function googleAiBase64ToBytes(base64) {
  const value = String(base64 || '');
  let normalized = value.includes(',') ? value.slice(value.indexOf(',') + 1) : value;
  normalized = normalized.replace(/-/g, '+').replace(/_/g, '/');
  normalized += '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function googleAiBase64Url(bytes) {
  let binary = '';
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  for (let i = 0; i < data.length; i += 1) binary += String.fromCharCode(data[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function googleAiRandomBytes(length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function googleAiRandomBigInt64() {
  const bytes = googleAiRandomBytes(8);
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value;
}

async function googleAiImageDimensions(bytes, mimeType) {
  // Chrome MV3 service worker has createImageBitmap. No page/tab/canvas needed.
  try {
    if (typeof createImageBitmap === 'function' && typeof Blob !== 'undefined') {
      const bitmap = await createImageBitmap(new Blob([bytes], { type: mimeType || 'image/png' }));
      const width = bitmap.width;
      const height = bitmap.height;
      if (bitmap.close) bitmap.close();
      return { width, height };
    }
  } catch {
    // Fall through to lightweight parser.
  }
  try {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    // PNG
    if (data.length >= 24 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
      const width = (data[16] << 24) | (data[17] << 16) | (data[18] << 8) | data[19];
      const height = (data[20] << 24) | (data[21] << 16) | (data[22] << 8) | data[23];
      return { width, height };
    }
    // GIF
    if (data.length >= 10 && data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46) {
      return { width: data[6] | (data[7] << 8), height: data[8] | (data[9] << 8) };
    }
    // BMP
    if (data.length >= 26 && data[0] === 0x42 && data[1] === 0x4d) {
      const width = data[18] | (data[19] << 8) | (data[20] << 16) | (data[21] << 24);
      const height = data[22] | (data[23] << 8) | (data[24] << 16) | (data[25] << 24);
      return { width, height };
    }
    // JPEG SOF
    if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < data.length) {
        if (data[offset] !== 0xff) { offset += 1; continue; }
        const marker = data[offset + 1];
        const len = (data[offset + 2] << 8) | data[offset + 3];
        if (len < 2) break;
        if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
          return { width: (data[offset + 7] << 8) | data[offset + 8], height: (data[offset + 5] << 8) | data[offset + 6] };
        }
        offset += 2 + len;
      }
    }
  } catch {
    // Unknown image size; Google may still infer it. Do not invent dimensions.
  }
  return { width: 0, height: 0 };
}

function googleAiAttachmentBytes(attachment) {
  if (attachment.bytes instanceof Uint8Array) return attachment.bytes;
  if (attachment.bytes instanceof ArrayBuffer) return new Uint8Array(attachment.bytes);
  if (attachment.data instanceof Uint8Array) return attachment.data;
  if (attachment.data instanceof ArrayBuffer) return new Uint8Array(attachment.data);
  if (typeof attachment.bytes === 'string') return googleAiBase64ToBytes(attachment.bytes);
  if (typeof attachment.data === 'string') return googleAiBase64ToBytes(attachment.data);
  if (typeof attachment.base64 === 'string') return googleAiBase64ToBytes(attachment.base64);
  return new Uint8Array(0);
}

async function googleAiUploadAttachment(attachment, { hl = 'en', signal = null, gsessionid = null, vsrid = null } = {}) {
  const name = String(attachment.name || attachment.filename || 'attachment').slice(0, 255);
  const mimeType = String(attachment.mimeType || attachment.mime || 'application/octet-stream').toLowerCase();
  const bytes = googleAiAttachmentBytes(attachment);
  if (!bytes.length) throw new Error(`Attachment is empty: ${name}`);
  if (bytes.length > GOOGLEAI_MAX_ATTACHMENT_BYTES) throw new Error(`Attachment exceeds ${GOOGLEAI_MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB: ${name}`);
  const isImage = mimeType.startsWith('image/');
  const dimensions = isImage ? await googleAiImageDimensions(bytes, mimeType) : { width: 0, height: 0 };
  const analyticsId = googleAiRandomBytes(16);
  const timeUsec = BigInt(Date.now()) * 1000n;
  const mediaType = isImage ? 0 : 6; // MEDIA_TYPE_DEFAULT_IMAGE vs MEDIA_TYPE_RAW_FILE
  const requestId = googleAiProtoConcat([
    googleAiProtoVarintField(1, googleAiRandomBigInt64()), // uuid
    googleAiProtoVarintField(2, 1), // sequence_id
    googleAiProtoVarintField(3, 1), // image_sequence_id
    googleAiProtoBytesField(4, analyticsId), // analytics_id
    googleAiProtoVarintField(7, timeUsec), // time_usec
    googleAiProtoVarintField(10, mediaType), // media_type
    googleAiProtoVarintField(12, BigInt(Date.now())), // context_id
    isImage ? new Uint8Array(0) : googleAiProtoStringField(13, mimeType), // mime_type for raw file
  ]);
  const requestContext = googleAiProtoConcat([
    googleAiProtoBytesField(3, requestId), // request_id
    googleAiProtoBytesField(4, new Uint8Array(0)), // client_context (empty optional message)
  ]);
  const imageMetadata = googleAiProtoConcat([
    googleAiProtoVarintField(1, dimensions.width || 0),
    googleAiProtoVarintField(2, dimensions.height || 0),
    googleAiProtoStringField(7, name), // file_name
  ]);
  const imageData = googleAiProtoConcat([
    googleAiProtoBytesField(1, googleAiProtoBytesField(1, bytes)), // ImagePayload.image_bytes
    googleAiProtoBytesField(3, imageMetadata), // image_metadata
  ]);
  const payload = googleAiProtoConcat([
    googleAiProtoVarintField(6, isImage ? 0 : (mimeType === 'application/pdf' ? 1 : 0)), // RequestType
    // Non-image `Content`; image bytes stay in image_data per current Chromium schema.
    isImage ? new Uint8Array(0) : googleAiProtoBytesField(10, googleAiProtoConcat([
      googleAiProtoVarintField(1, mimeType === 'application/pdf' ? 1 : 0),
      googleAiProtoBytesField(2, bytes),
      googleAiProtoVarintField(3, 0),
    ])),
  ]);
  const objectsRequest = googleAiProtoConcat([
    googleAiProtoBytesField(1, requestContext),
    isImage ? googleAiProtoBytesField(3, imageData) : new Uint8Array(0),
    googleAiProtoBytesField(4, payload),
    googleAiProtoVarintField(6, 1), // process_image_async
  ]);
  const serverRequest = googleAiProtoConcat([
    googleAiProtoBytesField(1, objectsRequest),
    googleAiProtoVarintField(6, 1), // has_lens_intent
    googleAiProtoVarintField(7, 1), // process_image_for_aim
  ]);
  const session = gsessionid || `googleai-${googleAiRandomBytes(24).reduce((s, b) => s + b.toString(16).padStart(2, '0'), '')}`;
  const params = new URLSearchParams({ gsessionid: session });
  params.set('hl', hl);
  const { text, response } = await googleAiFetch(`${GOOGLEAI_LENS_CRUPLOAD}?${params.toString()}`, {
    method: 'POST',
    body: serverRequest,
    signal,
    accept: '*/*',
    contentType: 'application/x-protobuf',
    referer: `${GOOGLEAI_ORIGIN}/`,
    origin: GOOGLEAI_ORIGIN,
    secFetchSite: 'same-site',
  });
  // Parse optional server fields defensively; never require response bodies.
  let outGsessionid = session;
  let outVsrid = vsrid || googleAiBase64Url(requestId);
  try {
    const json = JSON.parse(text);
    outGsessionid = googleAiInlineToken(JSON.stringify(json), ['gsessionid', 'search_session_id', 'server_session_id']) || outGsessionid;
    outVsrid = googleAiInlineToken(JSON.stringify(json), ['vsrid', 'encoded_request_id']) || outVsrid;
  } catch {
    outGsessionid = googleAiInlineToken(text, ['gsessionid', 'search_session_id', 'server_session_id']) || outGsessionid;
    outVsrid = googleAiInlineToken(text, ['vsrid', 'encoded_request_id']) || outVsrid;
  }
  googleAiPushEvent('attachment_upload', { name, mimeType, bytes: bytes.length, isImage, width: dimensions.width || null, height: dimensions.height || null, status: response.status });
  return {
    name,
    mimeType,
    size: bytes.length,
    isImage,
    kind: isImage ? 'image' : 'raw-file',
    gsessionid: outGsessionid,
    vsrid: outVsrid,
    lnsMode: isImage ? 'cvst' : null,
    vit: isImage ? 'img' : null,
  };
}

async function googleAiAsk({ prompt, threadId = null, conversationId = null, mstk = null, timeoutMs = null, hl = null, attachments = [], research = false, deepSearch = false, includeHtml = true } = {}) {
  const text = String(prompt || '').trim();
  if (!text) return { ok: false, error: 'Prompt is empty' };
  if (googleAiBusy) return { ok: false, error: 'A Google AI query is already running' };

  googleAiBusy = true;
  googleAiStopRequested = false;
  const started = Date.now();
  const controller = new AbortController();
  googleAiAbort = controller;
  let timer = null;
  let timedOut = false;
  const language = googleAiLanguage(hl);
  const key = threadId ? String(threadId) : conversationId ? String(conversationId) : null;
  googleAiCurrent = { threadId: key, started };

  try {
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error('Google AI timeout'));
      }, timeoutMs);
    }

    const savedSession = key && googleAiSessions.has(key) ? googleAiSessions.get(key) : null;
    const followUp = Boolean(key && (savedSession || mstk));
    let session = savedSession || null;

    if (!followUp) {
      const bootstrap = await googleAiBootstrap(text, { hl: language, signal: controller.signal });
      if (googleAiStopRequested) return { ok: false, error: 'Stopped', elapsedMs: Date.now() - started };
      if (bootstrap.tokens.blockedReason) {
        const html = bootstrap.html || '';
        const lower = html.toLowerCase();
        const m = /sorry\/index|unusual traffic|automated requests|type the characters you see below|captcha|recaptcha|sign in to continue|you need to sign in|you’re not signed in|you're not signed in|servicelogin|signin\/v2/.exec(lower);
        const idx = m ? m.index : -1;
        const snippet = (idx >= 0
          ? googleAiStripTags(html.slice(Math.max(0, idx - 120), idx + 260))
          : googleAiStripTags(html)
        ).slice(0, 260).replace(/\s+/g, ' ').trim();
        throw new Error(`Google AI Mode blocked or logged out: ${bootstrap.tokens.blockedReason} | url=${bootstrap.url} | snippet=${snippet}`);
      }
      session = {
        threadId: bootstrap.tokens.threadId || null,
        tokens: bootstrap.tokens,
        hl: language,
        originalQuery: text,
      };
    }

    const attachmentList = Array.isArray(attachments) ? attachments.filter(Boolean) : attachments ? [attachments] : [];
    if (attachmentList.length > GOOGLEAI_MAX_ATTACHMENTS) throw new Error(`googleai_ask accepts at most ${GOOGLEAI_MAX_ATTACHMENTS} attachments.`);
    let attachmentTotalBytes = 0;
    for (const attachment of attachmentList) {
      const size = googleAiAttachmentBytes(attachment).length;
      if (size > GOOGLEAI_MAX_ATTACHMENT_BYTES) throw new Error(`Attachment exceeds ${GOOGLEAI_MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB.`);
      attachmentTotalBytes += size;
    }
    if (attachmentTotalBytes > GOOGLEAI_MAX_ATTACHMENT_TOTAL_BYTES) throw new Error(`Attachments exceed ${GOOGLEAI_MAX_ATTACHMENT_TOTAL_BYTES / (1024 * 1024)} MB total.`);

    const savedTokens = session && session.tokens ? session.tokens : {};
    const uploadedAttachments = await Promise.all(attachmentList.map((attachment) => googleAiUploadAttachment(attachment, {
      hl: language,
      signal: controller.signal,
      gsessionid: savedTokens.gsessionid || null,
      vsrid: savedTokens.vsrid || null,
    })));
    const attachmentTokens = {};
    if (attachmentList.length) {
      attachmentTokens.amc = String(attachmentList.length);
      for (const attachment of uploadedAttachments) {
        if (attachment.gsessionid) attachmentTokens.gsessionid = attachment.gsessionid;
        if (attachment.vsrid) attachmentTokens.vsrid = attachment.vsrid;
        if (attachment.lnsMode) attachmentTokens.lnsMode = attachment.lnsMode;
        if (attachment.vit) attachmentTokens.vit = attachment.vit;
      }
    }

    const tokens = googleAiMergeTokens(savedTokens, { ...(mstk ? { mstk } : {}), ...attachmentTokens });
    const queryForFolif = text;
    const researchMode = Boolean(research || deepSearch);
    const url = googleAiFolifUrl(queryForFolif, tokens, {
      hl: language,
      followUp,
      mstk: mstk || tokens.mstk,
      cs: followUp ? '0' : tokens.cs || '1',
    });

    const { text: raw, response } = await googleAiFetch(url, {
      signal: controller.signal,
      accept: 'text/html, */*',
      referer: `${GOOGLEAI_ORIGIN}/search`,
      origin: GOOGLEAI_ORIGIN,
    });
    if (googleAiStopRequested) return { ok: false, error: 'Stopped', elapsedMs: Date.now() - started };

    const responseTokens = googleAiParseTokens(raw, response.url || url);
    const blockedReason = responseTokens.blockedReason || (googleAiBlockedReason(raw, response.url || url) || null);
    if (blockedReason) {
      const lower = raw.toLowerCase();
      const m = /sorry\/index|unusual traffic|automated requests|type the characters you see below|captcha|recaptcha|sign in to continue|you need to sign in|you’re not signed in|you're not signed in|servicelogin|signin\/v2/.exec(lower);
      const idx = m ? m.index : -1;
      const snippet = (idx >= 0
        ? googleAiStripTags(raw.slice(Math.max(0, idx - 120), idx + 260))
        : googleAiStripTags(raw)
      ).slice(0, 260).replace(/\s+/g, ' ').trim();
      throw new Error(`Google AI Mode blocked or logged out: ${blockedReason} | url=${(response.url || url)} | snippet=${snippet}`);
    }

    const mergedTokens = googleAiMergeTokens(tokens, responseTokens);
    const markup = googleAiVisibleMarkup(raw);
    const citations = googleAiExtractCitations(markup);
    const answer = googleAiExtractAnswerText(markup, citations);
    const images = googleAiExtractImages(raw);
    const outThreadId = responseTokens.threadId || tokens.threadId || (session && session.threadId) || key || null;
    const outMstk = responseTokens.mstk || mergedTokens.mstk || mstk || null;
    const sessionKey = outThreadId || key || `googleai-${googleAiUuid()}`;
    const nextSession = {
      threadId: outThreadId,
      mstk: outMstk,
      tokens: { ...mergedTokens, mstk: outMstk || mergedTokens.mstk || '' },
      hl: language,
      originalQuery: (session && session.originalQuery) || text,
    };
    googleAiSessions.set(sessionKey, nextSession);
    if (key && key !== sessionKey) googleAiSessions.set(key, nextSession);

    const result = {
      ok: true,
      answer,
      text: answer,
      answerSource: answer.trim() ? 'folif' : 'empty',
      answerHtml: includeHtml ? raw : null,
      citations,
      sources: citations,
      images,
      generatedImages: images.filter((image) => image.kind === 'generated'),
      attachments: uploadedAttachments,
      attachmentCount: uploadedAttachments.length,
      research: researchMode,
      researchMode: researchMode ? 'google-ai-mode-research-requested' : null,
      threadId: outThreadId,
      conversationId: outThreadId,
      mstk: outMstk,
      sessionKey,
      tokens: {
        ei: mergedTokens.ei || null,
        stkp: mergedTokens.stkp || null,
        elrc: mergedTokens.elrc || null,
        xsrfFolif: mergedTokens.xsrfFolif || null,
        ved: mergedTokens.ved || null,
        srtst: mergedTokens.srtst || null,
      gsessionid: mergedTokens.gsessionid || null,
      vsrid: mergedTokens.vsrid || null,
      lnsMode: mergedTokens.lnsMode || null,
      },
      url: googleAiScrubUrl(url),
      origin: GOOGLEAI_ORIGIN,
      udm: GOOGLEAI_UDM,
      hl: language,
      elapsedMs: Date.now() - started,
      blockedReason: null,
    };
    googleAiPushEvent('folif', {
      status: response.status,
      bytes: raw.length,
      answerLength: answer.length,
      citationCount: citations.length,
      imageCount: images.length,
      attachmentCount: uploadedAttachments.length,
      research: researchMode,
      hasMstk: Boolean(outMstk),
      hasThreadId: Boolean(outThreadId),
      answerSource: result.answerSource,
    });
    googleAiLast = result;
    return result;
  } catch (err) {
    if (googleAiStopRequested) {
      const result = { ok: false, error: 'Stopped', elapsedMs: Date.now() - started };
      googleAiLast = result;
      return result;
    }
    if (timedOut) {
      const result = { ok: false, error: `Google AI did not answer within ${Math.round(timeoutMs / 1000)}s.`, elapsedMs: Date.now() - started };
      googleAiLast = result;
      return result;
    }
    const result = { ok: false, error: googleAiErrorText(err), elapsedMs: Date.now() - started };
    googleAiPushEvent('error', { message: result.error });
    googleAiLast = result;
    return result;
  } finally {
    if (timer) clearTimeout(timer);
    googleAiAbort = null;
    googleAiBusy = false;
    googleAiStopRequested = false;
    googleAiCurrent = null;
  }
}

function googleAiBase64(bytes) {
  const chunks = [];
  const chunkSize = 32 * 1024;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));
  }
  return btoa(chunks.join(''));
}

async function googleAiFetchBinary(url, { signal = null, credentials = 'include' } = {}) {
  const response = await fetch(url, {
    headers: googleAiHeaders({ accept: 'image/*,*/*', secFetchSite: 'same-origin' }),
    credentials,
    signal,
    redirect: 'follow',
    cache: 'no-store',
  });
  const buffer = await response.arrayBuffer();
  if (!response.ok) throw new Error(`Google image HTTP ${response.status}`);
  return {
    bytes: new Uint8Array(buffer),
    mimeType: response.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream',
    url: response.url || url,
    size: buffer.byteLength,
  };
}

async function googleAiFetchImage({ url } = {}) {
  const value = String(url || '').trim();
  if (!value) return { ok: false, error: 'Image URL is empty' };
  try {
    if (/^data:image\//i.test(value)) {
      const comma = value.indexOf(',');
      if (comma < 0) return { ok: false, error: 'Invalid image data URL.' };
      const header = value.slice(0, comma);
      const payload = value.slice(comma + 1);
      const mimeType = header.slice(5).split(';')[0] || 'image/png';
      const bytes = /;base64$/i.test(header) ? googleAiBase64ToBytes(payload) : new TextEncoder().encode(decodeURIComponent(payload));
      if (bytes.length > GOOGLEAI_MAX_ATTACHMENT_BYTES) {
        return { ok: false, error: 'Image exceeds ' + GOOGLEAI_MAX_ATTACHMENT_BYTES / (1024 * 1024) + ' MB.', code: 'attachments' };
      }
      return { ok: true, mimeType, size: bytes.length, base64: googleAiBase64(bytes) };
    }
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { ok: false, error: 'Image URL must be http(s) or data:image' };
    const googleImageHost = /(^|\.)google\.com$/i.test(parsed.hostname) || /(^|\.)gstatic\.com$/i.test(parsed.hostname) || /(^|\.)googleusercontent\.com$/i.test(parsed.hostname);
    const image = await googleAiFetchBinary(parsed.toString(), { credentials: googleImageHost ? 'include' : 'omit' });
    if (!image.mimeType.startsWith('image/')) return { ok: false, error: `Not an image content type: ${image.mimeType}` };
    if (image.size > GOOGLEAI_MAX_ATTACHMENT_BYTES) return { ok: false, error: `Image exceeds ${GOOGLEAI_MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB.` };
    return { ok: true, url: image.url, mimeType: image.mimeType, size: image.size, base64: googleAiBase64(image.bytes) };
  } catch (err) {
    return { ok: false, error: googleAiErrorText(err) };
  }
}

async function googleAiStop() {
  const wasRunning = googleAiBusy;
  googleAiStopRequested = true;
  if (googleAiAbort) googleAiAbort.abort(new Error('Stopped'));
  return { ok: true, stopped: wasRunning };
}

function googleAiScrubUrl(value) {
  if (!value) return null;
  const url = String(value);
  return url
    .replace(/([?&]async=_fmt:adl,_xsrf:)[^&]*/i, '$1<redacted>')
    .replace(/([?&]mstk=)[^&]*/i, '$1<redacted>')
    .replace(/([?&]elrc=)[^&]*/i, '$1<redacted>')
    .replace(/([?&]gsessionid=)[^&]*/i, '$1<redacted>')
    .replace(/([?&]vsrid=)[^&]*/i, '$1<redacted>');
}

function googleAiPublicLast(result) {
  if (!result) return null;
  const { answerHtml, raw, tokens, mstk, url, attachments, ...rest } = result;
  const safeAttachments = Array.isArray(attachments)
    ? attachments.map((attachment) => {
      const { gsessionid, vsrid, ...safe } = attachment || {};
      return { ...safe, hasGsessionid: Boolean(gsessionid), hasVsrid: Boolean(vsrid) };
    })
    : attachments;
  return {
    ...rest,
    attachments: safeAttachments,
    url: googleAiScrubUrl(url),
    answerHtmlOmitted: Boolean(answerHtml || raw),
    hasMstk: Boolean(mstk),
    hasXsrfFolif: Boolean(tokens && tokens.xsrfFolif),
  };
}

async function googleAiStatus() {
  return {
    mode: 'api',
    engineBuild: GOOGLEAI_ENGINE_BUILD,
    origin: GOOGLEAI_ORIGIN,
    apiBase: GOOGLEAI_API_BASE,
    host: GOOGLEAI_HOST,
    surface: 'Google AI Mode',
    udm: GOOGLEAI_UDM,
    sclient: 'gws-wiz-modeless',
    // No stable Google login endpoint is used. Best-effort only; no secrets.
    loggedIn: null,
    authError: null,
    busy: googleAiBusy,
    last: googleAiPublicLast(googleAiLast),
    lastPatch: googleAiLastPatch,
    lastEvents: googleAiLastEvents,
    sessions: googleAiSessions.size,
    current: googleAiCurrent ? { threadId: googleAiCurrent.threadId || null, started: googleAiCurrent.started } : null,
  };
}

self.GoogleAiEngine = {
  ask: googleAiAsk,
  status: googleAiStatus,
  stop: googleAiStop,
  fetchImage: googleAiFetchImage,
};
