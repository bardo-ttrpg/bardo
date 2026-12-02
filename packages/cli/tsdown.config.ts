import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Rolldown } from "tsdown";

const PACKAGE_ROOT =
  /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/;

const thirdPartyLicenses: Rolldown.Plugin = {
  name: "third-party-licenses",
  generateBundle(_options, bundle) {
    const roots = new Set(
      Object.values(bundle).flatMap((out) =>
        out.type === "chunk"
          ? out.moduleIds.flatMap((id) => PACKAGE_ROOT.exec(id)?.[1] ?? [])
          : [],
      ),
    );
    const notices = new Map<string, string>();
    for (const root of roots) {
      const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
      const file = readdirSync(root).find((n) => /^licen[cs]e\b/i.test(n));
      if (file === undefined)
        throw new Error(`${pkg.name} ${pkg.version} ships no licence file.`);
      notices.set(
        `${pkg.name} ${pkg.version}`,
        `## ${pkg.name} ${pkg.version} (${pkg.license})\n\n${readFileSync(join(root, file), "utf8").trim()}\n`,
      );
    }
    this.emitFile({
      type: "asset",
      fileName: "THIRD_PARTY_LICENSES",
      source: [
        "# Third-party licences\n\nbardo.mjs bundles these packages. Their licence notices follow.\n",
        ...[...notices.keys()].sort().map((k) => notices.get(k)),
      ].join("\n"),
    });
  },
};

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
  plugins: [thirdPartyLicenses],
});
