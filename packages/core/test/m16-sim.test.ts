// M16: the world moves on its own (ADR 0006): the tick engine and its rules, pure.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal } from "../src/errors.ts";
import type { EventLine } from "../src/log/events.ts";
import { chronicleWith, parseChronicle } from "../src/sim/chronicle.ts";
import { timesIn } from "../src/sim/dice.ts";
import { simData } from "../src/sim/output.ts";
import { decideOverrule } from "../src/sim/overrule.ts";
import { parseSimState } from "../src/sim/state.ts";
import { stockPercent, usualStock } from "../src/sim/stock.ts";
import {
  MAX_DAILY_TICKS,
  runTicks,
  type SimRun,
  type SimWorld,
  tickDays,
} from "../src/sim/tick.ts";
import { SIM_DEFAULTS, simTuning } from "../src/sim/tuning.ts";
import {
  defaultEngine,
  type EngineState,
  engineFields,
  parseEngine,
  readableEngine,
} from "../src/state.ts";
import type { ProgressClock } from "../src/story/clocks.ts";
import { staying } from "../src/time/schedule.ts";
import type { EconomyProfile } from "../src/world/economy.ts";
import { validatePack } from "../src/world/pack.ts";
import { DEFAULT_PACK } from "../src/world/packs.ts";
import type { CommitContext, Entity } from "../src/world.ts";

const DAY = 1440;
const ent = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error(text);
  return { path: `${header.kind}s/${header.id}.md`, header, body };
};
const place = (id: string, exits: readonly string[]) =>
  ent(
    `---\nbardo: place\nid: ${id}\nname: "${id}"\n${exits.length ? `exits:\n${exits.map((x) => `  - ${x}: 60`).join("\n")}\n` : ""}---\n`,
  );
/** A chain of places a-b-c-d-e-f, ways both ways; the party at a. */
const world0 = (opts: { resources?: number; goal?: string | null } = {}) =>
  new Map(
    [
      place("a", ["b"]),
      place("b", ["a", "c"]),
      place("c", ["b", "d"]),
      place("d", ["c", "e"]),
      place("e", ["d", "f"]),
      place("f", ["e"]),
      ent('---\nbardo: character\nid: wren\nname: "Wren"\nat: a\n---\n'),
      ent(
        '---\nbardo: npc\nid: orla\nname: "Orla"\nat: d\nfacts:\n  relationship.hand.member: true\n---\n',
      ),
      ent('---\nbardo: npc\nid: bram\nname: "Bram"\nat: b\n---\n'),
      ent(
        `---\nbardo: faction\nid: hand\nname: "The Hand"\n${opts.resources === undefined ? "" : `profile:\n  resources: "${opts.resources} — tolls"\n`}facts:\n  relationship.crown: "hostile"\n---\n`,
      ),
      ent('---\nbardo: faction\nid: crown\nname: "The Crown"\n---\n'),
    ].map((e) => [e.header.id, e]),
  );
const clock = (
  id: string,
  extra: Partial<ProgressClock> = {},
): ProgressClock => ({
  id,
  name: id,
  segments: 6,
  value: 0,
  made: 1,
  gm: true,
  ...extra,
});
const markets: EconomyProfile[] = [
  { settlementId: "c", size: 3, produces: ["grain"], needs: ["salt"] },
  { settlementId: "e", size: 2, produces: ["fish"], needs: ["grain"] },
];
const simWorld = (over: Partial<SimWorld> = {}): SimWorld => ({
  seed: "00c0ffee00c0ffee",
  tuning: SIM_DEFAULTS,
  calendar: null,
  factions: true,
  markets: { pack: DEFAULT_PACK, markets, currencies: ["ring", "pearl"] },
  encounters: null,
  chronicle: null,
  // the party knows the Hand by its name, and every place
  named: (id) => (id === "hand" ? "The Hand" : id === "crown" ? null : id),
  ...over,
});
const engine0 = (over: Partial<EngineState> = {}): EngineState => ({
  ...defaultEngine,
  clocks: [
    clock("seize", { faction: "hand", toward: "e" }),
    clock("tax", { faction: "crown", value: 3 }),
    clock("quest-orla", { npc: "orla", toward: "f" }),
  ],
  ...over,
});
const run = (
  engine: EngineState,
  days: number,
  entities = world0({ resources: 3 }),
  w = simWorld(),
  seq = 7,
): SimRun | null =>
  runTicks({
    engine,
    to: engine.clock + days * DAY,
    entities,
    party: ["wren"],
    where: staying(entities),
    w,
    seq,
  });
