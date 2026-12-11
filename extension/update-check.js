"use strict";

// Daily update check for the extension itself. An unpacked extension
// cannot replace its own files, so the check never installs anything:
// it records the latest GitHub release in storage (the bridge reports
// it in hello/korsan_status) and flags the toolbar badge when a newer
// version exists. The MCP server's `setup update --auto` / `setup
// repair` performs the actual file update on disk. Opt out by setting
// storage.local.updateCheckDisabled = true.
const KorsanUpdateCheck = (() => {
  const API_URL = "https://api.github.com/repos/KorsanProject/KorsanMCP/releases/latest";
  const ALARM_NAME = "korsan-mcp-update-check";
  const DAY_MS = 24 * 60 * 60 * 1000;

  function parseVersion(value) {
    const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(String(value || "").trim());
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
  }

  function compareVersions(a, b) {
    const pa = parseVersion(a);
    const pb = parseVersion(b);
    if (!pa || !pb) return 0;
    for (let i = 0; i < 3; i += 1) {
      if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
    }
    return 0;
  }

  function sanitize(value) {
    if (!value || typeof value !== "object") return null;
    return {
      checkedAt: typeof value.checkedAt === "number" ? value.checkedAt : null,
      currentVersion: typeof value.currentVersion === "string" ? value.currentVersion.slice(0, 64) : null,
      latestVersion: typeof value.latestVersion === "string" ? value.latestVersion.slice(0, 64) : null,
      updateAvailable: value.updateAvailable === true,
      url: typeof value.url === "string" ? value.url.slice(0, 500) : null,
      ...(typeof value.error === "string" ? { error: value.error.slice(0, 200) } : {}),
    };
  }

  async function peek() {
    try {
      const stored = await korsanBrowser.storage.local.get(["updateCheck"]);
      return sanitize(stored.updateCheck);
    } catch {
      return null;
    }
  }

  async function reflectBadge(result) {
    try {
      if (result?.updateAvailable === true) {
        await korsanBrowser.action.setBadgeBackgroundColor({ color: "#2563eb" });
        await korsanBrowser.action.setBadgeText({ text: "!" });
      } else {
        await korsanBrowser.action.setBadgeText({ text: "" });
      }
    } catch { /* badge is cosmetic */ }
  }

  async function checkNow({ force = false } = {}) {
    const stored = await korsanBrowser.storage.local.get(["updateCheck", "updateCheckDisabled", "updateCheckUrl"]);
    if (stored.updateCheckDisabled === true) {
      await reflectBadge(null);
      return { disabled: true };
    }
    const cached = sanitize(stored.updateCheck);
    if (!force && cached?.checkedAt && Date.now() - cached.checkedAt < DAY_MS) {
      await reflectBadge(cached);
      return cached;
    }
    const current = korsanBrowser.runtime.getManifest().version;
    try {
      const url = typeof stored.updateCheckUrl === "string" && stored.updateCheckUrl ? stored.updateCheckUrl : API_URL;
      const response = await fetch(url, { headers: { Accept: "application/vnd.github+json" } });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const data = await response.json();
      const latest = String(data?.tag_name || "").replace(/^v/, "");
      const result = sanitize({
        checkedAt: Date.now(),
        currentVersion: current,
        latestVersion: latest || null,
        updateAvailable: latest ? compareVersions(latest, current) > 0 : false,
        url: typeof data?.html_url === "string" ? data.html_url : null,
      });
      await korsanBrowser.storage.local.set({ updateCheck: result });
      await reflectBadge(result);
      return result;
    } catch (err) {
      const result = sanitize({
        ...(cached || {}),
        checkedAt: Date.now(),
        error: String((err && err.message) || err),
      });
      try { await korsanBrowser.storage.local.set({ updateCheck: result }); } catch { /* storage is best effort */ }
      return result;
    }
  }

  async function ensureDailyCheck() {
    try {
      const existing = await korsanBrowser.alarms.get(ALARM_NAME);
      if (!existing) await korsanBrowser.alarms.create(ALARM_NAME, { periodInMinutes: 60 * 24 });
    } catch { /* alarms are best effort */ }
    return checkNow();
  }

  try {
    korsanBrowser.alarms?.onAlarm?.addListener?.((alarm) => {
      if (alarm?.name === ALARM_NAME) checkNow({ force: true }).catch(() => {});
    });
  } catch { /* listener registration is best effort */ }

  return { ALARM_NAME, checkNow, ensureDailyCheck, peek, compareVersions };
})();

self.KorsanUpdateCheck = KorsanUpdateCheck;
