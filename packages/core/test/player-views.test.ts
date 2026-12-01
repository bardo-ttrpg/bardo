// The player views that sit beside their decisions: a decision's output plus the lens gives the
// data a command shows. The party view never shows a hidden entity's name or id, nor a value a
// secret stat or counter gives away; the GM view shows them.
import fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import {
  type CounterOutput,
  conditionView,
  counterView,
  counterWarnings,
} from "../src/commands/counter.ts";
import {
  decideFightEnd,
  decideFightJoin,
  decideFightLeave,
  decideFightStart,
  decideFightTurn,
  type FightOutput,
  fightView,
  secretStats,
} from "../src/commands/fight.ts";
import { moveView, travelView } from "../src/commands/move.ts";
import type { RollDraft } from "../src/commands/plan.ts";
import { recordView } from "../src/commands/record.ts";
import { decideRoll, rollView, shownRoll } from "../src/commands/roll.ts";
import {
  firedView,
  scheduledView,
  timeAdvanceView,
} from "../src/commands/time.ts";
import { restoredFile, undoView } from "../src/commands/undo.ts";
import { routineView } from "../src/commands/world.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal } from "../src/errors.ts";
import type { EventLine } from "../src/log/events.ts";
import type { EngineState } from "../src/state.ts";
import { clockView } from "../src/time/clock.ts";
import type { Fired } from "../src/time/schedule.ts";
import { HIDDEN, makeLens } from "../src/views/lens.ts";
import { worldLineView } from "../src/world/view.ts";
import type { Entity } from "../src/world.ts";
import { lcgRng } from "./helpers.ts";

const FILES = [
  '---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\nfacts:\n  wits: 2\ncounters:\n  hp: 73142\nsecret:\n  hp: 73142\n---\n',
  '---\nbardo: character\nid: tamsin\nname: "Tamsin"\nat: inn\ncounters:\n  hp: 10\n---\n',
  '---\nbardo: npc\nid: hooded\nname: "Sister Ide"\nshown_as: "a hooded pilgrim"\nat: inn\ncounters:\n  hp: 7\n  ward: 9731\nsecret:\n  ward: 9731\n---\n',
  '---\nbardo: place\nid: inn\nname: "The Inn"\n---\n',
  '---\nbardo: place\nid: crossing\nname: "Silverbriar"\nshown_as: "a nameless crossing"\n---\n',
];
const entityOf = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error("no header");
  return { path: `${header.kind}s/${header.id}.md`, header, body };
};
const entities: ReadonlyMap<string, Entity> = new Map(
  FILES.map((t) => {
    const e = entityOf(t);
    return [e.header.id, e];
  }),
);
const config = { ...defaultConfig("T"), party: ["wren", "tamsin"] };
const world = { config, entities, claims: [] };
const party = makeLens({ kind: "party" }, world);
const gm = makeLens({ kind: "gm" }, world);

/** What must never reach a party view: hidden names and ids, and the planted secret numbers. */
const HIDDEN_WORDS = [/sister ide/i, /silverbriar/i, /"hooded"/, /"crossing"/];
const leaks = (v: unknown) =>
  HIDDEN_WORDS.filter((re) => re.test(JSON.stringify(v))).map(String);

const counterOut = (o: Partial<CounterOutput> = {}): CounterOutput => ({
  id: "wren",
  counter: "hp",
  before: 73142,
  after: 73141,
  delta: -1,
  atOrBelowZero: false,
  reason: null,
  secret: true,
  setValue: false,
  party: true,
  present: [],
  ...o,
});

