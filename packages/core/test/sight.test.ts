// Sights (ADR 0007): perceive is the only maker of what a viewer perceived of an event. A sight
// never holds the GM's free text or a GM-only value, and two events that differ only in what no
// viewer perceives give the same sights.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { eventContext, shownEvent } from "../src/commands/history.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { type EventLine, parseEventLine } from "../src/log/events.ts";
import {
  type PerceiveWorld,
  perceive,
  perceiver,
} from "../src/sight/perceive.ts";
import {
  isStoredSights,
  nameToken,
  PARTY_VIEWER,
  resolveNames,
  storedSight,
} from "../src/sight/sight.ts";
import { makeLens } from "../src/views/lens.ts";
import type { Entity } from "../src/world.ts";

const FILES = [
  '---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\n---\n',
  '---\nbardo: character\nid: tamsin\nname: "Tamsin"\nat: inn\n---\n',
  '---\nbardo: npc\nid: hollis\nname: "Hollis"\nat: inn\n---\n',
  '---\nbardo: npc\nid: ide\nname: "Sister Ide"\nshown_as: "a veiled woman"\nat: inn\n---\n',
  '---\nbardo: npc\nid: orla\nname: "Orla"\nat: moor\n---\n',
  '---\nbardo: npc\nid: bram\nname: "Bram"\nat: moor\n---\n',
  '---\nbardo: place\nid: inn\nname: "The Inn"\n---\n',
  '---\nbardo: place\nid: moor\nname: "The Moor"\n---\n',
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
const config = { ...defaultConfig("T"), party: ["wren", "tamsin"] };
const worldOf = (events: readonly EventLine[]): PerceiveWorld => ({
  config,
  entities,
  claimsOf: () => [],
  retired: [],
  events,
  dice: [],
});

const ev = (
  seq: number,
  command: string,
  summary: string,
  data: Record<string, unknown>,
  extra: Partial<EventLine> = {},
): EventLine => ({
  v: 1,
  seq,
  id: `ev-${seq}`,
  ts: "",
  minute: 0,
  command,
  summary,
  data,
  files: [],
  rolls: [],
  undoes: null,
  undoable: true,
  ...extra,
});

/**
 * Events whose `secret` text or value is the GM's alone (docs/perception.md, "The GM's free
 * text"), each as the deciding command writes it: in the GM's summary and in its data.
 */
const GM_ONLY: readonly ((secret: string, n: number) => EventLine)[] = [
  // an NPC's plain roll in front of the party: its reason
  (t) =>
    ev(1, "roll", `hollis rolled 1d6 = 4 (${t})`, {
      roll: "r-1",
      who: "hollis",
      expr: "1d6",
      reason: t,
      seen: ["hollis", "tamsin", "wren"],
      whoSeen: ["hollis", "tamsin", "wren"],
    }),
  // a forced roll about a party character: its reason, whoever it is about
  (t) =>
    ev(1, "roll", `hollis rolled 1d20 about Wren = 9 (${t})`, {
      roll: "r-1",
      who: "hollis",
      target: "wren",
      targetName: "Wren",
      expr: "1d20",
      reason: t,
      forced: true,
      seen: ["hollis", "tamsin", "wren"],
      whoSeen: ["hollis", "tamsin", "wren"],
      targetSeen: ["hollis", "tamsin", "wren"],
    }),
  // a check between NPCs, with a modifier: both reasons
  (t, n) =>
    ev(
      1,
      "roll",
      `hollis vs ide: shove 7 (+${n} ${t}) to 3, hollis wins (${t})`,
      {
        roll: "r-1",
        who: "hollis",
        vs: "ide",
        check: "shove",
        expr: "1d6",
        reason: t,
        mod: n,
        modReason: t,
        winner: "attacker",
        seen: ["hollis", "ide", "tamsin", "wren"],
        whoSeen: ["hollis", "ide", "tamsin", "wren"],
        vsSeen: ["hollis", "ide", "tamsin", "wren"],
      },
    ),
  // a GM-only roll: everything
  (t, n) =>
    ev(1, "roll", `wren rolled 1d${n + 2} = ${n} (${t})`, {
      roll: "r-1",
      who: "wren",
      expr: `1d${n + 2}`,
      reason: t,
      gm: true,
    }),
  // a far check between NPCs: everything
  (t, n) =>
    ev(1, "roll", `orla rolled 1d${n + 2} = ${n} (${t})`, {
      roll: "r-1",
      who: "orla",
      expr: `1d${n + 2}`,
      reason: t,
      seen: ["bram", "orla"],
      whoSeen: ["bram", "orla"],
    }),
  // a time advance: its reason
  (t) =>
    ev(
      1,
      "time",
      `Time passed: 10m, to Restday 14 Sowing, year 412, 00:10 (Spring) (${t})`,
      {
        action: "advance",
        reason: t,
        shown: `Time passed: 10m, to Restday 14 Sowing, year 412, 00:10 (Spring) (${t})`,
        ended: [],
      },
    ),
  // a telling between NPCs in front of the party: the reason
  (t) =>
    ev(1, "tell", `Hollis told a veiled woman about Orla (${t})`, {
      teller: "hollis",
      listener: "ide",
      reason: t,
      witnesses: ["hollis", "ide", "tamsin", "wren"],
    }),
  // a far NPC's counter by hand: its values and reason
  (t, n) =>
    ev(1, "counter", `Orla: hp ${n + 3} to ${n} (${t})`, {
      id: "orla",
      name: "hp",
      before: n + 3,
      after: n,
      reason: t,
      witnesses: ["bram", "orla"],
      present: ["bram", "orla"],
    }),
  // an NPC's counter in front of the party: no line either
  (t, n) =>
    ev(1, "counter", `Hollis: hp ${n + 3} to ${n} (${t})`, {
      id: "hollis",
      name: "hp",
      before: n + 3,
      after: n,
      reason: t,
      witnesses: ["hollis"],
      present: ["hollis", "ide", "tamsin", "wren"],
    }),
  // a fight leave by an NPC: its reason
  (t) =>
    ev(1, "fight", `Hollis left the fight (${t})`, {
      action: "leave",
      id: "hollis",
      reason: t,
      witnesses: ["hollis", "tamsin", "wren"],
    }),
  // a far NPC's journey: where, how and why
  (t, n) =>
    ev(1, "travel", `Orla travelled from The Moor to ${t} in ${n}m (${t})`, {
      movers: ["orla"],
      to: "moor",
      reason: t,
      witnesses: ["orla"],
      sights: [],
      passed: `Time passed: ${n}m, to Restday 14 Sowing, year 412, 00:${String(n).padStart(2, "0")} (Spring)`,
    }),
  // a secret quest, a GM thread, a clue no one found
  (t) =>
    ev(1, "quest", `Quest added: ${t}`, {
      action: "add",
      kind: "secret",
      title: t,
    }),
  (t) =>
    ev(1, "thread", `Thread added: ${t}`, {
      action: "add",
      gm: true,
      text: t,
    }),
  (t) => ev(1, "clue", `Clue added: ${t}`, { action: "add", text: t }),
];

const SECRET = fc
  .stringMatching(/^[a-z]{6,12}$/)
  .map((w) => `zq${w}`)
  .filter((w) => !/hollis|wren|tamsin|orla|bram|ide|inn|moor/.test(w));

const sightsOf = (e: EventLine) => perceive(e, worldOf([e]));

describe("perceive", () => {
  it("puts no GM-only text or value into a sight", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: GM_ONLY.length - 1 }),
        SECRET,
        fc.integer({ min: 11, max: 97 }),
        (k, secret, n) => {
          const make = GM_ONLY[k];
          if (!make) return;
          const json = JSON.stringify(sightsOf(make(secret, n)).by);
          expect(json).not.toContain(secret);
          // a GM-only value: the far or NPC counter's numbers never reach a sight
          if ((make(secret, n).command === "counter") as boolean)
            expect(json).not.toMatch(new RegExp(`\\b${n}\\b`));
        },
      ),
      { numRuns: 300 },
    );
  });

  it("gives equal sights to twins that differ only in what no viewer perceives", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: GM_ONLY.length - 1 }),
        SECRET,
        SECRET,
        fc.integer({ min: 11, max: 97 }),
        fc.integer({ min: 11, max: 97 }),
        (k, a, b, n, m) => {
          const make = GM_ONLY[k];
          if (!make) return;
          // only a counter's values and a GM-only roll's dice are values no viewer perceives
          const second = make(
            b,
            ["counter"].includes(make(a, n).command) ? m : n,
          );
          expect(sightsOf(second)).toEqual(sightsOf(make(a, n)));
        },
      ),
      { numRuns: 300 },
    );
  });

  it("the twins are not vacuous: those in front of the party give the party a sight", () => {
    const seen = GM_ONLY.map((make) => sightsOf(make("zqsecret", 12))).filter(
      (s) => s.by[PARTY_VIEWER] !== undefined,
    );
    // the plain roll, the forced roll, the NPC check, the time advance, the telling, the leave
    expect(seen.length).toBeGreaterThanOrEqual(6);
  });

  it("names each entity by a token, resolved as the view knows it when it is read", () => {
    const e = ev(1, "move", "Sister Ide arrived at The Inn.", {
      movers: ["ide"],
      to: "inn",
      witnesses: ["ide"],
      sights: [{ by: ["tamsin", "wren"], movers: ["ide"], leaves: false }],
    });
    const s = sightsOf(e).by[PARTY_VIEWER];
    expect(s?.line).toBe(`${nameToken("ide")} arrives.`);
    expect(s?.standIn).toBe(true);
    expect(s?.names).toEqual([{ id: "ide", kind: "npc" }]);
    const world = { config, entities, claims: [] };
    const party = makeLens({ kind: "party" }, world);
    expect(resolveNames(s?.line ?? "", (id) => party.display(id).name)).toBe(
      "a veiled woman arrives.",
    );
    // and it reads as today's line does
    expect(shownEvent(party, e, eventContext([e], []))?.summary).toBe(
      "a veiled woman arrives.",
    );
  });

  it("an undo is seen as the event it undid was, by those who saw it", () => {
    const seen = ev(1, "roll", "hollis rolled 1d6 = 4 (x)", {
      roll: "r-1",
      who: "hollis",
      expr: "1d6",
      reason: "x",
      seen: ["hollis", "wren"],
      whoSeen: ["hollis", "wren"],
    });
    const undo = ev(2, "undo", "Undid event 1", { undid: 1 }, { undoes: 1 });
    const p = perceiver(worldOf([seen, undo]));
    expect(p.sight(undo, "wren")).toEqual({
      command: "undo",
      line: "Undid event 1: hollis rolled 1d6 = 4",
      names: [],
      rolls: [],
      undoes: 1,
      bookkeeping: true,
    });
    expect(p.sight(undo, "tamsin")).toBeNull();
  });

  it("is stored on the event line and read back from it; a stored sight is the one used", () => {
    const e = GM_ONLY[0]?.("zqword", 12);
    if (!e) throw new Error("no event");
    const sights = perceive(e, worldOf([e]));
    expect(isStoredSights(sights)).toBe(true);
    const back = parseEventLine(JSON.stringify({ ...e, sights }));
    expect(back?.sights).toEqual(sights);
    expect(storedSight(back ?? e, "wren", config.party)).toEqual(
      sights.by.wren,
    );
    // an event that stored none is read as an old one; a damaged record is a damaged line
    expect(storedSight(e, "wren", config.party)).toBeUndefined();
    expect(
      parseEventLine(
        JSON.stringify({ ...e, sights: { of: [], by: { x: 1 } } }),
      ),
    ).toBeNull();
    // a character who joined the party later, and a party view of another party, read it as old
    expect(
      storedSight(back ?? e, "bram", ["wren", "tamsin", "bram"]),
    ).toBeUndefined();
    expect(storedSight(back ?? e, PARTY_VIEWER, ["wren"])).toBeUndefined();
  });
});
