const SYSTEM_KEYS = new Set([
  "path", "systemroot", "windir", "temp", "tmp", "tmpdir", "home", "userprofile",
  "appdata", "localappdata", "comspec", "pathext", "lang", "lc_all", "lc_ctype",
]);
const DISPLAY_KEYS = new Set([
  "display", "xauthority", "wayland_display", "xdg_runtime_dir", "xdg_session_type",
  "dbus_session_bus_address",
]);

export function childEnv({ desktop = false, env = process.env } = {}) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => {
    const key = name.toLowerCase();
    return SYSTEM_KEYS.has(key) || (desktop && DISPLAY_KEYS.has(key));
  }));
}
import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import path from "node:path";


export async function childExecutable(command, excludedDirectory) {
  const executable = process.platform === "win32" && !path.extname(command) ? command + ".exe" : command;
  const search = path.isAbsolute(executable)
    ? [executable]
    : (process.env.PATH || "").split(path.delimiter).filter(directory => path.isAbsolute(directory))
      .map(directory => path.join(directory, executable));
  for (const candidate of search) {
    try {
      const resolved = await realpath(candidate);
      if (excludedDirectory) {
        const rel = path.relative(excludedDirectory, resolved);
        if (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel)) continue;
      }
      if (!(await stat(resolved)).isFile()) continue;
      await access(resolved, constants.X_OK);
      return resolved;
    } catch {}
  }
  return null;
}
