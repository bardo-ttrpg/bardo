// packages/core has no clock, randomness, process or crypto access (m5 no-comments). Biome bans
// the imports; this scan covers the globals Biome does not.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../core/src", import.meta.url));
const sources = (dir = SRC): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : e.name.endsWith(".ts")
        ? [join(dir, e.name)]
        : [],
  );
const code = (file: string) =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join("\n");

const BANNED: [string, RegExp][] = [
  ["Math.random", /\bMath\.random\b/],
  ["the clock", /\bDate\.now\b|\bnew Date\b|\bperformance\.now\b/],
  ["Node globals", /\bprocess\.(env|argv|stdout|stderr|exit|cwd)\b/],
  [
    "crypto",
    /\b(globalThis\.)?crypto\.(randomInt|getRandomValues|randomUUID)\b/,
  ],
  ["timers", /\bsetTimeout\b|\bsetInterval\b/],
];

describe("packages/core is pure", () => {
  it("the scan finds the core modules", () => {
    expect(sources().length).toBeGreaterThan(60);
  });
  for (const [what, re] of BANNED)
    it(`no source file touches ${what}`, () => {
      expect(sources().filter((f) => re.test(code(f)))).toEqual([]);
    });
});
