import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const UPDATE_REPO = "KorsanProject/KorsanMCP";
export const UPDATE_DEFAULT_BASE_URL = "https://api.github.com";

export function korsanHome() {
  return process.env.KORSAN_MCP_HOME ? path.resolve(process.env.KORSAN_MCP_HOME) : path.join(os.homedir(), ".korsan-mcp");
}

export function parseTagVersion(tag) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(tag || "").trim());
  return match ? match[1] + "." + match[2] + "." + match[3] : null;
}

export function compareVersions(left, right) {
  const parse = (value) => String(value || "").replace(/^v/, "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) > (b[index] || 0) ? 1 : -1;
  }
  return 0;
}

export function selectReleaseAssets(release) {
  const version = parseTagVersion(release?.tag_name);
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const byName = new Map(assets.map((asset) => [asset.name, asset]));
  const tarballName = version ? "korsan-mcp-v" + version + ".tar.gz" : null;
  return {
    version,
    tag: release?.tag_name || null,
    tarball: tarballName ? byName.get(tarballName) || null : null,
    checksums: byName.get("SHA256SUMS.txt") || null,
    url: release?.html_url || null,
  };
}

export function parseChecksums(text) {
  const sums = new Map();
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = /^([0-9a-f]{64})\s{2}([^*\s].*)$/i.exec(line.trim());
    if (match) sums.set(match[2].trim(), match[1].toLowerCase());
  }
  return sums;
}

export async function sha256File(file) {
  const hash = crypto.createHash("sha256");
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", resolve);
    stream.on("error", reject);
  });
  return hash.digest("hex");
}

export function detectInstallMode(serverPath) {
  const serverDir = path.dirname(path.resolve(serverPath));
  // Git checkout: walk up looking for a .git entry.
  let dir = serverDir;
  for (let depth = 0; depth < 8; depth += 1) {
    if (fs.existsSync(path.join(dir, ".git"))) {
      return { mode: "git", root: dir };
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const normalized = serverPath.split(path.sep).join("/");
  const npmMarker = "/node_modules/korsan-mcp/";
  const npmIndex = normalized.indexOf(npmMarker);
  if (npmIndex >= 0) {
    return { mode: "npm", root: normalized.slice(0, npmIndex + "/node_modules/korsan-mcp".length) };
  }
  const appDir = path.join(korsanHome(), "app");
  if (serverDir === path.join(appDir, "mcp")) {
    return { mode: "app", root: appDir };
  }
  return { mode: "unknown", root: path.dirname(serverDir) };
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: { accept: "application/vnd.github+json", "user-agent": "korsan-mcp-update" },
    signal: AbortSignal.timeout(20000),
    redirect: "follow",
  });
  if (!response.ok) throw new Error("GitHub API returned HTTP " + response.status + " for " + url);
  return response.json();
}

export async function fetchLatestRelease(baseUrl = UPDATE_DEFAULT_BASE_URL) {
  const base = String(baseUrl || UPDATE_DEFAULT_BASE_URL).replace(/\/$/, "");
  const release = await fetchJson(base + "/repos/" + UPDATE_REPO + "/releases/latest");
  return summarizeRelease(release);
}

export async function fetchReleaseByTag(tag, baseUrl = UPDATE_DEFAULT_BASE_URL) {
  const base = String(baseUrl || UPDATE_DEFAULT_BASE_URL).replace(/\/$/, "");
  const release = await fetchJson(base + "/repos/" + UPDATE_REPO + "/releases/tags/" + encodeURIComponent(tag));
  return summarizeRelease(release);
}

function summarizeRelease(release) {
  const selected = selectReleaseAssets(release);
  return {
    tag: selected.tag,
    version: selected.version,
    url: selected.url,
    tarballAsset: selected.tarball ? { name: selected.tarball.name, url: selected.tarball.browser_download_url } : null,
    checksumsAsset: selected.checksums ? { name: selected.checksums.name, url: selected.checksums.browser_download_url } : null,
  };
}

