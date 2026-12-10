import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { HOST, PROTOCOL_VERSION, VERSION } from "../../shared/protocol.mjs";

export const HTTP_PROTOCOLS = ["2025-03-26", PROTOCOL_VERSION, "2025-11-25"];
const MAX_BODY = 6_100_000;
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{32,128}$/;

function send(response, status, body) {
  response.setHeader("Cache-Control", "no-store");
  if (body !== undefined) response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.writeHead(status);
  response.end(body === undefined ? undefined : JSON.stringify(body));
}

const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

async function readJson(request) {
  if (Number(request.headers["content-length"]) > MAX_BODY) return { tooLarge: true };
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY) return { tooLarge: true };
    chunks.push(chunk);
  }
  return { value: JSON.parse(Buffer.concat(chunks, size).toString("utf8")) };
}

export function pcHttpServer({ token, dispatch }) {
  if (!TOKEN_FORMAT.test(token || "")) throw new Error("KORSAN_HTTP_TOKEN must have 32 to 128 base64url characters.");
  const secret = Buffer.from(token);

  function authorized(header, segment) {
    const value = header === undefined ? segment : /^Bearer ([A-Za-z0-9_-]+)$/i.exec(header)?.[1];
    if (!value || value.length !== secret.length) return false;
    return timingSafeEqual(Buffer.from(value), secret);
  }

  const server = createServer({ headersTimeout: 5000, requestTimeout: 30_000 }, (request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) send(response, 500, rpcError(null, -32603, "Internal error"));
      else response.destroy();
    });
  });

  async function handle(request, response) {
    const { port } = server.address();
    const hosts = [HOST, "localhost", HOST + ":" + port, "localhost:" + port];
    const origin = request.headers.origin;
    if (!hosts.includes(request.headers.host) ||
        (origin !== undefined && !hosts.some(host => origin === "http://" + host || origin === "https://" + host))) {
      send(response, 403, { error: "This listener accepts local hosts and origins." });
      return;
    }
    if (request.method === "GET" && request.url === "/health") {
      send(response, 200, { ok: true, name: "korsan-mcp-pc", version: VERSION });
      return;
    }
    const match = /^\/mcp(?:\/([A-Za-z0-9_-]+))?$/.exec(request.url);
    if (!match) {
      send(response, 404, { error: "Not found" });
      return;
    }
    if (!authorized(request.headers.authorization, match[1])) {
      response.setHeader("WWW-Authenticate", "Bearer");
      send(response, 401, { error: "Unauthorized" });
      return;
    }
    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      send(response, 405, { error: "Use POST for this stateless endpoint." });
      return;
    }
    const requested = request.headers["mcp-protocol-version"];
    if (requested !== undefined && !HTTP_PROTOCOLS.includes(requested)) {
      send(response, 400, rpcError(null, -32600, "Unsupported MCP protocol version"));
      return;
    }
    if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
      send(response, 415, rpcError(null, -32600, "Content-Type must be application/json"));
      return;
    }
    let body;
    try { body = await readJson(request); }
    catch {
      send(response, 400, rpcError(null, -32700, "Parse error"));
      return;
    }
    if (body.tooLarge) {
      response.setHeader("Connection", "close");
      request.resume();
      send(response, 413, rpcError(null, -32600, "Request is too large"));
      return;
    }
    const message = body.value;
    if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string" ||
        (Object.hasOwn(message, "id") && !["string", "number"].includes(typeof message.id))) {
      send(response, 400, rpcError(null, -32600, "Invalid request"));
      return;
    }
    const result = await dispatch(message);
    send(response, result === undefined ? 202 : 200, result);
  }

  return server;
}

export function listenPcHttp({ dispatch, log }) {
  const configured = process.env.KORSAN_HTTP_PORT;
  if (!configured) return;
  const port = Number(configured);
  if (!/^\d+$/.test(configured) || !Number.isInteger(port) || port < 1 || port > 65535) {
    log("KORSAN_HTTP_PORT must be a TCP port between 1 and 65535.");
    return;
  }
  try {
    const server = pcHttpServer({ token: process.env.KORSAN_HTTP_TOKEN, dispatch });
    server.on("error", (error) => log("PC HTTP listener failed (" + (error.code || "listen error") + ")."));
    server.listen(port, HOST, () => log("PC HTTP listening on " + HOST + ":" + port));
    return server;
  } catch (error) {
    log(error.message);
  }
}
