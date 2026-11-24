// M9 parts 2 and 3: conditions with a duration (clock time or rounds of a fight), and the combat
// module's round length, sides, defeat rule and damage tally. Every change is in one event.
import { describe, expect, it } from "vitest";
import {
  type CampaignConfig,
  combatChoice,
  combatSettings,
  defaultConfig,
  parseConfig,
} from "../src/campaign/config.ts";
import { decideCondition, decideCounter } from "../src/commands/counter.ts";
import {
  damageOf,
  decideFightEnd,
  decideFightJoin,
  decideFightStart,
  decideFightTurn,
  type FightEffects,
  fightEffectsOf,
} from "../src/commands/fight.ts";
import { decideMove } from "../src/commands/move.ts";
import type { FileWrite, Plan } from "../src/commands/plan.ts";
import { decideTimeAdvance } from "../src/commands/time.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal } from "../src/errors.ts";
import type { EventLine } from "../src/log/events.ts";
import {
  defaultEngine,
  type EngineState,
  type Fight,
  parseEngine,
  stateObject,
} from "../src/state.ts";
import { timeLeft } from "../src/time/timers.ts";
import { makeLens } from "../src/views/lens.ts";
import type { CommitContext, Entity, Knowledge } from "../src/world.ts";
import { written } from "./helpers.ts";

const ent = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error("no header");
  return { path: `${header.kind}s/${header.id}.md`, header, body };
};
const world = new Map(
  [
    ent('---\nbardo: place\nid: inn\nname: "Inn"\nexits:\n  - yard: 20\n---\n'),
    ent(
      '---\nbardo: place\nid: yard\nname: "Yard"\nexits:\n  - inn: 20\n---\n',
    ),
    ent(
      '---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\ncounters:\n  hp: 5\nconditions:\n  - hidden\n---\n',
    ),
    ent(
      '---\nbardo: character\nid: tam\nname: "Tam"\nat: inn\ncounters:\n  hp: 5\n---\n',
    ),
    ent(
      '---\nbardo: npc\nid: rat\nname: "Rat"\nat: inn\ncounters:\n  hp: 2\n---\n',
    ),
  ].map((e) => [e.header.id, e]),
);
const config: CampaignConfig = {
  ...defaultConfig("T"),
  modules: ["combat"],
  party: ["wren", "tam"],
  combat: { rule: "none", round: "30s", defeat: "hp<=0" },
};
const fight = (over: Partial<Fight> = {}): Fight => ({
  started: 1,
  startedAt: 0,
  round: 1,
  current: 0,
  turns: 0,
  order: [
    { id: "wren", init: null, left: null, side: "party" },
    { id: "tam", init: null, left: null, side: "party" },
    { id: "rat", init: null, left: null, side: "vermin" },
  ],
  ...over,
});
const ctxOf = (state: EngineState, seq = 10): CommitContext => ({
  seq,
  ts: "2026-11-23T10:00:00.000Z",
  today: "2026-11-23",
  minute: state.clock,
  state,
});
const ok = <O>(r: unknown): Plan<O> => {
  if (isRefusal(r)) throw new Error(`${r.code}: ${r.message}`);
  return r as Plan<O>;
};
const code = (r: unknown) => (isRefusal(r) ? r.code : "OK");
const fileOf = (changes: readonly FileWrite[], path: string) => {
  const w = changes.filter((c) => c.path === path);
  expect(w.length).toBeLessThanOrEqual(1);
  return w[0] ? parseEntityFile(written(w[0])).header : null;
};
const knowledge = (holder: string): Knowledge => ({
  path: `knowledge/${holder}.md`,
  holder,
  text: null,
  claims: [],
});
const tw = {
  config,
  entities: world,
  calendar: null,
  knowledge,
  session: null,
};

