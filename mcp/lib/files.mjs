import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { LIMITS } from "../../shared/protocol.mjs";

const BLOCKED = [
  /(^|[\\/])\.env(\.|$)/i,
  /\.(pem|key|p12|pfx|keystore|jks)$/i,
  /(^|[\\/])id_(rsa|dsa|ecdsa|ed25519)(\.|$)/i,
  /(^|[\\/])\.(npmrc|netrc|git-credentials)$/i,
  /(^|[\\/])credentials(\.|$)/i,
  /(^|[\\/])secrets?\.(json|ya?ml|toml|env)$/i,
];

const REDACTIONS = [
  [/\bsk-ant-sid\d+-[A-Za-z0-9_-]{20,}/g, "sk-ant-sid-REDACTED"],
  [/\bsk-[A-Za-z0-9_-]{20,}/g, "sk-REDACTED"],
  [/\bghp_[A-Za-z0-9]{20,}/g, "ghp-REDACTED"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "github_pat_REDACTED"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "AKIA-REDACTED"],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, "AIza-REDACTED"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, "xox-REDACTED"],
];

const MIME_TYPES = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".cjs": "text/javascript",
  ".jsx": "text/javascript",
  ".ts": "text/plain",
  ".tsx": "text/plain",
  ".json": "application/json",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".py": "text/x-python",
  ".rb": "text/plain",
  ".php": "text/plain",
  ".go": "text/plain",
  ".rs": "text/plain",
  ".java": "text/plain",
  ".kt": "text/plain",
  ".swift": "text/plain",
  ".c": "text/plain",
  ".h": "text/plain",
  ".cpp": "text/plain",
  ".hpp": "text/plain",
  ".cs": "text/plain",
  ".sh": "text/x-sh",
  ".ps1": "text/plain",
  ".bat": "text/plain",
  ".sql": "text/plain",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".scss": "text/plain",
  ".xml": "text/xml",
  ".yml": "text/yaml",
  ".yaml": "text/yaml",
  ".toml": "text/plain",
  ".ini": "text/plain",
  ".csv": "text/csv",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".avi": "video/x-msvideo",
  ".mkv": "video/x-matroska",
};

export function mimeFor(filePath) {
  return MIME_TYPES[path.extname(String(filePath || "")).toLowerCase()] || "application/octet-stream";
}

function isTextMime(type) {
  return /^text\//.test(type)
    || type === "application/json"
    || type === "application/xml"
    || type === "image/svg+xml";
}

function redact(text) {
  let out = text;
  for (const [pattern, replacement] of REDACTIONS) out = out.replace(pattern, replacement);
  return out;
}

function isBlocked(filePath) {
  return BLOCKED.some((pattern) => pattern.test(filePath));
}

function looksBinary(buffer) {
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  if (sample.includes(0)) return true;
  let suspicious = 0;
  for (const byte of sample) {
    if (byte < 7 || (byte > 13 && byte < 32)) suspicious += 1;
  }
  return sample.length > 0 && suspicious / sample.length > 0.05;
}

