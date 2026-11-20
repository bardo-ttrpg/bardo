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
import { budget, fastest, skipTiming } from "./timing.ts";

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
  "combining marks and variation selectors": `## G${String.fromCharCode(0x301).repeat(SIZE / 2)}${String.fromCharCode(0xfe0f).repeat(SIZE / 4)}M only`,
  "a plain line of capital I (the lookalike fold)": `## ${"I".repeat(SIZE)}`,
  // A line with a non-ASCII character is read four ways (two normalisations and a fold), about
  // 10 µs a line over the five passes, so this one has a quarter of the lines of the ASCII case.
  "many short lines with lookalikes": Array.from(
    { length: SIZE / 32 },
    (_, i) => `## G${String.fromCharCode(0x41c)}${i % 10} I`,
  ).join("\n"),
};

describe.skipIf(skipTiming)(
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
        expect(ms).toBeLessThan(budget(100));
      });
    }
  },
);
