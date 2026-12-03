import { defineConfig, type UserConfig } from "tsdown";
import { thirdPartyLicenses } from "./scripts/third-party-licenses.ts";

// @bardo/core, effect and the Node platform layer are bundled into dist/main.mjs, so the published
// package has no runtime dependencies. The bin, dist/bardo.mjs, turns on Node's compile cache
// before it imports main.mjs: a module compiled before that call is not cached. dist-test/ is the
// same bin with the test seams, for the process tests; it is not published.
const bundle: UserConfig = {
  entry: { bardo: "src/bin.ts" },
  format: "esm",
  platform: "node",
  target: "node22",
  outDir: "dist",
  outExtensions: () => ({ js: ".mjs" }),
  banner: { js: "#!/usr/bin/env node" },
  deps: { alwaysBundle: [/.*/], onlyBundle: false },
  dts: false,
  clean: true,
  hash: false,
};

export default defineConfig([
  {
    ...bundle,
    define: { BARDO_PUBLISHED: "true" },
    plugins: [thirdPartyLicenses("bardo")],
  },
  { ...bundle, outDir: "dist-test" },
]);
