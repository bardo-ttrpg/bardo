// Mutation testing of secrets.ts (79%): the cases below pin what no test pinned. Each case names the
// mutants it kills by line of secrets.ts.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  gmOnlyProse,
  gmOnlyText,
  stripForPlayer,
  stripGmOnly,
} from "../src/secrets.ts";

const SECRET = "the cellar key";

describe("the readings of a GM heading line", () => {
  it("a heading of fullwidth characters only is read as its plain twin", () => {
    // PLAIN must mean "all ASCII", not "no ASCII" (line 38).
    const shown = stripGmOnly(
      `＃＃　ＧＭ　ｏｎｌｙ\n${SECRET}\n## Public\nvisible`,
    );
    expect(shown).not.toContain(SECRET);
    expect(shown).toBe("## Public\nvisible");
  });
  it("a reading that is no GM marker does not change the depth another reading gave", () => {
    // `# GM onlyＡ` is a GM heading as written, but not once Ａ folds to A (line 70: an unmatched
    // reading must not lower the depth to 0, or no heading would ever end the span).
    expect(stripGmOnly(`# GM onlyＡ\n${SECRET}\n# Public\nvisible`)).toBe(
      "# Public\nvisible",
    );
  });
});

describe("a carriage return", () => {
  it("only at the end of a line is a line ending; inside a heading it unmakes the heading", () => {
    // `# Pub\rlic` is no heading, so it does not end the span (line 64).
    const shown = stripGmOnly(`# GM only\n${SECRET}\n# Pub\rlic\nstill secret`);
    expect(shown).not.toContain(SECRET);
    expect(shown).not.toContain("still secret");
  });
});

describe("a code fence inside a GM span", () => {
  it("is as long as its longest reading, so a shorter run does not close it", () => {
    // The viewer reads ```​` as four backticks; three do not close it (line 53).
    const shown = stripGmOnly(
      `# GM only\n\`\`\`​\`\n${SECRET}\n\`\`\`\n# Public\nstill code`,
    );
    expect(shown).toBe("");
  });
  it("is closed by a closing run with trailing blanks", () => {
    // Line 95: the rest of the closing line is trimmed.
    expect(
      stripGmOnly(`# GM only\n\`\`\`\n${SECRET}\n\`\`\`  \n# Public\nvisible`),
    ).toBe("# Public\nvisible");
  });
  it("needs a run of three tildes to open", () => {
    // Line 8: `~ x` opens no fence, so the heading after it ends the span.
    expect(stripGmOnly(`# GM only\n${SECRET}\n~ x\n# Public\nvisible`)).toBe(
      "# Public\nvisible",
    );
  });
});

describe("a setext heading", () => {
  it("that does not say GM only hides nothing", () => {
    // Line 73: only GM text makes the underline a GM heading.
    const text = "Title\n---\nvisible\n\nOther\n===\nmore";
    expect(stripGmOnly(text)).toBe(text);
    expect(gmOnlyText(text)).toBe("");
  });
});

describe("gmOnlyProse", () => {
  it("is the GM-only lines without their GM headings, trimmed", () => {
    // Lines 117-120 and 84: no player line, no heading, lines joined by newlines, ends trimmed.
    expect(
      gmOnlyProse(`intro\n# GM only\n\n${SECRET}\nmore\n\n# Public\nvisible`),
    ).toBe(`${SECRET}\nmore`);
  });
  it("leaves out both lines of a setext GM heading", () => {
    // Line 85: the underline is part of the heading.
    expect(gmOnlyProse(`GM only\n---\n${SECRET}\n\n# Public\nvisible`)).toBe(
      SECRET,
    );
  });
  it("keeps an underline under an emphasis marker as prose", () => {
    // Line 73: an emphasis marker is a GM heading on its own; the line under it is not read as an
    // underline.
    expect(gmOnlyProse(`**GM only**\n===\n${SECRET}`)).toBe(`===\n${SECRET}`);
  });
});

describe("gmOnlyText", () => {
  it("is exactly the GM-only lines, headings included, joined by newlines", () => {
    // Lines 147-150.
    expect(gmOnlyText(`intro\n# GM only\n${SECRET}\n# Public\nvisible`)).toBe(
      `# GM only\n${SECRET}`,
    );
  });
});

describe("stripForPlayer and the front matter", () => {
  it("returns a file with no front matter as stripGmOnly does", () => {
    // Line 159.
    expect(stripForPlayer("plain\n")).toBe("plain\n");
  });
  it("keeps a front matter closed at the very end of the file", () => {
    // Lines 164-167 and 187.
    expect(stripForPlayer("---\nname: a\n---")).toBe("---\nname: a\n---\n");
  });
  it("keeps every line outside the secret block, in order and with its own line", () => {
    // Lines 171, 172, 186 and 187.
    expect(stripForPlayer("---\n\nname: a\ntitle: b\n---\nbody")).toBe(
      "---\n\nname: a\ntitle: b\n---\nbody",
    );
  });
  it("drops a secret block's tab-indented and blank lines and what follows them", () => {
    // Line 180: a tab-indented line, a blank line and a line of other white space (U+3000) all
    // keep the block open.
    expect(
      stripForPlayer(
        "---\nsecret:\n  a: S1\n\tb: S2\n\n  c: S3\n　\n  d: S4\nname: n\n---\nbody",
      ),
    ).toBe("---\nname: n\n---\nbody");
  });
  it("never leaks a secret line, whatever blank or indented lines the block holds (property)", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.constantFrom(
            '  a: "SECRETMARK"',
            '\tb: "SECRETMARK"',
            "",
            "   ",
            "\t",
            "　",
            " ",
          ),
          { minLength: 1, maxLength: 6 },
        ),
        (lines) => {
          const file = `---\nbardo: npc\nsecret:\n${lines.join("\n")}\n  z: "SECRETMARK"\nname: "N"\n---\nbody\n`;
          const shown = stripForPlayer(file);
          expect(shown).not.toContain("SECRETMARK");
          expect(shown).toBe('---\nbardo: npc\nname: "N"\n---\nbody\n');
        },
      ),
    );
  });
});
