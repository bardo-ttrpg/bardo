// Builds bardo as one executable with Node.js inside (a Node single executable application), for
// players without Node.js: build/standalone/ holds it, with Bardo's licence, the bundled
// packages' and Node's, and build/bardo-<platform>-<arch>.tar.gz (.zip on Windows) holds those.
// Run with Node 26 or newer, after `pnpm build`, on the platform it is for (its code cache is the
// running Node's): node scripts/standalone.ts
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const at = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const fail = (message: string) => {
  console.error(message);
  process.exit(1);
};

if (Number(process.versions.node.split(".")[0]) < 26)
  fail(
    `Node ${process.versions.node}: building the standalone bardo needs Node 26 or newer.`,
  );
if (!existsSync(at("dist/main.mjs")))
  fail("dist/main.mjs is missing: run `pnpm build` first.");
// Node's licence travels with its binary: beside it on Windows, a folder up elsewhere
const nodeLicense = [
  join(dirname(process.execPath), "LICENSE"),
  join(dirname(process.execPath), "..", "LICENSE"),
].find(existsSync);
if (nodeLicense === undefined)
  fail(`Node's LICENSE is not beside ${process.execPath}.`);

const out = at("build/standalone");
const exe = join(out, process.platform === "win32" ? "bardo.exe" : "bardo");
rmSync(at("build"), { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const config = join(at("build"), "sea.json");
writeFileSync(
  config,
  JSON.stringify({
    main: at("dist/main.mjs"),
    mainFormat: "module",
    executable: process.execPath,
    output: exe,
    disableExperimentalSEAWarning: true,
    useCodeCache: true,
  }),
);
execFileSync(process.execPath, ["--build-sea", config], { stdio: "inherit" });
// macOS runs no binary without a signature, and the one Node's had no longer fits
if (process.platform === "darwin")
  execFileSync("codesign", ["--sign", "-", "--force", exe], {
    stdio: "inherit",
  });
cpSync(at("../../LICENSE"), join(out, "LICENSE"));
cpSync(at("dist/THIRD_PARTY_LICENSES"), join(out, "THIRD_PARTY_LICENSES"));
cpSync(nodeLicense as string, join(out, "LICENSE.node"));
const archive = join(
  at("build"),
  `bardo-${process.platform}-${process.arch}.${process.platform === "win32" ? "zip" : "tar.gz"}`,
);
// Windows' own tar writes zip; Git's, first on a runner's PATH, does not
const tar =
  process.platform === "win32"
    ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : "tar";
execFileSync(
  tar,
  [
    process.platform === "win32" ? "-a" : "-z",
    "-c",
    "-f",
    archive,
    "-C",
    out,
    ...readdirSync(out),
  ],
  {
    stdio: "inherit",
  },
);
console.log(archive);
