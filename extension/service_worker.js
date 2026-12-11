"use strict";

if (typeof importScripts === "function") {
  importScripts(
    "browser-api.js",
    "sse.js",
    "engines/claude.js",
    "engines/qwen.js",
    "engines/googleai.js",
    "engines/brave.js",
    "engines/hark.js",
    "bridge.js",
  );
}

const KEEPALIVE_ALARM = "korsan-mcp-keepalive";

async function boot() {
  try {
    const existing = await korsanBrowser.alarms.get(KEEPALIVE_ALARM);
    if (!existing) await korsanBrowser.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
  } catch {
    // Alarms are best effort; the bridge reconnects on its own too.
  }
  self.KorsanBridge.connect().catch(() => {});
}

korsanBrowser.runtime.onInstalled.addListener(() => { boot(); });
korsanBrowser.runtime.onStartup.addListener(() => { boot(); });
korsanBrowser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM) self.KorsanBridge.ensure().catch(() => {});
});

// Clicking the toolbar icon never opens a tab: it only flashes how many of the
// five providers report a signed-in session.
korsanBrowser.action.onClicked.addListener(async () => {
  try {
    const providers = await self.KorsanBridge.providers();
    const names = Object.keys(providers);
    const ok = names.filter((name) => providers[name] && providers[name].loggedIn === true).length;
    await korsanBrowser.action.setBadgeBackgroundColor({ color: ok > 0 ? "#f59e0b" : "#ef4444" });
    await korsanBrowser.action.setBadgeText({ text: ok + "/" + names.length });
    setTimeout(() => {
      korsanBrowser.action.setBadgeText({ text: "" }).catch(() => {});
    }, 4000);
  } catch {
    // A badge is cosmetic; ignore failures.
  }
});

korsanBrowser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== "korsan-mcp-status") return false;
  (async () => {
    try {
      const providers = await self.KorsanBridge.providers();
      sendResponse({ ok: true, providers, bridge: self.KorsanBridge.status() });
    } catch (err) {
      sendResponse({ ok: false, error: String((err && err.message) || err) });
    }
  })();
  return true;
});

boot();
