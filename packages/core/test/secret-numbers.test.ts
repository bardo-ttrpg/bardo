// Issue #67: a secret number hid every equal number, so the party's own 14 hp read [hidden] and
// "before":"[hidden]","after":13,"delta":-1 gave the secret away. A number is never searched for:
// only the secret field itself is hidden.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { HIDDEN, makeLens, redactDeep } from "../src/views/lens.ts";
import type { Entity } from "../src/world.ts";
import { sceneAs } from "./helpers.ts";

const entity = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error("no header");
  return { path: `${header.kind}s/${header.id}.md`, header, body };
};
const world = (...texts: string[]) =>
  new Map(
    texts.map((t) => {
      const e = entity(t);
      return [e.header.id, e] as const;
    }),
  );
const config = { ...defaultConfig("T"), party: ["oda"] };
const oda = (hp: number) =>
  `---\nbardo: character\nid: oda\nname: "Oda"\nat: inn\ncounters:\n  hp: ${hp}\n---\n`;
const gorm = (hp: number) =>
  `---\nbardo: npc\nid: gorm\nname: "Gorm"\nshown_as: "a scarred brute"\nat: inn\ncounters:\n  hp: ${hp}\nsecret:\n  hp: ${hp}\n---\n`;

describe("a secret number (issue #67)", () => {
  it("never hides the party's own equal number, and its own field stays hidden (property)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 10, max: 99_999 }), (n) => {
        const entities = world(oda(n), gorm(n));
        const mine = sceneAs(
          { config, entities, claims: [] },
          { kind: "character", id: "oda" },
        );
        expect(mine.sheet?.counters).toEqual({ hp: n });
        const lens = makeLens(
          { kind: "party" },
          { config, entities, claims: [] },
        );
        // the arithmetic of a change shows as it happened
        expect(
          redactDeep(lens, { before: n, after: n - 1, delta: -1 }),
        ).toEqual({ before: n, after: n - 1, delta: -1 });
      }),
      { numRuns: 200 },
    );
  });
  it("leaves rolls and prose that hold the number as they are", () => {
    const lens = makeLens(
      { kind: "party" },
      { config, entities: world(oda(8), gorm(14)), claims: [] },
    );
    expect(lens.redact("oda rolls 1d20[11] +3 = 14")).toBe(
      "oda rolls 1d20[11] +3 = 14",
    );
    expect(lens.redact("try 14, at 13:00")).toBe("try 14, at 13:00");
    expect(lens.redact("Gorm glares.")).toBe("a scarred brute glares.");
    expect(lens.redact("Gorm glares.")).not.toContain(HIDDEN);
  });
  it("keeps the secret field itself out of the party's view", () => {
    const debtor = gorm(14).replace(
      "  hp: 14\n---",
      "  hp: 14\n  debt: 4471\n---",
    );
    const view = JSON.stringify(
      sceneAs(
        {
          config,
          entities: world(
            oda(8),
            debtor,
            '---\nbardo: place\nid: inn\nname: "Inn"\n---\n',
          ),
          claims: [],
        },
        { kind: "party" },
      ),
    );
    expect(view).toContain("a scarred brute");
    expect(view).not.toContain("4471");
    expect(view).not.toMatch(/"secret"/);
  });
});
