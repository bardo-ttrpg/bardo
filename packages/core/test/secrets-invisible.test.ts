// Review m5-format #1: the viewer sees text after control and format characters are stripped, so
// a heading that only reads "GM only" after stripping must already count as GM only.
// Invisible characters are built from char codes, because Biome rewrites an escape for one into
// the character itself.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  gmOnlyLines,
  gmOnlyText,
  stripForPlayer,
  stripGmOnly,
} from "../src/secrets.ts";
import { stripControl } from "../src/text.ts";

const c = String.fromCharCode;
const INVISIBLE = [
  c(0x200b),
  c(0x200c),
  c(0x200d),
  c(0x200e),
  c(0x200f),
  c(0x202a),
  c(0x202b),
  c(0x202c),
  c(0x202d),
  c(0x202e),
  c(0x2060),
  c(0x2066),
  c(0x2069),
  c(0x00ad),
  c(0xfeff),
  c(0x180e),
  c(0x2028),
  c(0x2029),
  "\u{e0001}",
  "\u{e0041}",
  c(0),
  c(1),
  c(0x1b),
  c(0x7f),
  c(0x85),
  c(0x9f),
  "\r",
];

const SECRET = "SECRETMARK";
const PUBLIC = "PUBLICMARK";

/** The GM heading forms, each as the list of lines that make up one marker. */
const FORMS: Record<string, string[]> = {
  atx: ["## GM only"],
  atxClosed: ["### gm-only ###"],
  atxIndented: ["   # GM Only"],
  atxQuoted: ["> ## GM only"],
  atxTabbed: ["\t## GM only"],
  atxWithTail: ["## GM only: the vault"],
  atxEmphasised: ["## **GM only**"],
  setextDash: ["GM only", "-------"],
  setextEquals: ["gm-only", "====="],
  emphasisStars: ["**GM only**"],
  emphasisUnderscores: ["__gm only__"],
  emphasisSingle: ["_GM only_"],
};

const insertAt = (line: string, at: number, ch: string) => {
  const chars = Array.from(line);
  chars.splice(at, 0, ch);
  return chars.join("");
};

/** The lines with invisible characters put at random places inside them. */
const withInsertions = (lines: string[]) =>
  fc
    .array(
      fc.tuple(
        fc.nat(lines.length - 1),
        fc.nat(40),
        fc.constantFrom(...INVISIBLE),
      ),
      { minLength: 1, maxLength: 4 },
    )
    .map((inserts) => {
      const out = [...lines];
      for (const [row, col, ch] of inserts) {
        const line = out[row] ?? "";
        out[row] = insertAt(line, col % (Array.from(line).length + 1), ch);
      }
      return out;
    });

const player = (text: string) => stripForPlayer(text);

describe("a GM heading with invisible characters inside it still hides its section", () => {
  it("the reviewer's reproduction", () => {
    const text = `Hollis, the innkeeper.\n\n## GM${c(0x200b)} only\n\n${SECRET}: the innkeeper is the killer.\n`;
    expect(stripGmOnly(text)).not.toContain(SECRET);
    expect(player(text)).not.toContain(SECRET);
    expect(stripControl(player(text))).not.toContain("GM only");
  });

  for (const [name, form] of Object.entries(FORMS)) {
    it(`${name}: no insertion leaks to the party (property)`, () => {
      fc.assert(
        fc.property(
          withInsertions(form),
          fc.constantFrom("\n", "\r\n"),
          (heading, eol) => {
            const text = [
              `# Title ${PUBLIC}`,
              ...heading,
              `${SECRET} one`,
              "```",
              "## Public in a fence",
              `${SECRET} two`,
              "```",
              `${SECRET} three`,
            ].join(eol);
            const out = player(text);
            expect(out).not.toContain(SECRET);
            expect(out).toContain(PUBLIC);
            expect(stripGmOnly(text)).not.toContain(SECRET);
            expect(gmOnlyText(text)).toContain(`${SECRET} three`);
          },
        ),
        { numRuns: 600 },
      );
    });
  }

  it("the heading classifies like its stripped self, line for line (property)", () => {
    fc.assert(
      fc.property(
        fc
          .constantFrom(...Object.values(FORMS))
          .chain((f) => withInsertions(f)),
        (heading) => {
          const doc = [PUBLIC, ...heading, SECRET, "## Back", PUBLIC];
          const plain = doc.map(stripControl);
          const seen = gmOnlyLines(doc.join("\n"));
          const clean = gmOnlyLines(plain.join("\n"));
          // never less hidden than the text the viewer will read
          clean.forEach((gm, i) => {
            if (gm) expect(seen[i]).toBe(true);
          });
        },
      ),
      { numRuns: 600 },
    );
  });

  it("a fence whose marks hold an invisible character still shelters the GM span", () => {
    const text = `## GM only\n\`${c(0x200b)}\`\`\n## Public\n${SECRET}\n\`\`\`\n${SECRET} after`;
    expect(player(text)).not.toContain(SECRET);
    expect(
      player(
        `intro\n\`\`${c(0x200b)}\`\n## G${c(0xad)}M only\n\`\`\`\n${SECRET}`,
      ),
    ).not.toContain(SECRET);
  });

  it("a heading inside a GM section that only looks like one after stripping does not end it", () => {
    const text = `## GM only\n#${c(0x200b)}# Public\n${SECRET}`;
    expect(player(text)).not.toContain(SECRET);
  });

  it("compatibility forms count as GM only (fail closed)", () => {
    for (const heading of [
      "## ＧＭ ｏｎｌｙ",
      "＃＃ GM only",
      `## GM${c(0xa0)}only`,
      `## GM${c(0x2003)}only`,
    ]) {
      const text = `${PUBLIC}\n${heading}\n${SECRET}`;
      expect(player(text), heading).not.toContain(SECRET);
    }
  });

  it("a public fullwidth heading does not end a GM span", () => {
    expect(player(`## GM only\n＃ Public\n${SECRET}`)).not.toContain(SECRET);
  });

  it("ordinary text is classified as before", () => {
    const text = "# T\nplain\n## GM only\nhidden\n## B\nok";
    expect(gmOnlyLines(text)).toEqual([false, false, true, true, false, false]);
  });
});
