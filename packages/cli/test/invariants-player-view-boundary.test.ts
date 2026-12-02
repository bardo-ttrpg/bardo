// The player views are built from sights alone (ADR 0007, docs/perception.md). The code in
// packages/core/src/playerView/ may import only its own folder and the sight type module
// (sight/sight.ts), and what those import: never the event log, the registry, the store, entity
// files, knowledge, the lens or any GM module. Equal sights then give equal views by
// construction. This test reads every import, transitively, as the core purity rule does.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../core/src", import.meta.url));
const FOLDER = join(SRC, "playerView");
/** What a player view may reach, besides its own folder. */
const ALLOWED = new Set([join(SRC, "sight/sight.ts"), join(SRC, "guards.ts")]);

const IMPORT =
  /(?:^|\n)\s*(?:import|export)\s[^;]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|(?:^|\n)\s*import\s*["']([^"']+)["']/g;

/** The module specifiers a source imports or re-exports, type-only ones included. */
export const importsOf = (source: string): string[] =>
  [...source.matchAll(IMPORT)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");

/**
 * The imports of `file` (whose text is `source`) that break the boundary: a package, or a module
 * outside the player-view folder that is not allowed.
 */
export const forbidden = (file: string, source: string): string[] =>
  importsOf(source).filter((spec) => {
    if (!spec.startsWith(".")) return true;
    const to = resolve(dirname(file), spec);
    return !(to.startsWith(`${FOLDER}${sep}`) || ALLOWED.has(to));
  });

const sources = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? sources(join(dir, e.name))
          : e.name.endsWith(".ts")
            ? [join(dir, e.name)]
            : [],
      )
    : [];

describe("the player views read sights alone", () => {
  it("the scan finds the player-view modules", () => {
    expect(sources(FOLDER).length).toBeGreaterThanOrEqual(2);
    // every player view moved so far is scanned
    expect(sources(FOLDER).map((f) => relative(FOLDER, f))).toEqual(
      expect.arrayContaining([
        "beliefs.ts",
        "draft.ts",
        "fight.ts",
        "history.ts",
        "known.ts",
        "reply.ts",
        "rerolls.ts",
        "scene.ts",
        "stall.ts",
        "undo.ts",
      ]),
    );
  });

  it("no player-view module imports the event log, the store, entity files or a GM module", () => {
    const bad = sources(FOLDER).flatMap((f) =>
      forbidden(f, readFileSync(f, "utf8")).map(
        (spec) => `${relative(SRC, f)}: ${spec}`,
      ),
    );
    expect(bad).toEqual([]);
  });

  it("what they may import reaches nothing else either", () => {
    for (const f of ALLOWED) {
      const reach = importsOf(readFileSync(f, "utf8")).map((spec) =>
        resolve(dirname(f), spec),
      );
      expect(
        reach.filter((to) => !ALLOWED.has(to)),
        relative(SRC, f),
      ).toEqual([]);
    }
  });

  it("refuses a planted import of the event log, the registry, the lens or the store", () => {
    const file = join(FOLDER, "planted.ts");
    for (const spec of [
      "../log/events.ts",
      "../log/registry.ts",
      "../views/lens.ts",
      "../commands/history.ts",
      "../sight/perceive.ts",
      "@bardo/core",
      "node:fs",
    ]) {
      expect(forbidden(file, `import type { X } from "${spec}";\n`)).toEqual([
        spec,
      ]);
      expect(forbidden(file, `export { X } from "${spec}";\n`)).toEqual([spec]);
      expect(forbidden(file, `const m = import("${spec}");\n`)).toEqual([spec]);
    }
    // and lets through its own folder and the sight type module
    expect(
      forbidden(
        file,
        'import { a } from "./history.ts";\nimport {\n  b,\n  type C,\n} from "../sight/sight.ts";\n',
      ),
    ).toEqual([]);
  });
});
