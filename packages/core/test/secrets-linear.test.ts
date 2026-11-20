// Review m5-format #4: the heading patterns backtracked, so a heading-like line of a few
// thousand spaces ending in U+2028 kept the process busy for minutes. Classifying must take time
// linear in the text, however the text is built.
import { describe, expect, it } from "vitest";
import {
  gmOnlyLines,
  gmOnlyProse,
  gmOnlyText,
  stripForPlayer,
  stripGmOnly,
} from "../src/secrets.ts";

const SIZE = 100_000;
// Built from char codes, because Biome rewrites an escape for an invisible character into the
// character itself.
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const ZWSP = String.fromCharCode(0x200b);

const adversarial: Record<string, string> = {
  "the reviewer's line": `## ${" ".repeat(SIZE)}${LS}X`,
  "a loose line": `> \t## ${" ".repeat(SIZE)}${LS}X`,
  "tabs and spaces": `## ${" \t".repeat(SIZE / 2)}${LS}X`,
  "a heading that ends in a hash run": `## gm only${" ".repeat(SIZE)}#${LS}`,
  "a setext candidate with trailing spaces": `x${" ".repeat(SIZE)}\n---`,
  "a setext candidate that looks closed": `x${" #".repeat(SIZE / 2)} ${PS}\n===`,
  "closing hashes with spaces between": `## a ${"# ".repeat(SIZE / 2)}x`,
  "a quote prefix": `${"> ".repeat(SIZE / 2)}x`,
  "emphasis marks": `${"*_".repeat(SIZE / 2)} gm${" ".repeat(10)}`,
  "gm and separators": `## gm${"- ".repeat(SIZE / 2)}x`,
  "a run of hashes": "#".repeat(SIZE),
  "many short heading lines": Array.from(
    { length: SIZE / 8 },
    (_, i) => `## a${i % 10}`,
  ).join("\n"),
  "a long fence run": `${"`".repeat(SIZE)} x`,
  "invisible characters": `## G${ZWSP.repeat(SIZE / 2)}M only${" ".repeat(1000)}${LS}`,
};

const fastest = (run: () => unknown, tries = 3) => {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < tries; i++) {
    const t = Date.now();
    run();
    best = Math.min(best, Date.now() - t);
  }
  return best;
};

// Stryker's instrumented run is about ten times slower, so a wall-clock budget means nothing
// there; the mutants are judged by the other tests (a backtracking mutant times out).
const underStryker =
  (globalThis as { process?: { env: Record<string, string | undefined> } })
    .process?.env.STRYKER_MUTATOR_WORKER !== undefined;

describe.skipIf(underStryker)(
  "classifying a 100 kB adversarial text takes well under 100 ms",
  () => {
    for (const [name, text] of Object.entries(adversarial)) {
      it(name, () => {
        const ms = fastest(() => {
          gmOnlyLines(text);
          stripGmOnly(text);
          gmOnlyText(text);
          gmOnlyProse(text);
          stripForPlayer(`---\nbardo: npc\n---\n${text}`);
        });
        expect(ms).toBeLessThan(100);
      });
    }
  },
);
