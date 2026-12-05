// Issue #66: a hidden name that is also an ordinary word put its disguise in place of that word,
// so "she will wait" read "she a grey stranger wait" for an NPC named "Will", telling the party
// that NPC existed, its disguise and its name. In lower case, such a name now reads [hidden].
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { HIDDEN, makeLens } from "../src/views/lens.ts";
import type { Entity } from "../src/world.ts";

const entity = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error("no header");
  return { path: `${header.kind}s/${header.id}.md`, header, body };
};
const lensWith = (name: string, shownAs: string) =>
  makeLens(
    { kind: "party" },
    {
      config: { ...defaultConfig("T"), party: ["oda"] },
      entities: new Map(
        [
          '---\nbardo: character\nid: oda\nname: "Oda"\n---\n',
          `---\nbardo: npc\nid: stranger\nname: "${name}"\nshown_as: "${shownAs}"\n---\n`,
        ].map((t) => {
          const e = entity(t);
          return [e.header.id, e] as const;
        }),
      ),
      claims: [],
    },
  );

describe("a hidden name that is an ordinary word (issue #66)", () => {
  it("reads as its disguise only where it is written as a name", () => {
    const lens = lensWith("Will", "a grey stranger");
    expect(lens.redact("Oda says she will wait for the mule.")).toBe(
      `Oda says she ${HIDDEN} wait for the mule.`,
    );
    expect(lens.redact("Will waits by the gate.")).toBe(
      "a grey stranger waits by the gate.",
    );
    expect(lens.redact("WILL waits.")).toBe("a grey stranger waits.");
  });
  it("never puts the disguise where the word is in lower case, and never shows the name (property)", () => {
    const lower = fc.stringMatching(/^[a-z]{3,8}$/);
    fc.assert(
      fc.property(lower, fc.array(lower, { maxLength: 6 }), (word, rest) => {
        const name = word[0]?.toUpperCase() + word.slice(1);
        const lens = lensWith(name, "a grey stranger");
        const prose = [...rest, word, ...rest].join(" ");
        const out = lens.redact(prose);
        expect(out).not.toContain("a grey stranger");
        expect(out.split(" ")).not.toContain(word);
        expect(lens.redact(`${name} nods.`)).toBe("a grey stranger nods.");
      }),
      { numRuns: 300 },
    );
  });
});
