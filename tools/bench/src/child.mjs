// Runs the bardo bin in this process and writes its peak resident memory (KiB) to a file on
// exit, which a parent process cannot read for a child. Plain JavaScript: no type stripping
// to load before the bin.
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [bin, out, ...args] = process.argv.slice(2);
process.argv = [process.argv[0], bin, ...args];
process.on("exit", () =>
  writeFileSync(out, String(process.resourceUsage().maxRSS)),
);
await import(pathToFileURL(bin).href);
