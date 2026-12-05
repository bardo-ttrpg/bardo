// Name redaction when a shown_as holds the hidden name, or an id holds a hidden word (M2
// playtest finding 10b), and redaction of numbers and map keys (review m2 F3, F5).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig, serializeConfig } from "../src/campaign/config.ts";
import { decideAdd } from "../src/commands/add.ts";
import { checkCampaign } from "../src/commands/check.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal } from "../src/errors.ts";
import { sha256Hex } from "../src/hash.ts";
import {
  HIDDEN,
  makeLens,
  nameInShownAs,
  redactDeep,
  redactKeys,
} from "../src/views/lens.ts";
import type { Entity } from "../src/world.ts";

const entity = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error("no header");
  return { path: `npcs/${header.id}.md`, header, body };
};
const world = (...texts: string[]) =>
  new Map(
    texts.map((t) => {
      const e = entity(t);
      return [e.header.id, e] as const;
    }),
  );
const config = { ...defaultConfig("T"), party: ["wren"] };
const WREN = '---\nbardo: character\nid: wren\nname: "Wren"\n---\n';
const THUG =
  '---\nbardo: npc\nid: scarred-thug\nname: "Thug"\nshown_as: "a scarred thug"\n---\n';
const IDE =
  '---\nbardo: npc\nid: pilgrim\nname: "Sister Ide"\nshown_as: "a hooded pilgrim"\nsecret:\n  code: 4242\n  word: "black-sigil"\n---\n';
const party = (entities: Map<string, Entity>) =>
  makeLens({ kind: "party" }, { config, entities, claims: [] });