export async function checkForUpdate(currentVersion, baseUrl = UPDATE_DEFAULT_BASE_URL) {
  try {
    const release = await fetchLatestRelease(baseUrl);
    if (!release.version) return { ok: false, error: "Latest release had no parsable version tag" };
    return {
      ok: true,
      latestVersion: release.version,
      updateAvailable: compareVersions(release.version, currentVersion) > 0,
      releaseUrl: release.url,
      release,
    };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

function spawnText(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve({ stdout, stderr }) : reject(new Error(command + " exited " + code + ": " + stderr.trim().slice(0, 400)))));
  });
}

export async function validateArchiveEntries(archivePath) {
  const { stdout } = await spawnText("tar", ["-tf", archivePath]);
  const entries = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (const entry of entries) {
    if (entry.startsWith("/") || /^[A-Za-z]:/.test(entry) || entry.split(/[\\/]/).includes("..")) {
      throw new Error("Refusing archive with unsafe entry: " + entry);
    }
  }
  return entries;
}

export async function performAppUpdate({ release, home, log = () => {} }) {
  const base = path.join(home, "app");
  const backup = path.join(home, "app.old");
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "korsan-update-"));
  try {
    if (!release?.tarballAsset?.url) {
      throw new Error("Latest release has no source tarball asset (korsan-mcp-<tag>.tar.gz). Update the release workflow or reinstall via INSTALL.md.");
    }
    const tarballPath = path.join(work, release.tarballAsset.name);
    log("Downloading " + release.tarballAsset.name + " ...");
    const response = await fetch(release.tarballAsset.url, { redirect: "follow", signal: AbortSignal.timeout(180000) });
    if (!response.ok) throw new Error("Download failed with HTTP " + response.status);
    fs.writeFileSync(tarballPath, Buffer.from(await response.arrayBuffer()));

    let verified = false;
    if (release.checksumsAsset?.url) {
      const sumsResponse = await fetch(release.checksumsAsset.url, { redirect: "follow", signal: AbortSignal.timeout(60000) });
      if (!sumsResponse.ok) throw new Error("Checksum download failed with HTTP " + sumsResponse.status);
      const expected = parseChecksums(await sumsResponse.text()).get(release.tarballAsset.name);
      if (!expected) throw new Error("SHA256SUMS.txt has no entry for " + release.tarballAsset.name);
      const actual = await sha256File(tarballPath);
      if (actual !== expected) throw new Error("Checksum mismatch for " + release.tarballAsset.name + " (expected " + expected + ", got " + actual + "). Aborting before installing anything.");
      verified = true;
      log("Checksum verified.");
    } else {
      log("WARNING: release has no SHA256SUMS.txt; installing without checksum verification.");
    }

    await validateArchiveEntries(tarballPath);
    const staging = path.join(work, "extracted");
    fs.mkdirSync(staging, { recursive: true });
    await spawnText("tar", ["-xf", tarballPath, "-C", staging]);
    const extractedRoot = path.join(staging, "korsan-mcp-v" + release.version);
    const packageJson = JSON.parse(fs.readFileSync(path.join(extractedRoot, "package.json"), "utf8"));
    if (packageJson.version !== release.version) {
      throw new Error("Downloaded package version " + packageJson.version + " does not match release " + release.version + ". Aborting.");
    }

    if (fs.existsSync(backup)) fs.rmSync(backup, { recursive: true, force: true });
    let hadPrevious = false;
    if (fs.existsSync(base)) {
      fs.renameSync(base, backup);
      hadPrevious = true;
    }
    try {
      fs.renameSync(extractedRoot, base);
    } catch (err) {
      // Cross-device rename fallback: copy then clean up.
      try {
        fs.cpSync(extractedRoot, base, { recursive: true });
      } catch {
        if (hadPrevious && !fs.existsSync(base)) {
          try { fs.renameSync(backup, base); } catch { /* restore failed; backup retained */ }
        }
        throw err;
      }
    }
    return { installedVersion: release.version, backupPath: hadPrevious ? backup : null, checksumVerified: verified };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

export async function performGitUpdate(root, log = () => {}) {
  const { stdout: status } = await spawnText("git", ["status", "--porcelain"], { cwd: root });
  if (status.trim()) {
    throw new Error("Git working tree at " + root + " has uncommitted changes. Commit or stash them, then re-run update.");
  }
  log("Pulling latest changes in " + root + " ...");
  await spawnText("git", ["pull", "--ff-only"], { cwd: root });
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  return { installedVersion: pkg.version || null };
}
