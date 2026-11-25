// A roll's or a check's line names a person (its roller, opponent, target, an effect's holder)
// only when one of the view's characters perceived them at the roll, as its event records it
// (review m10-fixes-13 P1-1, P2-1). An event without the record reads as perceived by no one but
// the person themself.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import {
  eventContext,
  rollShows,
  shownEvent,
} from "../src/commands/history.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import type { EventLine } from "../src/log/events.ts";
import { rollEventChanges } from "../src/log/heldChanges.ts";
import { rollPerceives } from "../src/log/perceived.ts";
import { makeLens } from "../src/views/lens.ts";
import type { Entity } from "../src/world.ts";

const FILES = [
  '---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\n---\n',
  '---\nbardo: character\nid: tamsin\nname: "Tamsin"\nat: inn\n---\n',
  '---\nbardo: npc\nid: hollis\nname: "Hollis"\nat: inn\n---\n',
  '---\nbardo: npc\nid: vask\nname: "Vask"\nat: mill\n---\n',
  '---\nbardo: place\nid: inn\nname: "The Inn"\n---\n',
  '---\nbardo: place\nid: mill\nname: "The Mill"\n---\n',
];
const entities: ReadonlyMap<string, Entity> = new Map(
  FILES.map((t) => {
    const { header, body } = parseEntityFile(t);
    if (!header) throw new Error("no header");
    return [
      header.id,
      { path: `${header.kind}s/${header.id}.md`, header, body },
    ];
  }),
);
const world = {
  config: { ...defaultConfig("T"), party: ["wren", "tamsin"] },
  entities,
  claims: [],
};
const party = makeLens({ kind: "party" }, world);
const wren = makeLens({ kind: "character", id: "wren" }, world);
const gm = makeLens({ kind: "gm" }, world);

const roll = (summary: string, data: Record<string, unknown>): EventLine => ({
  v: 1,
  seq: 5,
  id: "ev-5",
  ts: "",
  minute: 0,
  command: "roll",
  summary,
  data: { roll: "r-5", seen: ["wren", "tamsin", "hollis"], ...data },
  files: [],
  rolls: [],
  undoes: null,
  undoable: true,
});
const line = (lens: typeof party, e: EventLine) =>
  shownEvent(lens, e, eventContext([e], []));

/** Hollis's check at far Vask: a hit gives him 1 stress. */
const CURSE = {
  who: "hollis",
  target: "vask",
  targetName: "Vask",
  check: "curse",
  forced: true,
  reason: "x",
  effects: {
    band: "hit",
    self: "hollis",
    target: "vask",
    applied: [
      {
        kind: "condition",
        who: "vask",
        condition: "cursed",
        op: "add",
        changed: true,
      },
    ],
    defeated: [],
    head: "hollis rolled curse (1d20) about Vask = 15: hit",
  },
};
const CURSE_SUMMARY =
  "hollis rolled curse (1d20) about Vask = 15: hit; Vask is now cursed (x)";

describe("rollPerceives", () => {
  it("is true for the person themself, and for a viewer the event records as perceiving them", () => {
    const data = {
      who: "hollis",
      whoSeen: ["tamsin"],
      target: "vask",
      targetSeen: [],
    };
    expect(rollPerceives(data, ["wren"], "wren")).toBe(true);
    expect(rollPerceives(data, ["tamsin"], "hollis")).toBe(true);
    expect(rollPerceives(data, ["wren"], "hollis")).toBe(false);
    expect(rollPerceives(data, ["wren", "tamsin"], "vask")).toBe(false);
  });
  it("reads an event without the record as perceived by no one but the person (property)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("who", "vs", "target"),
        fc.subarray(["wren", "tamsin", "hollis"], { minLength: 1 }),
        (side, viewers) =>
          !rollPerceives({ [side]: "vask" }, viewers, "vask") &&
          rollPerceives({ [side]: "vask" }, [...viewers, "vask"], "vask"),
      ),
    );
  });
});

