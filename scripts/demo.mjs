// One-command end-to-end demo: doctor summary, korsan_status, one Brave
// web question, and one direct Brave search. Safe to run repeatedly; it
// only reads (plus two provider questions). Exit code is non-zero when the
// bridge or extension is not reachable.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = path.join(root, "mcp", "server.mjs");

function run(args) {
  const result = spawnSync(process.execPath, [server, ...args], { encoding: "utf8", timeout: 240000 });
  return { status: result.status, stdout: result.stdout || "", stderr: result.stderr || "" };
}

function call(tool, args) {
  const { status, stdout } = run(["call", tool, JSON.stringify(args)]);
  try {
    return { status, parsed: JSON.parse(stdout) };
  } catch {
    return { status, parsed: null, raw: stdout };
  }
}

const doctor = run(["setup", "doctor", "--json"]);
let report = null;
try { report = JSON.parse(doctor.stdout); } catch { /* printed below */ }
if (report) {
  console.log("Bridge running: " + report.bridge_running + " | Extension connected: " + report.extension_connected
    + " | Server " + report.installed_version + " | Extension " + (report.extension_version ?? "unknown"));
  for (const action of report.next_actions || []) console.log("Next: " + action);
} else {
  console.log(doctor.stdout.trim());
  console.log(doctor.stderr.trim());
}
if (!report?.extension_connected) {
  console.error("Demo stopped: the browser extension is not connected. Open your browser and run: korsan-mcp setup extension --install");
  process.exit(1);
}

const status = call("korsan_status", {});
const providers = status.parsed?.structuredContent?.connected_providers || [];
console.log("Connected providers: " + (providers.join(", ") || "(none reported)"));

const web = call("korsan_web", { prompt: "What is the capital of France? Answer in one short sentence.", provider: "brave", timeout_ms: 120000 });
const answer = web.parsed?.structuredContent?.answer || "";
console.log("Brave answer: " + answer.slice(0, 200));
if (!answer && web.status !== 0) {
  console.error("Brave question failed; see: node mcp/server.mjs setup doctor");
  process.exit(1);
}

const search = call("korsan_search", { query: "Brave Leo", type: "web", count: 3 });
const first = search.parsed?.structuredContent?.results?.[0];
console.log("Top Brave result: " + (first ? first.title + " — " + first.url : "(none)"));
console.log("Demo OK.");
