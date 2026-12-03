// Builds bardo.mcpb, the desktop extension (Claude Desktop installs it in one click and runs it
// with its own Node.js): the manifest, the icon, the server bundle and the CLI it runs, as
// `pnpm build` made them. Run from packages/mcp: node scripts/pack-mcpb.ts
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const at = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const stage = at("build/mcpb");
const cli = at("../cli");
for (const built of ["dist/bardo-mcp.mjs", "../cli/dist/main.mjs"])
  if (!existsSync(at(built))) {
    console.error(`${built} is missing: run \`pnpm build\` first.`);
    process.exit(1);
  }

rmSync(at("build"), { recursive: true, force: true });
mkdirSync(`${stage}/server/node_modules/@bardo-ttrpg/cli`, { recursive: true });
cpSync(at("mcpb/manifest.json"), `${stage}/manifest.json`);
cpSync(at("mcpb/icon.png"), `${stage}/icon.png`);
cpSync(at("../../LICENSE"), `${stage}/LICENSE`);
cpSync(at("dist"), `${stage}/server`, { recursive: true });
for (const f of [
  "package.json",
  "dist/bardo.mjs",
  "dist/main.mjs",
  "dist/THIRD_PARTY_LICENSES",
])
  cpSync(`${cli}/${f}`, `${stage}/server/node_modules/@bardo-ttrpg/cli/${f}`);

// mcpb's own script, run by this Node: node_modules/.bin/mcpb is a .cmd file on Windows
const pkg = at("node_modules/@anthropic-ai/mcpb/package.json");
const mcpb = join(dirname(pkg), JSON.parse(readFileSync(pkg, "utf8")).bin);
const run = (...args: string[]) =>
  execFileSync(process.execPath, [mcpb, ...args], { stdio: "inherit" });
run("validate", `${stage}/manifest.json`);
run("pack", stage, at("build/bardo.mcpb"));
