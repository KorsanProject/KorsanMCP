/* Hark web engine.
 *
 * Uses the signed-in hark.com session in this Chrome profile. No tab is created,
 * reused, or required. No cookies are exported or written by this extension.
 *
 * Verified API shape from Hark's web app:
 *   GET  /api/auth/get-session
 *   GET  /api/conversations/main?timezone=...
 *   POST /api/messages/send?cid=...
 *   POST /api/conversations/{conversationId}/viewed
 *   GET  /api/sync/conversation?conversationId=...&v=2&manager=...&mode=...&ids=1&beat=5
 *   POST /api/messages/pause-agent
 *   GET  /api/messages/history?conversationId=...&v=2   (answer fallback; best-effort)
 *
 * Sync events (Hark's own reducer shapes):
 *   { type: 'snapshot', data: { messages: {...} } }
 *   { seq, data: [ { op: 'entry_add', entry: 'message', id, value }, ... ] }
 *   { op: 'entry_add', entry: 'message', id, value }
 *   { op: 'message_add', messageId, value }
 *   { op: 'message_update', id|messageId, fields }
 *   { op: 'narration_update', id?, value }
 *   wrapped: { conversationId, event: <one of the above> }
 *
 * Answer extraction rules:
 *   - key messages by patch id, not just value.id
 *   - never clear an already-seen non-empty assistant content with empty content
 *   - preserve the last non-empty assistant content for each message
 *   - select only messages tied to the current request or its response id
 *   - merge narration_update instead of dropping it
 *   - do NOT finish on message_update.isStreaming=false when answer is still
 *     empty; wait for content, then fall back to GET /api/messages/history
 */

const HARK_ENGINE_BUILD = 'hark-await-final-2';
const HARK_ORIGIN = 'https://hark.com';
const HARK_API_BASE = `${HARK_ORIGIN}/api`;
const HARK_NO_MSG_MARKER = '^)!<NO_MSG>';

let harkBusy = false;
let harkStopRequested = false;
let harkAbort = null;
let harkCurrentConversationId = null;
let harkActiveEventSource = null;
let harkActiveFinish = null;

function harkTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function harkUuid() {
  return crypto.randomUUID();
}

function harkErrorText(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') return value.message || value.error || value.code || JSON.stringify(value);
  return String(value || 'Unknown Hark error');
}

function harkHeaders() {
  return {
    accept: 'application/json, text/plain, */*',
    'content-type': 'application/json',
    origin: HARK_ORIGIN,
    'x-hark-locale': 'en',
  };
}

