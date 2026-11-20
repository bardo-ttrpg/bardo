// Review m5-format #4: tests for the regular expressions and anchors of secrets.ts that mutation
// testing showed nothing pinned. Each case is one way a GM-only marker is, or is not, a marker.
import { describe, expect, it } from "vitest";
import { gmSection, stripForPlayer, stripGmOnly } from "../src/secrets.ts";

const SECRET = "the cellar key";
const hides = (text: string) => {
  const shown = stripGmOnly(text);
  expect(shown, text).not.toContain(SECRET);
  expect(shown, text).toContain("visible");
};
const hidesNothing = (text: string) =>
  expect(stripGmOnly(text), text).toBe(text);

describe("a setext GM heading", () => {
  it("is found under any depth of quote and indent", () => {
    for (const lead of ["", "> ", "> > ", "  ", " > > "])
      hides(`${lead}GM only\n${lead}===\n${SECRET}\n\n# Public\nvisible`);
  });
  it("needs a real underline on the next line", () => {
    hidesNothing(`GM only\nsome text ---\n${SECRET}\nvisible`);
    hidesNothing(`GM only\n--- not an underline\n${SECRET}\nvisible`);
    hidesNothing(`GM only\n---abc\n${SECRET}\nvisible`);
    hidesNothing(`GM only\n=== =\n${SECRET}\nvisible`);
  });
  it("is one when the underline is real (control)", () => {
    hides(`GM only\n---\n${SECRET}\n\n## Public\nvisible`);
    hides(`GM only\n--  \n${SECRET}\n\n## Public\nvisible`);
  });
});

describe("an emphasis GM marker", () => {
  it("starts a GM span with no, one or several separators", () => {
    for (const marker of [
      "**GMonly**",
      "**GM only**",
      "**GM  only**",
      "__GM-only__",
      "*GM - only*",
      "_gm only_",
    ])
      hides(`${marker}\n${SECRET}\n\n# Public\nvisible`);
  });
  it("is a marker only at the start of the line", () => {
    hidesNothing(`Remember **GM only** rules.\n${SECRET}\nvisible`);
    hidesNothing(`word**GM only**\n${SECRET}\nvisible`);
    hidesNothing(`a > **GM only**\n${SECRET}\nvisible`);
  });
  it("holds nothing but spaces between the mark and GM", () => {
    hidesNothing(`**xGM only**\n${SECRET}\nvisible`);
    hidesNothing(`**x GM only**\n${SECRET}\nvisible`);
  });
});

describe("fences inside a GM section", () => {
  it("only a line that starts with three marks opens one", () => {
    for (const line of [
      "use ``` to quote",
      "use ~~~ to quote",
      "~ one tilde",
      "~~ two tildes",
      "`` two ticks",
    ])
      expect(
        stripGmOnly(`## GM only\n\n${SECRET} ${line}\n\n## Public\n\nvisible`),
        line,
      ).toBe("## Public\n\nvisible");
  });
  it("one that does open swallows the heading after it (control)", () => {
    const text = `## GM only\n\n\`\`\`\n${SECRET}\n## Public\n\`\`\`\n\n## Public\n\nvisible`;
    hides(text);
    expect(stripGmOnly(text)).not.toContain("Public\n```");
  });
});

describe("gmSection", () => {
  it("escapes the first hash of a heading-like line, up to three spaces in, and only that", () => {
    expect(gmSection("a #5\n## b\n   ### c\n    #### d\nx # y")).toBe(
      "a #5\n\\## b\n   \\### c\n    #### d\nx # y",
    );
  });
});

describe("the secret block of a file's front matter", () => {
  it("starts only at a line that begins with `secret:`", () => {
    const file = `---\nbardo: npc\nid: a\nfacts:\n  my_secret: "x"\n  mood: "calm"\nsecret:\n  key: "${SECRET}"\nname: "N"\n---\nvisible\n`;
    const shown = stripForPlayer(file);
    expect(shown).toContain('  my_secret: "x"');
    expect(shown).toContain('  mood: "calm"');
    expect(shown).toContain('name: "N"');
    expect(shown).not.toContain(SECRET);
    expect(shown).not.toContain("secret:\n");
  });
});