// Inline text context. The server reads and truncates the files, so the MCP
// client never has to paste file contents into the prompt.
export async function readFiles(paths) {
  const list = Array.isArray(paths) ? paths.filter((item) => typeof item === "string" && item.trim()) : [];
  const blocks = [];
  const included = [];
  const skipped = [];
  let total = 0;

  for (const given of list) {
    const absolute = path.isAbsolute(given) ? path.normalize(given) : path.resolve(process.cwd(), given);
    if (isBlocked(absolute)) {
      skipped.push({ path: absolute, reason: "looks like a secret file; not sent" });
      continue;
    }
    try {
      const info = await stat(absolute);
      if (!info.isFile()) {
        skipped.push({ path: absolute, reason: "not a regular file" });
        continue;
      }
      if (info.size > 4 * 1024 * 1024) {
        skipped.push({ path: absolute, reason: "larger than 4 MB" });
        continue;
      }
      const buffer = await readFile(absolute);
      if (looksBinary(buffer)) {
        skipped.push({ path: absolute, reason: "binary file" });
        continue;
      }
      let text = buffer.toString("utf8");
      if (!text.trim()) {
        skipped.push({ path: absolute, reason: "empty file" });
        continue;
      }
      const originalChars = text.length;
      if (text.length > LIMITS.maxFileChars) text = text.slice(0, LIMITS.maxFileChars);
      const room = LIMITS.maxTotalChars - total;
      if (room <= 200) {
        skipped.push({ path: absolute, reason: "total context budget reached" });
        continue;
      }
      if (text.length > room) text = text.slice(0, room);
      const truncated = text.length < originalChars;
      const body = redact(text);
      total += body.length;
      blocks.push("--- file: " + absolute + " ---\n" + body + (truncated ? "\n[truncated]" : "") + "\n--- end file ---");
      included.push({ path: absolute, chars: body.length, truncated });
    } catch (err) {
      skipped.push({ path: absolute, reason: String((err && err.code) || (err && err.message) || err) });
    }
  }

  return { block: blocks.join("\n\n"), included, skipped, chars: total };
}

// Real uploads. One disk read, then shaped per engine: each provider expects a
// different field name for the same bytes.
export async function readAttachments(paths) {
  const list = Array.isArray(paths) ? paths.filter((item) => typeof item === "string" && item.trim()) : [];
  const included = [];
  const skipped = [];
  let totalBytes = 0;

  if (list.length > LIMITS.maxAttachments) {
    for (const extra of list.slice(LIMITS.maxAttachments)) {
      skipped.push({ path: extra, reason: "more than " + LIMITS.maxAttachments + " attachments" });
    }
  }

  for (const given of list.slice(0, LIMITS.maxAttachments)) {
    const absolute = path.isAbsolute(given) ? path.normalize(given) : path.resolve(process.cwd(), given);
    if (isBlocked(absolute)) {
      skipped.push({ path: absolute, reason: "looks like a secret file; not uploaded" });
      continue;
    }
    try {
      const info = await stat(absolute);
      if (!info.isFile()) {
        skipped.push({ path: absolute, reason: "not a regular file" });
        continue;
      }
      if (info.size > LIMITS.maxAttachmentBytes) {
        skipped.push({ path: absolute, reason: "larger than " + Math.round(LIMITS.maxAttachmentBytes / (1024 * 1024)) + " MB" });
        continue;
      }
      if (totalBytes + info.size > LIMITS.maxAttachmentTotalBytes) {
        skipped.push({ path: absolute, reason: "total attachment size budget reached" });
        continue;
      }
      const buffer = await readFile(absolute);
      if (!buffer.length) {
        skipped.push({ path: absolute, reason: "empty file" });
        continue;
      }
      const mime = mimeFor(absolute);
      totalBytes += buffer.length;
      included.push({
        path: absolute,
        name: path.basename(absolute),
        mime,
        size: buffer.length,
        base64: buffer.toString("base64"),
        text: isTextMime(mime) ? buffer.toString("utf8").replace(/^\uFEFF/, "") : "",
      });
    } catch (err) {
      skipped.push({ path: absolute, reason: String((err && err.code) || (err && err.message) || err) });
    }
  }

  return { included, skipped, bytes: totalBytes };
}

export function shapeAttachments(items, provider) {
  const list = Array.isArray(items) ? items : [];
  if (provider === "claude") {
    return list.map((item) => ({ name: item.name, type: item.mime, base64: item.base64, text: item.text || undefined }));
  }
  if (provider === "qwen") {
    return list.map((item) => ({ name: item.name, mime: item.mime, size: item.size, bytes: item.base64 }));
  }
  if (provider === "googleai" || provider === "brave") {
    return list.map((item) => ({ name: item.name, mimeType: item.mime, size: item.size, bytes: item.base64 }));
  }
  // hark
  return list.map((item) => ({ name: item.name, media_type: item.mime, size: item.size, bytes: item.base64 }));
}
