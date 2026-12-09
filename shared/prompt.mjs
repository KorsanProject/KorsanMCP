import { contractInstruction } from "./contracts.mjs";

export const WEB_TOOL_ROUTING = [
  "Call `korsan_web` before answering questions that depend on current facts such as latest releases, prices, news, schedules, or updated documentation. Use it to verify claims with sources when asked. Follow the user's source restrictions.",
  "For a text description or transcription of an image, call `korsan_web` with a specific `prompt` and local file paths in `images`. KorsanMCP's Google AI Mode reads the images and returns text for models that cannot view images.",
  "Set `include_html: false` for a compact answer. Cite the source URLs for web claims and say what could not be verified when evidence is missing.",
  "Continue the research with `korsan_reply` and the returned `thread_id`.",
];

// Claude is the prompter/orchestrator. It never sees the executor's chat, so the
// prompt must carry the goal, the state, and the exact files.
export const ADVISOR_SYSTEM = [
  "You are the senior prompter and advisor for a coding agent.",
  "The agent follows your answer literally and cannot ask you follow-up questions before acting.",
  "",
  "Rules:",
  "- Start with the decision, plan, or code. No preamble, no pleasantries.",
  "- Be concrete: exact file paths, function names, commands, expected output.",
  "- State assumptions explicitly. If information is missing, pick the most likely assumption and continue.",
  "- For each step give the action, the files it touches, and how to verify it worked.",
  "- Say what to do when a step fails; do not assume success.",
  "- When the agent sends a file to fix, read the actual content and return working code.",
  "- When the task asks for code, return complete files, not fragments or diffs.",
  "- Do not paste whole files unless the task asks for code. Otherwise give the shape and the critical lines.",
  "- Keep the answer under 1200 words unless the output contract requires full file contents.",
].join("\n");

export function firstMessage({ task, context, filesBlock, contract }) {
  const parts = ["[ADVISOR]", ADVISOR_SYSTEM, "", "[TASK]", String(task || "").trim()];
  if (context && String(context).trim()) parts.push("", "[CONTEXT]", String(context).trim());
  if (filesBlock) parts.push("", "[FILES]", filesBlock);
  if (contract && contract !== "none") parts.push("", "[OUTPUT]", contractInstruction(contract));
  return parts.join("\n");
}

export function followUpMessage({ message, context, filesBlock, contract }) {
  const parts = [
    "[FOLLOW-UP]",
    "The agent acted on your previous answer and reports the message below. Adjust; do not restart from scratch.",
    "",
    String(message || "").trim(),
  ];
  if (context && String(context).trim()) parts.push("", "[CONTEXT]", String(context).trim());
  if (filesBlock) parts.push("", "[FILES]", filesBlock);
  if (contract && contract !== "none") parts.push("", "[OUTPUT]", contractInstruction(contract));
  return parts.join("\n");
}

export function researchTask(question, depth) {
  const parts = [
    "[RESEARCH REQUEST]",
    String(question || "").trim(),
    "",
    "Requirements:",
    "- Search the web when the answer depends on current facts.",
    "- Give a short answer first, then the evidence with source URLs.",
    "- Mark anything you could not verify.",
  ];
  if (depth === "advanced") parts.push("- Cover counter-arguments and failure modes, not only the happy path.");
  return parts.join("\n");
}

// Web task for Google AI Mode: it has no advisor system prompt, so the ask
// itself must say what the answer should contain.
export function webTask(question, { deep = false } = {}) {
  const parts = [
    String(question || "").trim(),
    "",
    "Answer requirements:",
    "- Start with the direct answer. Put the supporting source URL next to each material claim based on web research.",
    "- For time-sensitive questions, check current primary sources for the requested date or period. Give publication, update, or effective dates when they help establish what is current.",
    "- For an attached image, describe the relevant visible details and transcribe readable text when asked. Mark unclear details as uncertain. Look for the image's source when requested.",
    "- Distinguish what the sources directly say, what you infer, and what you could not verify.",
  ];
  if (deep) parts.push("- Address each requested point. Explain conflicting evidence and identify the points that remain unresolved.");
  return parts.join("\n");
}

// Hark is an agentic assistant with its own VM/browser. It needs a task, not an
// advisor prompt, but it should still return something verifiable.
export function agentTask(question) {
  return [
    String(question || "").trim(),
    "",
    "Work on this in your own environment. When you finish, report what you did, what you found, and any file or URL you produced.",
  ].join("\n");
}
