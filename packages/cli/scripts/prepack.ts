import { cpSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../dist/bardo.mjs", import.meta.url));
if (!existsSync(bin)) {
  console.error("dist/bardo.mjs is missing: run `pnpm build` before packing.");
  process.exit(1);
}

for (const from of ["LICENSE", "README.md", "skills/bardo-gm"])
  cpSync(
    fileURLToPath(new URL(`../../../${from}`, import.meta.url)),
    fileURLToPath(new URL(`../${from}`, import.meta.url)),
    { recursive: true },
  );
