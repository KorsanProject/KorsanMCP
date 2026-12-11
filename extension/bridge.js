"use strict";

// One WebSocket for five engines. Every RPC names its provider, and this file
// dispatches to the matching self.*Engine. Loaded by service_worker.js with
// importScripts(), so there is no bundler and no build step.
(function (root) {
  const DEFAULT_PORT = 8790;
  const PORT_KEY = "korsanBridgePort";
  const NAME = "korsan-mcp-bridge";

  const ENGINES = {
    claude: () => root.ClaudeEngine,
    qwen: () => root.QwenEngine,
    hark: () => root.HarkEngine,
    googleai: () => root.GoogleAiEngine,
    brave: () => root.BraveEngine,
  };

  // Only the operations the MCP server actually calls.
  const OPS = {
    claude: ["ask", "status", "models", "stop", "unblock", "diagnostics", "probe"],
    qwen: ["ask", "status", "models", "stop", "unblock", "diagnostics", "probe", "site", "chats", "pinnedChats", "library"],
    hark: ["ask", "status", "stop"],
    googleai: ["ask", "status", "stop", "fetchImage"],
    brave: ["ask", "status", "stop", "unblock", "diagnostics", "probe", "threads", "search"],
  };

  let socket = null;
  let connecting = null;
  let retryTimer = null;
  let retryCount = 0;
  let heartbeat = null;
  let lastError = null;
  let duplicateRejected = false;
  let url = "ws://127.0.0.1:" + DEFAULT_PORT + "/extension";

  function send(ws, payload) {
    if (ws !== socket || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch (err) {
      lastError = String((err && err.message) || err);
      return false;
    }
  }

  async function setBadge(kind) {
    try {
      const color = kind === "ok" ? "#f59e0b" : kind === "error" ? "#ef4444" : "#9ca3af";
      await korsanBrowser.action.setBadgeBackgroundColor({ color });
      await korsanBrowser.action.setBadgeText({ text: kind === "ok" ? "K" : kind === "error" ? "!" : "" });
    } catch {
      // Badge is cosmetic.
    }
  }

  async function loadUrl() {
    try {
      const stored = await korsanBrowser.storage.local.get(PORT_KEY);
      const port = Number(stored[PORT_KEY]) || DEFAULT_PORT;
      url = "ws://127.0.0.1:" + port + "/extension";
    } catch {
      // Keep the default.
    }
    return url;
  }

  function scheduleReconnect() {
    if (duplicateRejected || retryTimer) return;
    const delay = Math.min(30000, 1000 * Math.pow(2, Math.min(retryCount, 5)));
    retryCount += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect().catch(() => {});
    }, delay);
  }

  async function handleRpc(ws, message) {
    const id = message.id;
    const provider = String(message.provider || "claude");
    const op = String(message.op || "");
    const args = message.args && typeof message.args === "object" ? message.args : {};
    const reply = (payload) => send(ws, Object.assign({ t: "rpc", id }, payload));
    const fail = (text, code, extra) => reply({
      ok: false,
      error: Object.assign({ message: String(text || "engine failed"), code: code || "upstream" }, extra || {}),
    });

    const engineFn = ENGINES[provider];
    if (!engineFn) return fail("Unknown provider: " + provider, "protocol");
    const engine = engineFn();
    if (!engine) return fail("The " + provider + " engine is not loaded in the extension.", "extension");
    if (!OPS[provider].includes(op)) return fail("Unknown bridge op: " + provider + "." + op, "protocol");
    const fn = engine[op];
    if (typeof fn !== "function") return fail("The " + provider + " engine does not implement " + op + ".", "extension");

    try {
      // Optional progress hook: engines may call args._progress({progress,
      // message}) during long asks; the server turns it into MCP progress
      // notifications for clients that supplied a progressToken.
      if (args && typeof args === "object") {
        args._progress = (payload) => send(ws, {
          t: "progress",
          id,
          progress: payload && typeof payload.progress === "number" ? payload.progress : 0,
          total: payload && typeof payload.total === "number" ? payload.total : undefined,
          message: payload && typeof payload.message === "string" ? payload.message : undefined,
        });
      }
      const result = await fn.call(engine, args);
      if (result && typeof result === "object" && result.ok === false) {
        return fail(result.error || result.message || provider + " failed", result.code, {
          detail: result.detail || undefined,
          captchaUrl: result.captchaUrl || undefined,
          recovered: result.recovered || undefined,
        });
      }
      return reply({ ok: true, result });
    } catch (err) {
      return fail((err && err.message) || err, (err && err.code) || "upstream", {
        detail: (err && err.detail) || undefined,
      });
    }
  }

  function connect() {
    if (duplicateRejected) return Promise.resolve(status());
    if (connecting) return connecting;
    if (socket && socket.readyState === 1) return Promise.resolve(status());
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    connecting = openSocket().finally(() => { connecting = null; });
    return connecting;
  }

  async function openSocket() {
    await loadUrl();
    let ws;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      lastError = String((err && err.message) || err);
      scheduleReconnect();
      return status();
    }
    socket = ws;
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve(status());
      };
      const disconnect = (kind, error = null) => {
        if (socket !== ws) return;
        socket = null;
        if (error) lastError = error;
        clearInterval(heartbeat);
        heartbeat = null;
        setBadge(kind);
        scheduleReconnect();
        finish();
      };
      ws.addEventListener("open", async () => {
        if (socket !== ws) return;
        retryCount = 0;
        lastError = null;
        setBadge("ok");
        const manifest = korsanBrowser.runtime.getManifest();
        let updateCheck = null;
        try { updateCheck = root.KorsanUpdateCheck?.peek ? await root.KorsanUpdateCheck.peek() : null; } catch { /* hello stays minimal on failure */ }
        if (socket !== ws) return;
        send(ws, {
          t: "hello",
          name: NAME,
          role: "extension",
          // Runtime id identifies this install path; the leader uses it to
          // reject a second Korsan instance loaded from another folder.
          id: korsanBrowser.runtime?.id || null,
          version: manifest.version,
          family: manifest.browser_specific_settings?.gecko ? "firefox" : "chromium",
          providers: Object.keys(ENGINES),
          updateCheck,
        });
        if (heartbeat) clearInterval(heartbeat);
        heartbeat = setInterval(() => send(ws, { t: "ping" }), 20000);
        finish();
      });
      ws.addEventListener("message", (event) => {
        if (socket !== ws) return;
        let message = null;
        try { message = JSON.parse(String(event.data)); } catch { return; }
        if (!message || typeof message !== "object") return;
        if (message.t === "rejected") {
          // Another instance (different install path) already owns the
          // bridge. Stop reconnecting so the two instances cannot steal
          // the connection from each other; reloading or removing one
          // instance clears this state with the service worker restart.
          duplicateRejected = true;
          lastError = "Duplicate Korsan MCP Bridge instance rejected by the server (active id " + String(message.activeId || "?") + "). Remove one of the duplicate extension cards in chrome://extensions.";
          if (heartbeat) clearInterval(heartbeat);
          heartbeat = null;
          setBadge("error");
          try { ws.close(); } catch { /* already closing */ }
          return;
        }
        if (message.t === "ping") {
          send(ws, { t: "pong" });
          return;
        }
        if (message.t === "rpc") void handleRpc(ws, message);
      });
      ws.addEventListener("close", () => disconnect("idle"));
      ws.addEventListener("error", () => {
        // Some Chrome builds do not emit close after a failed connect.
        disconnect("error", "Could not reach the KorsanMCP bridge at " + url + ".");
      });
    });
  }

  function status() {
    return {
      connected: Boolean(socket && socket.readyState === 1),
      readyState: socket ? socket.readyState : null,
      url,
      lastError,
    };
  }

  // One call to get every engine's login/busy state, for the toolbar badge and
  // for the MCP korsan_status tool.
  async function providers() {
    const out = {};
    const names = Object.keys(ENGINES);
    await Promise.all(names.map(async (name) => {
      const engine = ENGINES[name]();
      if (!engine || typeof engine.status !== "function") {
        out[name] = { error: "engine not loaded" };
        return;
      }
      try {
        out[name] = await engine.status();
      } catch (err) {
        out[name] = { error: String((err && err.message) || err) };
      }
    }));
    return out;
  }

  root.KorsanBridge = {
    connect,
    ensure: connect,
    status,
    providers,
    port: DEFAULT_PORT,
    portKey: PORT_KEY,
  };
})(typeof self !== "undefined" ? self : globalThis);
