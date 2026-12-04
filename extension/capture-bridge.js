/* Isolated-world receiver: parks the latest captures where diagnostics can read them. */
(() => {
  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.__qaCapture !== true || !data.entry) return;
    try {
      chrome.storage.local.get({ qaCapture: [] }, (current) => {
        const list = Array.isArray(current.qaCapture) ? current.qaCapture.slice(-2) : [];
        list.push(data.entry);
        chrome.storage.local.set({ qaCapture: list });
      });
    } catch {}
  });
})();