// Bump every version string that must move together, or verify they agree.
// Usage: node scripts/bump-version.mjs <x.y.z> | node scripts/bump-version.mjs --check
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TARGETS = [
  { rel: "package.json", pattern: /"version":\s*"([^"]+)"/, replace: (v) => `"version": "${v}"` },
  { rel: "shared/protocol.mjs", pattern: /export const VERSION = "([^"]+)"/, replace: (v) => `export const VERSION = "${v}"` },
  { rel: "extension/manifest.json", pattern: /"version":\s*"([^"]+)"/, replace: (v) => `"version": "${v}"` },
  { rel: "extension/manifest.firefox.json", pattern: /"version":\s*"([^"]+)"/, replace: (v) => `"version": "${v}"` },
  { rel: "scripts/install.ps1", pattern: /\$agentRelease = \[version\]"([^"]+)"/, replace: (v) => `$agentRelease = [version]"${v}"` },
  { rel: "scripts/install.sh", pattern: /AGENT_RELEASE="([^"]+)"/, replace: (v) => `AGENT_RELEASE="${v}"` },
  { rel: "server.json", pattern: /"version":\s*"([^"]+)"/g, replace: (v) => `"version": "${v}"`, optional: true },
];

function readTarget(target) {
  const file = path.join(root, target.rel);
  if (target.optional && !fs.existsSync(file)) return null;
  return { file, text: fs.readFileSync(file, "utf8") };
}

function currentVersions() {
  const versions = new Map();
  for (const target of TARGETS) {
    const loaded = readTarget(target);
    if (!loaded) continue;
    const match = loaded.text.match(new RegExp(target.pattern.source));
    versions.set(target.rel, match ? match[1] : null);
  }
  return versions;
}

const arg = process.argv[2];
if (arg === "--check") {
  const versions = currentVersions();
  const expected = versions.get("package.json");
  const mismatches = [...versions.entries()].filter(([, value]) => value !== expected);
  if (mismatches.length) {
    console.error("Version mismatch (package.json is " + expected + "):");
    for (const [rel, value] of mismatches) console.error("  " + rel + ": " + (value ?? "(not found)"));
    process.exit(1);
  }
  console.log("All version strings agree on " + expected + ".");
  process.exit(0);
}

if (!arg || !/^\d+\.\d+\.\d+$/.test(arg)) {
  console.error("Usage: node scripts/bump-version.mjs <x.y.z> | --check");
  process.exit(2);
}

for (const target of TARGETS) {
  const loaded = readTarget(target);
  if (!loaded) continue;
  if (!target.pattern.test(loaded.text)) {
    console.error("No version pattern found in " + target.rel);
    process.exit(1);
  }
  const updated = loaded.text.replace(target.pattern, () => target.replace(arg));
  fs.writeFileSync(loaded.file, updated, "utf8");
  console.log(target.rel + " -> " + arg);
}
console.log("Remember: add the CHANGELOG entry, then tag v" + arg + ".");
