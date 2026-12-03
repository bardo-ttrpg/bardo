import { defineConfig } from "tsdown";
import { thirdPartyLicenses } from "../cli/scripts/third-party-licenses.ts";

// The SDK, zod and the guide's text are bundled into dist/bardo-mcp.mjs; the one runtime
// dependency is @bardo-ttrpg/cli, whose bin runs each command.
export default defineConfig({
  entry: { "bardo-mcp": "src/main.ts" },
  format: "esm",
  platform: "node",
  target: "node22",
  outDir: "dist",
  outExtensions: () => ({ js: ".mjs" }),
  banner: { js: "#!/usr/bin/env node" },
  deps: { alwaysBundle: [/^(?!@bardo-ttrpg\/cli)/], onlyBundle: false },
  dts: false,
  clean: true,
  hash: false,
  plugins: [thirdPartyLicenses("bardo-mcp")],
});
