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
  if (!message || typeof message.type !== "string") return false;
  if (message.type === "korsan-brave-import") {
    // brave-sync.js (Ask Brave content script) forwards the web UI's
    // conversation list and symmetric keys. Merge them into extension
    // storage so the Brave engine can resume those conversations; the
    // engines/brave.js threads op reads the same keys.
    (async () => {
      try {
        const incoming = Array.isArray(message.conversations) ? message.conversations : [];
        const incomingKeys = message.keys && typeof message.keys === "object" ? message.keys : {};
        const stored = await korsanBrowser.storage.local.get(["braveImportedConversations", "braveConversationKeys"]);
        const previous = stored.braveImportedConversations && Array.isArray(stored.braveImportedConversations.conversations)
          ? stored.braveImportedConversations.conversations
          : [];
        const byId = new Map();
        for (const item of previous) if (item && item.id) byId.set(String(item.id), item);
        for (const item of incoming) {
          if (!item || !item.id || typeof item.id !== "string") continue;
          byId.set(item.id, { id: item.id, query: String(item.query || ""), ts: typeof item.ts === "number" ? item.ts : null });
        }
        const conversations = [...byId.values()].sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 100);
        const keys = { ...(stored.braveConversationKeys && typeof stored.braveConversationKeys === "object" ? stored.braveConversationKeys : {}), ...incomingKeys };
        await korsanBrowser.storage.local.set({
          braveImportedConversations: { conversations, updatedAt: Date.now() },
          braveConversationKeys: keys,
        });
        sendResponse({ ok: true, count: conversations.length });
      } catch {
        sendResponse({ ok: false });
      }
    })();
    return true;
  }
  if (message.type !== "korsan-mcp-status") return false;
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
