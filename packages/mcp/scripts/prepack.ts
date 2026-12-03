import { cpSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

if (
  !existsSync(fileURLToPath(new URL("../dist/bardo-mcp.mjs", import.meta.url)))
) {
  console.error(
    "dist/bardo-mcp.mjs is missing: run `pnpm build` before packing.",
  );
  process.exit(1);
}
cpSync(
  fileURLToPath(new URL("../../../LICENSE", import.meta.url)),
  fileURLToPath(new URL("../LICENSE", import.meta.url)),
);
