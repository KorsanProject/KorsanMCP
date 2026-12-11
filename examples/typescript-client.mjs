// Minimal KorsanMCP stdio client in dependency-free Node.js (>= 20).
// Spawns the server, performs initialize + tools/call, prints the result.
// Adjust the server path for your install (installed launcher or repo path).
import { spawn } from "node:child_process";
import readline from "node:readline";

const child = spawn(process.execPath, ["mcp/server.mjs"], { stdio: ["pipe", "pipe", "inherit"] });
const pending = new Map();
let buffer = "";
child.stdout.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    const entry = pending.get(message.id);
    if (!entry) continue;
    pending.delete(message.id);
    entry(message);
  }
});

let nextId = 1;
function request(method, params) {
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

await request("initialize", { protocolVersion: "2025-06-18" });
child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
const reply = await request("tools/call", {
  name: "korsan_web",
  arguments: { prompt: "What is the capital of France? One short sentence.", provider: "brave" },
});
const structured = reply.result?.structuredContent || {};
console.log(structured.answer || "(no answer)");
console.log("sources:", (structured.citations || []).slice(0, 3).map((citation) => citation.url));
child.stdin.end();
child.kill();
