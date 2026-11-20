// Re-review m5-sec P2-1: the output keeps characters that are invisible when rendered but that the
// control-and-format strip does not remove (variation selectors, U+034F, Hangul fillers, combining
// marks, ...), so `## GM<U+FE0F> only` printed its section. A GM marker now counts however the
// viewer reads it with every default-ignorable code point and every combining mark dropped, and
// with the letters of "gm only" read as the plain letters their common lookalikes imitate.
// Invisible characters are built from char codes, because Biome rewrites an escape for one into
// the character itself.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { gmOnlyLines, stripForPlayer, stripGmOnly } from "../src/secrets.ts";

const SECRET = "SECRETMARK";
const PUBLIC = "PUBLICMARK";

const IGNORABLE_OR_MARK = /[\p{Default_Ignorable_Code_Point}\p{M}]/u;
const codePoints: string[] = [];
for (let cp = 0; cp <= 0x10ffff; cp++) {
  if (cp >= 0xd800 && cp <= 0xdfff) continue;
  const ch = String.fromCodePoint(cp);
  if (IGNORABLE_OR_MARK.test(ch)) codePoints.push(ch);
}

/** The heading forms: the lines that make one marker, and where in them a character may go. */
const forms: Record<string, (ch: string) => string[]> = {
  "atx, before the hashes": (ch) => [`${ch}## GM only`],
  "atx, between the hashes": (ch) => [`#${ch}# GM only`],
  "atx, after the hashes": (ch) => [`##${ch} GM only`],
  "atx, inside GM": (ch) => [`## G${ch}M only`],
  "atx, between GM and only": (ch) => [`## GM${ch} only`],
  "atx, inside only": (ch) => [`## GM on${ch}ly`],
  "atx, at the end": (ch) => [`## GM only${ch}`],
  "setext, inside GM": (ch) => [`G${ch}M only`, "-------"],
  "setext, inside the underline": (ch) => ["GM only", `---${ch}---`],
  "emphasis, inside GM": (ch) => [`**G${ch}M only**`],
};

const document = (heading: string[]) =>
  [
    `# Title ${PUBLIC}`,
    ...heading,
    `${SECRET} one`,
    "",
    "## Back",
    `${PUBLIC} two`,
  ].join("\n");

const hides = (heading: string[]) => {
  const text = document(heading);
  const shown = stripGmOnly(text);
  return !shown.includes(SECRET) && shown.includes(PUBLIC);
};

describe("a default-ignorable code point or a combining mark in a GM heading", () => {
  it("the sweep covers what the reviewer's did (variation selectors, U+034F, fillers, tags)", () => {
    expect(codePoints.length).toBeGreaterThan(4000);
    for (const cp of [0xfe0f, 0x34f, 0x115f, 0x3164, 0xe0100, 0x301, 0x180b])
      expect(codePoints).toContain(String.fromCodePoint(cp));
  });

  for (const [name, form] of Object.entries(forms)) {
    it(`${name}: every one of them still hides the section`, () => {
      const leaks = codePoints.filter((ch) => !hides(form(ch)));
      expect(
        {
          leaking: leaks.length,
          first: leaks.slice(0, 5).map((ch) => ch.codePointAt(0)?.toString(16)),
        },
        name,
      ).toEqual({ leaking: 0, first: [] });
    });
  }

  it("the reviewer's reproduction, to the party's file view too", () => {
    const text = `Hollis.\n\n## GM${String.fromCharCode(0xfe0f)} only\n\n${SECRET} the innkeeper is the killer.\n`;
    expect(stripGmOnly(text)).not.toContain(SECRET);
    expect(stripForPlayer(text)).not.toContain(SECRET);
  });

  it("several of them in one heading, anywhere (property)", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.nat(30), fc.constantFrom(...codePoints)), {
          minLength: 1,
          maxLength: 5,
        }),
        fc.constantFrom(
          ["## GM only"],
          ["### gm-only: notes ###"],
          ["> ## GM only"],
          ["GM only", "====="],
          ["__gm only__"],
        ),
        (inserts, form) => {
          const lines: string[] = [...form];
          for (const [col, ch] of inserts) {
            const line = Array.from(lines[0] ?? "");
            line.splice(col % (line.length + 1), 0, ch);
            lines[0] = line.join("");
          }
          return hides(lines);
        },
      ),
      { numRuns: 1500 },
    );
  });
});

// Independent of the implementation's table: letter of "gm only" and some characters that look
// like it.
const LOOKALIKES: Record<string, string[]> = {
  g: [0x261, 0x50d].map((n) => String.fromCharCode(n)),
  m: [0x41c, 0x43c, 0x39c].map((n) => String.fromCharCode(n)),
  o: [0x43e, 0x41e, 0x3bf, 0x39f, 0x585].map((n) => String.fromCharCode(n)),
  n: [0x578].map((n) => String.fromCharCode(n)),
  l: [0x4cf, 0x4c0, 0x49].map((n) => String.fromCharCode(n)),
  y: [0x443, 0x4af, 0x3b3].map((n) => String.fromCharCode(n)),
};

describe("a lookalike letter in a GM heading", () => {
  for (const [letter, fakes] of Object.entries(LOOKALIKES))
    for (const fake of fakes) {
      const swapped = (heading: string) => {
        const at = heading.toLowerCase().indexOf(letter);
        return at < 0
          ? heading
          : heading.slice(0, at) + fake + heading.slice(at + 1);
      };
      it(`${fake.codePointAt(0)?.toString(16)} for ${letter}`, () => {
        for (const form of [
          ["## GM only"],
          ["### gm-only ###"],
          ["GM only", "-----"],
          ["**GM only**"],
        ])
          expect(
            hides([swapped(form[0] ?? ""), ...form.slice(1)]),
            form.join(" / "),
          ).toBe(true);
      });
    }

  it("every letter at once", () => {
    const fake = (s: string) =>
      Array.from(s)
        .map((ch) => LOOKALIKES[ch.toLowerCase()]?.[0] ?? ch)
        .join("");
    expect(hides([`## ${fake("GM only")}`])).toBe(true);
    expect(hides([fake("GM only"), "-----"])).toBe(true);
  });

  it("a Cyrillic or Greek word that is not GM only does not hide anything", () => {
    for (const heading of ["## Москва", "## Ωmega", "## Gmail only"]) {
      const text = document([heading]);
      expect(stripGmOnly(text), heading).toContain(SECRET);
    }
  });
});

describe("ordinary text is classified as before", () => {
  it("accents, emoji and combining marks outside a GM heading hide nothing", () => {
    const text = [
      "# Café Münchën",
      "Een ❤️ en 👍🏽 and é and ﬁne.",
      "## Résumé ✔️",
      "plain",
    ].join("\n");
    expect(gmOnlyLines(text)).toEqual([false, false, false, false]);
    expect(stripGmOnly(text)).toBe(text);
  });
  it("an accented heading still ends a GM section", () => {
    const text = `## GM only\n${SECRET}\n## Résumé\n${PUBLIC}`;
    expect(stripGmOnly(text)).toBe(`## Résumé\n${PUBLIC}`);
  });
});
