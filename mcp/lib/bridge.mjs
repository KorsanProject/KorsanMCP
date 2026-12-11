import http from "node:http";
import { acceptWebSocket } from "./ws.mjs";
import { HOST, PORT, VERSION } from "../../shared/protocol.mjs";

const MAX_BODY = 80 * 1024 * 1024;
const BRIDGE_NAME = "korsan-mcp-bridge";

export function readBridgeHealth({ host = HOST, port = PORT, timeoutMs = 600 } = {}) {
  return new Promise((resolve) => {
    const finish = (health = null) => {
      clearTimeout(deadline);
      resolve(health);
    };
    // The browser bridge is local, even when the client uses an HTTP proxy.
    const req = http.get({ host, port, path: "/health", agent: false }, (res) => {
      if (res.statusCode !== 200) {
        req.destroy();
        finish();
        return;
      }
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        raw += chunk;
        if (raw.length > 8192) req.destroy();
      });
      res.on("end", () => {
        try {
          const health = JSON.parse(raw);
          finish(health?.ok === true && health.name === BRIDGE_NAME ? health : null);
        } catch {
          finish();
        }
      });
      res.on("error", () => finish());
    });
    const deadline = setTimeout(() => {
      req.destroy();
      finish();
    }, timeoutMs);
    req.on("error", () => finish());
    req.on("close", () => finish());
  });
}

