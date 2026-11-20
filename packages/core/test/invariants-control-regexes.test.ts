// Pins every control-character check of core against the regex it replaced (m5 no-comments).
// The old regexes are built from String.fromCharCode, so this file needs no Biome suppression.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { validateName } from "../src/campaign/path.ts";
import { validLine, validProse } from "../src/commands/plan.ts";
import { fileNameFor } from "../src/entity/entityFile.ts";
import { validSentence } from "../src/knowledge/knowledge.ts";
import {
  C0_OR_DEL,
  COMMENT_MARK,
  hasControl,
  LINE_CONTROL,
  PATH_FORBIDDEN,
  PROSE_CONTROL,
  stripControl,
} from "../src/text.ts";

const c = String.fromCharCode;
const range = (from: number, to: number) => `${c(from)}-${c(to)}`;
const LS = c(0x2028);
const PS = c(0x2029);
const C0 = range(0, 0x1f);
const DEL = c(0x7f);
const C1 = range(0x7f, 0x9f);

const OLD = {
  path: new RegExp(`[/\\\\:*?"<>|${C0}${DEL}]`),
  line: new RegExp(`[${C0}${C1}${LS}${PS}]`),
  prose: new RegExp(`[${range(0, 8)}${range(0x0b, 0x1f)}${C1}]`),
  calendar: new RegExp(`[|${C0}${DEL}]`),
  strip: new RegExp(
    `[${range(0, 8)}${range(0x0b, 0x1f)}${C1}${LS}${PS}\\p{Cf}]`,
    "gu",
  ),
  hasControl: new RegExp(`[${C0}${C1}${LS}${PS}\\p{Cf}]`, "u"),
  fileName: new RegExp(`[/\\\\:*?"<>|${C0}${DEL}]`, "g"),
  alias: new RegExp(`[${C0}]`),
};

const everyCodePoint = function* () {
  for (let cp = 0; cp <= 0x10ffff; cp++)
    if (cp < 0xd800 || cp > 0xdfff) yield String.fromCodePoint(cp);
};
const anywhere = fc.string({ unit: "binary", maxLength: 40 });
const aroundControls = fc
  .array(
    fc.oneof(
      fc.constantFrom(
        "\t",
        "\n",
        "\r",
        c(0),
        c(0x1f),
        c(0x7f),
        c(0x80),
        c(0x9f),
        c(0xa0),
        LS,
        PS,
        c(0x200b),
        c(0x00ad),
        c(0xfeff),
        "/",
        "\\",
        ":",
        "|",
        "<!--",
        "-->",
        " ",
      ),
      fc.string({ unit: "grapheme-ascii", maxLength: 3 }),
    ),
    { maxLength: 8 },
  )
  .map((parts) => parts.join(""));
const samples = fc.oneof(anywhere, aroundControls);

const disagreements = (
  checks: Record<string, (ch: string) => boolean>,
): string[] => {
  const bad: string[] = [];
  for (const ch of everyCodePoint())
    for (const [name, same] of Object.entries(checks))
      if (!same(ch)) bad.push(`${name} U+${ch.codePointAt(0)?.toString(16)}`);
  return bad;
};

describe("every code point, one character at a time", () => {
  it("the shared classes agree with the old regexes", () => {
    expect(
      disagreements({
        line: (ch) => LINE_CONTROL.test(ch) === OLD.line.test(ch),
        prose: (ch) => PROSE_CONTROL.test(ch) === OLD.prose.test(ch),
        path: (ch) =>
          (PATH_FORBIDDEN.test(ch) || C0_OR_DEL.test(ch)) === OLD.path.test(ch),
        calendar: (ch) =>
          (ch === "|" || C0_OR_DEL.test(ch)) === OLD.calendar.test(ch),
        hasControl: (ch) => hasControl(ch) === OLD.hasControl.test(ch),
        strip: (ch) => stripControl(ch) === ch.replace(OLD.strip, ""),
      }),
    ).toEqual([]);
  }, 120_000);
  it("the checks built on them agree with the old ones", () => {
    expect(
      disagreements({
        validLine: (ch) => validLine(`a${ch}b`) === !OLD.line.test(ch),
        validSentence: (ch) => validSentence(`a${ch}b`) === !OLD.line.test(ch),
        validProse: (ch) => validProse(`a${ch}b`) === !OLD.prose.test(ch),
        validateName: (ch) => {
          let refused = false;
          try {
            validateName(`a${ch}b.md`, "file");
          } catch {
            refused = true;
          }
          return !OLD.path.test(ch) || refused;
        },
        fileNameFor: (ch) =>
          fileNameFor(`a${ch}b`, "x") === legacyFileName(`a${ch}b`, "x"),
      }),
    ).toEqual([]);
  }, 120_000);
});

function legacyFileName(name: string, fallback: string) {
  const clean =
    name
      .normalize("NFC")
      .replace(OLD.fileName, "-")
      .replace(/\s+/g, " ")
      .replace(/^[ .-]+|[ .]+$/g, "")
      .slice(0, 100) || fallback;
  const stem = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(clean)
    ? `${clean}-`
    : clean;
  return `${stem}.md`;
}

describe("any string, the old and the new agree (property)", () => {
  it("line, prose and comment marks", () => {
    fc.assert(
      fc.property(samples, (s) => {
        expect(LINE_CONTROL.test(s)).toBe(OLD.line.test(s));
        expect(PROSE_CONTROL.test(s)).toBe(OLD.prose.test(s));
        expect(COMMENT_MARK.test(s)).toBe(/<!--|-->/.test(s));
        expect(validLine(s)).toBe(
          s.length > 0 &&
            s.length <= 500 &&
            s === s.trim() &&
            !OLD.line.test(s) &&
            !/<!--|-->/.test(s),
        );
        expect(validSentence(s)).toBe(
          s.length > 0 &&
            s.length <= 500 &&
            s === s.trim() &&
            !(OLD.line.test(s) || /<!--|-->/.test(s)),
        );
        expect(validProse(s)).toBe(
          s.trim().length > 0 && s.length <= 8000 && !OLD.prose.test(s),
        );
      }),
      { numRuns: 2000 },
    );
  });
  it("path, calendar, strip and hasControl", () => {
    fc.assert(
      fc.property(samples, (s) => {
        expect(PATH_FORBIDDEN.test(s) || C0_OR_DEL.test(s)).toBe(
          OLD.path.test(s),
        );
        expect(s.includes("|") || C0_OR_DEL.test(s)).toBe(OLD.calendar.test(s));
        expect(hasControl(s)).toBe(OLD.hasControl.test(s));
        expect(stripControl(s)).toBe(s.replace(OLD.strip, ""));
        expect(fileNameFor(s, "x")).toBe(legacyFileName(s, "x"));
      }),
      { numRuns: 2000 },
    );
  });
  it("a control character in an alias is already refused by hasControl, so no second check is needed", () => {
    fc.assert(
      fc.property(samples, (s) => {
        if (OLD.alias.test(s)) expect(hasControl(s)).toBe(true);
      }),
      { numRuns: 2000 },
    );
  });
});
