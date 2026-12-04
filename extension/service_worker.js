"use strict";

importScripts(
  "sse.js",
  "engines/claude.js",
  "engines/qwen.js",
  "engines/googleai.js",
  "engines/hark.js",
  "bridge.js",
);

const KEEPALIVE_ALARM = "korsan-mcp-keepalive";

async function boot() {
  try {
    const existing = await chrome.alarms.get(KEEPALIVE_ALARM);
    if (!existing) chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
  } catch {
    // Alarms are best effort; the bridge reconnects on its own too.
  }
  self.KorsanBridge.connect().catch(() => {});
}

chrome.runtime.onInstalled.addListener(() => { boot(); });
chrome.runtime.onStartup.addListener(() => { boot(); });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM) self.KorsanBridge.ensure().catch(() => {});
});

// Clicking the toolbar icon never opens a tab: it only flashes how many of the
// four providers report a signed-in session.
chrome.action.onClicked.addListener(async () => {
  try {
    const providers = await self.KorsanBridge.providers();
    const names = Object.keys(providers);
    const ok = names.filter((name) => providers[name] && providers[name].loggedIn === true).length;
    await chrome.action.setBadgeBackgroundColor({ color: ok > 0 ? "#f59e0b" : "#ef4444" });
    await chrome.action.setBadgeText({ text: ok + "/" + names.length });
    setTimeout(() => {
      chrome.action.setBadgeText({ text: "" }).catch(() => {});
    }, 4000);
  } catch {
    // A badge is cosmetic; ignore failures.
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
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
