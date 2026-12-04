import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { THREAD_TTL_MS } from "../../shared/protocol.mjs";

const HOME_ENV = process.env.KORSAN_MCP_HOME;
const DIR = HOME_ENV ? path.resolve(HOME_ENV) : path.join(os.homedir(), ".korsan-mcp");
const FILE = path.join(DIR, "threads.json");
const MAX_THREADS = 300;

let cache = null;
let writes = Promise.resolve();

async function load() {
  if (cache) return cache;
  try {
    const raw = await readFile(FILE, "utf8");
    const parsed = JSON.parse(raw);
    cache = parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    cache = {};
  }
  return cache;
}

async function flush() {
  const snapshot = JSON.stringify(cache, null, 2);
  writes = writes.then(async () => {
    await mkdir(DIR, { recursive: true });
    const tmp = FILE + ".tmp";
    await writeFile(tmp, snapshot, "utf8");
    await rename(tmp, FILE);
  }).catch(() => {});
  return writes;
}

function prune(store) {
  const cutoff = Date.now() - THREAD_TTL_MS;
  const rows = Object.values(store).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  for (const row of rows) {
    if ((row.updatedAt || 0) < cutoff) delete store[row.id];
  }
  const ids = Object.keys(store);
  if (ids.length > MAX_THREADS) {
    const sorted = ids.map((id) => store[id]).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    for (const row of sorted.slice(MAX_THREADS)) delete store[row.id];
  }
}

export async function getThread(id) {
  if (!id) return null;
  let store = await load();
  if (store[id]) return store[id];
  // A leader/follower sibling process may have written it after our load.
  cache = null;
  store = await load();
  return store[id] || null;
}

export async function putThread(record) {
  const store = await load();
  store[record.id] = record;
  prune(store);
  await flush();
  return record;
}

export async function listThreads(limit = 20) {
  const store = await load();
  return Object.values(store)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, limit)
    .map((row) => ({
      id: row.id,
      provider: row.provider,
      chat_id: row.chatId,
      turns: row.turns,
      updated_at: new Date(row.updatedAt || 0).toISOString(),
    }));
}

export async function threadCount() {
  const store = await load();
  return Object.keys(store).length;
}
