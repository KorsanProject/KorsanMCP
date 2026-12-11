#!/usr/bin/env node
// Thin entry point: `setup` commands skip loading the full MCP server
// module graph (pc tools, contracts, engines glue) and import only the
// setup stack, which measurably speeds up every CLI setup invocation.
// All other modes (stdio server, --daemon, call) load server.mjs as before.
const mode = process.argv[2];
if (mode === "setup") {
  const { runSetup } = await import("./setup.mjs");
  process.exitCode = await runSetup(process.argv.slice(3));
} else {
  await import("./server.mjs");
}
