# Example tool outputs (sanitized shapes)

Realistic shapes so agents know what to expect. Values are illustrative; field names and structure are exact for v2.9.x.

## `korsan_web` (Brave Leo) — structuredContent excerpt

```json
{
  "answer": "The capital of France is **Paris**.",
  "provider": "brave",
  "citations": [
    { "title": "Paris - Wikipedia", "url": "https://en.wikipedia.org/wiki/Paris" },
    { "title": "France | Britannica", "url": "https://www.britannica.com/place/France" }
  ],
  "images": [],
  "followups": ["What is the population of Paris?"],
  "usage": { "promptTokens": 10740, "completionTokens": 29, "reasoningTokens": 0 },
  "brave_conversation_id": "09e80000000000000000000000000000",
  "thread_id": "kor-ab12cd34",
  "timings": { "pageDataMs": 376, "newConversationMs": 301, "streamMs": 2957, "totalMs": 3635 }
}
```

The text content is the answer, then `Sources:` (only sources not already linked in the answer), then a footer line: `[provider: brave | model: brave-leo | thread_id: kor-… | retrieved_at: …]`.

## `korsan_search` — structuredContent excerpt

```json
{
  "query": "Brave Leo",
  "type": "web",
  "results": [
    { "title": "Brave Leo AI | Brave", "url": "https://search.brave.com/go/v1/…", "snippet": "…" },
    { "title": "Paris - Wikipedia", "url": "https://en.wikipedia.org/wiki/Paris", "snippet": "…", "age": "2026-11-20T17:57:36" }
  ],
  "cached": false
}
```

Note: web results may carry Brave's `/go/v1/…` redirect URLs (absolute, working). News/images/videos results use direct URLs.

## `korsan_status` — providers excerpt

```json
{
  "brave": {
    "mode": "api",
    "engineBuild": "brave-leo-2",
    "surface": "Brave Leo (Ask Brave)",
    "loggedIn": null,
    "paid": false,
    "country": "us",
    "documentUploadEnabled": false,
    "busy": false,
    "sessions": 1,
    "tokenTotals": { "promptTokens": 10740, "completionTokens": 29, "reasoningTokens": 0, "asks": 1 }
  }
}
```

With `{"probe": true}` the Brave entry additionally contains `probe: { country, paid, documentUploadEnabled, hasToken, serpVersion }`.

## Error shape

Errors return `isError: true` with `structuredContent.error`, `structuredContent.code` (for example `brave_challenge`, `brave_rate_limited`, `brave_document_disabled`, `quota`, `no_extension`) and a human `hint`. A stopped or stalled Brave turn also carries `detail.partialText` with whatever answer text had streamed.
