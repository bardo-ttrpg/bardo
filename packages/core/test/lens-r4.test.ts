// Review m2 r4 F1: campaign maps are campaign content whatever their keys.
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import {
  HIDDEN,
  makeLens,
  redactDeep,
  redactStrings,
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
