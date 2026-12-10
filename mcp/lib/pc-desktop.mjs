import { execFile } from "node:child_process";
import { mkdtemp, open, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv, childExecutable } from "./child-env.mjs";
import { pcImage, pcResult, pcTool } from "./pc-files.mjs";
import { ToolError } from "./tool-error.mjs";

const scripts = new URL("../pc/scripts/", import.meta.url);
const supported = ["win32", "darwin", "linux"];
const buttons = { left: 1, middle: 2, right: 3 };
const modifiers = ["ctrl", "alt", "shift", "meta"];
const named = {
  enter: [13, 36, "Return"], escape: [27, 53, "Escape"], tab: [9, 48, "Tab"],
  space: [32, 49, "space"], backspace: [8, 51, "BackSpace"], delete: [46, 117, "Delete"],
  home: [36, 115, "Home"], end: [35, 119, "End"], pageup: [33, 116, "Page_Up"], pagedown: [34, 121, "Page_Down"],
  left: [37, 123, "Left"], up: [38, 126, "Up"], right: [39, 124, "Right"], down: [40, 125, "Down"],
};
const macCodes = {
  a: 0, b: 11, c: 8, d: 2, e: 14, f: 3, g: 5, h: 4, i: 34, j: 38, k: 40, l: 37, m: 46,
  n: 45, o: 31, p: 35, q: 12, r: 15, s: 1, t: 17, u: 32, v: 9, w: 13, x: 7, y: 16, z: 6,
  0: 29, 1: 18, 2: 19, 3: 20, 4: 21, 5: 23, 6: 22, 7: 26, 8: 28, 9: 25,
};
const macFunctionKeys = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111];
const platformHelp = {
  win32: "Use an unlocked Windows desktop session.",
  darwin: "Allow Screen Recording for screenshots and Accessibility for input in macOS System Settings.",
  linux: "Use a graphical Linux session with the required desktop utilities.",
};
const fail = (message, hint) => new ToolError(message, "pc_desktop", hint);

function keys(value) {
  if (typeof value !== "string") throw fail("Supply a key or a combination such as ctrl+a.");
  const parts = value.toLowerCase().split("+").map(part => part.trim());
  const key = parts.pop();
  if (new Set(parts).size !== parts.length || parts.some(part => !modifiers.includes(part))) {
    throw fail("Use ctrl, alt, shift, or meta as modifiers.");
  }
  let codes = Object.hasOwn(named, key) ? named[key] : null;
  if (Object.hasOwn(macCodes, key)) codes = [key.toUpperCase().charCodeAt(0), macCodes[key], key];
  if (/^f(?:[1-9]|1[0-2])$/.test(key)) {
    const number = Number(key.slice(1));
    codes = [111 + number, macFunctionKeys[number - 1], key.toUpperCase()];
  }
  if (!codes) throw fail("Unsupported key.");
  return { modifiers: parts, codes };
}

function point({ x, y }) {
  if (![x, y].every(value => Number.isInteger(value) && Math.abs(value) <= 100_000)) {
    throw fail("Coordinates must be desktop pixel positions.");
  }
  return [String(x), String(y)];
}

async function invoke({ root, platform, command, args, input }) {
  const executable = await childExecutable(command, root);
  if (!executable) throw fail(command + " is unavailable.", platformHelp[platform]);
  try {
    return await new Promise((resolve, reject) => {
      const child = execFile(executable, args, {
        cwd: root, env: childEnv({ desktop: true }), shell: false, windowsHide: true, timeout: 15_000, maxBuffer: 65_536,
      }, (error, stdout) => error ? reject(error) : resolve(stdout));
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    });
  } catch {
    throw fail("The desktop operation failed.", platformHelp[platform]);
  }
}

function powershell(run, script, args, input) {
  return run("powershell", [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-Sta", "-File", fileURLToPath(new URL(script, scripts)), ...args,
  ], input);
}

function macInput(run, args) {
  return run("/usr/bin/osascript", ["-l", "JavaScript", fileURLToPath(new URL("macos-input.js", scripts)), ...args]);
}

async function pngDimensions(file) {
  const handle = await open(file, "r");
  try {
    const bytes = Buffer.alloc(24);
    const { bytesRead } = await handle.read(bytes);
    if (bytesRead !== 24 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
      throw fail("The desktop did not produce a PNG image.");
    }
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  } finally {
    await handle.close();
  }
}