describe("a shown_as that holds the hidden name (playtest finding 10b)", () => {
  const lens = party(world(WREN, THUG, IDE));
  it("never doubles the phrase", () => {
    expect(lens.redact("the scarred thug grins")).toBe(
      "the scarred thug grins",
    );
    expect(lens.redact("Scarred thug presses his attack")).toBe(
      "Scarred thug presses his attack",
    );
    expect(lens.redact("a scarred thug")).toBe("a scarred thug");
    expect(lens.redact("Thug grins")).toBe("a scarred thug grins");
  });
  it("never stacks articles", () => {
    expect(lens.redact("the Thug grins")).toBe("a scarred thug grins");
    expect(lens.redact("The Thug grins")).toBe("A scarred thug grins");
    expect(lens.redact("Wren sees the Sister Ide.")).toBe(
      "Wren sees a hooded pilgrim.",
    );
  });
  it("never rewrites text inside an id", () => {
    expect(lens.redact("tamsin vs scarred-thug: scarred-thug wins")).toBe(
      "tamsin vs scarred-thug: scarred-thug wins",
    );
    expect(lens.redact("npcs/scarred-thug.md")).toBe("npcs/scarred-thug.md");
  });
  it("still hides an id that holds another entity's hidden name or a secret", () => {
    const l = party(
      world(
        WREN,
        IDE,
        '---\nbardo: place\nid: sister-ide-shrine\nname: "A shrine"\n---\n',
        '---\nbardo: place\nid: black-sigil-door\nname: "A door"\n---\n',
      ),
    );
    expect(l.redact("black-sigil-door")).not.toMatch(/black-sigil/);
    expect(l.redact("Sister Ide waits")).toBe("a hooded pilgrim waits");
  });
  it("is idempotent and never shows a hidden name (property)", () => {
    const words = [
      "Thug",
      "thug",
      "scarred",
      "a",
      "the",
      "The",
      "scarred-thug",
      "Sister",
      "Ide",
      "Sister Ide",
      "hooded",
      "pilgrim",
      "4242",
      "black-sigil",
      "Wren",
      ",",
      ".",
    ];
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...words), { maxLength: 12 }),
        (ws) => {
          const text = ws.join(" ");
          const once = lens.redact(text);
          expect(lens.redact(once)).toBe(once);
          // 4242 is a secret number: never hidden by value (issue #67)
          expect(once).not.toMatch(/sister ide|black-sigil/i);
          // redaction adds no doubled article (the unit cases above cover doubled phrases)
          const count = (s: string) =>
            (s.match(/\b(a|an|the) (a|an|the)\b/gi) ?? []).length;
          expect(count(once)).toBeLessThanOrEqual(count(text));
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe("redactDeep leaves numbers as they are; redactKeys hides campaign keys (review m2 F3, F5, r2 R6; issue #67)", () => {
  const lens = party(world(WREN, IDE));
  it("leaves a number equal to a secret value, keys and booleans as they are", () => {
    // Keys are the output's schema (r2 R6), and a boolean is never hidden (r2 R7): a key from
    // the campaign, such as a band label, is redacted where it is made, with redactKeys.
    expect(
      redactDeep(lens, {
        before: 4242,
        after: 4241,
        ok: true,
        bands: redactKeys(lens, { "sister ide": 1, plain: 2 }),
        "sister ide": "sister ide",
      }),
    ).toEqual({
      before: 4242,
      after: 4241,
      ok: true,
      // lower case: hidden, not shown as the disguise (issue #66)
      bands: { [HIDDEN]: 1, plain: 2 },
      "sister ide": HIDDEN,
    });
  });
  it("merges campaign keys that redact to the same text", () => {
    const l = party(
      world(
        WREN,
        '---\nbardo: npc\nid: x\nname: "X"\nsecret:\n  a: "alpha"\n  b: "beta"\n---\n',
      ),
    );
    expect(redactKeys(l, { alpha: 1, beta: 2, gamma: 3 })).toEqual({
      [HIDDEN]: 3,
      gamma: 3,
    });
  });
  it("leaves the GM view alone", () => {
    const gm = makeLens(
      { kind: "gm" },
      { config, entities: world(WREN, IDE), claims: [] },
    );
    expect(redactDeep(gm, { a: 4242, "sister ide": 1 })).toEqual({
      a: 4242,
      "sister ide": 1,
    });
  });
});

describe("add and check catch a name that shown_as or the id gives away (finding 10a)", () => {
  const w = {
    config,
    entities: world(WREN),
    paths: new Set<string>(),
  };
  const ctx = { seq: 1, ts: "", today: "2026-11-19", minute: 0 };
  it("knows when shown_as holds the name", () => {
    expect(nameInShownAs({ name: "Thug", shownAs: "a scarred thug" })).toBe(
      true,
    );
    expect(
      nameInShownAs({ name: "The Old Mill", shownAs: "an old mill" }),
    ).toBe(true);
    expect(
      nameInShownAs({
        name: "Duchess Umbra",
        aliases: ["Umbra"],
        shownAs: "Umbra's guest",
      }),
    ).toBe(true);
    expect(
      nameInShownAs({ name: "Sister Ide", shownAs: "a hooded pilgrim" }),
    ).toBe(false);
    expect(nameInShownAs({ name: "Thug", shownAs: "a thuggish man" })).toBe(
      false,
    );
  });
  it("add refuses a shown_as that holds the name", () => {
    const r = decideAdd(
      { kind: "npc", name: "Thug", shownAs: "a scarred thug" },
      w,
      ctx,
    );
    expect(isRefusal(r) && r.code).toBe("SHOWN_AS_REVEALS_NAME");
    if (isRefusal(r)) expect(r.message).not.toMatch(/thug/i);
  });
  it("add refuses an --id that gives the hidden name away", () => {
    const r = decideAdd(
      {
        kind: "npc",
        name: "Duchess Midnight",
        shownAs: "a cloaked guest",
        id: "duchess-midnight",
      },
      w,
      ctx,
    );
    expect(isRefusal(r) && r.code).toBe("ID_REVEALS_NAME");
    const ok = decideAdd(
      {
        kind: "npc",
        name: "Duchess Midnight",
        shownAs: "a cloaked guest",
        id: "cloaked-guest",
      },
      w,
      ctx,
    );
    expect(isRefusal(ok)).toBe(false);
  });
  it("check reports a shown_as that holds the name as an error", () => {
    const text = `${THUG}\nA big man.\n`;
    const report = checkCampaign({
      configText: serializeConfig(config),
      files: [
        { path: "characters/wren.md", text: WREN, hash: sha256Hex(WREN) },
        { path: "npcs/scarred-thug.md", text, hash: sha256Hex(text) },
      ],
      events: { lines: [], bad: [] },
      dice: { lines: [], bad: [] },
    });
    const hit = report.errors.find((e) => e.code === "SHOWN_AS_REVEALS_NAME");
    expect(hit?.path).toBe("npcs/scarred-thug.md");
    expect(hit?.message).not.toMatch(/thug/i);
  });
});

// Review m2 r2 R2: a replacement that holds another hidden name is resolved to a fixed point.
describe("replacements that hold other hidden names (review m2 r2 R2)", () => {
  const npc = (id: string, name: string, shownAs: string) =>
    `---\nbardo: npc\nid: ${id}\nname: "${name}"\nshown_as: "${shownAs}"\n---\n`;
  it("resolves a chain of two and of three", () => {
    const two = party(
      world(
        WREN,
        npc("clerk", "Sister Ide", "a clerk called Obsidian"),
        npc("veiled", "Obsidian", "a veiled stranger"),
      ),
    );
    expect(two.redact("Sister Ide waits.")).toBe(
      "a clerk called a veiled stranger waits.",
    );
    expect(two.display("clerk").name).toBe("a clerk called a veiled stranger");
    const three = party(
      world(
        WREN,
        npc("clerk", "Sister Ide", "a clerk called Obsidian"),
        npc("veiled", "Obsidian", "a friend of Quillon"),
        npc("tall", "Quillon", "a tall figure"),
      ),
    );
    expect(three.redact("Sister Ide and Obsidian")).toBe(
      "a clerk called a friend of a tall figure and a friend of a tall figure",
    );
  });
  it("falls back to someone (somewhere for a place) on a cycle", () => {
    const lens = party(
      world(
        WREN,
        npc("kin-a", "Sister Ide", "kin of Obsidian"),
        npc("kin-b", "Obsidian", "kin of Sister Ide"),
        '---\nbardo: place\nid: vault\nname: "Umbra Vault"\nshown_as: "the vault under Umbra Vault Annex"\n---\n',
        npc("ally", "Marrow", "an ally of Obsidian"),
      ),
    );
    expect(lens.redact("Sister Ide, Obsidian")).toBe("someone, someone");
    expect(lens.display("ally").name).not.toMatch(/obsidian|sister ide/i);
  });
  it("never shows a hidden name, and one pass is enough (property)", () => {
    const NAMES = ["Zorvak", "Quillon", "Obsidian", "Marrow Fen", "Tasq"];
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            name: fc.constantFrom(...NAMES),
            other: fc.option(fc.constantFrom(...NAMES), { nil: undefined }),
            lead: fc.constantFrom("a friend of", "the twin of", "a"),
          }),
          { minLength: 1, maxLength: 5 },
        ),
        fc.array(fc.constantFrom(...NAMES, "walks", "the", "and"), {
          maxLength: 12,
        }),
        (specs, words) => {
          const seen = new Set<string>();
          const texts = specs.flatMap((s, i) => {
            if (seen.has(s.name)) return [];
            seen.add(s.name);
            return [
              npc(
                `n${i}`,
                s.name,
                // Its own name in its shown_as hides nothing (add refuses it, check errors).
                s.other && s.other !== s.name
                  ? `${s.lead} ${s.other}`
                  : `${s.lead} stranger ${i}`,
              ),
            ];
          });
          const lens = party(world(WREN, ...texts));
          const out = lens.redact(words.join(" "));
          for (const n of seen)
            expect(out.toLowerCase()).not.toContain(n.toLowerCase());
          expect(lens.redact(out)).toBe(out);
          for (const i of specs.keys()) {
            const d = lens.display(`n${i}`).name.toLowerCase();
            for (const n of seen) expect(d).not.toContain(n.toLowerCase());
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("review m2 r3 F4, F5: hiding by the output schema", () => {
  const END =
    '---\nbardo: npc\nid: stranger\nname: "End"\nshown_as: "a tall stranger"\nsecret:\n  minute: 12\n  door: "vesper"\n---\n';
  const lens = party(world(WREN, END));
  // a secret number is never searched for: hiding it by value hid the party's own numbers, and
  // the sums around it gave it away (issue #67)
  it("shows a secret number as it is, in prose, a time, an id or alone", () => {
    for (const bookkeeping of [false, true])
      expect(
        lens.redact("The vault opens at 00:12, room r-12. Round 12.", {
          bookkeeping,
        }),
      ).toBe("The vault opens at 00:12, room r-12. Round 12.");
  });
  it("text rendered from redacted data keeps Bardo's own words, but not other names", () => {
    expect(lens.redact("End it with bardo fight end.")).toBe(
      `a tall stranger it with bardo fight ${HIDDEN}.`,
    );
    expect(
      lens.redact("End it with bardo fight end.", { fixedWords: true }),
    ).toBe("End it with bardo fight end.");
  });
  it("redactDeep leaves fixed fields, Bardo's ids, clock text and counts alone", () => {
    const out = redactDeep(lens, {
      action: "end",
      view: "end",
      kind: "npc",
      command: "fight",
      text: "End waits until 00:12.",
      id: "r-12",
      ts: "2026-11-12T00:12:00.000Z",
      clock: { minute: 12, text: "Day 1, 00:12", day: 1 },
      seq: 12,
      counts: { events: 12 },
      total: 12,
      who: "end",
    });
    expect(out).toEqual({
      action: "end",
      view: "end",
      kind: "npc",
      command: "fight",
      text: "a tall stranger waits until 00:12.",
      id: "r-12",
      ts: "2026-11-12T00:12:00.000Z",
      clock: { minute: 12, text: "Day 1, 00:12", day: 1 },
      seq: 12,
      counts: { events: 12 },
      total: 12,
      who: HIDDEN,
    });
  });
  it("an id field that does not have Bardo's shape is campaign text", () => {
    expect(redactDeep(lens, { id: "cell-vesper" })).toEqual({
      id: `cell-${HIDDEN}`,
    });
  });
});
