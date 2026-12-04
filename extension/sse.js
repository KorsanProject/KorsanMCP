"use strict";

// Incremental parser for the Claude web completion stream. The endpoint is
// documented nowhere, so this accepts the current message/content-block events
// and the older cumulative `completion` frames. It is a classic script so the
// MV3 service worker can load it with importScripts(), and so the Node unit
// tests can evaluate it without Chrome.
(function (root) {
  function errorText(payload) {
    const source = payload && payload.error ? payload.error : payload;
    if (!source) return "Claude returned an unknown error";
    if (typeof source === "string") return source;
    if (source.message) return String(source.message);
    if (source.detail) return String(source.detail);
    if (source.error && source.error.message) return String(source.error.message);
    if (source.type) return String(source.type);
    try {
      return JSON.stringify(source).slice(0, 400);
    } catch {
      return String(source);
    }
  }

  function createCompletionStream({ onEvent } = {}) {
    let buffer = "";
    let text = "";
    let legacyText = "";
    let messageUuid = "";
    let stopReason = "";
    let finished = false;
    let conversationReady = false;
    let limit = null;
    let error = null;
    const events = [];

    function note(type, payload) {
      const entry = {
        at: Date.now(),
        type: type || "?",
        status: (payload && (payload.status || (payload.message && payload.message.stop_reason))) || "",
        index: payload && Number.isInteger(payload.index) ? payload.index : null,
      };
      events.push(entry);
      if (events.length > 120) events.shift();
      if (typeof onEvent === "function") {
        try { onEvent(entry, payload); } catch { /* diagnostics only */ }
      }
    }

    function handle(eventName, data) {
      if (!data) return;
      if (data === "[DONE]") {
        finished = true;
        return;
      }
      let payload = null;
      try {
        payload = JSON.parse(data);
      } catch {
        return;
      }
      if (!payload || typeof payload !== "object") return;
      const type = String(payload.type || eventName || "");
      note(type, payload);

      if (type === "ping" || type === "heartbeat") return;
      if (type === "error" || (payload.error && !payload.delta && !payload.content_block)) {
        error = errorText(payload);
        return;
      }
      if (type === "conversation_ready") {
        conversationReady = true;
        return;
      }
      if (type === "message_start") {
        const message = payload.message || payload;
        if (message && message.uuid) messageUuid = String(message.uuid);
        return;
      }
      if (type === "message_delta") {
        const delta = payload.delta || payload;
        if (delta && delta.stop_reason) stopReason = String(delta.stop_reason);
        return;
      }
      if (type === "content_block_start") {
        const block = payload.content_block || {};
        if (block.type === "text" && block.text) text += String(block.text);
        return;
      }
      if (type === "content_block_delta") {
        const delta = payload.delta;
        if (typeof delta === "string") {
          text += delta;
          return;
        }
        if (!delta || typeof delta !== "object") return;
        if (delta.type === "text_delta" && typeof delta.text === "string") {
          text += delta.text;
        } else if (typeof delta.text === "string" && !delta.type) {
          text += delta.text;
        }
        // thinking_* and input_json_delta are not answer text.
        return;
      }
      if (type === "message_limit") {
        limit = payload.message_limit || payload;
        return;
      }
      if (type === "message_stop") {
        const message = payload.message;
        if (message && message.uuid) messageUuid = String(message.uuid);
        finished = true;
        return;
      }
      // Legacy frame: completion is cumulative, not a delta.
      if (typeof payload.completion === "string") {
        legacyText = payload.completion;
        text = legacyText;
        if (payload.stop_reason) {
          stopReason = String(payload.stop_reason);
          finished = true;
        }
      }
    }

    function handleBlock(block) {
      let eventName = "";
      const dataLines = [];
      for (const rawLine of block.split("\n")) {
        const line = rawLine.trimEnd();
        if (!line || line.startsWith(":")) continue;
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
      }
      if (dataLines.length) handle(eventName, dataLines.join("\n"));
    }

    function drain(final) {
      let index;
      while ((index = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (block.trim()) handleBlock(block);
      }
      if (final && buffer.trim()) {
        handleBlock(buffer);
        buffer = "";
      }
    }

    return {
      push(chunk) {
        buffer += String(chunk == null ? "" : chunk).replace(/\r\n/g, "\n");
        drain(false);
      },
      end() {
        drain(true);
        return this.snapshot();
      },
      snapshot() {
        return {
          text,
          messageUuid,
          stopReason,
          finished,
          conversationReady,
          limit,
          error,
          events: events.slice(),
        };
      },
    };
  }

  root.ClaudeSse = { createCompletionStream };
})(typeof self !== "undefined" ? self : globalThis);