/** `entities` with the NPC files a run wrote (where the world moved them). */
const movedBy = (r: SimRun | null, entities: Map<string, Entity>) => {
  const next = new Map(entities);
  for (const ch of r?.changes ?? [])
    if ("content" in ch && ch.path.startsWith("npcs/")) {
      const n = ent(ch.content);
      next.set(n.header.id, n);
    }
  return next;
};
const after = (r: SimRun, e: EngineState): EngineState => ({
  ...e,
  clocks: [...r.clocks],
  sim: r.sim,
  shifts: r.shifts,
});

describe("M16: the ticks an advance runs", () => {
  it("one per day crossed, the first 100 one by one and the rest summed at the last", () => {
    expect(tickDays(0, DAY - 1, DAY)).toEqual([]);
    expect(tickDays(DAY - 1, DAY, DAY)).toEqual([{ day: 1, days: 1 }]);
    expect(tickDays(30, 3 * DAY + 5, DAY).map((t) => t.day)).toEqual([1, 2, 3]);
    const long = tickDays(0, 3650 * DAY, DAY);
    expect(long).toHaveLength(MAX_DAILY_TICKS + 1);
    expect(long.at(-1)).toEqual({ day: 3650, days: 3650 - MAX_DAILY_TICKS });
    fc.assert(
      fc.property(fc.nat(10_000), fc.nat(4000), (from, days) => {
        const t = tickDays(from * 60, from * 60 + days * DAY, DAY);
        expect(t.length).toBeLessThanOrEqual(MAX_DAILY_TICKS + 1);
        // every day crossed is counted once
        expect(t.reduce((n, x) => n + x.days, 0)).toBe(days);
      }),
    );
  });
  it("timesIn rounds days × percent at random, its mean exact, within its bounds (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4000 }),
        fc.integer({ min: 0, max: 100 }),
        (days, pct) => {
          let sum = 0;
          for (let d = 1; d <= 100; d++) {
            const n = timesIn(days, pct, d);
            expect(n).toBeGreaterThanOrEqual(Math.floor((days * pct) / 100));
            expect(n).toBeLessThanOrEqual(Math.ceil((days * pct) / 100));
            sum += n;
          }
          expect(sum).toBe(days * pct);
        },
      ),
    );
  });
});

describe("M16: a tick is a pure step of the state", () => {
  it("is deterministic: the same campaign and the same history give the same world (property)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 400 }), fc.nat(5), (days, res) => {
        const a = run(engine0(), days, world0({ resources: res }));
        const b = run(engine0(), days, world0({ resources: res }));
        expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      }),
      { numRuns: 30 },
    );
  });
  it("thirty one-day advances leave the same world as one of thirty days", () => {
    const one = run(engine0(), 30);
    let e = engine0();
    // each day starts where the last one left everyone, as a real advance does
    let entities = world0({ resources: 3 });
    for (let d = 0; d < 30; d++) {
      const r = run(e, 1, entities);
      if (r) e = { ...after(r, e), clock: e.clock + DAY };
      entities = movedBy(r, entities);
    }
    expect(one).not.toBeNull();
    if (!one) return;
    expect(JSON.stringify(after(one, engine0()).clocks)).toBe(
      JSON.stringify(e.clocks),
    );
    expect(after(one, engine0()).sim).toEqual(e.sim);
    expect(after(one, engine0()).shifts).toEqual(e.shifts);
  });
  it("logs its dice as one GM-only roll a tick, and a long jump stays bounded", () => {
    const r = run(engine0(), 3650);
    expect(r).not.toBeNull();
    if (!r) return;
    expect(r.rolls.every((x) => x.gm === true && x.who === null)).toBe(true);
    expect(r.rolls.length).toBeLessThanOrEqual(MAX_DAILY_TICKS + 1);
    expect(r.days).toBe(3650);
    expect(r.last).toBe(3650);
    for (const x of r.rolls)
      expect(x.total).toBe(
        x.terms.reduce((n, t) => n + ("value" in t ? t.value : 0), 0),
      );
    // the state stays readable whatever the jump did
    expect(readableEngine(after(r, engine0()))).toBe(true);
  });
});

