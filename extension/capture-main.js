/* MAIN-world sniffer: mirrors the site's own completion requests so the
 * bridge can compare them with what the engine sends. Read-only clone. */
(() => {
  if (window.__qaCaptureInstalled) return;
  window.__qaCaptureInstalled = true;
  const MAX = 6000;
  const send = (entry) => {
    try { window.postMessage({ __qaCapture: true, entry }, "*"); } catch {}
  };
  const matches = (url) => typeof url === "string" && url.includes("/api/v2/chat/completions");
  const headersOf = (headers) => {
    const out = {};
    try {
      if (!headers) return out;
      if (typeof Headers !== "undefined" && headers instanceof Headers) headers.forEach((v, k) => { out[k] = v; });
      else if (Array.isArray(headers)) headers.forEach((pair) => { out[String(pair[0]).toLowerCase()] = String(pair[1]); });
      else Object.keys(headers).forEach((k) => { out[String(k).toLowerCase()] = String(headers[k]); });
    } catch {}
    return out;
  };
  const bodyOf = (init) => {
    try {
      if (!init || typeof init.body !== "string") return null;
      return init.body.slice(0, MAX);
    } catch { return null; }
  };
  const original = window.fetch;
  if (!original) return;
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    if (!matches(url)) return original.apply(this, arguments);
    const entry = {
      at: Date.now(),
      url: String(url).slice(0, 300),
      requestHeaders: headersOf(init && init.headers),
      requestBody: bodyOf(init),
      status: 0,
      contentType: "",
      sse: "",
    };
    const promise = original.apply(this, arguments);
    promise.then((response) => {
      entry.status = response.status;
      entry.contentType = response.headers.get("content-type") || "";
      try {
        response.clone().text().then((text) => {
          entry.sse = String(text).slice(0, MAX);
          send(entry);
        }).catch(() => send(entry));
      } catch { send(entry); }
      return response;
    }, () => {});
    return promise;
  };
})();