describe("counterView", () => {
  it("hides every value of a secret counter, and whether it reached 0 is null", () => {
    expect(counterView(counterOut(), party)).toEqual({
      id: "wren",
      counter: "hp",
      before: HIDDEN,
      after: HIDDEN,
      delta: HIDDEN,
      atOrBelowZero: null,
      reason: null,
      secret: true,
      setValue: false,
      party: true,
      name: "Wren",
    });
  });
  it("shows a plain counter; a secret one stays hidden in any view (scene --gm shows it)", () => {
    const plain = counterOut({ id: "tamsin", before: 10, after: 0 });
    expect(counterView({ ...plain, secret: false }, party)).toMatchObject({
      before: 10,
      after: 0,
      atOrBelowZero: false,
      name: "Tamsin",
    });
    expect(counterView(counterOut(), gm)).toMatchObject({
      before: HIDDEN,
      after: HIDDEN,
      delta: HIDDEN,
      atOrBelowZero: null,
      name: "Wren",
    });
  });
  it("names a hidden entity as the party knows it, with no id", () => {
    const v = counterView(counterOut({ id: "hooded", counter: "ward" }), party);
    expect(v.name).toBe("a hooded pilgrim");
    expect(v.id).toBeUndefined();
    expect(Object.keys(v)).toEqual([
      "id",
      "counter",
      "before",
      "after",
      "delta",
      "atOrBelowZero",
      "reason",
      "secret",
      "setValue",
      "party",
      "name",
    ]);
  });
  it("shows a party view an NPC's counter only by how much it changed, and a defeat only to those there", () => {
    const npc = counterOut({
      id: "hollis",
      secret: false,
      party: false,
      before: 4,
      after: -1,
      delta: -5,
      atOrBelowZero: true,
      defeated: true,
      present: ["hollis", "wren"],
    });
    const v = counterView(npc, party);
    expect(v).toMatchObject({
      before: HIDDEN,
      after: HIDDEN,
      delta: -5,
      atOrBelowZero: null,
      defeated: true,
    });
    expect(counterWarnings(v)).toEqual([]);
    expect(counterView({ ...npc, setValue: true }, party).delta).toBe(HIDDEN);
    expect(
      counterView({ ...npc, present: ["hollis"] }, party).defeated,
    ).toBeUndefined();
    const g = counterView(npc, gm);
    expect(g).toMatchObject({ before: 4, after: -1, defeated: true });
    expect(counterWarnings(g).map((w) => w.code)).toEqual(["COUNTER_AT_ZERO"]);
    // a party character's counter from the value the party believed
    expect(
      counterView({ ...npc, id: "wren", party: true }, party, 9),
    ).toMatchObject({ before: 9, after: -1 });
  });
  it("property: the party view of a secret counter holds no number and no hidden name", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("wren", "hooded", "tamsin", "inn", "crossing"),
        fc.option(fc.integer({ min: -1e9, max: 1e9 }), { nil: null }),
        fc.integer({ min: -1e9, max: 1e9 }),
        (id, before, after) => {
          const v = counterView(
            counterOut({
              id,
              before,
              after,
              delta: after - (before ?? 0),
              atOrBelowZero: after <= 0,
            }),
            party,
          );
          expect(JSON.stringify(v)).not.toMatch(/\d/);
          expect(v.atOrBelowZero).toBeNull();
          expect(leaks(v)).toEqual([]);
        },
      ),
    );
  });
});

const ctx = {
  seq: 7,
  ts: "2026-11-20T00:00:00.000Z",
  today: "2026-11-20",
  minute: 0,
};
/** A plain roll's output, decided by core with a seeded Rng. */
const rolled = (expr: string, who: string | null, seed = 1) => {
  const p = decideRoll(
    { expr, who, reason: "Test", check: null },
    {
      roller: who === null ? null : (entities.get(who) ?? null),
      opponent: null,
      rule: () => null,
      recorded: new Set(),
    },
    ctx,
    lcgRng(seed),
  );
  if (isRefusal(p)) throw new Error(p.message);
  return p.output;
};
const draftOf = (o: ReturnType<typeof rolled>): RollDraft => {
  if ("attacker" in o) throw new Error("opposed");
  return o;
};

