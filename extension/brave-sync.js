"use strict";

// Ask Brave import sync (content script on search.brave.com/ask).
//
// Brave's web UI keeps its conversation history and per-conversation
// symmetric keys in localStorage (`app.tapConversations`,
// `app.conversationKeys`). This script copies those two entries into
// extension storage so KorsanMCP can resume conversations that were started
// in the web UI. It never reads cookies and never modifies page storage.

(function () {
  const runtime = globalThis.browser?.runtime || globalThis.chrome?.runtime;
  if (!runtime?.sendMessage) return;

  function sync() {
    try {
      const rawConversations = window.localStorage.getItem("app.tapConversations");
      const rawKeys = window.localStorage.getItem("app.conversationKeys");
      const conversations = rawConversations ? JSON.parse(rawConversations) : [];
      const keys = rawKeys ? JSON.parse(rawKeys) : {};
      if (!Array.isArray(conversations) && (typeof keys !== "object" || !keys)) return;
      const payload = {
        type: "korsan-brave-import",
        conversations: Array.isArray(conversations) ? conversations : [],
        keys: keys && typeof keys === "object" ? keys : {},
      };
      if (!payload.conversations.length && !Object.keys(payload.keys).length) return;
      const sent = runtime.sendMessage(payload);
      if (sent && typeof sent.catch === "function") sent.catch(() => {});
    } catch {
      // Storage unavailable (private mode, blocked) — nothing to sync.
    }
  }

  sync();
  // The UI writes history entries while streaming; pick those up shortly
  // after load and whenever another tab changes the same storage keys.
  setTimeout(sync, 3000);
  window.addEventListener("storage", (event) => {
    if (event.key === "app.tapConversations" || event.key === "app.conversationKeys") sync();
  });
})();