describe("M16: factions", () => {
  it("a richer faction's clock moves sooner; a filled one is notable, dated and a rumour from where a member stands", () => {
    const poor = run(engine0(), 60, world0({ resources: 0 }));
    const rich = run(engine0(), 60, world0({ resources: 5 }));
    const v = (r: SimRun | null) =>
      r?.clocks.find((c) => c.id === "seize")?.value ?? -1;
    expect(v(rich)).toBeGreaterThanOrEqual(v(poor));
    const long = run(engine0(), 365, world0({ resources: 5 }));
    const seize = long?.clocks.find((c) => c.id === "seize");
    expect(seize?.value).toBe(6);
    expect(seize?.filled).toBe(7);
    const filled = long?.results.find((x) => x.kind === "filled");
    expect(filled?.notable).toBe(true);
    // Orla, a member, stands at d (or where her goal took her): the rumour starts there
    expect(
      long?.results.some(
        (x) =>
          x.kind === "rumour" && /The Hand got what it was after/.test(x.text),
      ),
    ).toBe(true);
  });
  it("a hostile faction sets its rival's most advanced clock back, never below 0", () => {
    const r = run(engine0(), 365, world0({ resources: 5 }));
    const backs = r?.results.filter((x) => x.kind === "setback") ?? [];
    expect(backs.length).toBeGreaterThan(0);
    for (const b of backs)
      expect(b.changes).toEqual([
        expect.objectContaining({ kind: "clock", clock: "tax" }),
      ]);
    expect(r?.clocks.find((c) => c.id === "tax")?.value).toBeGreaterThanOrEqual(
      0,
    );
  });
  it("without the factions module, no faction clock moves", () => {
    const r = run(
      engine0(),
      365,
      world0({ resources: 5 }),
      simWorld({ factions: false }),
    );
    expect(r?.clocks.find((c) => c.id === "seize")?.value).toBe(0);
  });
});

describe("M16: NPCs", () => {
  it("one with a goal place goes toward it a leg a day at most, and never into or out of where the party stands (property)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("a", "b", "c", "e", "f"),
        fc.integer({ min: 1, max: 200 }),
        (wrenAt, days) => {
          const w = world0({ resources: 1 });
          const wren = w.get("wren");
          if (wren)
            w.set("wren", { ...wren, header: { ...wren.header, at: wrenAt } });
          const r = run(engine0(), days, w);
          for (const m of r?.results ?? [])
            for (const c of m.changes)
              if (c.kind === "moved") {
                expect(c.from).not.toBe(wrenAt);
                expect(c.to).not.toBe(wrenAt);
              }
          const legs = (r?.results ?? []).filter(
            (x) => x.kind === "moved" || x.kind === "arrived",
          );
          expect(legs.length).toBeLessThanOrEqual(
            Math.min(days, MAX_DAILY_TICKS) + 12,
          );
        },
      ),
      { numRuns: 25 },
    );
  });
  it("arrives where the goal leads, and its file says so", () => {
    const r = run(engine0(), 60);
    expect(r?.results.some((x) => x.kind === "arrived")).toBe(true);
    const orla = r?.changes.find((c) => c.path === "npcs/orla.md");
    expect(orla && "content" in orla ? orla.content : "").toMatch(/\nat: f\n/);
  });
  it("one with a routine keeps it", () => {
    const w = world0();
    const o = w.get("orla");
    if (o)
      w.set("orla", {
        ...o,
        header: { ...o.header, routine: { home: "d", slots: [] } as never },
      });
    const r = run(engine0(), 60, w);
    expect(r?.changes.some((c) => c.path === "npcs/orla.md")).toBe(false);
  });
});

