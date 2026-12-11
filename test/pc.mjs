import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { childEnv } from "../mcp/lib/child-env.mjs";
import { pcDesktopTools } from "../mcp/lib/pc-desktop.mjs";
import { pcFileTools, pcWorkspace } from "../mcp/lib/pc-files.mjs";
import { pcCommandTools } from "../mcp/lib/pc-jobs.mjs";
import { hintFor } from "../mcp/lib/providers.mjs";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/djcAAAAASUVORK5CYII=", "base64");

async function fixture(context) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "korsan-pc-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const root = path.join(directory, "shared");
  await mkdir(root);
  return { directory, root, workspace: pcWorkspace({ configuredRoot: root }) };
}

test("error hints localize to Turkish with KORSAN_LANG=tr and fall back to English", () => {
  const previous = process.env.KORSAN_LANG;
  try {
    delete process.env.KORSAN_LANG;
    assert.match(hintFor("brave_challenge"), /browser check/);
    process.env.KORSAN_LANG = "tr";
    assert.match(hintFor("brave_challenge"), /tarayıcı kontrolü/);
    assert.match(hintFor("brave_document_disabled"), /tapDocumentUpload/);
    assert.match(hintFor("no_extension"), /setup extension --install/);
    assert.match(hintFor("quota"), /usage or rate limit/);
  } finally {
    if (previous === undefined) delete process.env.KORSAN_LANG;
    else process.env.KORSAN_LANG = previous;
  }
});

test("PC workspace derives its root from the client roots provider, explicit config wins", async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "korsan-pc-roots-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const previousEnv = process.env.KORSAN_PC_ROOT;
  delete process.env.KORSAN_PC_ROOT;
  context.after(() => {
    if (previousEnv === undefined) delete process.env.KORSAN_PC_ROOT;
    else process.env.KORSAN_PC_ROOT = previousEnv;
  });

  const derived = path.join(directory, "workspace", ".korsan-shared");
  let providerCalls = 0;
  const derivedWorkspace = pcWorkspace({
    rootProvider: async () => { providerCalls += 1; return derived; },
  });
  const derivedPc = pcFileTools(derivedWorkspace).handlers;
  await derivedPc.pc_write_file({ path: "from-roots.txt", content: "root-derived" });
  assert.equal(await readFile(path.join(derived, "from-roots.txt"), "utf8"), "root-derived");
  const listed = (await derivedPc.pc_list_files({})).structuredContent.entries.map(entry => entry.name);
  assert.ok(listed.includes("from-roots.txt"));
  assert.equal(providerCalls, 1);

  const explicit = path.join(directory, "explicit");
  const explicitWorkspace = pcWorkspace({
    configuredRoot: explicit,
    rootProvider: async () => { throw new Error("provider must not be called"); },
  });
  const explicitPc = pcFileTools(explicitWorkspace).handlers;
  await explicitPc.pc_write_file({ path: "explicit.txt", content: "explicit" });
  assert.equal(await readFile(path.join(explicit, "explicit.txt"), "utf8"), "explicit");
});