describe("a roll's line names only whom the view perceived at it", () => {
  it("a check at someone no viewer perceived: no about, no line for its effect, and no one made known", () => {
    const e = roll(CURSE_SUMMARY, {
      ...CURSE,
      whoSeen: ["tamsin", "wren"],
      targetSeen: [],
    });
    const shown = line(party, e);
    expect(shown?.summary).toBe(
      "hollis rolled curse (1d20) = 15: hit [forced]",
    );
    expect(shown?.unnamed).toEqual(["vask"]);
    expect(rollShows(party, e)).toEqual({
      who: "hollis",
      vs: null,
      target: null,
    });
    // the GM's view names him
    expect(line(gm, e)?.summary).toBe(CURSE_SUMMARY);
    expect(rollShows(gm, e).target).toBe("Vask");
  });
  it("an old forced event without the record names no roller, target or holder, but a viewer themself", () => {
    const e = roll(CURSE_SUMMARY, CURSE);
    expect(line(party, e)?.summary).toBe(
      "someone rolled curse (1d20) = 15: hit [forced]",
    );
    expect(line(party, e)?.unnamed).toEqual(["hollis", "vask"]);
    const own = roll("wren rolled 1d20 about Vask = 4", {
      who: "wren",
      target: "vask",
      targetName: "Vask",
      forced: true,
      reason: "x",
    });
    expect(line(wren, own)?.summary).toBe("wren rolled 1d20 = 4 [forced]");
  });
  // known issue 2 (M10b): main recorded `seen` on every check, and an unforced one's sides stood together
  it("an old unforced event without the record names its sides to those who saw it (`seen`)", () => {
    const own = roll("wren rolled 1d20 about Vask = 4", {
      who: "wren",
      target: "vask",
      targetName: "Vask",
    });
    expect(line(wren, own)?.summary).toBe("wren rolled 1d20 about Vask = 4");
    const npc = roll("hollis rolled 1d20 about Vask = 4", {
      who: "hollis",
      target: "vask",
      targetName: "Vask",
    });
    expect(line(party, npc)?.summary).toBe("hollis rolled 1d20 about Vask = 4");
    // seen by no viewer of the view: it names no one there
    const far = roll("hollis rolled 1d20 about Vask = 4", {
      who: "hollis",
      target: "vask",
      targetName: "Vask",
      seen: ["hollis", "vask"],
    });
    expect(rollPerceives(far.data, ["wren"], "hollis")).toBe(false);
    expect(rollPerceives(far.data, ["wren"], "vask")).toBe(false);
    expect(rollPerceives(far.data, ["hollis"], "vask")).toBe(true);
  });
  it("a roller no viewer perceived reads someone, as an opposed check's side and winner do", () => {
    const e = roll("vask vs hollis about Wren: duel 12 to 9, vask wins", {
      who: "vask",
      vs: "hollis",
      target: "wren",
      targetName: "Wren",
      check: "duel",
      winner: "attacker",
      whoSeen: [],
      vsSeen: ["tamsin", "wren"],
      targetSeen: ["tamsin", "wren"],
    });
    expect(line(party, e)?.summary).toBe(
      "someone vs hollis about Wren: duel 12 to 9, someone wins",
    );
    expect(rollShows(party, e)).toEqual({
      who: "someone",
      vs: "hollis",
      target: "Wren",
    });
    const back = roll("hollis vs vask: duel 9 to 12, vask wins", {
      who: "hollis",
      vs: "vask",
      check: "duel",
      winner: "defender",
      whoSeen: ["wren"],
      vsSeen: [],
    });
    expect(line(party, back)?.summary).toBe(
      "hollis vs someone: duel 9 to 12, someone wins",
    );
  });
  it("what a view learns later never changes whom an earlier line names", () => {
    // the record is all the line reads: the same event against any later log reads alike
    const e = roll(CURSE_SUMMARY, {
      ...CURSE,
      whoSeen: ["wren"],
      targetSeen: [],
    });
    const later: EventLine = {
      ...e,
      seq: 6,
      id: "ev-6",
      command: "learn",
      summary: "wren learned: Vask is the miller.",
      data: { holder: "wren", about: "vask", id: "vask" },
    };
    expect(shownEvent(party, e, eventContext([e, later], []))?.summary).toBe(
      shownEvent(party, e, eventContext([e], []))?.summary,
    );
  });
});

describe("the belief rule reads an effect as seen only by those who perceived its holder", () => {
  it("a condition on someone no one in the party perceived is no change the party saw", () => {
    const [c] = rollEventChanges({
      ...CURSE,
      seen: ["wren", "hollis"],
      whoSeen: ["wren"],
      targetSeen: [],
    });
    expect(c?.kind === "condition" ? c.witnesses : null).toEqual([]);
    const [d] = rollEventChanges({
      ...CURSE,
      seen: ["wren", "hollis"],
      whoSeen: ["wren"],
      targetSeen: ["wren", "hollis"],
    });
    expect(d?.kind === "condition" ? d.witnesses : null).toEqual([
      "wren",
      "hollis",
    ]);
  });
});
