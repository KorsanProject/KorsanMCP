import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, opendir, realpath, rename, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mimeFor } from "./files.mjs";
import { ToolError } from "./tool-error.mjs";

const MAX_TEXT = 200_000;
const MAX_WRITE = 1_000_000;
const MAX_IMAGE = 8_000_000;
const MAX_BINARY = 4_000_000;
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const RESOURCE_LIMIT = 200;

export const pcPath = { type: "string", description: "Path relative to the shared folder" };

export function pcTool(name, description, properties = {}, required = []) {
  return { name: "pc_" + name, description, inputSchema: { type: "object", properties, required } };
}

export function pcResult(data, content = [{ type: "text", text: JSON.stringify(data) }]) {
  return { content, structuredContent: data };
}

export function pcImage(buffer, mimeType, data = {}) {
  return pcResult({ ...data, mime: mimeType, size: buffer.length }, [
    { type: "image", data: buffer.toString("base64"), mimeType },
  ]);
}

const fail = (message) => new ToolError(message, "files");

function hidden(name) {
  const lower = name.toLowerCase();
  return lower === ".trash" || lower === "logs" || lower.startsWith(".korsan-write-");
}

function separate(input) {
  if (typeof input !== "string" || input.length > 4096 || path.win32.isAbsolute(input) ||
      /^[a-z]:/i.test(input) || input.includes("\0")) throw fail("Use a path inside the shared folder.");
  const parts = input.split(/[\\/]/).filter(part => part && part !== ".");
  for (const part of parts) {
    if (part === ".." || (process.platform === "win32" && (
      /[<>:"|?*\u0000-\u001f]|[. ]$/.test(part) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)
    ))) throw fail("Use a path inside the shared folder.");
  }
  return parts;
}

async function inspect(file) {
  try { return await lstat(file); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function assertPlain(stat) {
  if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) {
    throw fail("Shared paths must be regular files or folders without links.");
  }
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

async function follow(root, parts, { create = false, missing = false, internal = false } = {}) {
  if (!internal && parts.some(hidden)) throw fail("This path is reserved by the PC bridge.");
  let current = root;
  let stat = await lstat(root);
  for (const [index, part] of parts.entries()) {
    if (!stat.isDirectory()) throw fail("A parent path is not a folder.");
    const target = path.join(current, part);
    const last = index === parts.length - 1;
    stat = await inspect(target);
    if (!stat && create && !(last && missing)) {
      try { await mkdir(target, { mode: 0o700 }); }
      catch (error) { if (error.code !== "EEXIST") throw error; }
      stat = await inspect(target);
    }
    if (!stat) {
      if (last && missing) return { file: target, stat: null };
      throw fail("Path not found in the shared folder.");
    }
    assertPlain(stat);
    current = await realpath(target);
    const relative = path.relative(root, current);
    if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
      throw fail("Use a path inside the shared folder.");
    }
    if (!internal && relative.split(path.sep).some(hidden)) throw fail("This path is reserved by the PC bridge.");
  }
  return { file: current, stat };
}

async function useFile(entry, flags, task) {
  if (entry.stat && !entry.stat.isFile()) throw fail("Path is not a regular file.");
  const mode = entry.stat ? flags : flags | constants.O_CREAT | constants.O_EXCL;
  const handle = await open(entry.file, mode | NOFOLLOW, 0o600);
  try {
    const opened = await handle.stat();
    assertPlain(opened);
    if (!opened.isFile() || (entry.stat && !sameFile(entry.stat, opened))) throw fail("The shared file changed during the operation.");
    return await task(handle, opened);
  } finally {
    await handle.close();
  }
}

async function readBounded(entry, maximum) {
  return useFile(entry, constants.O_RDONLY, async (handle, stat) => {
    if (stat.size > maximum) throw fail("File exceeds " + maximum + " bytes.");
    const result = Buffer.alloc(Math.min(maximum + 1, stat.size + 1));
    let size = 0;
    while (size < result.length) {
      const { bytesRead } = await handle.read(result, size, result.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size === result.length) throw fail("File grew during the read. Retry the operation.");
    return result.subarray(0, size);
  });
}

function relative(root, file) {
  return path.relative(root, file).split(path.sep).join("/");
}

async function* visibleEntries(folder) {
  for await (const entry of await opendir(folder)) {
    if (!hidden(entry.name) && (entry.isDirectory() || entry.isFile())) yield entry.name;
  }
}

function auditFields(tool, args) {
  if (tool === "pc_type_text") return { characters: typeof args.text === "string" ? args.text.length : 0 };
  const fields = {};
  for (const key of ["path", "from", "to", "command", "job_id", "button", "key"]) {
    if (typeof args[key] === "string") fields[key] = args[key].slice(0, 4096);
  }
  for (const key of ["x", "y"]) {
    if (Number.isInteger(args[key])) fields[key] = args[key];
  }
  if (args.command === "node" && Array.isArray(args.args) && args.args[0] === "--check" && typeof args.args[1] === "string") {
    fields.path = args.args[1].slice(0, 4096);
  }
  return fields;
}

export function pcWorkspace({ configuredRoot, token = process.env.KORSAN_HTTP_TOKEN, rootProvider = null } = {}) {
  // Precedence: explicit env/config root, then a client-derived root
  // (MCP roots via rootProvider), then the home-based default. The
  // chosen root is resolved once and pinned by rootIdentity below.
  let configured = configuredRoot ?? process.env.KORSAN_PC_ROOT
    ? path.resolve(configuredRoot ?? process.env.KORSAN_PC_ROOT)
    : null;
  let rootPromise = null;
  let rootIdentity;

  async function chosenRoot() {
    if (configured) return configured;
    if (!rootPromise) {
      rootPromise = (async () => {
        let derived = null;
        try { derived = rootProvider ? await rootProvider() : null; } catch { derived = null; }
        configured = path.resolve(derived || path.join(os.homedir(), "KorsanMCP", "shared"));
        return configured;
      })();
    }
    return rootPromise;
  }

  async function root() {
    const configuredRootPath = await chosenRoot();
    if (configuredRootPath === path.parse(configuredRootPath).root) throw fail("Choose a dedicated shared folder (KORSAN_PC_ROOT or a client root).");
    if (!rootIdentity) await mkdir(configuredRootPath, { recursive: true, mode: 0o700 });
    const stat = await lstat(configuredRootPath);
    assertPlain(stat);
    if (!stat.isDirectory()) throw fail("The PC shared folder is not a folder.");
    const canonical = await realpath(configuredRootPath);
    if (rootIdentity && (canonical !== rootIdentity.canonical || !sameFile(stat, rootIdentity.stat))) {
      throw fail("The shared folder changed. Restart KorsanMCP.");
    }
    rootIdentity ??= { canonical, stat };
    return canonical;
  }

  async function audit(tool, args) {
    const shared = await root();
    const entry = await follow(shared, ["logs", "audit.jsonl"], { create: true, missing: true, internal: true });
    const fields = auditFields(tool, args);
    if (token) {
      for (const [key, value] of Object.entries(fields)) {
        if (typeof value === "string") fields[key] = value.replaceAll(token, "[redacted]");
      }
    }
    const record = JSON.stringify({ ts: new Date().toISOString(), tool, ...fields }) + "\n";
    try {
      await useFile(entry, constants.O_WRONLY | constants.O_APPEND, handle => handle.writeFile(record));
    } catch (error) {
      // Another call can have created the log since we checked it.
      if (error.code !== "EEXIST" || entry.stat) throw error;
      const existing = await follow(shared, ["logs", "audit.jsonl"], { internal: true });
      await useFile(existing, constants.O_WRONLY | constants.O_APPEND, handle => handle.writeFile(record));
    }
    return shared;
  }

  return {
    audit,
    resolve: (shared, input, options) => follow(shared, separate(input), options),
  };
}

export function pcFileTools(workspace) {
  const tools = [];
  const handlers = Object.create(null);
  let queue = Promise.resolve();

  function add(name, description, properties, required, run) {
    const tool = pcTool(name, description, properties, required);
    tools.push(tool);
    handlers[tool.name] = (args) => {
      const task = queue.then(async () => {
        try {
          const root = await workspace.audit(tool.name, args);
          return await run(root, args);
        } catch (error) {
          if (error instanceof ToolError) throw error;
          throw fail("Shared folder operation failed (" + (error.code || "invalid file") + ").");
        }
      });
      queue = task.catch(() => {});
      return task;
    };
  }

  add("list_files", "List entries in the shared folder.", { path: pcPath }, [], async (root, { path: input = "" }) => {
    const directory = await workspace.resolve(root, input);
    if (!directory.stat.isDirectory()) throw fail("Path is not a folder.");
    const entries = [];
    for await (const name of visibleEntries(directory.file)) {
      const item = await workspace.resolve(root, relative(root, path.join(directory.file, name))).catch(() => null);
      if (!item) continue;
      entries.push({
        name,
        path: relative(root, item.file),
        type: item.stat.isDirectory() ? "dir" : "file",
        size: item.stat.isFile() ? item.stat.size : null,
        modified: item.stat.mtime.toISOString(),
      });
      if (entries.length === RESOURCE_LIMIT) break;
    }
    return pcResult({ entries });
  });

  add("search_files", "Find file and folder names by substring.", {
    path: pcPath, query: { type: "string", minLength: 1, maxLength: 256 },
  }, ["query"], async (root, { path: input = "", query }) => {
    if (typeof query !== "string" || !query.length || query.length > 256) throw fail("Enter a search term of 1 to 256 characters.");
    const start = await workspace.resolve(root, input);
    if (!start.stat.isDirectory()) throw fail("Path is not a folder.");
    const matches = [];
    const pending = [{ file: start.file, depth: 0 }];
    const needle = query.toLowerCase();
    let seen = 0;
    while (pending.length && matches.length < 100 && seen < 5000) {
      const { file, depth } = pending.pop();
      for await (const name of visibleEntries(file)) {
        seen += 1;
        const item = await workspace.resolve(root, relative(root, path.join(file, name))).catch(() => null);
        if (item) {
          const directory = item.stat.isDirectory();
          if (name.toLowerCase().includes(needle)) matches.push(relative(root, item.file) + (directory ? "/" : ""));
          if (directory && depth < 4) pending.push({ file: item.file, depth: depth + 1 });
        }
        if (matches.length === 100 || seen === 5000) break;
      }
    }
    return pcResult({ matches });
  });

  for (const [name, maximum] of [["read_file", MAX_TEXT], ["read_image", MAX_IMAGE], ["read_binary", MAX_BINARY]]) {
    add(name, "Read a shared file up to " + maximum + " bytes.", { path: pcPath }, ["path"], async (root, args) => {
      const entry = await workspace.resolve(root, args.path);
      const buffer = await readBounded(entry, maximum);
      const location = relative(root, entry.file);
      const mime = mimeFor(location);
      if (name === "read_image") {
        if (!/^image\/(?:png|jpeg|gif|webp|bmp|tiff|heic|heif)$/.test(mime)) throw fail("Path is not a supported raster image.");
        return pcImage(buffer, mime, { path: location });
      }
      if (name === "read_binary") {
        const data = { path: location, size: buffer.length, mime };
        return pcResult(data, [{ type: "text", text: JSON.stringify({ ...data, base64: buffer.toString("base64") }) }]);
      }
      let text;
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(buffer); }
      catch { throw fail("File is not UTF-8 text. Use pc_read_binary."); }
      if (text.includes("\0")) throw fail("File is not UTF-8 text. Use pc_read_binary.");
      return pcResult({ path: location, size: buffer.length }, [{ type: "text", text }]);
    });
  }

  for (const [name, append] of [["write_file", false], ["append_file", true]]) {
    add(name, (append ? "Append" : "Write") + " up to 1 MB of UTF-8 text.", {
      path: pcPath, content: { type: "string" },
    }, ["path", "content"], async (root, args) => {
      const { content } = args;
      if (typeof content !== "string" || Buffer.byteLength(content) > MAX_WRITE) throw fail("Supply up to 1000000 bytes of UTF-8 text.");
      const target = await workspace.resolve(root, args.path, { create: true, missing: true });
      if (target.stat && !target.stat.isFile()) throw fail("Path is not a regular file.");
      if (append) {
        await useFile(target, constants.O_WRONLY | constants.O_APPEND, handle => handle.writeFile(content));
      } else {
        const file = path.join(path.dirname(target.file), ".korsan-write-" + randomUUID());
        try {
          await useFile({ file }, constants.O_WRONLY, handle => handle.writeFile(content));
          const latest = await workspace.resolve(root, args.path, { missing: true });
          if (latest.file !== target.file || Boolean(latest.stat) !== Boolean(target.stat) ||
              (latest.stat && !sameFile(latest.stat, target.stat))) throw fail("The shared file changed during the operation.");
          await rename(file, target.file);
        } finally {
          await unlink(file).catch(() => {});
        }
      }
      return pcResult({ path: relative(root, target.file), bytes: Buffer.byteLength(content) });
    });
  }

  add("mkdir", "Create a folder in the shared folder.", { path: pcPath }, ["path"], async (root, args) => {
    const target = await workspace.resolve(root, args.path, { create: true });
    if (!target.stat.isDirectory()) throw fail("Path is not a folder.");
    return pcResult({ path: relative(root, target.file) });
  });

  add("move_file", "Move a file or folder to an unused shared path.", { from: pcPath, to: pcPath }, ["from", "to"], async (root, args) => {
    const source = await workspace.resolve(root, args.from);
    if (source.file === root) throw fail("The shared folder cannot be moved.");
    const intended = path.join(root, ...separate(args.to));
    if (source.stat.isDirectory()) {
      const offset = path.relative(source.file, intended);
      if (offset && offset !== ".." && !offset.startsWith(".." + path.sep) && !path.isAbsolute(offset)) {
        throw fail("A folder cannot be moved into itself.");
      }
    }
    const target = await workspace.resolve(root, args.to, { create: true, missing: true });
    if (target.stat) throw fail("Destination already exists.");
    await rename(source.file, target.file);
    return pcResult({ from: relative(root, source.file), to: relative(root, target.file) });
  });

  add("delete_file", "Move a shared file or folder to .trash for recovery.", {
    path: pcPath, recursive: { type: "boolean" },
  }, ["path"], async (root, args) => {
    const source = await workspace.resolve(root, args.path);
    if (source.file === root) throw fail("The shared folder cannot be trashed.");
    if (source.stat.isDirectory() && args.recursive !== true) throw fail("Use recursive:true to move a folder to .trash.");
    const trash = await follow(root, [".trash"], { create: true, internal: true });
    if (!trash.stat.isDirectory()) throw fail("The .trash path is not a folder.");
    const slot = await follow(root, [".trash", randomUUID()], { create: true, internal: true });
    const destination = path.join(slot.file, path.basename(source.file));
    await rename(source.file, destination);
    return pcResult({ path: relative(root, source.file), trash_path: relative(root, destination) });
  });

  return { tools, handlers };
}