describe("M16: stock, prices and rates", () => {
  it("prices follow stock within the caps", () => {
    const p = markets[0] as EconomyProfile;
    expect(stockPercent(p, "grain", 0, SIM_DEFAULTS)).toBe(100);
    expect(stockPercent(p, "grain", -10, SIM_DEFAULTS)).toBeGreaterThan(100);
    expect(stockPercent(p, "grain", 30, SIM_DEFAULTS)).toBeLessThan(100);
    expect(
      stockPercent(p, "grain", -usualStock(p, "grain"), SIM_DEFAULTS),
    ).toBe(200);
    expect(stockPercent(p, "grain", 100_000, SIM_DEFAULTS)).toBe(50);
  });
  it("stock comes back toward its usual, and rates stay within their cap", () => {
    const e = engine0({ sim: { stock: { c: { grain: -40 } } } });
    const r = run(e, 30);
    const now = r?.sim.stock?.c?.grain ?? 0;
    expect(Math.abs(now)).toBeLessThan(40);
    const r2 = run(
      engine0(),
      3650,
      world0(),
      simWorld({ tuning: simTuning({ rateCap: 30 }) }),
    );
    for (const v of Object.values(r2?.shifts ?? {}))
      expect(Math.abs(v)).toBeLessThanOrEqual(30);
  });
  it("without markets (economy off), neither stock nor rates move", () => {
    const r = run(engine0(), 365, world0(), simWorld({ markets: null }));
    expect(r?.sim.stock).toBeUndefined();
    expect(r?.shifts).toEqual({});
  });
});

describe("M16: rumours", () => {
  it("spread a hop a day at most, and each arrival's id names no count", () => {
    const r = run(engine0(), 100, world0({ resources: 5 }));
    const arrivals = r?.arrivals ?? [];
    expect(arrivals.length).toBeGreaterThan(0);
    for (const a of arrivals) {
      expect(a.id).toMatch(/^u[0-9a-f]{10}$/);
      expect(a.rumour).toBe(true);
      expect(a.gm).toBe(false);
    }
    expect(new Set(arrivals.map((a) => a.id)).size).toBe(arrivals.length);
    // a rumour reaches a place at most once
    expect(new Set(arrivals.map((a) => `${a.text}|${a.at}`)).size).toBe(
      arrivals.length,
    );
  });
});

