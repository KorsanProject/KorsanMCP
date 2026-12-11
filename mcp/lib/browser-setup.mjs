import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, cp, mkdtemp, readFile, readdir, readlink, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { childEnv } from "./child-env.mjs";

export const EXTENSION_DIR = fileURLToPath(new URL("../../extension", import.meta.url));

// App name, commands on PATH, and common installation paths on Windows.
const chromium = {
  chrome: ["Google Chrome", ["google-chrome", "google-chrome-stable", "chrome"], ["Google/Chrome/Application/chrome.exe"]],
  "chrome-beta": ["Google Chrome Beta", ["google-chrome-beta"], ["Google/Chrome Beta/Application/chrome.exe"]],
  "chrome-dev": ["Google Chrome Dev", ["google-chrome-unstable"], ["Google/Chrome Dev/Application/chrome.exe"]],
  "chrome-canary": ["Google Chrome Canary", [], ["Google/Chrome SxS/Application/chrome.exe"]],
  "chrome-for-testing": ["Google Chrome for Testing", ["chrome-for-testing"], ["chrome-win64/chrome.exe", "chrome-win32/chrome.exe"]],
  chromium: ["Chromium", ["chromium", "chromium-browser"], ["Chromium/Application/chrome.exe"]],
  edge: ["Microsoft Edge", ["microsoft-edge", "microsoft-edge-stable", "msedge"], ["Microsoft/Edge/Application/msedge.exe"]],
  "edge-beta": ["Microsoft Edge Beta", ["microsoft-edge-beta"], ["Microsoft/Edge Beta/Application/msedge.exe"]],
  "edge-dev": ["Microsoft Edge Dev", ["microsoft-edge-dev"], ["Microsoft/Edge Dev/Application/msedge.exe"]],
  "edge-canary": ["Microsoft Edge Canary", [], ["Microsoft/Edge SxS/Application/msedge.exe"]],
  brave: ["Brave Browser", ["brave-browser", "brave-browser-stable", "brave"], ["BraveSoftware/Brave-Browser/Application/brave.exe"]],
  "brave-beta": ["Brave Browser Beta", ["brave-browser-beta"], ["BraveSoftware/Brave-Browser-Beta/Application/brave.exe"]],
  "brave-nightly": ["Brave Browser Nightly", ["brave-browser-nightly"], ["BraveSoftware/Brave-Browser-Nightly/Application/brave.exe"]],
  "brave-origin": ["Brave Origin", ["brave-origin"]],
  vivaldi: ["Vivaldi", ["vivaldi", "vivaldi-stable"], ["Vivaldi/Application/vivaldi.exe"]],
  opera: ["Opera", ["opera"], ["Opera/opera.exe", "Opera/launcher.exe"]],
  "opera-gx": ["Opera GX", ["opera-gx"], ["Opera GX/opera.exe", "Opera GX/launcher.exe"]],
  "opera-air": ["Opera Air", ["opera-air"], ["Opera Air/opera.exe", "Opera Air/launcher.exe"]],
  "opera-neon": ["Opera Neon", ["opera-neon"]],
  helium: ["Helium", ["helium", "helium-browser"], ["imput/Helium/Application/chrome.exe"]],
  arc: ["Arc", []],
  dia: ["Dia", []],
  yandex: ["Yandex Browser", ["yandex-browser", "yandex-browser-stable"], ["Yandex/YandexBrowser/Application/browser.exe"]],
  whale: ["NAVER Whale", ["naver-whale", "naver-whale-stable", "whale"], ["Naver/Naver Whale/Application/whale.exe"]],
  thorium: ["Thorium", ["thorium-browser", "thorium"], ["Thorium/Application/thorium.exe"]],
  "ungoogled-chromium": ["ungoogled-chromium", ["ungoogled-chromium"]],
  cromite: ["Cromite", ["cromite"]],
  supermium: ["Supermium", ["supermium"], ["Supermium/chrome.exe", "Supermium/Application/chrome.exe"]],
  "coc-coc": ["Cốc Cốc", ["coccoc", "coccoc-browser"], ["CocCoc/Browser/Application/browser.exe"]],
  epic: ["Epic Privacy Browser", ["epic-browser"]],
  slimjet: ["Slimjet", ["slimjet", "flashpeak-slimjet"], ["Slimjet/slimjet.exe"]],
  "cent-browser": ["Cent Browser", ["centbrowser"], ["CentBrowser/Application/chrome.exe"]],
  iridium: ["Iridium", ["iridium-browser", "iridium"], ["Iridium/Application/iridium.exe"]],
  iron: ["SRWare Iron", ["iron", "srware-iron"], ["SRWare Iron/iron.exe"]],
  "avast-secure-browser": ["Avast Secure Browser", ["avast-secure-browser"], ["AVAST Software/Browser/Application/AvastBrowser.exe"]],
  "avg-secure-browser": ["AVG Secure Browser", ["avg-secure-browser"], ["AVG/Browser/Application/AVGBrowser.exe"]],
  "360-secure": ["360 Secure Browser", ["360se", "360\u5b89\u5168\u6d4f\u89c8\u5668"]],
  "360-extreme": ["360 Extreme Browser", ["360chrome", "360chromex", "360\u6781\u901f\u6d4f\u89c8\u5668", "360\u6781\u901f\u6d4f\u89c8\u5668X"]],
  "comodo-dragon": ["Comodo Dragon", ["comodo-dragon"], ["Comodo/Dragon/dragon.exe"]],
  "avira-secure-browser": ["Avira Secure Browser", ["avira-secure-browser"]],
  aloha: ["Aloha Browser", ["aloha-browser"]],
  ardia: ["Ardia", ["ardia"]],
  aside: ["Aside", ["aside-browser"]],
  atlas: ["ChatGPT Atlas", ["chatgpt-atlas"]],
  blisk: ["Blisk", ["blisk"]],
  browseros: ["BrowserOS", ["browseros"]],
  catsxp: ["Catsxp", ["catsxp"], ["CatsxpSoftware/Catsxp/Application/catsxp.exe"]],
  comet: ["Comet", ["perplexity-comet", "comet-browser"]],
  ecosia: ["Ecosia Browser", ["ecosia-browser"]],
  fellou: ["Fellou", ["fellou"]],
  "ghost-browser": ["Ghost Browser", ["ghost-browser"]],
  island: ["Island Enterprise Browser", ["island-browser"]],
  maxthon: ["Maxthon", ["maxthon", "maxthon-browser"]],
  meridian: ["Meridian", ["meridian-browser"]],
  "norton-neo": ["Norton Neo", ["norton-neo"]],
  "norton-private-browser": ["Norton Private Browser", ["norton-private-browser"]],
  phi: ["Phi", ["phi-browser"]],
  samsung: ["Samsung Browser", ["samsung-internet", "samsung-browser"]],
  strawberry: ["Strawberry", ["strawberry-browser"]],
  ulaa: ["Ulaa", ["ulaa", "ulaa-browser"]],
  wavebox: ["Wavebox", ["wavebox"]],
};