describe("a condition with a duration", () => {
  const wren = world.get("wren") ?? null;
  it("ends on the clock: --for sets a timer, adding again keeps it, removing it clears it", () => {
    const p = ok(
      decideCondition(
        { id: "wren", op: "add", name: "dazed", for: "10m" },
        { entity: wren },
        ctxOf(defaultEngine),
      ),
    );
    expect(p.state?.timers).toEqual([
      { holder: "wren", condition: "dazed", minute: 10 },
    ]);
    expect(p.data.lasts).toBe("10m");
    const timed: EngineState = {
      ...defaultEngine,
      timers: p.state?.timers ?? [],
    };
    const dazed = ent(written(p.changes[0]));
    const again = ok(
      decideCondition(
        { id: "wren", op: "add", name: "dazed" },
        { entity: dazed },
        ctxOf(timed),
      ),
    );
    // review m9-fixes-2: an event that writes the file whatever it changed, and the end it had stays
    expect(again.changes).toHaveLength(1);
    expect(again.state?.timers).toEqual([
      { holder: "wren", condition: "dazed", minute: 10 },
    ]);
    const gone = ok(
      decideCondition(
        { id: "wren", op: "remove", name: "dazed" },
        { entity: dazed },
        ctxOf(timed),
      ),
    );
    expect(gone.state?.timers).toEqual([]);
    const same = ok(
      decideCondition(
        { id: "wren", op: "add", name: "dazed", for: "10m" },
        { entity: dazed },
        ctxOf(timed),
      ),
    );
    expect(same.changes).toHaveLength(1);
  });
  it("in rounds needs a running fight and the combat module", () => {
    const add = (state: EngineState, combatOn: boolean) =>
      decideCondition(
        { id: "wren", op: "add", name: "stunned", for: "2r" },
        { entity: wren, combatOn },
        ctxOf(state),
      );
    expect(code(add(defaultEngine, true))).toBe("NO_FIGHT");
    expect(code(add({ ...defaultEngine, fight: fight() }, false))).toBe(
      "MODULE_OFF",
    );
    const p = ok(add({ ...defaultEngine, fight: fight({ round: 3 }) }, true));
    expect(p.state?.timers).toEqual([
      { holder: "wren", condition: "stunned", round: 5 },
    ]);
    for (const bad of ["0r", "101r", "1x", "2 rounds"])
      expect(
        code(
          decideCondition(
            { id: "wren", op: "add", name: "x", for: bad },
            { entity: wren, combatOn: true },
            ctxOf(defaultEngine),
          ),
        ),
      ).toBe("BAD_DURATION");
  });
  it("ends when the clock passes it, in the event that moves the clock", () => {
    const state: EngineState = {
      ...defaultEngine,
      timers: [
        { holder: "wren", condition: "hidden", minute: 30 },
        { holder: "tam", condition: "tired", minute: 90 },
      ],
    };
    const short = ok<{ ended?: unknown }>(
      decideTimeAdvance({ duration: "20m", reason: null }, tw, ctxOf(state)),
    );
    expect(short.state?.timers).toHaveLength(2);
    expect(short.changes).toEqual([]);
    const p = ok<{ ended?: unknown }>(
      decideTimeAdvance({ duration: "30m", reason: null }, tw, ctxOf(state)),
    );
    expect(p.output.ended).toEqual([
      {
        holder: "wren",
        condition: "hidden",
        witnesses: ["rat", "tam", "wren"],
      },
    ]);
    expect(p.state?.timers).toEqual([
      { holder: "tam", condition: "tired", minute: 90 },
    ]);
    expect(fileOf(p.changes, "characters/wren.md")?.conditions).toEqual([]);
    expect(p.summary).toContain("Wren is no longer hidden");
    // a move that runs the clock writes the mover's file once: arrived, and no longer hidden
    const m = ok(
      decideMove(
        { ids: ["wren"], to: "yard", force: false, reason: null },
        tw,
        ctxOf({
          ...state,
          timers: [{ holder: "wren", condition: "hidden", minute: 20 }],
        }),
      ),
    );
    const h = fileOf(m.changes, "characters/wren.md");
    expect(h?.at).toBe("yard");
    expect(h?.conditions).toEqual([]);
  });
  it("shows the time left, in rounds or on the clock", () => {
    expect(
      timeLeft({ holder: "a", condition: "b", minute: 90 }, 30, null, 1440),
    ).toBe("1h");
    expect(
      timeLeft(
        { holder: "a", condition: "b", round: 5 },
        0,
        fight({ round: 4 }),
        1440,
      ),
    ).toBe("1 round");
    expect(timeLeft(null, 0, null, 1440)).toBeNull();
  });
  it("is kept in state.json, and a state from before has none", () => {
    const e: EngineState = {
      ...defaultEngine,
      timers: [{ holder: "wren", condition: "hidden", round: 2 }],
    };
    expect(parseEngine(stateObject(3, e))).toEqual(e);
    expect(parseEngine({ clock: 5 })).toEqual({ ...defaultEngine, clock: 5 });
    for (const bad of [
      [{ holder: "wren", condition: "hidden" }],
      [{ holder: "wren", condition: "hidden", minute: 1, round: 1 }],
      [{ holder: "Wren", condition: "hidden", minute: 1 }],
      [
        { holder: "wren", condition: "hidden", minute: 1 },
        { holder: "wren", condition: "hidden", minute: 2 },
      ],
    ])
      expect(parseEngine({ clock: 0, timers: bad })).toBeNull();
  });
});