describe("rollView", () => {
  it("hides a secret stat and the total it gives away, and nothing else", () => {
    const v = rollView(rolled("2d6+HP", "wren"), party);
    expect(v).toMatchObject({ who: "wren", total: HIDDEN });
    if ("attacker" in v) throw new Error("opposed");
    expect(v.terms.find((t) => t.kind === "stat")).toMatchObject({
      name: "HP",
      value: HIDDEN,
    });
    expect(v.terms.find((t) => t.kind === "dice")).toMatchObject({
      kind: "dice",
    });
  });
  it("leaves a roll without a secret stat as it is, and the GM sees everything", () => {
    const plain = rolled("2d6+WITS", "wren");
    expect(rollView(plain, party)).toBe(plain);
    const secret = rolled("2d6+HP", "wren");
    expect(rollView(secret, gm)).toBe(secret);
  });
  it("keeps a recorded secret stat hidden whatever the roller holds now", () => {
    const o = { ...draftOf(rolled("2d6+WITS", "wren")), secretStat: true };
    expect(rollView({ ...o, band: null }, party)).toMatchObject({
      total: HIDDEN,
    });
  });
  it("hides each side of an opposed roll on its own", () => {
    const a = draftOf(rolled("2d6+HP", "wren"));
    const d = draftOf(rolled("2d6+HP", "tamsin", 2));
    const v = rollView(
      {
        check: "struggle",
        expr: a.expr,
        who: "wren",
        vs: "tamsin",
        reason: null,
        attacker: a,
        defender: d,
        winner: "defender",
      },
      party,
    );
    expect(v).toMatchObject({
      attacker: { total: HIDDEN },
      defender: { total: d.total },
      winner: "defender",
    });
  });
  it("hides a secret defender's stat and total, and leaves a plain attacker shown", () => {
    const a = draftOf(rolled("2d6+HP", "tamsin"));
    const d = draftOf(rolled("2d6+HP", "wren", 2));
    const v = rollView(
      {
        check: "struggle",
        expr: a.expr,
        who: "tamsin",
        vs: "wren",
        reason: null,
        attacker: a,
        defender: d,
        winner: "defender",
      },
      party,
    );
    if (!("attacker" in v)) throw new Error("single");
    expect(v.attacker.total).toBe(a.total);
    expect(v.defender.total).toBe(HIDDEN);
    expect(v.defender.terms.find((t) => t.kind === "stat")).toMatchObject({
      value: HIDDEN,
    });
  });
  it("property: each side of an opposed roll hides its own secret stat and total", () => {
    // wren's HP and the hidden NPC's WARD are secret; tamsin's HP is not.
    const exprOf: Record<string, string> = {
      wren: "2d6+HP",
      tamsin: "2d6+HP",
      hooded: "2d6+WARD",
    };
    const secret = new Set(["wren", "hooded"]);
    const side = fc.constantFrom("wren", "tamsin", "hooded");
    fc.assert(
      fc.property(
        side,
        side,
        fc.integer({ min: 1, max: 2 ** 31 }),
        (who, vs, seed) => {
          const a = draftOf(rolled(exprOf[who] ?? "", who, seed));
          const d = draftOf(rolled(exprOf[vs] ?? "", vs, seed + 1));
          const v = rollView(
            {
              check: "struggle",
              expr: a.expr,
              who,
              vs,
              reason: null,
              attacker: a,
              defender: d,
              winner: "attacker",
            },
            party,
          );
          if (!("attacker" in v)) throw new Error("single");
          for (const [shown, raw, id] of [
            [v.attacker, a, who],
            [v.defender, d, vs],
          ] as const) {
            const stat = shown.terms.find((t) => t.kind === "stat");
            if (secret.has(id)) {
              expect(shown.total).toBe(HIDDEN);
              expect(stat?.value).toBe(HIDDEN);
            } else expect(shown.total).toBe(raw.total);
          }
          // The rollers' ids are what the agent typed (--who, --vs), echoed as typed.
          expect(JSON.stringify(v)).not.toMatch(/73142|9731/);
        },
      ),
    );
  });
  it("shownRoll hides a secret stat by the roller's secret: alone, without a recorded flag", () => {
    const { secretStat: _recorded, ...d } = draftOf(rolled("2d6+HP", "wren"));
    const v = shownRoll(party, d);
    expect(v.total).toBe(HIDDEN);
    expect(v.terms.find((t) => t.kind === "stat")).toMatchObject({
      name: "HP",
      value: HIDDEN,
    });
    expect(shownRoll(gm, d)).toBe(d);
  });
  it("property: a party view of a roll that adds a secret stat holds neither the stat nor the total", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 2 ** 31 }),
        fc.constantFrom("d6+HP", "2d6+HP", "4d6kh3+HP", "d20-HP"),
        (seed, expr) => {
          const o = draftOf(rolled(expr, "wren", seed));
          const v = rollView({ ...o, band: null }, party);
          const json = JSON.stringify(v);
          expect(json).not.toContain("73142");
          expect(json).not.toContain(`"total":${o.total}`);
          expect(leaks(v)).toEqual([]);
        },
      ),
    );
  });
});

