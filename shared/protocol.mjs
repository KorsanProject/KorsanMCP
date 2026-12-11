export const VERSION = "2.13.0";
export const PROTOCOL_VERSION = "2025-06-18";
export const HOST = "127.0.0.1";
export const PORT = Number(process.env.KORSAN_MCP_PORT) || 8790;

// One extension hosts five engines. The MCP server routes every call by provider.
export const PROVIDERS = ["claude", "qwen", "hark", "googleai", "brave"];
// korsan_prompt accepts "auto": Claude first, Qwen when Claude is unavailable.
export const PROMPT_PROVIDERS = ["auto", "claude", "qwen"];

export const MODES = ["auto", "thinking", "fast"];
export const CONTRACTS = ["none", "plan", "decision", "checklist", "review", "code"];
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export const THINKING_MODES = ["off", "auto"];

export const DEFAULTS = {
  mode: "thinking",
  contract: "plan",
  webSearch: true,
  thinkTimeoutMs: 300000,
  researchTimeoutMs: 480000,
  agentTimeoutMs: 900000,
  webTimeoutMs: 240000,
};

export const LIMITS = {
  maxFileChars: 60000,
  maxTotalChars: 180000,
  minTimeoutMs: 30000,
  maxTimeoutMs: 1800000,
  maxAttachments: 5,
  maxAttachmentBytes: 20 * 1024 * 1024,
  maxAttachmentTotalBytes: 50 * 1024 * 1024,
};

export const THREAD_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export const MODELS = {
  claude: process.env.KORSAN_CLAUDE_MODEL || process.env.CLAUDE_MCP_MODEL || "claude-sonnet-5-5",
  qwen: "qwen4-max",
  hark: "hark-agent",
  googleai: "google-ai-mode",
  brave: process.env.KORSAN_BRAVE_MODEL || "brave-leo",
};