describe("the combat settings in bardo.json", () => {
  it("keep every old value valid and add a round length and a defeat rule", () => {
    for (const combat of [null, "none", "struggle"]) {
      const r = parseConfig(
        JSON.stringify({ bardo: 2, modules: [], name: "c", combat }),
      );
      expect(r.ok).toBe(true);
      if (r.ok)
        expect(combatSettings(r.config)).toEqual({
          roundSeconds: null,
          defeat: null,
        });
    }
    const r = parseConfig(
      JSON.stringify({
        bardo: 2,
        modules: [],
        name: "c",
        combat: { rule: "struggle", round: "6s", defeat: "hp<=0" },
      }),
    );
    if (!r.ok) throw new Error(r.message);
    expect(combatChoice(r.config)).toEqual({ kind: "rule", rule: "struggle" });
    expect(combatSettings(r.config)).toEqual({
      roundSeconds: 6,
      defeat: { counter: "hp", atMost: 0 },
    });
    expect(
      combatSettings({
        ...config,
        combat: { round: "2m", defeat: "wounds<=-3" },
      }),
    ).toEqual({ roundSeconds: 120, defeat: { counter: "wounds", atMost: -3 } });
  });
});

describe("rounds", () => {
  it("end round conditions when their round begins, and run the clock by the round length", () => {
    const state: EngineState = {
      ...defaultEngine,
      fight: fight({ current: 2, carry: 30 }),
      timers: [
        { holder: "wren", condition: "hidden", round: 2 },
        { holder: "tam", condition: "dazed", round: 3 },
      ],
      schedule: {
        next: 2,
        pending: [
          {
            id: "c1",
            text: "A bell rings.",
            due: 1,
            at: null,
            gm: false,
            made: 1,
          },
        ],
      },
    };
    const p = ok<{ minutes?: number; ended?: unknown; fired?: unknown[] }>(
      decideFightTurn({ note: null }, tw, ctxOf(state)),
    );
    expect(p.state?.fight?.round).toBe(2);
    expect(p.state?.clock).toBe(1);
    expect(p.state?.fight?.carry).toBeUndefined();
    expect(p.output.minutes).toBe(1);
    expect(p.output.fired).toHaveLength(1);
    expect(p.output.ended).toEqual([
      {
        holder: "wren",
        condition: "hidden",
        witnesses: ["rat", "tam", "wren"],
      },
    ]);
    expect(p.state?.timers).toEqual([
      { holder: "tam", condition: "dazed", round: 3 },
    ]);
    expect(fileOf(p.changes, "characters/wren.md")?.conditions).toEqual([]);
    // the next turn is not a new round: nothing ends, the clock stays
    const q = ok(
      decideFightTurn({ note: null }, tw, ctxOf(p.state as EngineState)),
    );
    expect(q.state?.clock).toBe(1);
    expect(q.changes).toEqual([]);
  });
  it("carry seconds between rounds, and leave the clock alone without a round length", () => {
    const half = ok(
      decideFightTurn(
        { note: null },
        tw,
        ctxOf({ ...defaultEngine, fight: fight({ current: 2 }) }),
      ),
    );
    expect(half.state?.clock).toBe(0);
    expect(half.state?.fight?.carry).toBe(30);
    const none = ok(
      decideFightTurn(
        { note: null },
        { ...tw, config: { ...config, combat: "none" } },
        ctxOf({ ...defaultEngine, fight: fight({ current: 2 }) }),
      ),
    );
    expect(none.state?.clock).toBe(0);
    expect(none.state?.fight?.carry).toBeUndefined();
  });
  it("all round conditions end with the fight", () => {
    const state: EngineState = {
      ...defaultEngine,
      fight: fight(),
      timers: [
        { holder: "wren", condition: "hidden", round: 9 },
        { holder: "tam", condition: "tired", minute: 90 },
      ],
    };
    const p = ok(decideFightEnd({ note: null, rolls: [] }, tw, ctxOf(state)));
    expect(p.state?.timers).toEqual([
      { holder: "tam", condition: "tired", minute: 90 },
    ]);
    expect(fileOf(p.changes, "characters/wren.md")?.conditions).toEqual([]);
  });
});

