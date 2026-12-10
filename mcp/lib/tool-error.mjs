export class ToolError extends Error {
  constructor(message, code, hint) {
    super(message);
    this.code = code || "protocol";
    this.hint = hint || null;
  }
}