test("PC file tools scope reads and writes, bound text, move and recover trashed files", async (context) => {
  const { directory, root, workspace } = await fixture(context);
  const { handlers: pc } = pcFileTools(workspace);
  const outside = path.join(directory, "outside");
  await mkdir(outside);
  await writeFile(path.join(outside, "secret.txt"), "outside data");
  await symlink(outside, path.join(root, "external"), process.platform === "win32" ? "junction" : "dir");
  await link(path.join(outside, "secret.txt"), path.join(root, "external-hardlink.txt"));
  for (const name of ["../outside/secret.txt", "..\\outside\\secret.txt", path.join(outside, "secret.txt"), "external/secret.txt", "external-hardlink.txt"]) {
    await assert.rejects(pc.pc_read_file({ path: name }), { code: "files" });
    await assert.rejects(pc.pc_write_file({ path: name, content: "blocked" }), { code: "files" });
  }
  assert.equal(await readFile(path.join(outside, "secret.txt"), "utf8"), "outside data");

  await pc.pc_write_file({ path: "notes/draft.txt", content: "Merhaba" });
  await pc.pc_append_file({ path: "notes/draft.txt", content: " dünya" });
  const read = await pc.pc_read_file({ path: "notes/draft.txt" });
  assert.equal(read.content[0].text, "Merhaba dünya");
  await pc.pc_mkdir({ path: "archive" });
  await pc.pc_move_file({ from: "notes/draft.txt", to: "archive/final.txt" });
  await assert.rejects(pc.pc_write_file({ path: "archive/large.txt", content: "ç".repeat(500_001) }), { code: "files" });
  await writeFile(path.join(root, "large.txt"), "x".repeat(200_001));
  await assert.rejects(pc.pc_read_file({ path: "large.txt" }), { code: "files" });
  await writeFile(path.join(root, "image.png"), png);
  const image = await pc.pc_read_image({ path: "image.png" });
  assert.deepEqual(image.content[0], { type: "image", mimeType: "image/png", data: png.toString("base64") });
  const binary = await pc.pc_read_binary({ path: "image.png" });
  assert.equal(JSON.parse(binary.content[0].text).base64, png.toString("base64"));

  const trashed = await pc.pc_delete_file({ path: "archive/final.txt" });
  assert.match(trashed.structuredContent.trash_path, /^\.trash\/[^/]+\/final\.txt$/);
  assert.equal(await readFile(path.join(root, trashed.structuredContent.trash_path), "utf8"), "Merhaba dünya");
  await assert.rejects(pc.pc_read_file({ path: trashed.structuredContent.trash_path }), { code: "files" });
  await assert.rejects(pc.pc_delete_file({ path: "archive" }), { code: "files" });
  await pc.pc_delete_file({ path: "archive", recursive: true });
  assert.equal((await readdir(path.join(root, ".trash"))).length, 2);
  const listed = (await pc.pc_list_files({})).structuredContent.entries.map(entry => entry.name);
  assert.ok(!listed.some(name => [".trash", "logs", "external", "external-hardlink.txt"].includes(name)));
  assert.deepEqual((await pc.pc_search_files({ query: "final" })).structuredContent.matches, []);
  const log = (await readFile(path.join(root, "logs", "audit.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  assert.ok(log.some(event => event.tool === "pc_write_file" && event.path === "../outside/secret.txt"));
  assert.ok(log.some(event => event.tool === "pc_move_file" && event.to === "archive/final.txt"));
  assert.ok(log.every(event => !Object.hasOwn(event, "content")));
});

test("local command policy and background job lifecycle", async (context) => {
  const { root, workspace } = await fixture(context);
  const { handlers: pc, stop } = pcCommandTools(workspace);
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => {
    queueMicrotask(() => {
      child.stdout.end();
      child.stderr.end();
      child.emit("close", null);
    });
    return true;
  };
  const spawn = context.mock.method(childProcess, "spawn", () => child);
  syncBuiltinESMExports();
  context.after(() => { stop(); context.mock.restoreAll(); syncBuiltinESMExports(); });
  await assert.rejects(pc.pc_run_command({ command: "cmd" }), /outside the allowlist/);
  await assert.rejects(pc.pc_run_command({ command: "node", args: ["-p", "41 + 1"] }), /version checks and Node syntax checks/);
  await assert.rejects(pc.pc_run_command({ command: "node", args: ["--check", "../external.mjs"] }), { code: "files" });
  assert.equal(spawn.mock.callCount(), 0);
  const started = (await pc.pc_run_background({ command: "node", args: ["--version"] })).structuredContent;
  assert.equal(started.state, "running");
  const [exe, args, options] = spawn.mock.calls[0].arguments;
  assert.equal(exe, process.execPath);
  assert.deepEqual(args, ["--version"]);
  assert.equal(options.cwd, await realpath(root));
  assert.equal(options.shell, false);
  assert.ok(!Object.hasOwn(options.env, "KORSAN_HTTP_TOKEN"));
  child.stdout.write("test output");
  child.stderr.write("test error");
  const request = { job_id: started.job_id };
  const running = (await pc.pc_job_status(request)).structuredContent;
  assert.equal(running.stdout, "test output");
  assert.equal(running.stderr, "test error");
  assert.equal(running.state, "running");
  assert.equal((await pc.pc_job_kill(request)).structuredContent.state, "stopping");
  assert.equal((await pc.pc_job_status(request)).structuredContent.state, "killed");
  assert.deepEqual(childEnv({ env: { PATH: "/bin", SYSTEMROOT: "system", TEMP: "temp", KORSAN_HTTP_TOKEN: "secret", NODE_OPTIONS: "options", API_KEY: "key" } }),
    { PATH: "/bin", SYSTEMROOT: "system", TEMP: "temp" });
});

test("desktop dispatch returns MCP image content and keeps typed text out of the audit", async (context) => {
  const { root, workspace } = await fixture(context);
  const calls = [];
  const execute = async (request) => {
    calls.push(request);
    if (path.basename(request.args.at(-1) || "") === "screen.png") await writeFile(request.args.at(-1), png);
    return request.platform === "win32" ? '{"source_width":1,"source_height":1}' : "";
  };
  const env = { KORSAN_PC_DESKTOP: "1", DISPLAY: ":0" };
  for (const [platform, command] of [["win32", "powershell"], ["darwin", "/usr/sbin/screencapture"], ["linux", "import"]]) {
    const { handlers } = pcDesktopTools(workspace, { platform, env, execute });
    const image = await handlers.pc_screenshot({});
    assert.equal(image.content[0].type, "image");
    assert.equal(image.content[0].mimeType, "image/png");
    assert.equal(image.structuredContent.width, 1);
    assert.equal(calls.at(-1).command, command);
    await handlers.pc_key_press({ key: "ctrl+a" });
    await handlers.pc_type_text({ text: "private text", path: "private text" });
  }
  const withWayland = pcDesktopTools(workspace, { platform: "linux", env: { ...env, WAYLAND_DISPLAY: "wayland-0" }, execute });
  await withWayland.handlers.pc_screenshot({});
  assert.equal(calls.at(-1).command, "grim");
  await assert.rejects(withWayland.handlers.pc_mouse_move({ x: 10, y: 10 }), /require an X11 session/);
  const unsupported = pcDesktopTools(workspace, { platform: "freebsd", env, execute });
  await assert.rejects(unsupported.handlers.pc_screenshot({}), /unavailable on this operating system/);
  const log = await readFile(path.join(root, "logs", "audit.jsonl"), "utf8");
  assert.doesNotMatch(log, /private text/);
  assert.deepEqual(log.trim().split("\n").map(JSON.parse)
    .filter(event => event.tool === "pc_type_text").map(event => event.characters), [12, 12, 12]);
});
