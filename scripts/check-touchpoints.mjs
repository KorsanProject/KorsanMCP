// Verify every provider is registered everywhere it must be (see
// PROVIDER_CHECKLIST.md). Catches the classic miss: engine added but the
// Firefox manifest, bridge dispatch, or docs were forgotten.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const protocol = read("shared/protocol.mjs");
const providersMatch = protocol.match(/export const PROVIDERS = \[([^\]]+)\]/);
if (!providersMatch) {
  console.error("Could not find PROVIDERS in shared/protocol.mjs");
  process.exit(1);
}
const providers = [...providersMatch[1].matchAll(/"([a-z]+)"/g)].map((match) => match[1]);

const HOSTS = { claude: "claude.ai", qwen: "qwen.ai", hark: "hark.com", googleai: "google.com", brave: "brave.com" };
const LABELS = { claude: "Claude", qwen: "Qwen", hark: "Hark", googleai: "Google AI", brave: "Brave Leo" };

const manifest = JSON.parse(read("extension/manifest.json"));
const firefoxManifest = JSON.parse(read("extension/manifest.firefox.json"));
const serviceWorker = read("extension/service_worker.js");
const bridge = read("extension/bridge.js");
const providersModule = read("mcp/lib/providers.mjs");
const guide = read("docs/guide.md");
const readme = read("README.md");

const failures = [];
const check = (condition, message) => {
  if (!condition) failures.push(message);
};

for (const provider of providers) {
  const engineFile = "engines/" + provider + ".js";
  check(manifest.host_permissions?.some((entry) => entry.includes(HOSTS[provider] || provider)),
    provider + ": missing host permission for " + (HOSTS[provider] || provider) + " in extension/manifest.json");
  check((firefoxManifest.background?.scripts || []).includes(engineFile),
    provider + ": " + engineFile + " missing from extension/manifest.firefox.json background scripts");
  check(serviceWorker.includes(engineFile),
    provider + ": " + engineFile + " missing from extension/service_worker.js importScripts");
  check(bridge.includes(provider + ":"),
    provider + ": missing dispatch entry in extension/bridge.js ENGINES");
  check(new RegExp("\\b" + provider + "\\s*:").test(protocol),
    provider + ": missing MODELS entry in shared/protocol.mjs");
  check(providersModule.includes(provider + ": {"),
    provider + ": missing PROVIDER_INFO entry in mcp/lib/providers.mjs");
  check(guide.includes(LABELS[provider] || provider),
    provider + ": not mentioned in docs/guide.md");
  check(readme.toLowerCase().includes((LABELS[provider] || provider).toLowerCase()),
    provider + ": not mentioned in README.md");
}

if (failures.length) {
  console.error("Provider touchpoint failures:");
  for (const failure of failures) console.error("  - " + failure);
  console.error("See PROVIDER_CHECKLIST.md.");
  process.exit(1);
}
console.log("All " + providers.length + " providers are registered at every touchpoint.");
