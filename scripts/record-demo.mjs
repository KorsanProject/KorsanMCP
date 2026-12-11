// Record the demo as a sanitized asciinema cast (terminal text only —
// no desktop capture, no personal paths or ids).
// Usage: node scripts/record-demo.mjs [output.cast]
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outFile = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, "docs", "demo.cast");

function sanitize(text) {
  let out = String(text || "");
  const escapedRoot = root.replace(/\\/g, "\\\\");
  out = out.replace(new RegExp(escapedRoot.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&"), "g"), "~/KorsanMCP");
  out = out.split(root).join("~/KorsanMCP");
  const home = os.homedir();
  if (home) out = out.split(home).join("~").split(home.replace(/\//g, "\\")).join("~");
  out = out.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<redacted-id>");
  out = out.replace(/kor-[0-9a-f]{8}/g, "kor-xxxxxxxx");
  out = out.replace(/[0-9a-f]{32,}/gi, "<redacted>");
  return out;
}

const child = spawn(process.execPath, [path.join(root, "scripts", "demo.mjs")], {
  cwd: root,
  env: { ...process.env },
  stdio: ["ignore", "pipe", "pipe"],
});

const started = Date.now();
const events = [];
const stamp = (chunk) => {
  const data = sanitize(chunk.toString("utf8"));
  if (data) events.push([Number(((Date.now() - started) / 1000).toFixed(3)), "o", data]);
};
child.stdout.on("data", stamp);
child.stderr.on("data", stamp);

const code = await new Promise((resolve) => child.on("close", resolve));
const header = {
  version: 2,
  width: 100,
  height: 30,
  timestamp: Math.floor(Date.now() / 1000),
  env: { TERM: "xterm-256color", SHELL: "/bin/sh" },
  title: "KorsanMCP demo (terminal only, paths sanitized)",
};
const lines = [JSON.stringify(header), ...events.map((event) => JSON.stringify(event))];
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, lines.join("\n") + "\n", "utf8");
console.log("Wrote " + outFile + " (demo exit " + code + ", " + events.length + " events)");
process.exitCode = code === 0 ? 0 : 1;
