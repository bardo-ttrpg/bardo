// Name redaction when a shown_as holds the hidden name, or an id holds a hidden word (M2
// playtest finding 10b), and redaction of numbers and map keys (review m2 F3, F5).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig, serializeConfig } from "../src/campaign/config.ts";
import { decideAdd } from "../src/commands/add.ts";
import { checkCampaign } from "../src/commands/check.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal } from "../src/errors.ts";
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
          expect(once).not.toMatch(/sister ide|black-sigil|\b4242\b/i);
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

describe("redactDeep hides secret numbers; redactKeys hides campaign keys (review m2 F3, F5, r2 R6)", () => {
  const lens = party(world(WREN, IDE));
  it("hides a number equal to a secret value, and leaves keys and booleans as they are", () => {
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
      before: HIDDEN,
      after: 4241,
      ok: true,
      bands: { "a hooded pilgrim": 1, plain: 2 },
      "sister ide": "a hooded pilgrim",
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
        { path: "characters/wren.md", text: WREN, hash: "w" },
        { path: "npcs/scarred-thug.md", text, hash: "x" },
      ],
      events: { lines: [], bad: [] },
      dice: { lines: [], bad: [] },
    });
    const hit = report.errors.find((e) => e.code === "SHOWN_AS_REVEALS_NAME");
    expect(hit?.path).toBe("npcs/scarred-thug.md");
    expect(hit?.message).not.toMatch(/thug/i);
  });
});
