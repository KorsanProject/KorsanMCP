const DEFINITIONS = {
  plan: {
    example: '{"summary":"goal in one line","steps":[{"action":"concrete action","files":["src/a.ts"],"verify":"command or check"}],"risks":["..."],"acceptance":["..."]}',
    rules: [
      "steps is a non-empty array; each step has one concrete action.",
      "files lists the exact paths that step touches (may be empty).",
      "verify is the command or observation that proves the step worked.",
    ],
  },
  decision: {
    example: '{"decision":"the chosen option","rationale":"why","next_actions":["..."],"risks":["..."]}',
    rules: [
      "decision states exactly one chosen option.",
      "rationale names the deciding constraint.",
      "next_actions is a non-empty array of concrete actions.",
    ],
  },
  checklist: {
    example: '{"items":["check one","check two"]}',
    rules: ["items is a non-empty array of short, verifiable strings."],
  },
  review: {
    example: '{"verdict":"pass","issues":[{"severity":"high","detail":"..."}],"fixes":["..."]}',
    rules: [
      'verdict is exactly "pass" or "fail".',
      "issues is an array of {severity: high|medium|low, detail}.",
      "fixes is a non-empty array when verdict is fail.",
    ],
  },
  // Code contract: the caller sends a file (attachments/uploads) and gets the
  // full rewritten file back, so it can be written to disk without guessing.
  code: {
    example: '{"summary":"what changed and why","files":[{"path":"src/a.ts","content":"complete file text","complete":true}],"notes":["..."]}',
    rules: [
      "files is a non-empty array; every item is one file the caller should write.",
      "path is the exact path relative to the project root.",
      "content is the COMPLETE file text, never a diff, never a placeholder, never \"...\".",
      'complete is false only when the file is too large to reproduce; notes then says exactly what is missing.',
    ],
  },
};

export const CONTRACT_NAMES = ["none", "plan", "decision", "checklist", "review", "code"];

export function contractInstruction(name) {
  const def = DEFINITIONS[name];
  if (!def) throw new Error("Unknown contract: " + name);
  const lines = [
    "Output contract: " + name + ".",
    "Reply with ONLY one JSON object, no prose and no markdown fences, shaped like:",
    def.example,
    "Rules:",
    ...def.rules.map((rule) => "- " + rule),
  ];
  return lines.join("\n");
}

export function extractJson(text) {
  let raw = String(text == null ? "" : text).trim();
  if (!raw) return { ok: false, error: "reply was empty" };
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) raw = fenced[1].trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return { ok: false, error: "reply contains no JSON object" };
  const candidate = raw.slice(start, end + 1);
  try {
    const value = JSON.parse(candidate);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, error: "JSON value is not an object" };
    }
    return { ok: true, value };
  } catch (err) {
    return { ok: false, error: "JSON parse failed: " + String((err && err.message) || err).slice(0, 160) };
  }
}

function checkPlan(value, errors) {
  if (!Array.isArray(value.steps) || value.steps.length === 0) {
    errors.push("steps must be a non-empty array");
    return;
  }
  value.steps.forEach((step, index) => {
    if (!step || typeof step !== "object" || Array.isArray(step)) {
      errors.push("steps[" + index + "] must be an object");
      return;
    }
    if (typeof step.action !== "string" || !step.action.trim()) {
      errors.push("steps[" + index + "].action must be a non-empty string");
    }
    if (step.files !== undefined && (!Array.isArray(step.files) || step.files.some((f) => typeof f !== "string"))) {
      errors.push("steps[" + index + "].files must be an array of strings");
    }
    if (step.verify !== undefined && typeof step.verify !== "string") {
      errors.push("steps[" + index + "].verify must be a string");
    }
  });
}

function checkDecision(value, errors) {
  if (typeof value.decision !== "string" || !value.decision.trim()) errors.push("decision must be a non-empty string");
  if (typeof value.rationale !== "string" || !value.rationale.trim()) errors.push("rationale must be a non-empty string");
  if (!Array.isArray(value.next_actions) || value.next_actions.length === 0) errors.push("next_actions must be a non-empty array");
}

function checkChecklist(value, errors) {
  if (!Array.isArray(value.items) || value.items.length === 0) {
    errors.push("items must be a non-empty array");
    return;
  }
  value.items.forEach((item, index) => {
    if (typeof item !== "string" || !item.trim()) errors.push("items[" + index + "] must be a non-empty string");
  });
}

function checkReview(value, errors) {
  if (value.verdict !== "pass" && value.verdict !== "fail") errors.push('verdict must be "pass" or "fail"');
  if (value.issues !== undefined) {
    if (!Array.isArray(value.issues)) errors.push("issues must be an array");
    else value.issues.forEach((issue, index) => {
      if (!issue || typeof issue !== "object") errors.push("issues[" + index + "] must be an object");
      else if (typeof issue.detail !== "string" || !issue.detail.trim()) errors.push("issues[" + index + "].detail must be a non-empty string");
    });
  }
  if (value.verdict === "fail" && (!Array.isArray(value.fixes) || value.fixes.length === 0)) {
    errors.push("fixes must be a non-empty array when verdict is fail");
  }
}

function checkCode(value, errors) {
  if (!Array.isArray(value.files) || value.files.length === 0) {
    errors.push("files must be a non-empty array");
    return;
  }
  value.files.forEach((file, index) => {
    if (!file || typeof file !== "object" || Array.isArray(file)) {
      errors.push("files[" + index + "] must be an object");
      return;
    }
    if (typeof file.path !== "string" || !file.path.trim()) errors.push("files[" + index + "].path must be a non-empty string");
    if (typeof file.content !== "string") errors.push("files[" + index + "].content must be a string");
    else if (!file.content.trim()) errors.push("files[" + index + "].content must not be empty");
  });
  if (typeof value.summary !== "string" || !value.summary.trim()) errors.push("summary must be a non-empty string");
}

const CHECKS = { plan: checkPlan, decision: checkDecision, checklist: checkChecklist, review: checkReview, code: checkCode };

export function validateContract(name, value) {
  const check = CHECKS[name];
  if (!check) throw new Error("Unknown contract: " + name);
  const errors = [];
  check(value, errors);
  return errors;
}

export function parseContract(name, text) {
  const extracted = extractJson(text);
  if (!extracted.ok) return { ok: false, value: null, errors: [extracted.error], raw: String(text || "") };
  let value = extracted.value;
  const keys = Object.keys(value);
  if (keys.length === 1 && value[keys[0]] && typeof value[keys[0]] === "object" && !Array.isArray(value[keys[0]])) {
    value = value[keys[0]];
  }
  const errors = validateContract(name, value);
  return { ok: errors.length === 0, value, errors, raw: String(text || "") };
}

export function repairMessage(name, errors) {
  const lines = [
    "Your previous reply did not satisfy the requested JSON contract.",
    "Problems:",
    ...errors.map((item) => "- " + item),
    "",
    "Reply with ONLY the corrected JSON object. No prose, no markdown fences, no explanation.",
    "",
    contractInstruction(name),
  ];
  return lines.join("\n");
}