const firefox = {
  firefox: ["Firefox", ["firefox"], ["Mozilla Firefox/firefox.exe"]],
  "firefox-esr": ["Firefox ESR", ["firefox-esr"], ["Mozilla Firefox ESR/firefox.exe"]],
  "firefox-beta": ["Firefox Beta", ["firefox-beta"], ["Mozilla Firefox Beta/firefox.exe"]],
  "firefox-nightly": ["Firefox Nightly", ["firefox-nightly"], ["Firefox Nightly/firefox.exe"]],
  "firefox-developer": ["Firefox Developer Edition", ["firefox-developer-edition", "firefox-devedition"], ["Firefox Developer Edition/firefox.exe"]],
  zen: ["Zen Browser", ["zen", "zen-browser"], ["Zen Browser/zen.exe", "Zen/zen.exe"]],
  waterfox: ["Waterfox", ["waterfox"], ["Waterfox/waterfox.exe"]],
  librewolf: ["LibreWolf", ["librewolf"], ["LibreWolf/librewolf.exe"]],
  floorp: ["Floorp", ["floorp"], ["Floorp/floorp.exe"]],
  "mullvad-browser": ["Mullvad Browser", ["mullvad-browser"]],
  "tor-browser": ["Tor Browser", ["tor-browser"]],
  icecat: ["GNU IceCat", ["icecat"]],
  firedragon: ["FireDragon", ["firedragon"]],
  midori: ["Midori", ["midori", "midori-browser"]],
  abrowser: ["Abrowser", ["abrowser"]],
  glide: ["Glide", ["glide-browser"]],
  r3dfox: ["r3dfox", ["r3dfox"], ["r3dfox/r3dfox.exe"]],
  mercury: ["Mercury Browser", ["mercury-browser", "mercury-firefox"]],
  ghostery: ["Ghostery Private Browser", ["ghostery-private-browser"]],
};

