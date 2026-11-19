// Review m2 r4: campaign maps are campaign content whatever their keys (F1), and invisible
// characters in protected metadata are refused at the source and normalized away (F2).
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { decideAdd } from "../src/commands/add.ts";
import { EntityFileError, parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal } from "../src/errors.ts";
import { nameStamp } from "../src/knowledge/knowledge.ts";
import {
  HIDDEN,
  makeLens,
  protectedOf,
  redactDeep,
  redactStrings,
  secretFit,
  secretToken,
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
const TURN =
  '---\nbardo: npc\nid: stranger\nname: "Turn"\nshown_as: "a short stranger"\nsecret:\n  debt: 4321\n  hour: 12\n---\n';
const party = (entities: Map<string, Entity>, retired = [] as never[]) =>
  makeLens({ kind: "party" }, { config, entities, claims: [], retired });

// Control, C1, zero-width, bidi, soft hyphen and line separator.
const INVISIBLE = ["\u001b", "\u0085", "\u200b", "\u202e", "\u00ad", "\u2028"];
const hex = (c: string) => c.charCodeAt(0).toString(16).padStart(4, "0");

describe("review m2 r4 F1: entries of campaign maps are campaign content", () => {
  const lens = party(world(WREN, TURN));
  it("a fact or counter named like a fixed or count field is still hidden", () => {
    const out = redactDeep(lens, {
      action: "turn",
      sheet: {
        facts: {
          action: "Turn",
          kind: "Turn",
          status: "Turn",
          view: "Turn",
          id: "r-12",
          path: "sessions/2026-11-12.md",
        },
        counters: { round: 4321, minute: 4321, seq: 4321, turns: 4321 },
      },
      place: { secret: { code: "Turn", winner: "Turn" } },
      managed: { op: "Turn" },
      conditions: { type: "Turn" },
    });
    expect(out).toEqual({
      action: "turn",
      sheet: {
        facts: {
          action: "a short stranger",
          kind: "a short stranger",
          status: "a short stranger",
          view: "a short stranger",
          id: `r-${HIDDEN}`,
          // A path in a campaign map is campaign text, so its date is too.
          path: `sessions/2026-11-${HIDDEN}.md`,
        },
        counters: {
          round: HIDDEN,
          minute: HIDDEN,
          seq: HIDDEN,
          turns: HIDDEN,
        },
      },
      place: {
        secret: { code: "a short stranger", winner: "a short stranger" },
      },
      managed: { op: "a short stranger" },
      conditions: { type: "a short stranger" },
    });
  });
  it("a fact map shaped like Bardo's clock is not clock text", () => {
    expect(
      redactStrings(lens, {
        facts: { minute: 1, text: "at 00:12", day: 1 },
      }),
    ).toEqual({ facts: { minute: 1, text: `at 00:${HIDDEN}`, day: 1 } });
  });
  it("Bardo's own fields outside campaign maps keep their exemptions", () => {
    expect(
      redactDeep(lens, {
        action: "turn",
        round: 4321,
        clock: { minute: 12, text: "Day 1, 00:12", day: 1 },
      }),
    ).toEqual({
      action: "turn",
      round: 4321,
      clock: { minute: 12, text: "Day 1, 00:12", day: 1 },
    });
  });
  it("fixedWordHits finds where a protocol-word name would be left alone", () => {
    expect(lens.fixedWordHits("Round 1: Turn's turn.")).toEqual([
      [9, 13],
      [16, 20],
    ]);
    expect(lens.fixedWordHits("Nothing here.")).toEqual([]);
    const gm = makeLens(
      { kind: "gm" },
      { config, entities: world(WREN, TURN), claims: [] },
    );
    expect(gm.fixedWordHits("Turn")).toEqual([]);
  });
});

describe("review m2 r4 F2: invisible characters in protected metadata", () => {
  const npc = (line: string) =>
    `---\nbardo: npc\nid: pilgrim\nname: "Sister Ide"\nshown_as: "a hooded pilgrim"\n${line}\n---\n`;
  const refusal = (text: string) => {
    try {
      parseEntityFile(text);
    } catch (e) {
      if (e instanceof EntityFileError) return e;
      throw e;
    }
    return null;
  };
  for (const c of INVISIBLE)
    it(`the parser refuses U+${hex(c)} in name, shown_as, aliases and secret: values, naming the field`, () => {
      const json = JSON.stringify(c).slice(1, -1);
      const cases: [string, RegExp][] = [
        [
          `---\nbardo: npc\nid: pilgrim\nname: "Sis${json}ter Ide"\n---\n`,
          /^name /,
        ],
        [
          `---\nbardo: npc\nid: pilgrim\nname: "Sister Ide"\nshown_as: "a hooded${json} pilgrim"\n---\n`,
          /^shown_as /,
        ],
        [npc(`aliases: ["I${json}de"]`), /aliases/],
        [
          npc(`secret:\n  carries: "the cellar${json} key"`),
          /^A secret: value /,
        ],
      ];
      for (const [text, field] of cases) {
        const e = refusal(text);
        expect(e?.code, text).toBe("INVISIBLE_CHARACTER");
        expect(e?.message).toMatch(field);
        expect(e?.message).not.toMatch(/sister|ide|cellar|pilgrim/i);
        expect(e?.line).toBeGreaterThan(1);
      }
    });
  it("ordinary facts and prose may still hold them", () => {
    const e = entity(
      '---\nbardo: npc\nid: pilgrim\nname: "Sister Ide"\nfacts:\n  mood: "wa\\u200bry"\n---\n\nShe\u200b waits.\n',
    );
    expect(e.header.facts.mood).toBe("wa\u200bry");
  });
  it("secret length and hideability are judged after normalization", () => {
    expect(secretFit("x\u200b")).toBe("short");
    expect(secretFit("\u200b\u00ad")).toBe("empty");
    expect(secretFit("en\u200bd")).toBe("unsearchable");
    expect(secretToken("the cellar\u200b key")).toBe("the cellar key");
  });
  it("protections recorded with one are normalized: tokens and replacements", () => {
    const retired = [
      {
        id: "pilgrim",
        names: ["Sis\u200bter Ide", "I\u00adde"],
        shownAs: "a hooded\u202e pilgrim",
        secrets: ["the cellar\u200b key", "x\u200b"],
      },
    ];
    const lens = makeLens(
      { kind: "party" },
      { config, entities: world(WREN), claims: [], retired },
    );
    expect(lens.redact("Sister Ide carries the cellar key. Ide nods.")).toBe(
      `a hooded pilgrim carries ${HIDDEN}. a hooded pilgrim nods.`,
    );
    // A secret that is one character once normalized is not searched for.
    expect(lens.redact("x marks the spot")).toBe("x marks the spot");
    expect(lens.display("pilgrim")).toEqual({ name: "a hooded pilgrim" });
  });
  it("protectedOf normalizes what it records", () => {
    const h = entity(WREN).header;
    expect(
      protectedOf({
        ...h,
        id: "p",
        name: "Sis\u200bter Ide",
        shownAs: "a hooded\u00ad pilgrim",
        secret: { carries: "the cellar\u200b key" },
      }),
    ).toEqual({
      id: "p",
      names: ["Sister Ide"],
      shownAs: "a hooded pilgrim",
      secrets: ["the cellar key"],
    });
  });
  it("a name stamp ignores them, as output does", () => {
    expect(nameStamp("Sis\u200bter Ide")).toBe(nameStamp("Sister Ide"));
  });
  it("add refuses them in the name, --shown-as and --secret with BAD_INPUT", () => {
    const w = { config, entities: world(WREN), paths: new Set<string>() };
    const ctx = { seq: 1, ts: "", today: "2026-11-19", minute: 0 };
    for (const c of INVISIBLE)
      for (const input of [
        { kind: "npc" as const, name: `Sis${c}ter Ide` },
        {
          kind: "npc" as const,
          name: "Sister Ide",
          shownAs: `a hooded${c} pilgrim`,
        },
        {
          kind: "npc" as const,
          name: "Sister Ide",
          secrets: [`carries=the cellar${c} key`],
        },
      ]) {
        const r = decideAdd(input, w, ctx);
        expect(
          isRefusal(r) && r.code,
          `${hex(c)} ${JSON.stringify(input)}`,
        ).toBe("BAD_INPUT");
        if (isRefusal(r))
          expect(r.message).not.toMatch(/sister|ide|cellar|pilgrim/i);
      }
  });
});
