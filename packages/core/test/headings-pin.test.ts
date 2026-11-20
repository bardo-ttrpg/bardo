// Review m5-format #4: the heading regexes became a scanner. The regexes stay here, as the
// reference, and the scanner must give their answer on every string (property) and on every
// string of up to five characters from a nasty alphabet (exhaustive).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { atxHeading, isGmHeadingText } from "../src/headings.ts";

// Built from char codes, because Biome rewrites an escape for an invisible character into the
// character itself.
const c = String.fromCharCode;
const LS = c(0x2028);
const PS = c(0x2029);
const NBSP = c(0xa0);
const IDEOGRAPHIC = c(0x3000);
const ZWSP = c(0x200b);

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const LOOSE_ATX = /^[ \t>]*(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const oldAtx = (line: string, re: RegExp) => {
  const m = re.exec(line);
  return m ? { level: (m[1] ?? "").length, text: m[2] ?? "" } : null;
};
const oldIsGm = (text: string) =>
  /^[*_]*[ \t]*gm[\s-]*only(?:\b|(?=_))/i.test(
    text
      .replace(/[ \t]+#+[ \t]*$/, "")
      .replace(/^#+$/, "")
      .trim(),
  );

const ALPHABET = [
  "#",
  " ",
  "\t",
  ">",
  "\r",
  "\n",
  LS,
  PS,
  NBSP,
  IDEOGRAPHIC,
  ZWSP,
  "g",
  "M",
  "o",
  "n",
  "l",
  "y",
  "*",
  "_",
  "-",
  "x",
];
const piece = fc.constantFrom(...ALPHABET);
const text = fc.array(piece, { maxLength: 16 }).map((p) => p.join(""));
const words = fc
  .array(
    fc.constantFrom(
      "#",
      "##",
      "###",
      "#######",
      " ",
      "   ",
      "    ",
      "\t",
      ">",
      "gm",
      "GM",
      " only",
      "-only",
      "only",
      "x",
      LS,
      "\r",
      " ##",
      "**",
      "_",
    ),
    { maxLength: 8 },
  )
  .map((p) => p.join(""));
const samples = fc.oneof(text, words, fc.string({ maxLength: 20 }));

describe("the heading scanner gives the answer of the regexes it replaced", () => {
  it("atxHeading, tight and loose (property)", () => {
    fc.assert(
      fc.property(samples, (s) => {
        expect(atxHeading(s, "tight")).toEqual(oldAtx(s, ATX));
        expect(atxHeading(s, "loose")).toEqual(oldAtx(s, LOOSE_ATX));
      }),
      { numRuns: 20_000 },
    );
  });
  it("isGmHeadingText (property)", () => {
    fc.assert(
      fc.property(samples, (s) => {
        expect(isGmHeadingText(s)).toBe(oldIsGm(s));
      }),
      { numRuns: 20_000 },
    );
  });
  it("every string of up to five characters of the alphabet", () => {
    const small = ["#", " ", "\t", ">", LS, "\r", "g", "x", "_", NBSP];
    const bad: string[] = [];
    const walk = (s: string, depth: number) => {
      const t = atxHeading(s, "tight");
      const l = atxHeading(s, "loose");
      if (
        JSON.stringify(t) !== JSON.stringify(oldAtx(s, ATX)) ||
        JSON.stringify(l) !== JSON.stringify(oldAtx(s, LOOSE_ATX)) ||
        isGmHeadingText(s) !== oldIsGm(s)
      )
        bad.push(JSON.stringify(s));
      if (depth > 0) for (const ch of small) walk(s + ch, depth - 1);
    };
    walk("", 5);
    expect(bad).toEqual([]);
  });
  it("a closing run of hashes, in every spelling", () => {
    for (const s of [
      "gm only #",
      "gm only ##",
      "gm only ## ",
      "gm only\t#",
      "gm only#",
      "gm only # #",
      "gm only  ##  x",
      "# #",
      "#",
      "###",
      " ### ",
      `gm only ###${LS}`,
    ])
      expect(isGmHeadingText(s), JSON.stringify(s)).toBe(oldIsGm(s));
  });
});
