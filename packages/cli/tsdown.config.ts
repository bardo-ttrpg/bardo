import { defineConfig } from "tsdown";

// One self-contained ESM file: @bardo/core, effect and the Node platform layer are bundled,
// so the published package has no runtime dependencies.
export default defineConfig({
  entry: { bardo: "src/main.ts" },
  format: "esm",
  platform: "node",
  target: "node22",
  outDir: "dist",
  outExtensions: () => ({ js: ".mjs" }),
  banner: { js: "#!/usr/bin/env node" },
  deps: { alwaysBundle: [/.*/], onlyBundle: false },
  dts: false,
  clean: true,
});
