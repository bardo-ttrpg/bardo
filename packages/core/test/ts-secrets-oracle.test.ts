// The GM-only span classifier was reshaped from a 0 sentinel to null (m5 typescript pass).
// This keeps the pre-reshape algorithm as an oracle: secrecy depends on every line agreeing.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { gmOnlyLines } from "../src/secrets.ts";

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const LOOSE_ATX = /^[ \t>]*(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
// m5 security: `only_` ends in a word character, so `\b` missed `__gm only__` and `_GM only_`;
// an emphasis mark before the words in a heading (`## **GM only**`) is read as GM only too.
const EMPHASIS_GM = /^[ \t>]*(?:\*\*|__|\*|_)[ \t]*gm[\s-]*only(?:\b|(?=_))/i;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const LOOSE_FENCE = /^[ \t>]*(`{3,}|~{3,})/;
const SETEXT = /^[ \t>]*(=+|-+)[ \t]*$/;
const isGmText = (text: string) =>
  /^[*_]*[ \t]*gm[\s-]*only(?:\b|(?=_))/i.test(
    text
      .replace(/[ \t]+#+[ \t]*$/, "")
      .replace(/^#+$/, "")
      .trim(),
  );
const atxLevel = (line: string) => {
  const m = ATX.exec(line);
  return m ? (m[1] as string).length : 0;
};
const gmMarkerLevel = (line: string) => {
  const m = LOOSE_ATX.exec(line);
  if (m && isGmText(m[2] ?? "")) return (m[1] as string).length;
  return EMPHASIS_GM.test(line) ? 1 : 0;
};
const setextText = (line: string) => line.replace(/^[ \t>]*/, "");

function oracle(lines: readonly string[]): boolean[] {
  const out: boolean[] = [];
  let gmLevel = 0;
  let fence: { char: string; len: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] as string).replace(/\r$/, "");
    const next = (lines[i + 1] ?? "").replace(/\r$/, "");
    const gmAtx = gmMarkerLevel(line);
    const gmSetext =
      gmAtx === 0 &&
      isGmText(setextText(line)) &&
      line.trim() !== "" &&
      SETEXT.test(next);
    if (gmAtx > 0 || gmSetext) {
      const level =
        gmAtx > 0 ? gmAtx : setextText(next).trim().startsWith("=") ? 1 : 2;
      gmLevel = gmLevel === 0 ? level : Math.min(gmLevel, level);
      out.push(true);
      if (gmSetext) {
        i++;
        out.push(true);
      }
      continue;
    }
    if (fence) {
      const m = FENCE.exec(line);
      if (
        m &&
        (m[1] as string)[0] === fence.char &&
        (m[1] as string).length >= fence.len &&
        line
          .slice(line.indexOf(m[1] as string) + (m[1] as string).length)
          .trim() === ""
      )
        fence = null;
      out.push(gmLevel > 0);
      continue;
    }
    const f = (gmLevel > 0 ? LOOSE_FENCE : FENCE).exec(line);
    if (f) {
      fence = {
        char: (f[1] as string)[0] as string,
        len: (f[1] as string).length,
      };
      out.push(gmLevel > 0);
      continue;
    }
    const level = atxLevel(line);
    if (gmLevel > 0 && level > 0 && level <= gmLevel) gmLevel = 0;
    out.push(gmLevel > 0);
  }
  return out;
}

const piece = fc.constantFrom(
  "plain prose",
  "# Title",
  "## GM only",
  "### gm-only notes",
  "# GM only #",
  "> ## GM only",
  "**GM only**",
  "_gm only_",
  "GM only",
  "gm only",
  "====",
  "----",
  "```",
  "````",
  "~~~",
  "```js",
  "  ```",
  "> ```",
  "## Back to the party",
  "#### deeper",
  "",
  "   ",
  "\r",
);

describe("the GM-only classifier agrees with the algorithm it replaced", () => {
  it("on random markdown-shaped text", () => {
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 24 }), (lines) => {
        const text = lines.join("\n");
        expect(gmOnlyLines(text)).toEqual(oracle(text.split("\n")));
      }),
      { numRuns: 3000 },
    );
  });
});