async function harkFetchJson(url, { method = 'GET', body = null, signal = null } = {}) {
  const response = await fetch(url, {
    method,
    headers: harkHeaders(),
    body: body === null ? undefined : JSON.stringify(body),
    credentials: 'include',
    signal,
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    if (!response.ok) throw new Error(`Hark HTTP ${response.status}: ${text.slice(0, 180)}`);
    return null;
  }
  if (!response.ok) throw new Error(`Hark HTTP ${response.status}: ${harkErrorText(json) || text.slice(0, 180)}`);
  return json;
}

async function harkGetSession() {
  return harkFetchJson(`${HARK_API_BASE}/auth/get-session`);
}

async function harkMainConversation(timezone) {
  const json = await harkFetchJson(`${HARK_API_BASE}/conversations/main?${new URLSearchParams({ timezone }).toString()}`);
  const id = json && (json.conversationId || json.id || (json.conversation && json.conversation.id));
  if (!id) throw new Error(`Hark did not return a main conversation id: ${harkErrorText(json)}`);
  return String(id);
}

function harkMessageRole(message) {
  return message && message.role === 'assistant' ? 'assistant' : message && message.role;
}

function harkContentPartText(part) {
  if (part === null || part === undefined) return '';
  if (typeof part === 'string') return part;
  if (typeof part === 'number') return String(part);
  if (typeof part === 'object') {
    if (typeof part.text === 'string') return part.text;
    if (typeof part.content === 'string') return part.content;
    if (Array.isArray(part.content)) return part.content.map(harkContentPartText).join('');
    if (part.content && typeof part.content === 'object') return harkContentPartText(part.content);
    if (typeof part.value === 'string') return part.value;
    if (part.value && typeof part.value === 'object') return harkContentPartText(part.value);
  }
  return '';
}

function harkContentToText(content) {
  if (content === null || content === undefined) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(harkContentPartText).join('');
  if (typeof content === 'object') return harkContentPartText(content);
  return '';
}

function harkStripNoMsg(text) {
  const idx = String(text).indexOf(HARK_NO_MSG_MARKER);
  if (idx === -1) return String(text);
  return String(text).slice(0, idx).trimEnd();
}

/* Extract visible answer text from a message. Never invents text. */
function harkMessageContent(message) {
  if (!message) return '';
  let out = harkContentToText(message.content);
  if (!out.trim() && typeof message.text === 'string') out = message.text;
  if (!out.trim() && typeof message.answer === 'string') out = message.answer;
  return harkStripNoMsg(out);
}

function harkIsAssistant(message) {
  return harkMessageRole(message) === 'assistant';
}

/* ------------------------------------------------------------------ */
/* Answer fallback: read conversation history (best effort, verified   */
/* at runtime; never assumes a shape, never invents text).             */
/* ------------------------------------------------------------------ */

function harkHistoryMessages(json) {
  const out = [];
  const seen = new Set();
  function visit(node, depth) {
    if (!node || depth > 4) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;
    if (seen.has(node)) return;
    seen.add(node);
    // A message-like object?
    if ((node.role !== undefined || node.type !== undefined) && (node.content !== undefined || node.id !== undefined)) {
      out.push(node);
    }
    for (const key of ['messages', 'data', 'results', 'entries', 'items', 'history', 'log', 'nodes']) {
      if (node[key] !== undefined) visit(node[key], depth + 1);
    }
  }
  visit(json, 0);
  // Also handle object-keyed message maps.
  if (!out.length && json && typeof json === 'object' && !Array.isArray(json)) {
    for (const value of Object.values(json)) {
      if (value && typeof value === 'object' && (value.role !== undefined) && value.content !== undefined) out.push(value);
    }
  }
  return out;
}

function harkMessageId(message) {
  return String(message.id || message.messageId || message.message_id || '');
}

function harkMatchesRequest(message, requestId, responseIds) {
  if (!harkIsAssistant(message)) return false;
  return responseIds.includes(harkMessageId(message)) || Boolean(requestId && (
    String(message.triggeredByMessageId || '') === requestId ||
    (Array.isArray(message.answersMessageIds) && message.answersMessageIds.map(String).includes(requestId))
  ));
}

async function harkAnswerFromHistory(conversationId, requestId, responseIds, finalId, signal) {
  try {
    const json = await harkFetchJson(
      `${HARK_API_BASE}/messages/history?${new URLSearchParams({ conversationId: String(conversationId), v: '2' }).toString()}`,
      { signal },
    );
    const matching = harkHistoryMessages(json).filter((message) =>
      harkMatchesRequest(message, requestId, responseIds) &&
      (!finalId || harkMessageId(message) === finalId) &&
      harkMessageContent(message).trim(),
    );
    return matching.find(message => responseIds.includes(harkMessageId(message))) || matching.at(-1) || null;
  } catch {
    // Fallback is best-effort; the sync stream result stands.
  }
  return null;
}

function harkBase64ToUint8(base64) {
  const bin = atob(String(base64 || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function harkUploadAttachment(conversationId, attachment, signal) {
  const name = String((attachment && (attachment.name || attachment.filename)) || 'file').trim() || 'file';
  const mediaType = String((attachment && (attachment.media_type || attachment.mime || attachment.content_type)) || 'application/octet-stream').trim() || 'application/octet-stream';
  const bytesB64 = String((attachment && (attachment.bytes || attachment.base64 || attachment.data)) || '');
  if (!bytesB64) throw new Error(`Attachment "${name}" is missing file data.`);
  const bytes = harkBase64ToUint8(bytesB64);
  const size = Number(attachment && attachment.size) > 0 ? Number(attachment.size) : bytes.byteLength;

  const presign = await harkFetchJson(
    `${HARK_API_BASE}/files/upload/${encodeURIComponent(conversationId)}/presign`,
    { method: 'POST', body: { filename: name, content_type: mediaType, size }, signal },
  );
  if (!presign || typeof presign !== 'object') throw new Error(`Hark presign returned no data for "${name}".`);

  const attachmentId = String(presign.attachment_id || presign.attachmentId || presign.id || presign.file_id || presign.fileId || '').trim();
  const uploadUrl = String(presign.upload_url || presign.uploadUrl || presign.url || presign.presigned_url || presign.presignedUrl || '').trim();
  let s3Key = String(presign.s3_key || presign.s3Key || presign.key || '').trim();
  let path = String(presign.path || presign.file_path || presign.filePath || '').trim();

  if (!uploadUrl) throw new Error(`Hark presign did not return an upload URL for "${name}".`);

  const putResp = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': mediaType },
    body: bytes,
    signal,
  });
  if (!putResp.ok) {
    const t = await putResp.text().catch(() => '');
    throw new Error(`Hark file upload failed (${putResp.status}) for "${name}": ${t.slice(0, 180)}`);
  }

  if (attachmentId) {
    const finalizeBody = {};
    if (s3Key) finalizeBody.s3_key = s3Key;
    if (path) finalizeBody.path = path;
    const finalized = await harkFetchJson(
      `${HARK_API_BASE}/files/${encodeURIComponent(conversationId)}/${encodeURIComponent(attachmentId)}/finalize`,
      { method: 'POST', body: finalizeBody, signal },
    );
    if (finalized && typeof finalized === 'object') {
      s3Key = String(finalized.s3_key || finalized.s3Key || finalized.key || s3Key || '').trim();
      path = String(finalized.path || finalized.file_path || finalized.filePath || path || '').trim();
    }
  }

  return {
    attachment_id: attachmentId || undefined,
    name,
    media_type: mediaType,
    size,
    path: path || undefined,
    s3_key: s3Key || undefined,
    kind: 'file',
  };
}

async function harkUploadAttachments(conversationId, attachments, signal) {
  const list = Array.isArray(attachments) ? attachments.filter(Boolean) : [];
  if (!list.length) return [];
  const out = [];
  for (const item of list) {
    out.push(await harkUploadAttachment(conversationId, item, signal));
  }
  return out;
}

async function harkAsk({ prompt, conversationId = null, timeoutMs = null, attachments = [] } = {}) {
  const text = String(prompt || '').trim();
  if (!text) return { ok: false, error: 'Prompt is empty' };
  if (harkBusy) return { ok: false, error: 'A Hark query is already running' };

  harkBusy = true;
  harkStopRequested = false;
  const started = Date.now();
  const controller = new AbortController();
  harkAbort = controller;
  let eventSource = null;
  let timer = null;

  try {
    const session = await harkGetSession();
    const expectedUserId = session && session.user && session.user.id;
    if (!expectedUserId) throw new Error('Hark login is not valid in this Chrome profile. Sign in at https://hark.com/chat once, then retry.');

    const timezone = harkTimezone();
    const activeConversationId = conversationId ? String(conversationId) : await harkMainConversation(timezone);
    harkCurrentConversationId = activeConversationId;

    const idempotencyKey = harkUuid();
    const responseMessageId = harkUuid();
    const manager = harkUuid();
    const syncUrl = `${HARK_API_BASE}/sync/conversation?${new URLSearchParams({
      conversationId: activeConversationId,
      v: '2',
      manager,
      mode: 'in_tab',
      ids: '1',
      beat: '5',
      dial: 'initial',
    }).toString()}`;

    const messages = new Map();
    const requests = new Map();
    const preservedById = new Map(); // id -> last non-empty assistant content seen
    let narrationState = null;

    function rememberAssistant(id, message) {
      if (!harkIsAssistant(message)) return;
      const value = harkMessageContent(message);
      if (!value.trim()) return;
      preservedById.set(id, value);
    }

    function mergeMessage(id, message) {
      if (!message || typeof message !== 'object') return;
      const key = String(id || message.id || message.messageId || message.message_id || '');
      if (!key) return;
      const previous = messages.get(key) || {};
      const merged = { ...previous, ...message, id: key };
      // Never let an explicit empty content wipe previously seen non-empty content.
      if (
        Object.prototype.hasOwnProperty.call(message, 'content') &&
        harkContentToText(message.content).trim() === '' &&
        harkContentToText(previous.content).trim() !== ''
      ) {
        merged.content = previous.content;
      }
      // Keep transient narration; we merge it ourselves and don't need Hark's
      // isStreaming=false deletion. Answer preservation must survive cleanup.
      if (!Object.prototype.hasOwnProperty.call(message, 'narration') && previous.narration !== undefined) {
        merged.narration = previous.narration;
      }
      messages.set(key, merged);
      rememberAssistant(key, merged);
      return merged;
    }

    function mergeSnapshot(data) {
      if (!data || typeof data !== 'object') return;
      const list = data.messages || (data.projection && data.projection.messages) || [];
      const entries = Array.isArray(list)
        ? list.map((m) => [m && (m.id || m.messageId), m])
        : Object.entries(list);
      for (const [key, message] of entries) {
        if (!message || typeof message !== 'object') continue;
        const id = String(key || message.id || message.messageId || '');
        if (!id) continue;
        mergeMessage(id, message);
      }
      for (const [id, request] of Object.entries(data.requests || {})) {
        if (request && typeof request === 'object') requests.set(id, request);
      }
      if (data.narration && typeof data.narration === 'object') {
        narrationState = { ...(narrationState || {}), ...data.narration };
      }
    }

    function mergeNarration(patch) {
      const value = patch.value !== undefined ? patch.value : patch.fields;
      if (value && typeof value === 'object') {
        narrationState = { ...(narrationState || {}), ...value };
        // Also merge onto the referenced message when an id is present.
        const id = patch.id || patch.messageId || (value && value.messageId);
        if (id && messages.has(String(id))) {
          const prev = messages.get(String(id));
          const prevNarration = (prev.narration && typeof prev.narration === 'object') ? prev.narration : {};
          messages.set(String(id), { ...prev, narration: { ...prevNarration, ...value } });
        }
      } else if (value !== undefined) {
        narrationState = value;
      }
    }

    // Answer text is reconstructed from message entries + message_update patches.
    return await new Promise((resolve, reject) => {
      let finished = false;
      let sendAccepted = false;
      let sendMessageId = null;
      let sendAgentId = null;
      let sendPromise = null;
      let completeTimer = null;
      let completing = false;

      function cleanup() {
        if (timer) clearTimeout(timer);
        if (completeTimer) clearTimeout(completeTimer);
        if (eventSource) eventSource.close();
        if (harkActiveEventSource === eventSource) harkActiveEventSource = null;
        harkActiveFinish = null;
      }

      function finish(ok, payload) {
        if (finished) return;
        finished = true;
        cleanup();
        const result = { ok, ...payload };
        if (ok) resolve(result); else reject(new Error(payload.error || 'Hark did not return an answer.'));
      }

      harkActiveFinish = finish;

      // Which assistant message is the real answer holder? Hark opens an
      // `answersPerson: true` message (source `web`, jobStatus `running`) for
      // the final answer, while intermediate `send_bubble` messages are just
      // progress narration. Anchor completion to the answer holder so a
      // "Loading a browser..." bubble cannot end the turn early.
      function isPrimaryAssistant(message) {
        return message.answersPerson === true || message.source === 'web' || harkMessageId(message) === responseMessageId;
      }

      function cancelComplete() {
        if (completeTimer) {
          clearTimeout(completeTimer);
          completeTimer = null;
        }
      }

      function currentRequest() {
        const request = requests.get(sendMessageId);
        const finalId = request?.finalMessageId ? String(request.finalMessageId) : null;
        const responseIds = finalId ? [finalId, responseMessageId] : [responseMessageId];
        return {
          state: request?.state,
          finalId,
          responseIds,
          messages: [...messages.values()].filter(message => harkMatchesRequest(message, sendMessageId, responseIds)),
        };
      }

      function answerText(message) {
        return message ? harkMessageContent(message).trim() || preservedById.get(harkMessageId(message)) || '' : '';
      }

      async function complete() {
        if (finished || completing) return;
        completing = true;
        if (sendPromise) await sendPromise;
        if (finished) return;

        const request = currentRequest();
        const withText = request.messages.filter(message => answerText(message));
        let candidate = request.finalId
          ? withText.find(message => harkMessageId(message) === request.finalId)
          : withText.filter(isPrimaryAssistant).at(-1) || withText.at(-1);
        let answer = answerText(candidate);
        let answerSource = answer ? 'stream' : 'empty';
        if (!answer) {
          candidate = await harkAnswerFromHistory(
            activeConversationId, sendMessageId, request.responseIds, request.finalId, controller.signal,
          );
          if (candidate) {
            answer = harkMessageContent(candidate);
            answerSource = 'history';
          }
        }
        finish(true, {
          text: answer,
          answer,
          answerSource,
          conversationId: activeConversationId,
          messageId: sendMessageId,
          assistantMessageId: candidate ? harkMessageId(candidate) || null : null,
          agentId: candidate?.agentId || sendAgentId || null,
          url: HARK_ORIGIN + '/chat/' + encodeURIComponent(activeConversationId),
          elapsedMs: Date.now() - started,
          narration: narrationState || null,
          answered: Boolean(narrationState && narrationState.answered === true) || undefined,
        });
      }

      function scheduleComplete(ms) {
        if (completeTimer) clearTimeout(completeTimer);
        completeTimer = setTimeout(() => { completeTimer = null; complete(); }, ms);
      }

      function maybeComplete() {
        if (finished || completing || !sendAccepted) return;
        const request = currentRequest();
        const primary = request.messages.filter(isPrimaryAssistant);
        const primaryDone = primary.some((message) => answerText(message) &&
          (message.isStreaming === false || message.jobStatus === 'completed'));
        const answerReady = request.messages.some((message) => answerText(message) &&
          (!request.finalId || harkMessageId(message) === request.finalId));
        const requestFinished = ['completed', 'failed', 'cancelled', 'canceled'].includes(request.state);
        if (requestFinished || (primaryDone && answerReady)) {
          scheduleComplete(answerReady ? 120 : 800);
          return;
        }
        const runningPrimary = primary.some(
          (message) => message.jobStatus === 'running' || (message.isStreaming !== false && message.jobStatus !== 'completed'),
        );
        if (runningPrimary || narrationState?.working === true) {
          cancelComplete();
          return;
        }
        if (answerReady || request.messages.length) scheduleComplete(answerReady ? 1200 : 800);
      }

      function applyPatch(patch) {
        if (!patch || typeof patch !== 'object') return;
        // Unwrap { conversationId, event } / { event } envelopes.
        if (patch.event && typeof patch.event === 'object' && !patch.op && !patch.type) {
          applyPatch(patch.event);
          return;
        }

        if (patch.type === 'snapshot') {
          mergeSnapshot(patch.data);
          maybeComplete();
          return;
        }
        if (patch.type === 'patches') {
          for (const item of patch.data || []) applyPatch(item);
          return;
        }
        // Batched events: { seq, data: [patch, ...] } with no op of its own.
        if (!patch.op && Array.isArray(patch.data) && patch.type === undefined) {
          for (const item of patch.data) applyPatch(item);
          return;
        }

        if ((patch.op === 'entry_add' && patch.entry === 'message') || patch.op === 'message_add') {
          const value = patch.value || {};
          const id = String(patch.id || patch.messageId || value.id || value.messageId || '');
          mergeMessage(id, value);
          maybeComplete();
          return;
        }

        if (patch.op === 'message_update' && (patch.id || patch.messageId)) {
          const id = String(patch.id || patch.messageId);
          mergeMessage(id, patch.fields || {});
          maybeComplete();
          return;
        }

        if (patch.op === 'request_update') {
          const value = patch.value || {};
          const id = patch.id || value.messageId || value.id;
          if (id) {
            const key = String(id);
            requests.set(key, { ...requests.get(key), ...value });
            maybeComplete();
          }
          return;
        }

        if (patch.op === 'narration_update') {
          mergeNarration(patch);
          maybeComplete();
          return;
        }
      }

      eventSource = new EventSource(syncUrl, { withCredentials: true });
      harkActiveEventSource = eventSource;

      const onSyncData = (event) => {
        if (harkStopRequested) return;
        try {
          applyPatch(JSON.parse(event.data));
        } catch {
          // Ignore non-JSON keepalive frames.
        }
      };

      // Hark sends patch frames on the default (unnamed) SSE channel with a
      // `type` field inside; onmessage alone avoids processing frames twice.
      eventSource.onmessage = onSyncData;

      eventSource.onerror = () => {
        // Hark's realtime layer reconnects; do not treat a reconnect as a failed answer.
      };

      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(() => finish(false, { ok: false, error: `Hark did not answer within ${Math.round(timeoutMs / 1000)}s.` }), timeoutMs);
      }

      sendPromise = (async () => {
        const uploadedAttachments = await harkUploadAttachments(activeConversationId, attachments, controller.signal);
        if (harkStopRequested) {
          finish(false, { ok: false, error: 'Stopped' });
          return;
        }
        const body = {
          timezone,
          conversationId: activeConversationId,
          message: text,
          idempotencyKey,
          responseMessageId,
          expectedUserId,
        };
        if (uploadedAttachments.length) body.attachments = uploadedAttachments;
        const sendResponse = await harkFetchJson(`${HARK_API_BASE}/messages/send?${new URLSearchParams({ cid: activeConversationId }).toString()}`, {
          method: 'POST',
          signal: controller.signal,
          body,
        });
        sendMessageId = sendResponse?.messageId ? String(sendResponse.messageId) : null;
        sendAgentId = sendResponse && (sendResponse.agentId || null);
        sendAccepted = true;

        if (harkStopRequested) {
          finish(false, { ok: false, error: 'Stopped' });
          return;
        }

        maybeComplete();
        harkFetchJson(`${HARK_API_BASE}/conversations/${encodeURIComponent(activeConversationId)}/viewed`, {
          method: 'POST',
          body: null,
          signal: controller.signal,
        }).catch(() => {});
      })().catch((err) => {
        finish(false, { ok: false, error: harkErrorText(err) });
      });
    });
  } catch (err) {
    if (harkStopRequested) return { ok: false, error: 'Stopped', elapsedMs: Date.now() - started };
    return { ok: false, error: harkErrorText(err), elapsedMs: Date.now() - started };
  } finally {
    if (timer) clearTimeout(timer);
    if (eventSource) eventSource.close();
    if (harkActiveEventSource === eventSource) harkActiveEventSource = null;
    harkActiveFinish = null;
    harkAbort = null;
    harkBusy = false;
    harkStopRequested = false;
    harkCurrentConversationId = null;
  }
}

async function harkStop() {
  const wasRunning = harkBusy;
  harkStopRequested = true;
  if (harkAbort) harkAbort.abort(new Error('Stopped'));
  if (harkActiveEventSource) harkActiveEventSource.close();
  if (harkActiveFinish) harkActiveFinish(false, { ok: false, error: 'Stopped' });

  const conversationId = harkCurrentConversationId;
  if (conversationId) {
    try {
      await harkFetchJson(`${HARK_API_BASE}/messages/pause-agent`, {
        method: 'POST',
        body: { conversationId },
      });
    } catch {
      // Stop is best-effort; local stream teardown already happened.
    }
  }

  return { ok: true, stopped: wasRunning };
}

async function harkStatus() {
  let loggedIn = false;
  let authError = null;
  try {
    const json = await harkGetSession();
    loggedIn = Boolean(json && json.user && json.session);
  } catch (err) {
    authError = harkErrorText(err);
  }

  return {
    mode: 'api',
    engineBuild: HARK_ENGINE_BUILD,
    origin: HARK_ORIGIN,
    apiBase: HARK_API_BASE,
    loggedIn,
    authError,
    busy: harkBusy,
  };
}

self.HarkEngine = {
  ask: harkAsk,
  status: harkStatus,
  stop: harkStop,
};