const pages = {
  "360-extreme": "chrome://myextensions/",
  "360-secure": "se://extensions/",
  arc: "arc://extensions/",
  dia: "dia://extensions/",
  helium: "helium://extensions/",
  opera: "opera:extensions",
  vivaldi: "vivaldi://extensions/",
  whale: "whale://extensions/",
  yandex: "browser://extensions/",
};

export const BROWSERS = new Map(Object.entries({ chromium, firefox }).flatMap(([family, entries]) =>
  Object.entries(entries).map(([id, [name, commands, windows = []]]) => [id, {
    id, name, family, commands, windows,
    page: family === "firefox" ? "about:debugging#/runtime/this-firefox"
      : pages[id] || pages[id.split("-")[0]]
        || (/^(edge|brave)(-|$)/.test(id) ? id.split("-")[0] + "://extensions/" : "chrome://extensions/"),
  }]),
));

async function readCommand(command, args, timeout = 1500, chooseWindow) {
  let selection;
  const output = await new Promise((resolve) => {
    let child;
    try {
      child = execFile(command, args, { timeout, windowsHide: true, maxBuffer: 131072, env: childEnv({ desktop: true }) }, (err, stdout) => {
        resolve(err ? "" : stdout.trim());
      });
    } catch {
      resolve("");
      return;
    }
    if (!chooseWindow || !child.stdin || !child.stdout) return;
    child.stdin.on("error", () => {});
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.once("line", (line) => {
      selection = chooseWindow(arrayFromJson(line));
      selection.then(
        (request) => child.stdin.end(request ? JSON.stringify(request) + "\n" : ""),
        () => child.stdin.end(),
      );
    });
  });
  await selection;
  return output;
}

const compact = (value) => value.toLowerCase().normalize("NFD").replace(/[^\p{L}\p{N}]/gu, "");
const aliases = new Map([...BROWSERS.values()].flatMap((browser) =>
  [browser.id, browser.name, ...browser.commands].map((alias) => [compact(alias), browser]),
));
const installations = [...BROWSERS.values()].flatMap((browser) => browser.windows.map((location) => ["/" + location.toLowerCase(), browser]));
const genericNames = ["chrome", "chromium", "edge", "firefox"];
const excluded = new Set(["electron", "seamonkey", "palemoon", "basilisk", "thunderbird", "msedgewebview2", "waterfoxclassic"]);

const windowsHelper = fileURLToPath(new URL("./windows-browser.ps1", import.meta.url));
const windowsPowerShell = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Sta", "-ExecutionPolicy", "Bypass", "-File", windowsHelper];