async function screenshot(run, platform, env) {
  const temp = await mkdtemp(path.join(os.tmpdir(), "korsan-screen-"));
  const file = path.join(temp, "screen.png");
  try {
    let source;
    if (platform === "win32") {
      source = JSON.parse(await powershell(run, "screenshot.ps1", [file]));
    } else if (platform === "darwin") {
      await run("/usr/sbin/screencapture", ["-x", "-m", "-C", "-t", "png", file]);
    } else if (env.WAYLAND_DISPLAY) {
      await run("grim", ["-c", file]);
    } else {
      await run("import", ["-window", "root", file]);
    }
    let size = await pngDimensions(file);
    source ??= { source_width: size.width, source_height: size.height };
    if (Math.max(size.width, size.height) > 1600) {
      if (platform === "darwin") await run("/usr/bin/sips", ["-Z", "1600", file]);
      if (platform === "linux") await run("convert", [file, "-resize", "1600x1600>", file]);
      size = await pngDimensions(file);
    }
    if (!size.width || !size.height || Math.max(size.width, size.height) > 1600 ||
        (await stat(file)).size > 8_000_000) throw fail("The screenshot exceeds the image size limit.");
    return pcImage(await readFile(file), "image/png", { ...source, ...size });
  } catch (error) {
    if (error instanceof ToolError) throw error;
    throw fail("Could not capture the desktop.", platformHelp[platform]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export function pcDesktopTools(workspace, { platform = process.platform, env = process.env, execute = invoke } = {}) {
  const tools = [];
  const handlers = Object.create(null);
  let queue = Promise.resolve();
  const wayland = env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE === "wayland";
  const coordinate = { type: "integer" };

  function add(name, description, properties, required, fn) {
    const tool = pcTool(name, description, properties, required);
    tools.push(tool);
    handlers[tool.name] = (args) => {
      const task = queue.then(async () => {
        const root = await workspace.audit(tool.name, args);
        if (!supported.includes(platform)) throw fail("Desktop tools are unavailable on this operating system.");
        if (env.KORSAN_PC_DESKTOP !== "1") throw fail("Set KORSAN_PC_DESKTOP=1 in a local stdio session to enable desktop tools.");
        if (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY) throw fail("No graphical Linux session is available.");
        if (platform === "linux" && wayland && name !== "screenshot") throw fail("Linux mouse and keyboard tools require an X11 session.");
        const run = (command, commandArgs, input) => execute({ root, platform, command, args: commandArgs, input });
        return fn(run, args);
      });
      queue = task.catch(() => {});
      return task;
    };
  }

  add("screenshot", "Capture the local desktop and return an image.", {}, [], run => screenshot(run, platform, env));
  add("mouse_move", "Move the local mouse to a desktop position.", { x: coordinate, y: coordinate }, ["x", "y"], async (run, args) => {
    const position = point(args);
    if (platform === "win32") await powershell(run, "input.ps1", ["move", ...position]);
    if (platform === "darwin") await macInput(run, ["move", ...position]);
    if (platform === "linux") await run("xdotool", ["mousemove", "--", ...position]);
    return pcResult({ x: args.x, y: args.y });
  });
  add("mouse_click", "Click at a local desktop position.", {
    x: coordinate, y: coordinate, button: { type: "string", enum: Object.keys(buttons) }, double: { type: "boolean" },
  }, ["x", "y"], async (run, args) => {
    const position = point(args);
    const button = args.button ?? "left";
    if (!Object.hasOwn(buttons, button)) throw fail("Use left, middle, or right as the mouse button.");
    const count = args.double === true ? "2" : "1";
    if (platform === "win32") await powershell(run, "input.ps1", ["click", ...position, button, count]);
    if (platform === "darwin") await macInput(run, ["click", ...position, button, count]);
    if (platform === "linux") await run("xdotool", [
      "mousemove", "--", ...position, "click", "--repeat", count, String(buttons[button]),
    ]);
    return pcResult({ x: args.x, y: args.y, button });
  });
  add("type_text", "Enter text in the active local window.", { text: { type: "string" } }, ["text"], async (run, args) => {
    const { text } = args;
    if (typeof text !== "string" || Buffer.byteLength(text) > 65_536) throw fail("Supply up to 65536 bytes of text.");
    if (text) {
      if (platform === "win32") await powershell(run, "input.ps1", ["type"], text);
      if (platform === "darwin") {
        await run("/usr/bin/pbcopy", [], text);
        await macInput(run, ["key", "9", "1048576"]);
      }
      if (platform === "linux") await run("xdotool", ["type", "--clearmodifiers", "--file", "-"], text);
    }
    return pcResult({ characters: text.length });
  });
  add("key_press", "Press a local key or combination such as ctrl+a.", { key: { type: "string" } }, ["key"], async (run, args) => {
    const combo = keys(args.key);
    if (platform === "win32") {
      const vk = { ctrl: 17, alt: 18, shift: 16, meta: 91 };
      await powershell(run, "input.ps1", ["key", "-Codes", [...combo.modifiers.map(mod => vk[mod]), combo.codes[0]].join(",")]);
    }
    if (platform === "darwin") {
      const flags = { ctrl: 262144, alt: 524288, shift: 131072, meta: 1048576 };
      const mask = combo.modifiers.reduce((value, mod) => value | flags[mod], 0);
      await macInput(run, ["key", String(combo.codes[1]), String(mask)]);
    }
    if (platform === "linux") {
      const modifiers = combo.modifiers.map(mod => mod === "meta" ? "Super" : mod);
      await run("xdotool", ["key", "--clearmodifiers", [...modifiers, combo.codes[2]].join("+")]);
    }
    return pcResult({ key: args.key });
  });

  return { tools, handlers };
}