/** A fight between wren (secret hp), tamsin and the hidden NPC, rolled with +HP. */
const started = (seed = 1): FightOutput => startPlan(seed).output;
const startPlan = (seed: number) => {
  const p = decideFightStart(
    {
      ids: ["wren", "tamsin", "hooded"],
      order: null,
      initiative: "2d6+HP",
      force: true,
      reason: "Test",
    },
    { config, entities },
    ctx,
    lcgRng(seed),
  );
  if (isRefusal(p)) throw new Error(p.message);
  return p;
};

/** One fight action after the start, decided by core from the engine state it rests on. */
const FIGHT_STEPS = [
  "turn",
  "leave hooded",
  "join hooded",
  "leave tamsin",
  "join tamsin",
  "leave wren",
  "join wren",
  "end",
] as const;
const fightStep = (state: EngineState, step: (typeof FIGHT_STEPS)[number]) => {
  const at = { ...ctx, state };
  const w = { config, entities };
  const [verb, id = ""] = step.split(" ");
  if (verb === "turn") return decideFightTurn({ note: null }, w, at);
  if (verb === "end") return decideFightEnd({ note: null, rolls: [] }, w, at);
  if (verb === "leave") return decideFightLeave({ id, reason: "fled" }, w, at);
  return decideFightJoin({ id, after: null }, w, at);
};

describe("secretStats", () => {
  it("lists the numeric facts and counters that are also under secret:", () => {
    expect(secretStats(entities.get("wren"))).toEqual(["hp"]);
    expect(secretStats(entities.get("hooded"))).toEqual(["ward"]);
    expect(secretStats(entities.get("tamsin"))).toEqual([]);
    expect(secretStats(undefined)).toEqual([]);
  });
});

describe("fightView", () => {
  it("hides the initiative and roll of anyone with a secret stat, and names the hidden NPC as shown", () => {
    const v = fightView(party, entities, started());
    expect(v.action).toBe("start");
    const byName = new Map(v.order.map((c) => [c.name, c]));
    expect(byName.get("Wren")?.init).toBe(HIDDEN);
    expect(byName.get("a hooded pilgrim")).toMatchObject({ init: HIDDEN });
    expect(byName.get("a hooded pilgrim")?.id).toBeUndefined();
    expect(typeof byName.get("Tamsin")?.init).toBe("number");
    expect(v.rolls?.map((r) => [r.who.name, r.total === HIDDEN])).toEqual([
      ["Wren", true],
      ["Tamsin", false],
      ["a hooded pilgrim", true],
    ]);
    expect(Object.keys(v)).toEqual([
      "action",
      "round",
      "turns",
      "current",
      "order",
      "rolls",
    ]);
  });
  it("keeps a recorded secret initiative hidden after the secret is gone; the GM sees it", () => {
    const o = started();
    const plain = new Map(entities);
    const tamsin = entities.get("tamsin");
    if (!tamsin) throw new Error("tamsin");
    plain.set("wren", { ...tamsin, header: { ...tamsin.header, id: "wren" } });
    const v = fightView(party, plain, o);
    expect(v.order.find((c) => c.id === "wren")?.init).toBe(HIDDEN);
    const g = fightView(gm, entities, o);
    expect(g.order.every((c) => typeof c.init === "number")).toBe(true);
    expect(g.order.map((c) => c.name)).toContain("Sister Ide");
  });
  it("shows the end's tally with its band labels redacted", () => {
    const o = started();
    const engine = {
      clock: 0,
      fight: {
        started: 1,
        startedAt: 0,
        round: 2,
        current: 0,
        turns: 3,
        order: o.order.map((c) => ({ id: c.id, init: c.init, left: null })),
      },
      schedule: { next: 1, pending: [] },
    };
    const end = decideFightEnd(
      {
        note: "Done",
        rolls: [
          { seq: 2, check: "struggle", band: "Sister Ide wins", voided: false },
        ],
      },
      { config, entities },
      { ...ctx, state: engine },
    );
    if (isRefusal(end)) throw new Error(end.message);
    const v = fightView(party, entities, end.output);
    expect(v).toMatchObject({ tallyText: expect.any(String), note: "Done" });
    expect(Object.keys(v.tally?.bands ?? {})).not.toContain("Sister Ide wins");
  });
  it("property: a party view of any fight never shows a hidden name or a secret initiative", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 }), (seed) => {
        const o = started(seed);
        const v = fightView(party, entities, o);
        expect(leaks(v)).toEqual([]);
        for (const c of v.order)
          if (c.name !== "Tamsin") expect(c.init).toBe(HIDDEN);
        expect(JSON.stringify(v)).not.toMatch(/7314\d|973\d/);
      }),
    );
  });
  it("property: every action of a fight names people only through the lens and keeps the provenance flag out", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 2 ** 31 }),
        fc.array(fc.constantFrom(...FIGHT_STEPS), { maxLength: 10 }),
        (seed, steps) => {
          const start = startPlan(seed);
          let state = start.state;
          const outputs: FightOutput[] = [start.output];
          for (const s of steps) {
            if (!state) break;
            const p = fightStep(state, s);
            if (isRefusal(p)) continue;
            outputs.push(p.output);
            state = p.state;
          }
          for (const o of outputs) {
            const v = fightView(party, entities, o);
            expect(leaks(v)).toEqual([]);
            // Shown people are lens names, never a raw id string.
            expect(v.current === null || typeof v.current === "object").toBe(
              true,
            );
            if ("who" in v) expect(typeof v.who).toBe("object");
            for (const c of v.order) {
              expect(Object.keys(c)).not.toContain("secretInit");
              if (c.name !== "Tamsin" && c.init !== null)
                expect(c.init).toBe(HIDDEN);
            }
            expect(JSON.stringify(v)).not.toMatch(/7314\d|973\d/);
          }
        },
      ),
    );
  });
  it("the start's rolls always name their roller (the type says so)", () => {
    type StartRoll = Extract<FightOutput, { action: "start" }>["rolls"][number];
    expectTypeOf<StartRoll["who"]>().toEqualTypeOf<string>();
  });
});

