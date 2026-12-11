"use strict";

// Ask Brave import sync (content script on search.brave.com/ask).
//
// Brave's web UI keeps its conversation history and per-conversation
// symmetric keys in localStorage (`app.tapConversations`,
// `app.conversationKeys`). This script copies those two entries into
// extension storage so KorsanMCP can resume conversations that were started
// in the web UI. It never reads cookies and never modifies page storage.

(function () {
  const runtimeApi = globalThis.browser || globalThis.chrome;
  const runtime = runtimeApi?.runtime;
  if (!runtime?.sendMessage) return;

  async function syncDisabled() {
    try {
      const storage = runtimeApi.storage?.local;
      if (!storage?.get) return false;
      const stored = await storage.get("braveSyncDisabled");
      return stored?.braveSyncDisabled === true;
    } catch {
      return false;
    }
  }

  async function sync() {
    if (await syncDisabled()) return;
    try {
      const rawConversations = window.localStorage.getItem("app.tapConversations");
      const rawKeys = window.localStorage.getItem("app.conversationKeys");
      const conversations = rawConversations ? JSON.parse(rawConversations) : [];
      const keys = rawKeys ? JSON.parse(rawKeys) : {};
      if (!Array.isArray(conversations) && (typeof keys !== "object" || !keys)) return;
      // Always send the authoritative current list (even when empty) so
      // conversations deleted in the web UI disappear from the import too.
      const payload = {
        type: "korsan-brave-import",
        conversations: Array.isArray(conversations) ? conversations : [],
        keys: keys && typeof keys === "object" ? keys : {},
      };
      const sent = runtime.sendMessage(payload);
      if (sent && typeof sent.catch === "function") sent.catch(() => {});
    } catch {
      // Storage unavailable (private mode, blocked) — nothing to sync.
    }
  }

  sync();
  // The UI writes history entries while streaming; the storage event only
  // fires in *other* documents, so also poll periodically while this Ask
  // tab stays open, plus once shortly after load.
  setTimeout(sync, 3000);
  if (typeof setInterval === "function") setInterval(sync, 30000);
  window.addEventListener("storage", (event) => {
    if (event.key === "app.tapConversations" || event.key === "app.conversationKeys") sync();
  });
})();
