import { execFile, spawn } from "node:child_process";
import { cp, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

export const EXTENSION_DIR = fileURLToPath(new URL("../../extension", import.meta.url));

// App name, commands on PATH, and common installation paths on Windows.
const chromium = {
  chrome: ["Google Chrome", ["google-chrome", "google-chrome-stable", "chrome"], ["Google/Chrome/Application/chrome.exe"]],
  chromium: ["Chromium", ["chromium", "chromium-browser"], ["Chromium/Application/chrome.exe"]],
  edge: ["Microsoft Edge", ["microsoft-edge", "microsoft-edge-stable", "msedge"], ["Microsoft/Edge/Application/msedge.exe"]],
  brave: ["Brave Browser", ["brave-browser", "brave-browser-stable", "brave"], ["BraveSoftware/Brave-Browser/Application/brave.exe"]],
  vivaldi: ["Vivaldi", ["vivaldi", "vivaldi-stable"], ["Vivaldi/Application/vivaldi.exe"]],
  opera: ["Opera", ["opera"], ["Opera/opera.exe", "Opera/launcher.exe"]],
  "opera-gx": ["Opera GX", ["opera-gx"], ["Opera GX/opera.exe", "Opera GX/launcher.exe"]],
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
  "comodo-dragon": ["Comodo Dragon", ["comodo-dragon"], ["Comodo/Dragon/dragon.exe"]],
};

const firefox = {
  firefox: ["Firefox", ["firefox", "firefox-esr"], ["Mozilla Firefox/firefox.exe"]],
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
};

const pages = {
  edge: "edge://extensions/",
  brave: "brave://extensions/",
  helium: "helium://extensions/",
  vivaldi: "vivaldi://extensions/",
  opera: "opera:extensions",
  "opera-gx": "opera:extensions",
  yandex: "browser://extensions/",
};

export const BROWSERS = new Map(Object.entries({ chromium, firefox }).flatMap(([family, entries]) =>
  Object.entries(entries).map(([id, [name, commands, windows = []]]) => [id, {
    id, name, family, commands, windows,
    page: family === "firefox" ? "about:debugging#/runtime/this-firefox" : pages[id] || "chrome://extensions/",
  }]),
));

const query = promisify(execFile);

async function readCommand(command, args) {
  try {
    const { stdout } = await query(command, args, { timeout: 1500, windowsHide: true, maxBuffer: 8192 });
    return stdout.trim();
  } catch {
    return "";
  }
}

function browserFromHint(hint) {
  const compact = (value) => value.toLowerCase().normalize("NFD").replace(/[^a-z0-9]/g, "");
  const key = compact(hint);
  const candidates = [...BROWSERS.values()].flatMap((browser) =>
    [browser.id, browser.name, ...browser.commands].map((alias) => [compact(alias), browser]),
  );
  candidates.sort(([left], [right]) => right.length - left.length);
  return candidates.find(([alias]) => key === alias)?.[1]
    || candidates.find(([alias]) => alias.length > 3 && key.includes(alias))?.[1]
    || (key.startsWith("zenurl") || /(?:^|[/\\])zen(?:\.app|\.exe)?$/i.test(hint) ? BROWSERS.get("zen") : undefined);
}

async function windowsDefault() {
  const association = "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice";
  const value = await readCommand("reg.exe", ["query", association, "/v", "ProgId"]);
  const id = value.match(/\bProgId\s+REG_\w+\s+([\w.-]+)/i)?.[1];
  if (!id) return null;
  const command = await readCommand("reg.exe", ["query", "HKCR\\" + id + "\\shell\\open\\command", "/ve"]);
  const executable = command.match(/REG_(?:EXPAND_)?SZ\s+(?:"([^"]+\.exe)"|([^"\r\n]+?\.exe)(?=\s|$))/i);
  const binary = executable?.[1] || executable?.[2];
  const browser = (binary && browserFromHint(path.dirname(binary))) || browserFromHint(id)
    || (binary && browserFromHint(path.basename(binary)));
  if (browser) return { ...browser, executable: binary && path.isAbsolute(binary) ? binary : undefined };
  return null;
}

async function defaultBrowser() {
  if (process.platform === "win32") return await windowsDefault();
  if (process.platform === "linux") {
    const desktop = await readCommand("xdg-settings", ["get", "default-web-browser"]);
    const browser = browserFromHint(desktop);
    if (browser) return { ...browser, desktop };
  }
  if (process.platform === "darwin") {
    const code = 'ObjC.import("AppKit"); ObjC.unwrap($.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString("https://example.invalid")).path)';
    const executable = await readCommand("/usr/bin/osascript", ["-l", "JavaScript", "-e", code]);
    const browser = browserFromHint(executable);
    if (browser) return { ...browser, executable };
  }
  return null;
}

export async function selectBrowser(name = "auto", executable) {
  const id = name.toLowerCase();
  if (executable && (id === "auto" || !path.isAbsolute(executable))) {
    throw new Error("--browser-path requires a browser name or family and an absolute application path.");
  }
  if (id === "auto") return await defaultBrowser() || BROWSERS.get("chrome");
  const browser = BROWSERS.get(id) || [...BROWSERS.values()].find((entry) => entry.name.toLowerCase() === id);
  if (!browser) {
    throw new Error("Unknown browser " + name + ". Use setup extension --list or choose chromium or firefox with --browser-path.");
  }
  return { ...browser, executable };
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
  const { name } = JSON.parse(await readFile(manifest, "utf8"));
  return {
    name, browser: browser.id, family: browser.family, page: browser.page,
    directory, manifest, select: temporary ? manifest : directory, temporary,
  };
}

function launch(command, args, waitForExit = false) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(command, args, { detached: !waitForExit, stdio: "ignore" }); }
    catch { resolve(false); return; }
    child.once("error", () => resolve(false));
    if (waitForExit) child.once("exit", (code) => resolve(code === 0));
    else child.once("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
}

export async function openBrowser(browser) {
  const { executable, page } = browser;
  if (process.platform === "darwin" && (!executable || executable.endsWith(".app"))) {
    const app = executable || browser.name;
    return await launch("/usr/bin/open", ["-a", app, page], true)
      || (browser.id === "zen" && await launch("/usr/bin/open", ["-a", "Zen", page], true));
  }
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
  if (browser.desktop && await launch("gtk-launch", [browser.desktop, page], true)) return true;
  const args = process.platform === "win32" && browser.family === "chromium" ? ["--new-window", page] : [page];
  if (executable) return await launch(executable, args);
  if (process.platform === "win32") {
    const { LOCALAPPDATA, ProgramFiles } = process.env;
    const roots = [LOCALAPPDATA, LOCALAPPDATA && path.join(LOCALAPPDATA, "Programs"), ProgramFiles, process.env["ProgramFiles(x86)"]].filter(Boolean);
    for (const root of roots) {
      for (const relative of browser.windows) {
        if (await launch(path.join(root, relative), args)) return true;
      }
    }
  }
  for (const command of browser.commands) {
    if (await launch(command, args)) return true;
  }
  return false;
}
