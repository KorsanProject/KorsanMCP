import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { childEnv, childExecutable } from "./child-env.mjs";
import { pcResult, pcTool } from "./pc-files.mjs";
import { ToolError } from "./tool-error.mjs";

const COMMANDS = ["node", "npm", "npx", "git", "py", "python", "pwsh", "powershell", "curl"];
const MAX_RUNNING = 8;
const MAX_RETAINED = 32;
const MAX_OUTPUT = 8_000;
const MAX_TIMEOUT = 600_000;
const commandProperties = {
  command: { type: "string", enum: COMMANDS },
  args: { type: "array", items: { type: "string" }, description: "Use [\"--version\"] or node [\"--check\", \"file.js\"]." },
  timeout_ms: { type: "integer", minimum: 1, maximum: MAX_TIMEOUT, default: 30_000 },
};

const fail = (message) => new ToolError(message, "pc_command");

async function prepare(workspace, root, { command, args = ["--version"], timeout_ms: timeout = 30_000 }) {
  if (!COMMANDS.includes(command)) throw fail("Command is outside the allowlist.");
  if (!Array.isArray(args)) throw fail("Command arguments must be an array.");
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT) {
    throw fail("Use a timeout between 1 and 600000 milliseconds.");
  }
  if (command === "node" && args.length === 2 && args[0] === "--check" && typeof args[1] === "string") {
    const entry = await workspace.resolve(root, args[1]);
    if (!entry.stat.isFile()) throw fail("Node syntax checks require a shared file.");
    return { executable: process.execPath, args: ["--check", "--", entry.file], timeout };
  }
  if (args.length !== 1 || args[0] !== "--version") throw fail("These commands support version checks and Node syntax checks.");
  if (command === "node") return { executable: process.execPath, args, timeout };
  if (process.platform === "win32" && (command === "npm" || command === "npx")) {
    return {
      executable: process.execPath,
      args: [path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", command + "-cli.js"), "--version"],
      timeout,
    };
  }
  const executable = await childExecutable(command, root)
    || (command === "python" && process.platform !== "win32" ? await childExecutable("python3", root) : null);
  if (!executable) throw fail(command + " is unavailable on this system.");
  if (command === "powershell" || command === "pwsh") {
    args = ["-NoProfile", "-NonInteractive", "-Command", "$PSVersionTable.PSVersion.ToString()"];
  } else if (command === "curl") {
    args = ["-q", "--version"];
  }
  return { executable, args, timeout };
}

function start(root, { executable, args, timeout }) {
  let child;
  try {
    child = spawn(executable, args, {
      cwd: root, env: childEnv(), shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    throw fail("Could not start the command (" + (error.code || "spawn failed") + ").");
  }
  const status = { job_id: randomUUID(), state: "running", exit_code: null, stdout: "", stderr: "" };
  let stopped;
  let failed = false;
  for (const stream of ["stdout", "stderr"]) {
    child[stream].setEncoding("utf8").on("data", (chunk) => {
      status[stream] = (status[stream] + chunk).slice(-MAX_OUTPUT);
    });
  }
  const stop = (reason = "killed") => {
    if (status.state === "running" && child.kill("SIGKILL")) {
      stopped = reason;
      status.state = "stopping";
    }
  };
  const deadline = setTimeout(() => stop("timed_out"), timeout);
  deadline.unref();
  child.once("error", (error) => {
    failed = true;
    status.stderr = ("Command failed (" + (error.code || "spawn failed") + ").\n" + status.stderr).slice(0, MAX_OUTPUT);
  });
  const done = new Promise((resolve) => child.once("close", (code) => {
    clearTimeout(deadline);
    status.exit_code = code;
    status.state = stopped || (failed || code !== 0 ? "failed" : "exited");
    resolve();
  }));
  return { status, stop, done };
}

export function pcCommandTools(workspace) {
  const jobs = new Map();
  const active = new Set();
  const tools = [];
  const handlers = Object.create(null);

  function add(name, description, properties, required, fn) {
    const tool = pcTool(name, description, properties, required);
    tools.push(tool);
    handlers[tool.name] = async (args) => {
      const root = await workspace.audit(tool.name, args);
      return fn(root, args);
    };
  }

  async function launch(root, args) {
    const command = await prepare(workspace, root, args);
    if (active.size >= MAX_RUNNING) throw fail("The PC job limit is reached.");
    const job = start(root, command);
    active.add(job);
    void job.done.then(() => active.delete(job));
    return job;
  }

  function find(id) {
    const job = jobs.get(id);
    if (!job) throw fail("Unknown job_id.");
    return job;
  }

  add("run_command", "Run a local version check or Node syntax check.", commandProperties, ["command"], async (root, args) => {
    const job = await launch(root, args);
    await job.done;
    if (job.status.state === "failed" || job.status.state === "timed_out") {
      const error = fail("The command " + job.status.state.replace("_", " ") + ".");
      error.detail = job.status;
      throw error;
    }
    return pcResult(job.status);
  });
  add("run_background", "Start a local diagnostic and return a job ID.", commandProperties, ["command"], async (root, args) => {
    const job = await launch(root, args);
    if (jobs.size === MAX_RETAINED) {
      for (const [id, oldest] of jobs) {
        if (!["running", "stopping"].includes(oldest.status.state)) {
          jobs.delete(id);
          break;
        }
      }
    }
    jobs.set(job.status.job_id, job);
    return pcResult({ ...job.status });
  });
  const jobId = { job_id: { type: "string" } };
  add("job_status", "Read a local job's state and recent output.", jobId, ["job_id"], (_root, args) =>
    pcResult({ ...find(args.job_id).status }));
  add("job_kill", "Stop a running local job.", jobId, ["job_id"], (_root, args) => {
    const job = find(args.job_id);
    job.stop();
    return pcResult({ ...job.status });
  });
  return { tools, handlers, stop: () => { for (const job of active) job.stop(); } };
}
