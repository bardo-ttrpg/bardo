// The generic fight tracker, decided in core. The tally is ported from bardo_old
// rules/encounterTally.ts (its tests lived in apps/web/tests/unit/encounter-log, whose
// HMAC-keyed encounter records are not ported): generalised from the 24XX tiers to whatever
// bands the campaign's rules define.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import {
  decideFightEnd,
  decideFightJoin,
  decideFightLeave,
  decideFightStart,
  decideFightTurn,
} from "../src/commands/fight.ts";
import type { Plan } from "../src/commands/plan.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal, type Refusal } from "../src/errors.ts";
import { tally, tallyText } from "../src/fight/tally.ts";
import { scriptedRng } from "../src/rng.ts";
import { defaultEngine, type EngineState, type Fight } from "../src/state.ts";
import type { CommitContext, Entity } from "../src/world.ts";

const ok = (r: unknown): Plan => {
  if (isRefusal(r)) throw new Error(`${r.code}: ${r.message}`);
  return r as Plan;
};
const code = (r: unknown) => (isRefusal(r) ? (r as Refusal).code : "OK");
const ent = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  return { path: `${header!.kind}s/${header!.id}.md`, header: header!, body };
};
const entities = new Map(
  [
    ent('---\nbardo: place\nid: inn\nname: "Inn"\n---\n'),
    ent(
      '---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\nfacts:\n  agi: 2\n---\n',
    ),
    ent(
      '---\nbardo: character\nid: tam\nname: "Tam"\nat: inn\nfacts:\n  agi: 0\n---\n',
    ),
    ent(
      '---\nbardo: npc\nid: bandit\nname: "Bandit"\nat: inn\nfacts:\n  agi: 1\n---\n',
    ),
  ].map((e) => [e.header.id, e]),
);
const config = {
  ...defaultConfig("T"),
  party: ["wren", "tam"],
  combat: "struggle",
};
const world = { config, entities };
const ctx = (state: EngineState, seq = 5): CommitContext => ({
  seq,
  ts: "2026-11-19T10:00:00.000Z",
  today: "2026-11-19",
  minute: state.clock,
  state,
});
const fightOf = (p: Plan) => (p.state as EngineState).fight as Fight;
const start = (
  input: Partial<Parameters<typeof decideFightStart>[0]> = {},
  dice: number[] = [],
  cfg = config,
) =>
  decideFightStart(
    { ids: ["wren", "tam", "bandit"], order: null, initiative: null, ...input },
    { ...world, config: cfg },
    ctx(defaultEngine),
    scriptedRng(dice),
  );

describe("fight start", () => {
  it("keeps the given order, or the --order, with round 1 and the first to act", () => {
    const f = fightOf(ok(start()));
    expect(f.order.map((c) => c.id)).toEqual(["wren", "tam", "bandit"]);
    expect(f).toMatchObject({ round: 1, current: 0, turns: 0, started: 5 });
    const o = fightOf(ok(start({ order: ["bandit", "wren", "tam"] })));
    expect(o.order.map((c) => c.id)).toEqual(["bandit", "wren", "tam"]);
    expect(code(start({ order: ["bandit", "wren"] }))).toBe("USAGE");
  });
  it("rolls initiative for each combatant, logs it with the reason initiative, and sorts high to low", () => {
    // d6+AGI: wren 1+2 = 3, tam 6+0 = 6, bandit 2+1 = 3 (a tie keeps the given order)
    const p = ok(start({ initiative: "d6+AGI" }, [0, 5, 1]));
    expect(fightOf(p).order.map((c) => [c.id, c.init])).toEqual([
      ["tam", 6],
      ["wren", 3],
      ["bandit", 3],
    ]);
    expect(p.rolls.map((r) => [r.id, r.who, r.reason, r.total])).toEqual([
      ["r-5", "wren", "initiative", 3],
      ["r-5-2", "tam", "initiative", 6],
      ["r-5-3", "bandit", "initiative", 3],
    ]);
    expect(code(start({ initiative: "d6+LUCK" }, [0, 0, 0]))).toBe(
      "UNKNOWN_STAT",
    );
    expect(
      code(start({ initiative: "d6", order: ["wren", "tam", "bandit"] })),
    ).toBe("USAGE");
  });
  it("refuses a second fight, and warns when the campaign has no combat rules", () => {
    const running = fightOf(ok(start())) as Fight;
    expect(
      code(
        decideFightStart(
          { ids: ["wren"], order: null, initiative: null },
          world,
          ctx({ ...defaultEngine, fight: running }),
          scriptedRng([]),
        ),
      ),
    ).toBe("FIGHT_ACTIVE");
    const none = ok(start({}, [], { ...config, combat: "none" }));
    expect(none.warnings.map((w) => w.code)).toEqual(["NO_COMBAT_RULES"]);
    expect(code(start({ ids: ["inn"] }))).toBe("NOT_A_CHARACTER");
  });
});