const firedOf = (o: Partial<Fired> = {}): Fired => ({
  id: "c1",
  text: "The bell rings.",
  gm: false,
  due: 5,
  firedAt: 5,
  place: "crossing",
  witnesses: ["wren", "hooded"],
  ...o,
});
const arbFired = fc.record({
  id: fc.stringMatching(/^c\d{1,3}$/),
  text: fc.constantFrom("Rain.", "The bell rings."),
  gm: fc.boolean(),
  due: fc.nat(),
  firedAt: fc.nat(),
  place: fc.option(fc.constantFrom(...entities.keys()), { nil: null }),
  witnesses: fc.array(fc.constantFrom(...entities.keys()), { maxLength: 4 }),
});

describe("firedView and the time views", () => {
  it("leaves GM-only consequences out, without a count, and names places and witnesses as known", () => {
    const v = firedView(party, [
      firedOf(),
      firedOf({ id: "c2", gm: true, text: "GM secret." }),
    ]);
    expect(v).toEqual({
      fired: [
        {
          id: "c1",
          text: "The bell rings.",
          place: { name: "a nameless crossing" },
          witnesses: [
            { id: "wren", name: "Wren" },
            { name: "a hooded pilgrim" },
          ],
        },
      ],
    });
    // the GM view lists every one, the GM-only ones marked
    expect(
      firedView(gm, [firedOf(), firedOf({ id: "c2", gm: true })]).fired.map(
        (f) => [f.id, f.gm ?? false],
      ),
    ).toEqual([
      ["c1", false],
      ["c2", true],
    ]);
  });
  it("time advance replaces what fired by what the view may see, in place", () => {
    const o = {
      from: clockView(0, null),
      to: clockView(10, null),
      minutes: 10,
      duration: "10m",
      reason: null,
      fired: [firedOf({ gm: true })],
    };
    const v = timeAdvanceView(o, party);
    // a player view never reads the GM's reason (review m10b P2-2); the GM's view keeps it in place
    expect(Object.keys(v)).toEqual([
      "from",
      "to",
      "minutes",
      "duration",
      "fired",
    ]);
    expect(v).toMatchObject({ fired: [] });
    expect(Object.keys(timeAdvanceView(o, gm))).toEqual([
      "from",
      "to",
      "minutes",
      "duration",
      "reason",
      "fired",
    ]);
  });
  it("a scheduled consequence names its place as the view knows it", () => {
    const o = {
      id: "c3",
      due: clockView(5, null),
      in: "5m",
      at: "crossing",
      gm: false,
      text: "Rain.",
      pending: 2,
      openPending: 1,
    };
    expect(scheduledView(o, party).at).toEqual({ name: "a nameless crossing" });
    expect(scheduledView(o, gm).at).toEqual({
      id: "crossing",
      name: "Silverbriar",
    });
    expect(scheduledView({ ...o, at: null }, party).at).toBeNull();
    // a player view counts only what it may see pending
    expect(scheduledView(o, party).pending).toBe(1);
    expect(scheduledView(o, gm).pending).toBe(2);
    expect("openPending" in scheduledView(o, party)).toBe(false);
  });
  it("a world line names its place and who is there as the view knows them", () => {
    const l = {
      place: "crossing",
      weather: null,
      festival: null,
      prices: null,
      present: ["hooded", "tamsin"],
    };
    expect(worldLineView(party, l)).toEqual({
      place: { name: "a nameless crossing" },
      weather: null,
      festival: null,
      prices: null,
      present: [{ name: "a hooded pilgrim" }, { id: "tamsin", name: "Tamsin" }],
    });
  });
  it("property: no GM-only consequence, nor a trace of one, and no hidden name reaches a party view", () => {
    fc.assert(
      fc.property(fc.array(arbFired, { maxLength: 6 }), (fired) => {
        const v = firedView(party, fired);
        // the view reads as if the GM-only ones never were
        expect(v).toEqual(
          firedView(
            party,
            fired.filter((f) => !f.gm),
          ),
        );
        expect(v.fired.map((f) => f.id)).toEqual(
          fired.filter((f) => !f.gm).map((f) => f.id),
        );
        expect(leaks(v)).toEqual([]);
      }),
    );
  });
});

