export function activeClients(env = process.env) {
  return [
    [Boolean(env.CODEX_THREAD_ID), "codex"],
    [env.CLAUDECODE === "1", "claude-code"],
    [env.OPENCODE === "1", "opencode"],
    [env.GEMINI_CLI === "1", "gemini"],
    [env.CURSOR_AGENT === "1", "cursor"],
  ].filter(([active]) => active).map(([, name]) => name);
}