describe("M16: the state and the pack, old and new", () => {
  it("an older state.json, without sim or shifts, reads and writes back as it was", () => {
    const old = { clock: 99, fight: null, schedule: { next: 3, pending: [] } };
    const e = parseEngine(old);
    expect(e).not.toBeNull();
    expect(JSON.stringify(engineFields(e as EngineState))).toBe(
      JSON.stringify({ clock: 99, schedule: { next: 3, pending: [] } }),
    );
  });
  it("a sim state reads back as written, and a damaged one is no state", () => {
    const r = run(engine0(), 200, world0({ resources: 5 }));
    const e = r ? after(r, engine0()) : engine0();
    expect(readableEngine(e)).toBe(true);
    expect(parseSimState({ stock: { c: { grain: 0 } } })).toBeNull();
    expect(
      parseSimState({
        rumours: [{ id: "x", text: "a", made: 0, reached: [] }],
      }),
    ).toBeNull();
    expect(parseSimState({ other: 1 })).toBeNull();
    expect(parseEngine({ ...defaultEngine, sim: { stock: "x" } })).toBeNull();
  });
  it("a pack without simulation validates; its fields are checked, by path", () => {
    const { simulation: _, ...pack } = DEFAULT_PACK as typeof DEFAULT_PACK & {
      simulation?: unknown;
    };
    expect(validatePack(pack).ok).toBe(true);
    expect(validatePack({ ...pack, simulation: { npcChance: 30 } }).ok).toBe(
      true,
    );
    const bad = validatePack({
      ...pack,
      simulation: { npcChance: 300, nope: 1 },
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok)
      expect(bad.issues.map((i) => i.at).sort()).toEqual([
        "simulation.nope",
        "simulation.npcChance",
      ]);
  });
  it("the chronicle reads back, and keeps the notable results with their day", () => {
    const text = chronicleWith(
      null,
      [
        {
          id: "w3-1",
          day: 4,
          kind: "filled",
          text: "A | B",
          notable: true,
          changes: [],
        },
        { id: "w3-2", day: 4, kind: "npc", text: "quiet", changes: [] },
      ],
      (d) => `day ${d}`,
    );
    expect(text && parseChronicle(text)).toEqual([
      { id: "w3-1", day: 5, date: "day 4", text: "A / B" },
    ]);
  });
});

describe("M16: overrule", () => {
  const ctxAt = (seq: number, state: EngineState): CommitContext => ({
    seq,
    ts: "2026-12-01T00:00:00.000Z",
    today: "2026-12-01",
    minute: state.clock,
    state,
  });
  const eventOf = (seq: number, r: SimRun): EventLine =>
    ({
      v: 1,
      seq,
      id: `ev-${seq}`,
      ts: "",
      minute: 0,
      command: "time",
      summary: "",
      data: { action: "advance", ...simData(r) },
      files: [],
      rolls: [],
      undoes: null,
      undoable: true,
    }) as unknown as EventLine;
  it("takes back a clock's gain, once, with a reason; an unknown id is refused", () => {
    const r = run(engine0(), 60, world0({ resources: 5 }));
    if (!r) throw new Error("no ticks");
    const state = { ...after(r, engine0()), clock: 60 * DAY };
    const gain = r.results.find((x) =>
      x.changes.some((c) => c.kind === "clock" && c.clock === "seize"),
    );
    if (!gain) throw new Error("no gain");
    const w = {
      events: [eventOf(7, r)],
      entities: world0({ resources: 5 }),
      party: ["wren"],
      calendar: null,
      chronicle: null,
    };
    expect(
      isRefusal(
        decideOverrule({ id: gain.id, reason: null }, w, ctxAt(8, state)),
      ),
    ).toBe(true);
    const p = decideOverrule(
      { id: gain.id, reason: "not yet" },
      w,
      ctxAt(8, state),
    );
    if (isRefusal(p)) throw new Error(p.message);
    const by = gain.changes.find((c) => c.kind === "clock");
    const before = state.clocks?.find((c) => c.id === "seize")?.value ?? 0;
    expect(p.state?.clocks?.find((c) => c.id === "seize")?.value).toBe(
      Math.max(0, before - (by && "by" in by ? by.by : 0)),
    );
    const twice = decideOverrule(
      { id: gain.id, reason: "again" },
      {
        ...w,
        events: [
          ...w.events,
          {
            ...eventOf(8, r),
            command: "overrule",
            data: { id: gain.id, reason: "not yet" },
          } as EventLine,
        ],
      },
      ctxAt(9, state),
    );
    expect(isRefusal(twice) && twice.code).toBe("ALREADY_OVERRULED");
    const none = decideOverrule(
      { id: "w99-1", reason: "x" },
      w,
      ctxAt(8, state),
    );
    expect(isRefusal(none) && none.code).toBe("UNKNOWN_RESULT");
  });
  it("refuses to walk an NPC back where the party stands", () => {
    const r = run(engine0(), 60);
    if (!r) throw new Error("no ticks");
    const leg = r.results.find(
      (x) => x.kind === "moved" || x.kind === "arrived",
    );
    const move = leg?.changes.find((c) => c.kind === "moved");
    if (!leg || !move || move.kind !== "moved") throw new Error("no leg");
    const w0 = world0();
    const orla = w0.get("orla");
    if (orla)
      w0.set("orla", { ...orla, header: { ...orla.header, at: move.to } });
    const wren = w0.get("wren");
    if (wren)
      w0.set("wren", { ...wren, header: { ...wren.header, at: move.from } });
    const p = decideOverrule(
      { id: leg.id, reason: "she stayed" },
      {
        events: [eventOf(7, r)],
        entities: w0,
        party: ["wren"],
        calendar: null,
        chronicle: null,
      },
      ctxAt(8, { ...after(r, engine0()), clock: 60 * DAY }),
    );
    expect(isRefusal(p) && p.code).toBe("OVERRULE_SEEN");
  });
  // #76: a rate drifts both ways; a drift back toward the pack's rate is taken back whole, not
  // read as gone because it never went past the pack's rate
  it("takes back a rate's drift whole, a drift toward the pack's rate too", () => {
    const r = run(engine0(), 60, world0({ resources: 5 }));
    if (!r) throw new Error("no ticks");
    const state = { ...after(r, engine0()), clock: 60 * DAY };
    const drifts = r.results.flatMap((x) =>
      x.changes.flatMap((c) => (c.kind === "rate" ? [{ id: x.id, c }] : [])),
    );
    expect(drifts.length).toBeGreaterThan(0);
    const w = {
      events: [eventOf(7, r)],
      entities: world0({ resources: 5 }),
      party: ["wren"],
      calendar: null,
      chronicle: null,
    };
    for (const { id, c } of drifts) {
      // the rate now stands on the far side of the pack's rate from where the drift went (the
      // issue's -0.4% to -0.1%): only the whole step taken back is right
      const now = -c.by / 3;
      const there = {
        ...state,
        shifts: { ...state.shifts, [c.currency]: now },
      };
      const p = decideOverrule({ id, reason: "r" }, w, ctxAt(8, there));
      if (isRefusal(p)) throw new Error(`${id}: ${p.message}`);
      expect(p.state?.shifts?.[c.currency] ?? 0).toBeCloseTo(now - c.by, 9);
    }
  });
  // PR #85 review: taking a drift back never passes the pack's cap, which no tick passes either
  it("takes a rate's drift back no further than the pack's rate cap", () => {
    const r = run(engine0(), 60, world0({ resources: 5 }));
    if (!r) throw new Error("no ticks");
    const state = { ...after(r, engine0()), clock: 60 * DAY };
    const drift = r.results
      .flatMap((x) =>
        x.changes.flatMap((c) => (c.kind === "rate" ? [{ id: x.id, c }] : [])),
      )
      .find((d) => Math.abs(d.c.by) >= 2);
    if (!drift) throw new Error("no drift");
    // a cap of 2 with the rate 1 inside it on the far side: the whole step would pass it
    const cap = 2;
    const edge = {
      ...state,
      shifts: { ...state.shifts, [drift.c.currency]: drift.c.by > 0 ? -1 : 1 },
    };
    const p = decideOverrule(
      { id: drift.id, reason: "r" },
      {
        events: [eventOf(7, r)],
        entities: world0({ resources: 5 }),
        party: ["wren"],
        calendar: null,
        chronicle: null,
        rateCap: cap,
      },
      ctxAt(8, edge),
    );
    if (isRefusal(p)) throw new Error(p.message);
    expect(
      Math.abs(p.state?.shifts?.[drift.c.currency] ?? 0),
    ).toBeLessThanOrEqual(cap);
  });
});

describe("M16: the config the CLI gives", () => {
  it("a campaign's default config has the module off", () => {
    expect(defaultConfig("T").modules).toEqual([]);
  });
});

describe("M16: the world's dice are the seed's", () => {
  it("the same days ticked again, after an undo, are no re-roll", async () => {
    const { rerollsOf } = await import("../src/log/events.ts");
    const r = run(engine0(), 3);
    const roll = r?.rolls[0];
    if (!roll) throw new Error("no roll");
    expect(roll.seeded).toBe(true);
    const line = (seq: number, id: string) => ({
      ...roll,
      id,
      v: 1 as const,
      type: "roll" as const,
      seq,
      ts: "",
      minute: 0,
    });
    const dice = [line(7, "r-7"), line(9, "r-9")];
    expect(rerollsOf(dice, []).size).toBe(0);
    // the same roll unseeded would be one
    const plain = dice.map(({ seeded: _, ...d }) => d);
    expect(rerollsOf(plain, []).size).toBe(1);
  });
});

describe("M16 review round 1", () => {
  it("P1-1: the ticks move only the GM's clocks; a public faction clock is the GM's to tick", () => {
    const pub = engine0({
      clocks: [clock("open", { faction: "hand", gm: undefined } as never)],
    });
    const r = run(pub, 365, world0({ resources: 5 }));
    expect(r?.clocks.find((c) => c.id === "open")?.value).toBe(0);
  });
  it("P1-3: a hidden way next to a rumour's path never changes what reaches the party's place (twins, 60 seeds)", () => {
    const twin = (hidden: boolean) =>
      new Map(
        [
          ent(
            `---\nbardo: place\nid: m\nname: "M"\nexits:\n  - p: 60\n  - q: 60\n${hidden ? "  - a: 60 hidden\n" : ""}---\n`,
          ),
          place("p", ["m"]),
          place("q", ["m"]),
          place("a", ["m"]),
          // the party stands at p: arrivals are fired where someone stands
          ent('---\nbardo: character\nid: wren\nname: "Wren"\nat: p\n---\n'),
        ].map((e) => [e.header.id, e]),
      );
    const w = (seed: string) =>
      simWorld({
        seed,
        factions: false,
        markets: {
          pack: DEFAULT_PACK,
          markets: [
            {
              settlementId: "m",
              size: 3,
              produces: ["grain"],
              needs: ["salt"],
            },
          ],
          currencies: [],
        },
        tuning: simTuning({ marketEvents: 1000 }),
      });
    let heard = 0;
    for (let i = 0; i < 60; i++) {
      const seed = `${String(100000 + i)}c0ffee0000`;
      const at = (r: SimRun | null) =>
        JSON.stringify(
          (r?.arrivals ?? [])
            .filter((a) => a.at === "p")
            .map((a) => [a.id, a.due, a.text]),
        );
      const hid = run(defaultEngine, 3, twin(true), w(seed));
      expect(at(hid), seed).toBe(
        at(run(defaultEngine, 3, twin(false), w(seed))),
      );
      if (at(hid) !== "[]") heard++;
      // and the hidden way is there to be taken
      if (i === 0)
        expect(
          twin(true)
            .get("m")
            ?.header.exits.some((x) => x.to === "a"),
        ).toBe(true);
    }
    expect(heard).toBeGreaterThan(10);
  });
  it('P2-3: a rumour names a faction only as the party knows it, else "a faction"', () => {
    const r = run(
      engine0(),
      365,
      world0({ resources: 5 }),
      simWorld({ named: () => null }),
    );
    const texts = (r?.arrivals ?? []).map((a) => a.text);
    expect(
      texts.some((t) => t.includes("a faction got what it was after")),
    ).toBe(true);
    expect(texts.join(" ")).not.toMatch(/The Hand|\bc\b|\be\b/);
  });
  it("P1-2: the world's rolls have ids of their own", () => {
    const r = run(engine0(), 3);
    for (const x of r?.rolls ?? []) expect(x.id).toMatch(/^r-7-w\d+$/);
  });
});

describe("M16 with a deep world (m17): polities work toward goals as factions do", () => {
  it("a polity's GM clock gains by the regions it holds, a hostile one sets it back, and its news names it only as known", () => {
    const e = engine0({
      clocks: [
        clock("crown-plan", { faction: "pol-a", toward: "e" }),
        clock("rival-plan", { faction: "pol-b", value: 3 }),
      ],
    });
    const w = (regions: number) =>
      simWorld({
        polities: [
          { id: "pol-a", name: "The Realm of A", regions },
          { id: "pol-b", name: "The Realm of B", regions: 1 },
        ],
        relations: [{ a: "pol-a", b: "pol-b", attitude: "hostile" }],
        named: () => null,
      });
    const small = run(e, 60, world0(), w(0));
    const big = run(e, 365, world0(), w(9));
    expect(big?.clocks.find((c) => c.id === "crown-plan")?.value).toBe(6);
    expect(
      (small?.clocks.find((c) => c.id === "crown-plan")?.value ?? 0) <= 6,
    ).toBe(true);
    expect(big?.results.some((r) => r.kind === "setback")).toBe(true);
    const news = (big?.arrivals ?? []).map((a) => a.text).join(" ");
    expect(news).toMatch(/a faction got what it was after/);
    expect(news).not.toMatch(/Realm/);
  });
});

// #76: an NPC works on its oldest unfinished goal; a finished one (full, and its place reached)
// never blocks the next, and the NPC never turns back to it, whatever the goals' ids
describe("an NPC's goals (#76)", () => {
  it("every goal of an NPC fills in time, oldest first, and it ends at the last one's place (property)", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.stringMatching(/^[a-z]{1,6}$/), {
          minLength: 2,
          maxLength: 3,
        }),
        fc.array(fc.constantFrom("b", "c", "e", "f", undefined), {
          minLength: 3,
          maxLength: 3,
        }),
        (ids, places) => {
          const goals = ids.map((id, i) => {
            const toward = places[i];
            return clock(id, {
              npc: "orla",
              made: i + 1,
              segments: 3,
              ...(toward === undefined ? {} : { toward }),
            });
          });
          let entities = world0({ resources: 3 });
          let e = engine0({ clocks: goals });
          for (let month = 0; month < 12; month++) {
            const r = run(e, 30, entities, simWorld({ factions: false }));
            if (r) e = { ...after(r, e), clock: e.clock + 30 * DAY };
            entities = movedBy(r, entities);
          }
          for (const g of goals)
            expect(e.clocks?.find((c) => c.id === g.id)?.value, g.id).toBe(3);
          const last = goals.findLast((g) => g.toward !== undefined)?.toward;
          if (last !== undefined)
            expect(entities.get("orla")?.header.at).toBe(last);
        },
      ),
      { numRuns: 15 },
    );
  });
  // PR #85 review: an NPC that never moves (a routine) cannot reach a place; its full goal is
  // finished, and never freezes the goals after it
  it("an NPC with a routine goes on past a full goal that names a place", () => {
    const w = world0({ resources: 3 });
    const o = w.get("orla");
    if (o)
      w.set("orla", {
        ...o,
        header: { ...o.header, routine: { home: "d", slots: [] } as never },
      });
    const goals = [
      clock("trip", { npc: "orla", made: 1, segments: 2, toward: "f" }),
      clock("later", { npc: "orla", made: 2, segments: 2 }),
    ];
    let e = engine0({ clocks: goals });
    for (let month = 0; month < 12; month++) {
      const r = run(e, 30, w, simWorld({ factions: false }));
      if (r) e = { ...after(r, e), clock: e.clock + 30 * DAY };
    }
    expect(e.clocks?.find((c) => c.id === "later")?.value).toBe(2);
  });
});