function arrayFromJson(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const WINDOWS_LIST_CACHE_MS = 120000;
const WINDOWS_LIST_STALE_MS = 600000;

function windowListCacheFile() {
  const key = createHash("sha256").update(windowsHelper).digest("hex").slice(0, 12);
  return path.join(os.tmpdir(), "korsan-windows-" + key + ".json");
}

// Repeated setup calls (agents polling --current/doctor during recovery)
// reuse a 2-minute on-disk window snapshot instead of respawning the
// platform enumerator each time; a failed enumeration falls back to a
// stale snapshot up to 10 minutes old. Empty results are never cached,
// and KORSAN_NO_WINDOW_CACHE=1 bypasses the cache entirely. The actual
// install automation always re-enumerates inside the helper process.
function windowCacheEnabled() {
  return process.env.KORSAN_NO_WINDOW_CACHE !== "1";
}

async function readWindowCache(maxAgeMs) {
  try {
    const cacheFile = windowListCacheFile();
    const info = await stat(cacheFile);
    if (Date.now() - info.mtimeMs >= maxAgeMs) return null;
    const cached = arrayFromJson(await readFile(cacheFile, "utf8"));
    return cached.length ? cached : null;
  } catch {
    return null;
  }
}

async function writeWindowCache(windows) {
  if (!windowCacheEnabled() || !windows.length) return;
  try { await writeFile(windowListCacheFile(), JSON.stringify(windows), "utf8"); } catch { /* best effort */ }
}

async function openWindows() {
  if (process.platform === "win32") {
    if (windowCacheEnabled()) {
      const cached = await readWindowCache(WINDOWS_LIST_CACHE_MS);
      if (cached) return cached;
    }
    const windows = arrayFromJson(await readCommand("powershell.exe", [...windowsPowerShell, "-Mode", "list"], 6000));
    if (windows.length) {
      await writeWindowCache(windows);
      return windows;
    }
    if (windowCacheEnabled()) {
      const stale = await readWindowCache(WINDOWS_LIST_STALE_MS);
      if (stale) return stale;
    }
    return windows;
  }
  if (process.platform === "linux" && process.env.DISPLAY && process.env.XDG_SESSION_TYPE !== "wayland") {
    if (windowCacheEnabled()) {
      const cached = await readWindowCache(WINDOWS_LIST_CACHE_MS);
      if (cached) return cached;
    }
    const props = await readCommand("xprop", ["-root", "_NET_ACTIVE_WINDOW", "_NET_CLIENT_LIST_STACKING"]);
    const active = props.match(/_NET_ACTIVE_WINDOW[^\r\n]*\b(0x[0-9a-f]+)/i)?.[1];
    const windows = props.match(/_NET_CLIENT_LIST_STACKING[^\r\n]*/)?.[0].match(/0x[0-9a-f]+/gi) || [];
    const stack = [...new Set([active, ...windows.reverse()])].filter((id) => id && id !== "0x0").slice(0, 32);
    const enumerated = (await Promise.all(stack.map(async (window) => {
      const property = await readCommand("xprop", ["-id", window, "_NET_WM_PID"]);
      const pid = Number(property.match(/=\s*(\d+)/)?.[1]);
      const executable = pid ? await readlink("/proc/" + pid + "/exe").catch(() => "") : "";
      return executable ? { window, pid, executable, foreground: window === active } : null;
    }))).filter(Boolean);
    if (enumerated.length) {
      await writeWindowCache(enumerated);
      return enumerated;
    }
    if (windowCacheEnabled()) {
      const stale = await readWindowCache(WINDOWS_LIST_STALE_MS);
      if (stale) return stale;
    }
    return enumerated;
  }
  if (process.platform === "darwin") {
    const code = `
      ObjC.import("AppKit"); ObjC.import("CoreGraphics");
      const front = $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
      const windows = ObjC.deepUnwrap($.CGWindowListCopyWindowInfo(1, 0));
      JSON.stringify(windows.filter(w => w.kCGWindowLayer === 0).slice(0, 32).map(w => {
        const pid = w.kCGWindowOwnerPID;
        try {
          const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
          const executable = ObjC.unwrap(app.executableURL.path);
          return executable && {window: String(w.kCGWindowNumber), pid, executable, product: ObjC.unwrap(app.localizedName), foreground: pid === front};
        } catch {
          return null;
        }
      }).filter(Boolean));
    `;
    return arrayFromJson(await readCommand("/usr/bin/osascript", ["-l", "JavaScript", "-e", code], 2500));
  }
  return [];
}

async function hasFile(file) {
  try { await access(file); return true; } catch { return false; }
}

async function familyFromFiles(executable) {
  const directory = path.dirname(executable);
  if (await hasFile(path.join(directory, "xul.dll")) || await hasFile(path.join(directory, "libxul.so"))
    || await hasFile(path.join(directory, "XUL"))) return "firefox";
  if (process.platform === "win32") {
    const entries = await readdir(directory).catch(() => []);
    for (const relative of ["", ...entries.filter((entry) => /^\d+\.\d+\./.test(entry))]) {
      if (await hasFile(path.join(directory, relative, "chrome.dll")) || await hasFile(path.join(directory, relative, "msedge.dll"))) return "chromium";
    }
  } else if (process.platform === "darwin") {
    const frameworks = await readdir(path.resolve(directory, "../Frameworks")).catch(() => []);
    if (frameworks.some((entry) => /(?:Chrome|Chromium) Framework\.framework$/i.test(entry))) return "chromium";
  } else {
    const entries = await readdir(directory).catch(() => []);
    const resources = await readdir(path.join(directory, "resources")).catch(() => []);
    if (entries.includes("chrome-sandbox") && entries.includes("resources.pak") &&
      !resources.some((entry) => ["app.asar", "app", "electron.asar"].includes(entry))) return "chromium";
  }
  return null;
}

export async function pickOpenBrowser(windows, requested, executable) {
  const ordered = [...windows.filter((item) => item.foreground), ...windows.filter((item) => !item.foreground)];
  for (const window of ordered) {
    if (typeof window.executable !== "string" || !path.isAbsolute(window.executable)) continue;
    if (executable && !matchesExecutable(window.executable, executable)) continue;
    const binary = path.basename(window.executable).replace(/(?:\.exe|-bin)$/i, "");
    if ([binary, window.product].filter(Boolean).some((hint) => excluded.has(compact(hint)))) continue;
    const parents = path.dirname(window.executable).split(/[/\\]/).slice(-4).reverse().map((part) => part.replace(/\.app$/i, ""));
    const windowsPath = window.executable.toLowerCase().replace(/\\/g, "/");
    const installed = installations.find(([suffix]) => windowsPath.endsWith(suffix))?.[1];
    const matches = [window.product, ...parents, binary].filter(Boolean).map((hint) => aliases.get(compact(hint))).filter(Boolean);
    const recognized = installed || matches.find((entry) => !genericNames.includes(entry.id)) || matches[0];
    const family = recognized?.family || (executable && requested?.family) || await familyFromFiles(window.executable);
    if (!family) continue;
    if (requested && (requested.family !== family || (!executable && !["chromium", "firefox"].includes(requested.id) && requested.id !== recognized?.id))) continue;
    const profile = recognized || { ...BROWSERS.get(family), name: window.product || binary };
    return { ...profile, executable: window.executable, window: window.window, pid: window.pid };
  }
  return null;
}

function matchesExecutable(actual, requested) {
  const resolved = path.resolve(requested);
  if (process.platform === "win32") return actual.toLowerCase() === resolved.toLowerCase();
  if (process.platform === "darwin" && resolved.endsWith(".app")) return actual.startsWith(resolved + "/Contents/MacOS/");
  return actual === resolved;
}

export async function runBrowserSetup({ requested, executable }, mode) {
  let browser;
  let plan;
  let result = { status: "needs-input", action: "page" };
  if (process.platform !== "win32") {
    browser = await pickOpenBrowser(await openWindows(), requested, executable);
    return { browser, ...result };
  }
  // Keep the desktop helper alive between enumerating and operating on the selected window.
  const response = await readCommand("powershell.exe", [...windowsPowerShell, "-Mode", mode, "-PickWindow"],
    mode === "open" ? 6500 : 20000, async (windows) => {
      browser = await pickOpenBrowser(windows, requested, executable);
      if (!browser) return;
      plan = await extensionPlan(browser);
      return {
        window: String(browser.window), pid: browser.pid, page: plan.page, selection: plan.select,
        family: plan.family, name: plan.name,
        ...(mode === "install" && plan.extension_id ? { extensionId: plan.extension_id, version: plan.version } : {}),
      };
    });
  try {
    const reply = JSON.parse(response.split(/\r?\n/).at(-1));
    if (["loaded", "already-loaded", "reloaded", "opened", "needs-input"].includes(reply?.status)) result = reply;
  } catch {
    // The desktop can be unavailable to a non-interactive process.
  }
  return { browser, plan, ...result };
}

export function browserSelection(name = "auto", executable) {
  const id = name.toLowerCase();
  if (executable && (id === "auto" || !path.isAbsolute(executable))) {
    throw new Error("--browser-path requires a browser name or family and an absolute application path.");
  }
  const requested = id === "auto" ? null : BROWSERS.get(id) || [...BROWSERS.values()].find((entry) => entry.name.toLowerCase() === id);
  if (id !== "auto" && !requested) {
    throw new Error("Unknown browser " + name + ". Use setup extension --list or choose chromium or firefox with --browser-path.");
  }
  return { requested, executable };
}

export async function selectBrowser(name, executable, openOnly = false) {
  const { requested } = browserSelection(name, executable);
  if (openOnly || !requested) {
    return await pickOpenBrowser(await openWindows(), requested, executable);
  }
  return { ...requested, executable };
}

async function firefoxDirectory(source) {
  const directory = path.join(path.dirname(source), "extension-firefox");
  const manifest = await readFile(path.join(source, "manifest.firefox.json"), "utf8");
  const installedManifest = path.join(directory, "manifest.json");
  const existingManifest = async () => {
    try { return await readFile(installedManifest, "utf8"); }
    catch (err) { if (err.code === "ENOENT") return null; throw err; }
  };
  if (await existingManifest() === manifest) return directory;

  const stage = await mkdtemp(path.join(path.dirname(directory), ".korsan-firefox-"));
  try {
    await cp(source, stage, { recursive: true, filter: (file) => !file.endsWith("manifest.firefox.json") });
    await writeFile(path.join(stage, "manifest.json"), manifest);
    try {
      await rename(stage, directory);
    } catch (err) {
      if (await existingManifest() === manifest) return directory;
      if (["EEXIST", "ENOTEMPTY", "EPERM"].includes(err.code) && await existingManifest()) {
        throw new Error("Reinstall KorsanMCP to refresh the Firefox-based extension in " + directory + ".");
      }
      throw err;
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  return directory;
}

export async function extensionPlan(browser, source = EXTENSION_DIR) {
  const temporary = browser.family === "firefox";
  const directory = temporary ? await firefoxDirectory(source) : source;
  const manifest = path.join(directory, "manifest.json");
  const { name, version, key } = JSON.parse(await readFile(manifest, "utf8"));
  const extension_id = !temporary && process.platform === "win32" ? chromiumExtensionId(directory, key) : undefined;
  return {
    name, version, extension_id, browser: browser.id, browser_name: browser.name, family: browser.family, page: browser.page,
    directory, manifest, select: temporary ? manifest : directory, temporary,
  };
}

function chromiumExtensionId(directory, key) {
  // Chromium hashes the UTF-16LE path of an unpacked extension on Windows.
  const normalized = path.win32.normalize(directory).replace(/^[a-z]:/, (drive) => drive.toUpperCase());
  const input = key ? Buffer.from(key, "base64") : Buffer.from(normalized, "utf16le");
  const hex = createHash("sha256").update(input).digest("hex").slice(0, 32);
  return hex.replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));
}