describe("moveView and travelView", () => {
  const clock = clockView(4, null);
  it("names movers and places as the view knows them and leaves GM-only consequences out", () => {
    const v = moveView(
      {
        movers: ["wren", "hooded"],
        from: { wren: "inn", hooded: "inn" },
        to: "crossing",
        minutes: 4,
        forced: false,
        reason: null,
        clock,
        fired: [firedOf({ gm: true })],
      },
      party,
    );
    expect(v).toEqual({
      movers: [{ id: "wren", name: "Wren" }, { name: "a hooded pilgrim" }],
      to: { name: "a nameless crossing" },
      clock,
      fired: [],
      minutes: 4,
      forced: false,
      reason: null,
    });
  });
  it("shows each leg's scaled minutes, its ends named as known", () => {
    const v = travelView(
      {
        movers: ["wren"],
        from: "inn",
        to: "crossing",
        by: "horse",
        factor: 0.5,
        legs: [
          { from: "inn", to: "crossing", minutes: 8, scaled: 4, arrive: clock },
        ],
        minutes: 4,
        clock,
        fired: [],
      },
      party,
    );
    expect(Object.keys(v)).toEqual([
      "movers",
      "to",
      "clock",
      "legs",
      "fired",
      "minutes",
      "by",
      "factor",
    ]);
    expect(v.legs).toEqual([
      {
        from: { id: "inn", name: "The Inn" },
        to: { name: "a nameless crossing" },
        minutes: 4,
        arrive: clock,
      },
    ]);
  });
  it("property: a party view of a move never names a hidden entity", () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...entities.keys()), { minLength: 1 }),
        fc.constantFrom(...entities.keys()),
        fc.array(arbFired, { maxLength: 4 }),
        (movers, to, fired) => {
          const v = moveView(
            {
              movers,
              from: {},
              to,
              minutes: 0,
              forced: false,
              reason: null,
              clock,
              fired,
            },
            party,
          );
          expect(leaks(v)).toEqual([]);
        },
      ),
    );
  });
});

