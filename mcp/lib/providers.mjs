import { DEFAULTS, MODELS } from "../../shared/protocol.mjs";

// What each provider can do, so the server never sends an argument the engine
// does not understand (and the tool schemas stay honest).
export const PROVIDER_INFO = {
  claude: {
    key: "claude",
    label: "Claude Sonnet 5.5",
    role: "prompter",
    model: MODELS.claude,
    caps: { threads: true, contracts: true, files: true, attachments: true, effort: true, runJs: true, models: true, unblock: true, diagnostics: true },
    defaultTimeoutMs: DEFAULTS.thinkTimeoutMs,
    fallback: "qwen",
  },
  qwen: {
    key: "qwen",
    label: "Qwen4-Max",
    role: "fallback-prompter",
    model: MODELS.qwen,
    caps: { threads: true, contracts: true, files: true, attachments: true, effort: false, runJs: false, models: true, unblock: true, diagnostics: true },
    defaultTimeoutMs: DEFAULTS.thinkTimeoutMs,
    fallback: null,
  },
  hark: {
    key: "hark",
    label: "Hark agent (own VM + browser)",
    role: "agent",
    model: MODELS.hark,
    caps: { threads: false, contracts: false, files: false, attachments: true, effort: false, runJs: false, models: false, unblock: false, diagnostics: false },
    defaultTimeoutMs: DEFAULTS.agentTimeoutMs,
    fallback: null,
  },
  googleai: {
    key: "googleai",
    label: "Google AI Mode",
    role: "web",
    model: MODELS.googleai,
    caps: { threads: true, contracts: false, files: false, attachments: true, images: true, effort: false, runJs: false, models: false, unblock: false, diagnostics: false },
    defaultTimeoutMs: DEFAULTS.webTimeoutMs,
    fallback: null,
  },
  brave: {
    key: "brave",
    label: "Brave Leo (Ask Brave)",
    role: "web",
    model: MODELS.brave,
    caps: { threads: true, contracts: false, files: false, attachments: true, images: true, effort: false, runJs: false, models: false, unblock: false, diagnostics: false },
    defaultTimeoutMs: DEFAULTS.webTimeoutMs,
    fallback: null,
  },
};

// Failures that mean "this provider is unavailable right now" and are worth
// retrying on the fallback provider. Client-side or bridge-level errors are not.
// "stopped" is deliberately absent: a call the user cancelled must not be
// retried on the fallback provider behind their back.
export const FALLBACK_CODES = new Set(["quota", "model_limit", "risk", "auth", "busy", "timeout", "upstream"]);

// Errors where switching provider cannot help: the same extension/bridge or the
// same local files are involved.
export const NO_FALLBACK_CODES = new Set(["no_extension", "bridge", "protocol", "files", "attachments", "extension", "extension_outdated", "code", "brave_challenge", "brave_rate_limited", "brave_document_disabled", "brave_no_tab", "brave_stall"]);

export const HINTS = {
  no_extension: "Run korsan-mcp setup extension --install in the same desktop session as your open browser. Keep the browser open and signed in.",
  auth: "Open the provider site in the browser that runs Korsan MCP Bridge and sign in directly (claude.ai, chat.qwen.ai / www.qwen.com, hark.com/chat, google.com, or search.brave.com).",
  brave_challenge: "Brave Leo asked for a browser check (HTTP 429 challenge). Open https://search.brave.com/ask in the browser that runs Korsan MCP Bridge, complete the check or ask a question there, then retry. If that Ask tab is already open, korsan_unblock with provider 'brave' reloads it first.",
  brave_no_tab: "Open https://search.brave.com/ask in the browser that runs Korsan MCP Bridge first, then retry korsan_unblock with provider 'brave'.",
  brave_rate_limited: "Brave Leo rate-limited this session (HTTP 429). Wait a little and retry; if it repeats, open https://search.brave.com/ask in the bridge browser and check it answers there.",
  brave_document_disabled: "Brave Leo document upload is behind Brave's tapDocumentUpload experimental flag for this session. Enable document upload on https://search.brave.com/ask for this profile, or send the content as text or as an image instead.",
  risk: "The provider raised a browser/captcha check. Call korsan_unblock with the same provider so an already-open tab refreshes, pass the check there, then retry. No tab is ever opened for you.",
  model_limit: "The requested model is not available on the signed-in account. Call korsan_models to list what the account can use.",
  quota: "The account hit a usage or rate limit. Wait for the reset window shown in the error, or let korsan_prompt fall back to Qwen.",
  busy: "Another call on the same provider is still running. Wait for it to finish, or retry (korsan_prompt can fall back to Qwen automatically).",
  timeout: "The provider took too long. Retry with less context (fewer files) or a higher timeout_ms.",
  files: "Pass absolute paths, or set cwd so relative paths resolve, and check that each file exists. The server refuses to send a prompt when none of the requested files could be read.",
  attachments: "Pass absolute paths to files that should be uploaded. Check that each file exists, is under 20 MB, and is not a secret file.",
  stopped: "The request was stopped with korsan_stop.",
  upstream: "The provider returned an unexpected answer. Retry once. If it repeats, open the provider site in your signed-in browser and check it still works.",
  bridge: "The local KorsanMCP bridge could not be reached. Restart the MCP server (or the daemon) and reload the extension.",
  extension: "The bridge could not talk to the extension. Run korsan-mcp setup extension --install in the same desktop session as your open browser.",
  extension_outdated: "The extension build is older than the MCP server. Run korsan-mcp setup extension --install to load the bundled extension again.",
};

// Turkish variants for the codes Turkish users hit most; selected with
// KORSAN_LANG=tr. Everything else falls back to the English HINTS above.
export const HINTS_TR = {
  no_extension: "Aynı masaüstü oturumunda `korsan-mcp setup extension --install` çalıştırın. Tarayıcıyı açık ve oturumu açık tutun.",
  brave_challenge: "Brave Leo tarayıcı kontrolü istedi (HTTP 429). Korsan MCP Bridge'in çalıştığı tarayıcıda https://search.brave.com/ask sitesini açın, kontrolü tamamlayın veya orada bir soru sorun, sonra tekrar deneyin. Ask sekmesi zaten açıksa korsan_unblock (provider: brave) önce onu yeniler.",
  brave_rate_limited: "Brave Leo bu oturumu sınırlandırdı (HTTP 429). Biraz bekleyip tekrar deneyin; tekrarlanırsa köprü tarayıcısında https://search.brave.com/ask adresini açıp orada cevap verdiğini kontrol edin.",
  brave_document_disabled: "Brave Leo belge yükleme, bu oturum için Brave'in tapDocumentUpload deneysel işaretinin arkasında. Bu profil için https://search.brave.com/ask adresinde belge yüklemeyi etkinleştirin veya içeriği metin/görsel olarak gönderin.",
  brave_no_tab: "Önce köprü tarayıcısında https://search.brave.com/ask adresini açın, sonra korsan_unblock (provider: brave) ile tekrar deneyin.",
};

export function hintFor(code) {
  if (process.env.KORSAN_LANG === "tr" && HINTS_TR[code]) return HINTS_TR[code];
  return HINTS[code] || null;
}
