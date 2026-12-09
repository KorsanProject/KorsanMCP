/* Isolated-world receiver: parks the latest captures where diagnostics can read them. */
(() => {
  const api = globalThis.browser || globalThis.chrome;
  window.addEventListener("message", async (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.__qaCapture !== true || !data.entry) return;
    try {
      const current = await api.storage.local.get({ qaCapture: [] });
      const list = Array.isArray(current.qaCapture) ? current.qaCapture.slice(-2) : [];
      list.push(data.entry);
      await api.storage.local.set({ qaCapture: list });
    } catch {}
  });
})();
