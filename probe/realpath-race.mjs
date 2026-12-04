// Throwaway probe (not for merge): what realpathSync.native, lstatSync and readlinkSync throw
// for a file that another process keeps creating and deleting, as bardo's lock is.
import { spawn } from "node:child_process";
import { lstatSync, mkdtempSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (process.argv[2] === "churn") {
  const f = process.argv[3];
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    try { writeFileSync(f, "x", { flag: "wx" }); } catch {}
    try { rmSync(f, { force: true }); } catch {}
  }
  process.exit(0);
}
const dir = mkdtempSync(join(tmpdir(), "probe-"));
const f = join(dir, "lock");
const kids = Array.from({ length: 4 }, () => spawn(process.execPath, [process.argv[1], "churn", f], { stdio: "inherit" }));
const tally = {};
const count = (what, e) => { const k = `${what}:${e?.code ?? "ok"}`; tally[k] = (tally[k] ?? 0) + 1; };
const end = Date.now() + 7000;
while (Date.now() < end) {
  try { realpathSync.native(f); count("realpath"); } catch (e) { count("realpath", e); }
  try { lstatSync(f); count("lstat"); } catch (e) { count("lstat", e); }
  try { readlinkSync(f); count("readlink"); } catch (e) { count("readlink", e); }
}
await Promise.all(kids.map((k) => new Promise((r) => k.on("exit", r))));
console.log(process.platform, JSON.stringify(tally, null, 2));