describe("sides", () => {
  const start = (sides: string[], ids: string[] = []) =>
    decideFightStart(
      { ids, order: null, initiative: null, sides },
      tw,
      ctxOf(defaultEngine),
      { int: () => 0 },
    );
  it("put every combatant on one side, or the fight has none", () => {
    const p = ok<{ order: { id: string; side?: string }[] }>(
      start(["party:wren,tam", "vermin:rat"]),
    );
    expect(p.output.order.map((c) => [c.id, c.side])).toEqual([
      ["wren", "party"],
      ["tam", "party"],
      ["rat", "vermin"],
    ]);
    expect(p.summary).toContain("Sides: party (Wren, Tam) vs vermin (Rat)");
    const plain = ok<{ order: { side?: string }[] }>(
      start([], ["wren", "rat"]),
    );
    expect(plain.output.order.every((c) => c.side === undefined)).toBe(true);
    expect(code(start(["party:wren"]))).toBe("USAGE");
    expect(code(start(["party:wren", "vermin:wren"]))).toBe("USAGE");
    expect(code(start(["party:wren", "vermin:rat"], ["tam"]))).toBe("USAGE");
    expect(code(start(["Party:wren", "vermin:rat"]))).toBe("USAGE");
    expect(code(start(["party:wren", "party:rat"]))).toBe("USAGE");
  });
  it("say when only one side is left, and a newcomer needs one", () => {
    const state: EngineState = {
      ...defaultEngine,
      fight: fight({
        order: [
          { id: "wren", init: null, left: null, side: "party" },
          { id: "rat", init: null, left: { reason: "fled" }, side: "vermin" },
        ],
      }),
    };
    const p = ok<{ standing?: string }>(
      decideFightTurn({ note: null }, tw, ctxOf(state)),
    );
    expect(p.output.standing).toBe("party");
    expect(p.warnings.map((w) => w.code)).toContain("ONE_SIDE_LEFT");
    expect(
      code(decideFightJoin({ id: "tam", after: null }, tw, ctxOf(state))),
    ).toBe("USAGE");
    const j = ok<{ order: { id: string; side?: string }[]; standing?: string }>(
      decideFightJoin(
        { id: "tam", after: null, side: "vermin" },
        tw,
        ctxOf(state),
      ),
    );
    expect(j.output.order.find((c) => c.id === "tam")?.side).toBe("vermin");
    expect(j.output.standing).toBeUndefined();
    const back = ok<{ order: { id: string; side?: string }[] }>(
      decideFightJoin({ id: "rat", after: null }, tw, ctxOf(state)),
    );
    expect(back.output.order.find((c) => c.id === "rat")?.side).toBe("vermin");
  });
});

describe("defeat by the campaign's rule", () => {
  const rat = world.get("rat") ?? null;
  const inFight: EngineState = { ...defaultEngine, fight: fight() };
  const defeat = { counter: "hp", atMost: 0 };
  it("takes a combatant whose counter reaches it out of the fight, in the counter's event", () => {
    const p = ok<{ defeated?: true }>(
      decideCounter(
        { id: "rat", name: "hp", change: "-2", reason: null },
        { entity: rat, defeat },
        ctxOf(inFight),
      ),
    );
    expect(p.output.defeated).toBe(true);
    expect(p.state?.fight?.order.find((c) => c.id === "rat")?.left).toEqual({
      reason: "defeated",
    });
    expect(parseEntityFile(written(p.changes[0])).header?.conditions).toEqual([
      "defeated",
    ]);
    expect(p.warnings.map((w) => w.code)).toContain("ONE_SIDE_LEFT");
  });
  it("does nothing without a defeat rule, outside a fight, above the threshold, or when already at it", () => {
    const below = ent(
      '---\nbardo: npc\nid: rat\nname: "Rat"\nat: inn\ncounters:\n  hp: 0\n---\n',
    );
    for (const [entity, d, state, change] of [
      [rat, null, inFight, "-2"],
      [rat, defeat, defaultEngine, "-2"],
      [rat, defeat, inFight, "-1"],
      [below, defeat, inFight, "-1"],
    ] as const) {
      const p = ok<{ defeated?: true }>(
        decideCounter(
          { id: "rat", name: "hp", change, reason: null },
          { entity, defeat: d },
          ctxOf(state),
        ),
      );
      expect(p.output.defeated).toBeUndefined();
      expect(p.state).toBeUndefined();
    }
  });
});