describe("recordView", () => {
  const o = {
    event: "ev-3",
    text: "A whisper.",
    gm: false,
    place: "crossing",
    witnesses: ["hooded", "wren"],
    session: "sessions/2026-11-20.md",
  };
  it("names the place and witnesses as the view knows them, in place", () => {
    const v = recordView(o, party);
    expect(Object.keys(v)).toEqual(Object.keys(o));
    expect(v).toMatchObject({
      place: { name: "a nameless crossing" },
      witnesses: [{ name: "a hooded pilgrim" }, { id: "wren", name: "Wren" }],
    });
    expect(recordView({ ...o, place: null }, party).place).toBeNull();
    expect(recordView(o, gm).place).toEqual({
      id: "crossing",
      name: "Silverbriar",
    });
  });
  it("property: never names a hidden place or witness to the party", () => {
    fc.assert(
      fc.property(
        fc.option(fc.constantFrom(...entities.keys()), { nil: null }),
        fc.array(fc.constantFrom(...entities.keys())),
        (place, witnesses) => {
          expect(leaks(recordView({ ...o, place, witnesses }, party))).toEqual(
            [],
          );
        },
      ),
    );
  });
});

describe("restoredFile and undoView", () => {
  const viewing = { lens: party, entities };
  it("names entity and knowledge files as the view knows them, other files by path", () => {
    expect(restoredFile("npcs/nobody.md", viewing, null)).toEqual({
      name: "an entity file",
    });
    const hooded = entities.get("hooded");
    const wren = entities.get("wren");
    if (!hooded || !wren) throw new Error("fixture");
    expect(restoredFile(hooded.path, viewing, null)).toEqual({
      name: "a hooded pilgrim",
    });
    expect(restoredFile(wren.path, viewing, null)).toEqual({
      id: "wren",
      name: "Wren",
      path: wren.path,
    });
    expect(restoredFile("knowledge/hooded.md", viewing, null)).toEqual({
      name: "knowledge of a hooded pilgrim",
    });
    expect(restoredFile("knowledge/wren.md", viewing, null)).toEqual({
      name: "knowledge of Wren",
      id: "wren",
      path: "knowledge/wren.md",
    });
    expect(restoredFile("bardo.json", viewing, null)).toEqual({
      name: "bardo.json",
      path: "bardo.json",
    });
    expect(restoredFile("bardo.json", null, null)).toEqual({ name: "a file" });
  });
  it("names an entity the undo removes from its file before the undo", () => {
    const prior =
      '---\nbardo: npc\nid: ghost\nname: "Vesper"\nshown_as: "a pale shape"\nat: inn\n---\n';
    expect(restoredFile("npcs/ghost.md", viewing, prior)).toEqual({
      name: "a pale shape",
    });
    expect(restoredFile("npcs/ghost.md", viewing, "not a file")).toEqual({
      name: "an entity file",
    });
  });
  it("hides the summary of an event the view does not show, and names nothing without a view", () => {
    const o = {
      undid: 2,
      command: "record",
      summary: "[GM] A secret.",
      files: ["sessions/2026-11-20.md", "knowledge/hooded.md"],
      voided: [],
      seq: 3,
    };
    const event: EventLine = {
      v: 1,
      seq: 2,
      id: "ev-2",
      ts: "2026-11-20T00:00:00.000Z",
      minute: 0,
      command: "record",
      summary: "[GM] A secret.",
      data: { text: "A secret.", gm: true, place: null, witnesses: [] },
      files: [],
      rolls: [],
      undoes: null,
      undoable: true,
    };
    // an event the view does not show, whatever hid it (a record nobody in the party witnessed,
    // a GM-only one): no command, file or roll, which would tell what it was (review m8 P3-2,
    // P3-D; m10-fixes-4 P2-1)
    const unseen = { ...event, data: { ...event.data, gm: false } };
    const hidden = { hidden: true, command: null, files: [], voided: [] };
    for (const e of [unseen, event]) {
      const v = undoView({ ...o, voided: ["r-2"] }, viewing, [e], new Map());
      expect(v).toMatchObject({ ...hidden, summary: null });
      expect(
        undoView({ ...o, voided: ["r-2"] }, null, [e], new Map()),
      ).toMatchObject(hidden);
    }
    // the GM's view names it
    expect(
      undoView(o, { lens: gm, entities }, [event], new Map()),
    ).toMatchObject({
      command: "record",
      hidden: false,
    });
  });
  it("names a session journal only when its player part changes: a GM-only fire leaves no trace", () => {
    const path = "sessions/2026-11-20.md";
    const head = "# Session 2026-11-20\n";
    const gmPart = "\n## GM only\n\n- Smugglers raid <!-- ev-2 c1 -->\n";
    const o = {
      undid: 2,
      command: "time",
      summary: "Time passed: 1h",
      files: [path],
      voided: [],
      seq: 3,
    };
    const event: { -readonly [K in keyof EventLine]: EventLine[K] } = {
      v: 1,
      seq: 2,
      id: "ev-2",
      ts: "2026-11-20T00:00:00.000Z",
      minute: 0,
      command: "time",
      summary: "Time passed: 1h",
      data: { action: "advance", fired: [] },
      files: [],
      rolls: [],
      undoes: null,
      undoable: true,
    };
    const undo = (before: string | null, now: string, lens = party) =>
      undoView(
        { ...o, before: { [path]: before } },
        { lens, entities },
        [event],
        new Map([[path, now]]),
      ).files.map((f) => f.name);
    expect(undo(null, `${head}${gmPart}`)).toEqual([]);
    expect(undo(head, `${head}${gmPart}`)).toEqual([]);
    expect(undo(null, `${head}${gmPart}`, gm)).toEqual([path]);
    // a public firing nobody saw is time passing to the party: no file of it (review m14 round 2)
    expect(
      undo(head, `${head}\n- A bell rings <!-- ev-2 c2 -->\n${gmPart}`),
    ).toEqual([]);
    // one a party character saw fire is theirs
    event.data = {
      action: "advance",
      fired: [
        {
          id: "c2",
          text: "A bell rings",
          gm: false,
          due: 0,
          at: 0,
          place: null,
          witnesses: ["wren"],
        },
      ],
    };
    expect(
      undo(head, `${head}\n- A bell rings <!-- ev-2 c2 -->\n${gmPart}`),
    ).toEqual([path]);
  });
  it("property: a restored file never names a hidden entity to the party", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...entities.keys()),
        fc.constantFrom("knowledge/", "x/", "npcs/", "places/"),
        (id, folder) => {
          const e = entities.get(id);
          const path = folder === "x/" && e ? e.path : `${folder}${id}.md`;
          expect(leaks(restoredFile(path, viewing, null))).toEqual([]);
        },
      ),
    );
  });
});