function fail(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// One loopback WebSocket for all five engines. Every RPC names its provider, and
// the extension dispatches to the matching engine.
export class Bridge {
  constructor({ port = PORT, host = HOST, log = () => {} } = {}) {
    this.port = port;
    this.host = host;
    this.log = log;
    this.onProgress = null;
    this.role = null;
    this.server = null;
    this.extension = null;
    this.extensionInfo = null;
    this.extensionId = null;
    this.pendingExtension = null;
    this.rejectedDuplicates = 0;
    this.lastRejectedId = null;
    this.pending = new Map();
    this.sequence = 0;
    this.startedAt = Date.now();
  }

  async start() {
    try {
      await this._listen();
      this.role = "leader";
      this.log("bridge listening on ws://" + this.host + ":" + this.port + "/extension");
      return this.role;
    } catch (err) {
      if (err && err.code === "EADDRINUSE") {
        const alive = await readBridgeHealth(this);
        if (!alive) {
          throw fail("Port " + this.port + " is occupied and did not answer as a KorsanMCP bridge. Check the listener or configure the same free port in the MCP server and browser extension.", "bridge");
        }
        this.role = "follower";
        this.log("another KorsanMCP bridge owns " + this.port + ", forwarding requests");
        return this.role;
      }
      throw err;
    }
  }

  async stop() {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(fail("Bridge stopped", "bridge"));
    }
    this.pending.clear();
    if (this.extension) {
      try { this.extension.close(); } catch {}
      this.extension = null;
      this.extensionInfo = null;
      this.extensionId = null;
    }
    if (this.pendingExtension) {
      try { this.pendingExtension.close(); } catch {}
      this.pendingExtension = null;
    }
    if (!this.server) return;
    await new Promise((resolve) => this.server.close(resolve));
    this.server = null;
  }

  async rpc(provider, op, args, timeoutMs = 60000) {
    return this.call(provider, op, args, { timeoutMs });
  }

  async describe() {
    const status = {
      server: "korsan-mcp",
      role: this.role,
      port: this.port,
      extension_connected: Boolean(this.extension),
      extension_id: this.extensionId,
      extension_update: this.extensionInfo?.updateCheck ?? null,
      duplicate_extension_rejections: this.rejectedDuplicates,
      pending: this.pending.size,
      uptime_ms: Date.now() - this.startedAt,
    };
    if (this.role === "follower") {
      const leader = await readBridgeHealth(this);
      if (leader) {
        status.leader = {
          role: leader.role || "leader",
          extension_connected: Boolean(leader.extension),
          uptime_ms: Number(leader.uptimeMs) || 0,
        };
        status.extension_connected = Boolean(leader.extension);
      }
    }
    return status;
  }

  async call(provider, op, args, { timeoutMs = 60000 } = {}) {
    if (this.role === "follower") return this._forward(provider, op, args, timeoutMs);
    if (!this.extension) {
      throw fail("Browser extension is not connected. Run setup extension --install in the same desktop session as the open browser.", "no_extension");
    }
    return this._rpc(provider, op, args, timeoutMs);
  }

  _rpc(provider, op, args, timeoutMs) {
    const id = ++this.sequence;
    const ws = this.extension;
    const message = JSON.stringify({ t: "rpc", id, provider, op, args });
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0 ? setTimeout(() => {
        this.pending.delete(id);
        reject(fail("The " + provider + " engine did not answer " + op + " within " + Math.round(timeoutMs / 1000) + "s.", "timeout"));
      }, timeoutMs) : null;
      this.pending.set(id, { ws, resolve, reject, timer, provider, op });
      try {
        ws.send(message);
      } catch (err) {
        this.pending.delete(id);
        if (timer) clearTimeout(timer);
        reject(fail("Could not send to the extension: " + String((err && err.message) || err), "extension"));
      }
    });
  }

  _forward(provider, op, args, timeoutMs) {
    return new Promise((resolve, reject) => {
      const body = Buffer.from(JSON.stringify({ provider, op, args, timeoutMs }), "utf8");
      const rejectTransport = (err) => reject(fail("Could not reach leader bridge: " + err.message, "bridge"));
      const req = http.request({
        host: this.host,
        port: this.port,
        path: "/rpc",
        agent: false,
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": body.length,
        },
      }, (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("error", rejectTransport);
        res.on("data", (chunk) => {
          raw += chunk;
          if (raw.length > MAX_BODY) req.destroy(new Error("Leader bridge response is too large"));
        });
        res.on("end", () => {
          let parsed = null;
          try { parsed = JSON.parse(raw); } catch {}
          if (!parsed) return reject(fail("Leader bridge returned invalid JSON", "bridge"));
          if (parsed.ok) return resolve(parsed.result);
          const err = fail(parsed.error?.message || "Leader bridge rejected request", parsed.error?.code || "bridge");
          if (parsed.error?.detail) err.detail = parsed.error.detail;
          if (parsed.error?.captchaUrl) err.captchaUrl = parsed.error.captchaUrl;
          reject(err);
        });
      });
      req.on("error", rejectTransport);
      req.write(body);
      req.end();
    });
  }

  _listen() {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this._handleHttp(req, res));
      server.on("upgrade", (req, socket) => this._handleUpgrade(req, socket));
      server.on("error", reject);
      server.listen(this.port, this.host, () => {
        this.server = server;
        server.off("error", reject);
        resolve();
      });
    });
  }

  async _handleHttp(req, res) {
    const url = new URL(req.url || "/", "http://" + this.host);
    if (req.method === "GET" && url.pathname === "/health") {
      const body = JSON.stringify({
        ok: true,
        name: BRIDGE_NAME,
        role: this.role,
        serverVersion: VERSION,
        extension: Boolean(this.extension),
        extensionId: this.extensionId,
        duplicateExtensionRejections: this.rejectedDuplicates,
        extensionVersion: this.extensionInfo?.version ?? null,
        extensionFamily: this.extensionInfo?.family ?? null,
        extensionUpdateAvailable: this.extensionInfo?.updateCheck?.updateAvailable ?? null,
        extensionLatestVersion: this.extensionInfo?.updateCheck?.latestVersion ?? null,
        extensionUpdateCheckedAt: this.extensionInfo?.updateCheck?.checkedAt ?? null,
        uptimeMs: Date.now() - this.startedAt,
      });
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(body);
      return;
    }
    if (req.method === "POST" && url.pathname === "/rpc") {
      let raw = "";
      req.setEncoding("utf8");
      req.on("data", (chunk) => { raw += chunk; if (raw.length > MAX_BODY) req.destroy(); });
      req.on("end", async () => {
        try {
          const body = JSON.parse(raw || "{}");
          const result = await this.call(body.provider, body.op, body.args || {}, { timeoutMs: Number(body.timeoutMs) || 0 });
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, result }));
        } catch (err) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({
            ok: false,
            error: {
              message: err.message,
              code: err.code || "bridge",
              detail: err.detail,
              captchaUrl: err.captchaUrl,
            },
          }));
        }
      });
      return;
    }
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end(BRIDGE_NAME);
  }

  _handleUpgrade(req, socket) {
    const url = new URL(req.url || "/", "http://" + this.host);
    if (url.pathname !== "/extension") {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }
    const ws = acceptWebSocket(req, socket);
    if (!ws) return;
    // The first connection becomes active immediately; a second one stays
    // pending until its hello identifies it. A hello from a different
    // runtime id than the active instance is rejected there, so a duplicate
    // copy loaded from another folder cannot steal the connection (its
    // reconnect loop would otherwise flap the active instance).
    if (!this.extension) {
      this.extension = ws;
      this.pendingExtension = null;
    } else {
      this.pendingExtension = ws;
    }
    ws.onmessage = (raw) => this._handleExtensionMessage(ws, raw);
    ws.onclose = () => {
      for (const [id, entry] of this.pending) {
        if (entry.ws !== ws) continue;
        this.pending.delete(id);
        clearTimeout(entry.timer);
        entry.reject(fail("The extension disconnected before replying.", "extension"));
      }
      if (this.pendingExtension === ws) this.pendingExtension = null;
      if (this.extension === ws) {
        this.extension = null;
        this.extensionInfo = null;
        this.extensionId = null;
        this.log("extension disconnected");
      }
    };
  }

  _handleExtensionMessage(ws, raw) {
    let message = null;
    try { message = JSON.parse(String(raw)); } catch { return; }
    if (message?.t === "hello") {
      const helloId = typeof message.id === "string" && message.id ? message.id : null;
      const isActive = this.extension === ws;
      if (!isActive && this.extensionId && helloId && helloId !== this.extensionId) {
        this.rejectedDuplicates += 1;
        this.lastRejectedId = helloId;
        this.log("rejected duplicate extension instance " + helloId + " (active instance is " + this.extensionId + ")");
        try { ws.send(JSON.stringify({ t: "rejected", reason: "duplicate-instance", activeId: this.extensionId })); } catch { /* socket may be gone */ }
        try { ws.close(); } catch { /* already closed */ }
        return;
      }
      const firstHello = !this.extensionInfo;
      if (!isActive) {
        if (this.extension) {
          try { this.extension.close(); } catch { /* replaced by a same-id reconnect */ }
        }
        this.extension = ws;
        this.pendingExtension = null;
      }
      this.extensionId = helloId || this.extensionId;
      const uc = message.updateCheck && typeof message.updateCheck === "object" ? message.updateCheck : null;
      this.extensionInfo = {
        version: typeof message.version === "string" ? message.version.slice(0, 64) : null,
        family: ["chromium", "firefox"].includes(message.family) ? message.family : null,
        updateCheck: uc ? {
          checkedAt: typeof uc.checkedAt === "number" ? uc.checkedAt : null,
          currentVersion: typeof uc.currentVersion === "string" ? uc.currentVersion.slice(0, 64) : null,
          latestVersion: typeof uc.latestVersion === "string" ? uc.latestVersion.slice(0, 64) : null,
          updateAvailable: uc.updateAvailable === true,
          url: typeof uc.url === "string" ? uc.url.slice(0, 500) : null,
        } : null,
      };
      if (firstHello || !isActive) this.log("extension connected");
      return;
    }
    if (message?.t === "progress") {
      const pending = this.pending.get(message.id);
      if (pending && pending.ws === ws && typeof this.onProgress === "function") {
        try {
          this.onProgress({
            provider: pending.provider,
            op: pending.op,
            progress: typeof message.progress === "number" ? message.progress : 0,
            total: typeof message.total === "number" ? message.total : null,
            message: typeof message.message === "string" ? message.message : null,
          });
        } catch { /* progress reporting must never break the RPC */ }
      }
      return;
    }
    if (!message || message.t !== "rpc") return;
    const pending = this.pending.get(message.id);
    if (!pending || pending.ws !== ws) return;
    this.pending.delete(message.id);
    if (pending.timer) clearTimeout(pending.timer);
    if (message.ok) return pending.resolve(message.result);
    const text = typeof message.error === "string"
      ? message.error
      : (message.error && message.error.message) || "Extension RPC failed";
    const error = fail(text, (message.error && message.error.code) || "upstream");
    if (message.error && message.error.detail) error.detail = message.error.detail;
    if (message.error && message.error.captchaUrl) error.captchaUrl = message.error.captchaUrl;
    if (message.error && message.error.recovered) error.recovered = message.error.recovered;
    pending.reject(error);
  }
}
