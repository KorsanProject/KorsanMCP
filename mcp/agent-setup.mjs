import { runSetup } from "./setup.mjs";

process.exitCode = await runSetup(["quick", ...process.argv.slice(2), "--json"]);