describe("the fight's damage tally", () => {
  const counterFx = (who: string, amount: number, secret = false) => ({
    kind: "counter" as const,
    band: "hit",
    who,
    effect: "hit: target hp -1d6",
    counter: "hp",
    roll: null,
    amount,
    before: 5,
    after: 5 + amount,
    secret,
    party: who !== "rat",
    setValue: false,
  });
  const fx: FightEffects[] = [
    {
      seq: 0,
      gm: false,
      self: "wren",
      applied: [counterFx("rat", -9)],
      sides: ["wren", "rat"],
    },
    {
      seq: 2,
      gm: false,
      self: "wren",
      applied: [counterFx("rat", -3), counterFx("wren", -1)],
      sides: ["wren", "rat"],
    },
    {
      seq: 3,
      gm: false,
      self: "rat",
      applied: [counterFx("tam", -2)],
      sides: ["rat", "tam"],
    },
    {
      seq: 4,
      gm: true,
      self: "rat",
      applied: [counterFx("tam", -4)],
      sides: ["rat", "tam"],
    },
    {
      seq: 5,
      gm: false,
      self: "rat",
      applied: [counterFx("wren", -5, true)],
      sides: ["rat", "wren"],
    },
  ];
  it("adds what each combatant's effects dealt and took, since the fight began", () => {
    const p = ok<{ hits?: unknown[] }>(
      decideFightEnd(
        { note: null, rolls: [], effects: fx },
        tw,
        ctxOf({ ...defaultEngine, fight: fight() }),
      ),
    );
    expect(p.output.hits).toHaveLength(4);
    // the summary is the GM's: every hit of the fight, GM-only and secret ones too
    expect(p.summary).toContain(
      "Wren dealt 3 hp and took 5 hp; Rat dealt 11 hp and took 3 hp; Tam took 6 hp",
    );
    const party = makeLens(
      { kind: "party" },
      { config, entities: world, claims: [], retired: [] },
    );
    const gm = makeLens(
      { kind: "gm" },
      { config, entities: world, claims: [], retired: [] },
    );
    const hits = (p.output.hits ?? []) as Parameters<typeof damageOf>[0];
    const tamParty = damageOf(hits, party).find((d) => d.who.id === "tam");
    const tamGm = damageOf(hits, gm).find((d) => d.who.id === "tam");
    expect(tamParty?.taken).toEqual({ hp: 2 });
    expect(tamGm?.taken).toEqual({ hp: 6 });
    expect(
      damageOf(hits, party).find((d) => d.who.id === "wren")?.taken,
    ).toEqual({});
  });
  it("is read from the log, leaving out undone checks", () => {
    const line = (
      seq: number,
      data: Record<string, unknown>,
      undoes: number | null = null,
    ): EventLine => ({
      v: 1,
      seq,
      id: `ev-${seq}`,
      ts: "",
      minute: 0,
      command: undoes === null ? "roll" : "undo",
      summary: "",
      data,
      files: [],
      rolls: [],
      undoes,
      undoable: undoes === null,
    });
    const got = fightEffectsOf([
      line(2, {
        effects: {
          self: "wren",
          applied: [counterFx("rat", -3), { kind: "condition" }],
        },
      }),
      line(3, { effects: { self: "wren", applied: [counterFx("rat", -4)] } }),
      line(4, {}, 3),
      line(5, {
        gm: true,
        effects: { self: "rat", applied: [{ kind: "counter", who: 1 }] },
      }),
    ]);
    expect(got.map((e) => [e.seq, e.gm, e.applied.length])).toEqual([
      [2, false, 1],
      [5, true, 0],
    ]);
  });
});