describe("fight turn, join, leave and end", () => {
  const s0 = { ...defaultEngine, fight: fightOf(ok(start())) };
  const step = (p: Plan) => p.state as EngineState;
  it("turn moves to the next combatant still in the fight and counts rounds", () => {
    const t1 = ok(decideFightTurn({ note: null }, world, ctx(s0)));
    expect(t1.output).toMatchObject({ round: 1, current: "tam" });
    const t2 = ok(decideFightTurn({ note: null }, world, ctx(step(t1))));
    const t3 = ok(
      decideFightTurn({ note: "A wild swing" }, world, ctx(step(t2))),
    );
    expect(t3.output).toMatchObject({ round: 2, current: "wren", turns: 3 });
  });
  it("skips who left; join puts a newcomer after someone; leaving the last ends the turns", () => {
    let s = step(
      ok(decideFightLeave({ id: "tam", reason: "fled" }, world, ctx(s0))),
    );
    const t = ok(decideFightTurn({ note: null }, world, ctx(s)));
    expect(t.output).toMatchObject({ current: "bandit" });
    s = step(
      ok(decideFightJoin({ id: "tam", after: "wren" }, world, ctx(step(t)))),
    );
    expect(s.fight?.order.map((c) => [c.id, c.left === null])).toEqual([
      ["wren", true],
      ["tam", true],
      ["bandit", true],
    ]);
    // the bandit still has the turn after the join
    expect(s.fight?.order[s.fight.current]?.id).toBe("bandit");
    expect(
      code(decideFightJoin({ id: "tam", after: null }, world, ctx(s))),
    ).toBe("ALREADY_IN_FIGHT");
    expect(
      code(decideFightLeave({ id: "nobody", reason: null }, world, ctx(s))),
    ).toBe("NOT_IN_FIGHT");
    expect(
      code(decideFightJoin({ id: "bandit", after: "ghost" }, world, ctx(s))),
    ).toBe("ALREADY_IN_FIGHT");
  });
  it("end clears the fight and tallies the checks rolled during it", () => {
    const e = ok(
      decideFightEnd(
        {
          note: null,
          rolls: [
            { seq: 3, check: "struggle", band: "prevail", voided: false },
            { seq: 6, check: "struggle", band: "prevail", voided: false },
            { seq: 7, check: "struggle", band: "falter", voided: false },
            { seq: 8, check: "struggle", band: "trade", voided: true },
            { seq: 9, check: null, band: null, voided: false },
          ],
        },
        world,
        ctx(s0, 10),
      ),
    );
    expect(step(e).fight).toBeNull();
    expect(e.output).toMatchObject({
      tally: { checks: 2, bands: { prevail: 1, falter: 1 } },
    });
    expect(e.summary).toMatch(/2 checks: 1 prevail, 1 falter/);
  });
  it("every fight command but start needs a running fight (NO_FIGHT)", () => {
    const none = ctx(defaultEngine);
    expect(code(decideFightTurn({ note: null }, world, none))).toBe("NO_FIGHT");
    expect(
      code(decideFightJoin({ id: "wren", after: null }, world, none)),
    ).toBe("NO_FIGHT");
    expect(
      code(decideFightLeave({ id: "wren", reason: null }, world, none)),
    ).toBe("NO_FIGHT");
    expect(code(decideFightEnd({ note: null, rolls: [] }, world, none))).toBe(
      "NO_FIGHT",
    );
  });
  it("turns always land on someone still in the fight (property)", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.constant({ op: "turn" as const }),
            fc.record({
              op: fc.constant("leave" as const),
              id: fc.constantFrom("wren", "tam", "bandit"),
            }),
            fc.record({
              op: fc.constant("join" as const),
              id: fc.constantFrom("wren", "tam", "bandit"),
            }),
          ),
          { maxLength: 30 },
        ),
        (ops) => {
          let s: EngineState = s0;
          let round = 1;
          for (const o of ops) {
            const r =
              o.op === "turn"
                ? decideFightTurn({ note: null }, world, ctx(s))
                : o.op === "leave"
                  ? decideFightLeave({ id: o.id, reason: null }, world, ctx(s))
                  : decideFightJoin({ id: o.id, after: null }, world, ctx(s));
            if (isRefusal(r)) continue;
            s = r.state as EngineState;
            const f = s.fight as Fight;
            expect(f.round).toBeGreaterThanOrEqual(round);
            round = f.round;
            if (o.op === "turn") expect(f.order[f.current]?.left).toBeNull();
          }
        },
      ),
    );
  });
});

describe("tally (ported from encounterTally)", () => {
  it("counts each band, and plain checks apart", () => {
    const t = tally([
      { band: "success" },
      { band: "setback" },
      { band: "success" },
      { band: null },
    ]);
    expect(t).toEqual({
      checks: 4,
      bands: { success: 2, setback: 1 },
      plain: 1,
    });
    expect(tallyText(t)).toBe(
      "4 checks: 2 success, 1 setback, 1 without a band",
    );
    expect(tallyText(tally([]))).toBe("no checks");
  });
});

describe("review m2 r3 F1: the fight state keeps the initiative's secret-stat provenance", () => {
  const fight = (secretInit?: unknown) => ({
    clock: 0,
    fight: {
      started: 1,
      startedAt: 0,
      round: 1,
      current: 0,
      turns: 0,
      order: [
        {
          id: "wren",
          init: 9733,
          left: null,
          ...(secretInit === undefined ? {} : { secretInit }),
        },
      ],
    },
  });
  it("parses the flag, keeps it through join, and refuses another value", async () => {
    const { parseEngine, engineFields } = await import("../src/state.ts");
    const { joinFight, leaveFight } = await import("../src/fight/tracker.ts");
    const e = parseEngine(fight(true));
    expect(e?.fight?.order[0]?.secretInit).toBe(true);
    // A canonical round trip.
    expect(
      parseEngine(JSON.parse(JSON.stringify(engineFields(e as EngineState)))),
    ).toEqual(e);
    const back = joinFight(
      leaveFight(e?.fight as Fight, "wren", null),
      "wren",
      null,
    );
    expect(back.order[0]?.secretInit).toBe(true);
    expect(parseEngine(fight())?.fight?.order[0]).not.toHaveProperty(
      "secretInit",
    );
    expect(parseEngine(fight(false))).toBeNull();
    expect(parseEngine(fight("yes"))).toBeNull();
  });
});