describe("routineView", () => {
  it("names the NPC and its home as the view knows them", () => {
    const v = routineView(
      {
        action: "routine",
        npc: "hooded",
        home: "crossing",
        slots: ["08:00-18:00 inn"],
        pinned: true,
      },
      party,
    );
    expect(v).toEqual({
      action: "routine",
      npc: { name: "a hooded pilgrim" },
      home: { name: "a nameless crossing" },
      slots: ["08:00-18:00 inn"],
      pinned: true,
    });
    expect(
      routineView({ action: "resume", npc: "hooded", pinned: false }, gm),
    ).toEqual({
      action: "resume",
      npc: { id: "hooded", name: "Sister Ide" },
      pinned: false,
    });
  });
});

describe("conditionView", () => {
  it("names the entity as the view knows it", () => {
    const o = {
      id: "hooded",
      condition: "prone",
      op: "add" as const,
      conditions: ["prone"],
      present: ["wren"],
    };
    expect(conditionView(o, party)).toEqual({
      id: undefined,
      condition: "prone",
      op: "add",
      conditions: ["prone"],
      partySaw: true,
      name: "a hooded pilgrim",
    });
    expect(conditionView(o, gm)).toMatchObject({
      id: "hooded",
      name: "Sister Ide",
    });
  });
  it("lists only the conditions the view knows, and says when no viewer saw it", () => {
    const o = {
      id: "hollis",
      condition: "cursed",
      op: "add" as const,
      conditions: ["poisoned", "cursed"],
      present: ["hollis"],
    };
    expect(conditionView(o, party, [])).toMatchObject({
      conditions: [],
      partySaw: false,
    });
    expect(conditionView(o, gm, [])).toMatchObject({
      conditions: ["poisoned", "cursed"],
      partySaw: true,
    });
  });
  it("property: the party view never names a hidden entity", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...entities.keys()),
        fc.stringMatching(/^[a-z][a-z-]{0,10}$/),
        (id, condition) => {
          const v = conditionView(
            {
              id,
              condition,
              op: "add",
              conditions: [condition],
              present: [],
            },
            party,
          );
          expect(leaks(v)).toEqual([]);
        },
      ),
    );
  });
});
