import crypto from "node:crypto";
import { LIMITS } from "../../shared/protocol.mjs";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
// A fetchImage reply carries one image as base64 plus JSON metadata.
const MAX_MESSAGE = Math.ceil(LIMITS.maxAttachmentBytes / 3) * 4 + 1024 * 1024;

export function encodeFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8");
  const length = data.length;
  let header;
  if (length < 126) {
    header = Buffer.alloc(2);
    header[1] = length;
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  header[0] = 0x80 | opcode;
  return Buffer.concat([header, data]);
}

export class WsConnection {
  constructor(socket, label) {
    this.socket = socket;
    this.label = label || "ws";
    this.chunks = [];
    this.bufferedBytes = 0;
    this.frameBytes = 2;
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.fragmentBytes = 0;
    this.open = true;
    this.onmessage = null;
    this.onclose = null;
    socket.on("data", (chunk) => this._onData(chunk));
    socket.on("close", () => this._closed());
    socket.on("end", () => this._closed());
    socket.on("error", () => this._closed());
  }

  send(text) {
    if (!this.open) return;
    this.socket.write(encodeFrame(0x1, text));
  }

  close() {
    if (!this.open) return;
    this.open = false;
    try { this.socket.write(encodeFrame(0x8, "")); } catch {}
    try { this.socket.end(); } catch {}
    if (this.onclose) this.onclose();
  }

  _closed() {
    if (!this.open) return;
    this.open = false;
    if (this.onclose) this.onclose();
  }

  _onData(chunk) {
    if (!this.open) return;
    this.chunks.push(chunk);
    this.bufferedBytes += chunk.length;
    if (this.bufferedBytes < this.frameBytes) return;

    // Join the chunks once the frame is available, even for a large payload.
    let buffer = this.chunks.length === 1 ? chunk : Buffer.concat(this.chunks, this.bufferedBytes);
    this.chunks = [];
    this.bufferedBytes = 0;
    this.frameBytes = 2;

    while (this.open && buffer.length >= 2) {
      const first = buffer[0];
      const second = buffer[1];
      const fin = (first & 0x80) !== 0;
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      const offset = length === 127 ? 10 : length === 126 ? 4 : 2;
      if (buffer.length < offset) {
        this.frameBytes = offset;
        break;
      }
      if (offset === 4) {
        length = buffer.readUInt16BE(2);
      } else if (offset === 10) {
        const big = buffer.readBigUInt64BE(2);
        if (big > BigInt(MAX_MESSAGE)) {
          this.close();
          return;
        }
        length = Number(big);
      }
      if (opcode === 0x0 && this.fragmentBytes + length > MAX_MESSAGE) {
        this.close();
        return;
      }
      const maskLength = masked ? 4 : 0;
      const total = offset + maskLength + length;
      if (buffer.length < total) {
        this.frameBytes = total;
        break;
      }
      let payload = buffer.subarray(offset + maskLength, total);
      if (masked) {
        const mask = buffer.subarray(offset, offset + 4);
        const out = Buffer.allocUnsafe(payload.length);
        for (let i = 0; i < payload.length; i++) out[i] = payload[i] ^ mask[i % 4];
        payload = out;
      }
      buffer = buffer.subarray(total);
      this._handleFrame(fin, opcode, payload);
    }
    if (this.open && buffer.length > 0) {
      this.chunks.push(buffer);
      this.bufferedBytes = buffer.length;
    }
  }

  _handleFrame(fin, opcode, payload) {
    if (opcode === 0x8) {
      this.close();
      return;
    }
    if (opcode === 0x9) {
      if (this.open) this.socket.write(encodeFrame(0xa, payload));
      return;
    }
    if (opcode === 0xa) return;
    if (opcode === 0x1 || opcode === 0x2) {
      this.fragmentOpcode = opcode;
      this.fragments = [payload];
      this.fragmentBytes = payload.length;
    } else if (opcode === 0x0) {
      if (!this.fragmentOpcode) return;
      this.fragments.push(payload);
      this.fragmentBytes += payload.length;
    } else {
      return;
    }
    if (!fin) return;
    const body = this.fragments.length === 1 ? this.fragments[0] : Buffer.concat(this.fragments, this.fragmentBytes);
    const type = this.fragmentOpcode;
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.fragmentBytes = 0;
    if (type === 0x1 && this.onmessage) this.onmessage(body.toString("utf8"));
  }
}

export function acceptWebSocket(req, socket) {
  const key = req.headers["sec-websocket-key"];
  if (typeof key !== "string" || !key) {
    socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
    socket.destroy();
    return null;
  }
  const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
  socket.write([
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    "Sec-WebSocket-Accept: " + accept,
    "\r\n",
  ].join("\r\n"));
  return new WsConnection(socket, req.socket.remoteAddress + ":" + req.socket.remotePort);
}
