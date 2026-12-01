// M14 part 2: downtime decided in core. One plan runs the clock for whole periods, rolls each
// period's check for each one doing it, and pays the cost; every refusal draws no die.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  decideDowntime,
  MAX_DOWNTIME_PERIODS,
} from "../src/commands/downtime.ts";
import type { RuleLookup } from "../src/commands/roll.ts";
import { isRefusal } from "../src/errors.ts";
import type { Rng } from "../src/rng.ts";
import { parseActivity } from "../src/rules/activity.ts";
import { approveRuleText, parseRuleFile, ruleHash } from "../src/rules/rule.ts";
import type { CommitContext, Entity } from "../src/world.ts";
import { lcgRng } from "./helpers.ts";

const RULE = approveRuleText(
  "---\nbardo: rule\nid: practice\nstatus: draft\nroll: 2d6+GRIT\nbands:\n  - 9+: good\n  - -8: poor\n---\n\n# Practice\n",
);
const parsed = parseRuleFile(RULE);
const lookup = { text: RULE, parse: parsed } as RuleLookup;
const activity = (every: string, cost = "  - self coin -1\n") =>
  `---\nbardo: activity\nid: drill\ncheck: practice\nevery: ${every}\ncost:\n${cost}results:\n  - good: self skill +1\n  - poor: self gains tired for 1d\n---\n`;

const person = (id: string, coin: number): Entity => ({
  path: `characters/${id}.md`,
  header: {
    kind: "character",
    id,
    name: id.toUpperCase(),
    at: "yard",
    exits: [],
    facts: { grit: 1 },
    counters: { coin, skill: 0 },
    conditions: [],
    managed: {},
    secret: {},
    extra: [],
  },
  body: "",
});
const yard: Entity = {
  path: "places/yard.md",
  header: {
    ...person("yard", 0).header,
    kind: "place",
    at: null,
    counters: {},
    facts: {},
  },
  body: "",
};
const world = (every: string, coin: number) => ({
  config: {
    bardo: 2 as const,
    name: "T",
    party: ["ana", "bo"],
    modules: ["downtime"],
    dice: null,
    style: { tone: null, narration: null },
  },
  entities: new Map([
    ["ana", person("ana", coin)],
    ["bo", person("bo", coin)],
    ["yard", yard],
  ]),
  calendar: null,
  knowledge: (holder: string) => ({
    path: `knowledge/${holder}.md`,
    holder,
    text: null,
    claims: [],
  }),
  session: null,
  activity: () => ({ text: activity(every) }),
  rule: () => lookup,
  recorded: new Set([`practice:${ruleHash(RULE)}`]),
  combatOn: false,
});
const ctx: CommitContext = {
  seq: 4,
  ts: "2026-11-26T00:00:00.000Z",
  today: "2026-11-26",
  minute: 600,
};
const counting = (inner: Rng) => {
  let n = 0;
  return {
    rng: {
      int: (m: number) => {
        n++;
        return inner.int(m);
      },
    } as Rng,
    draws: () => n,
  };
};

describe("the activity file", () => {
  it("reads its check, period, costs and results, and refuses what it cannot pay from", () => {
    const p = parseActivity(activity("week"));
    expect(p.ok && p.rule).toMatchObject({
      id: "drill",
      check: "practice",
      every: "week",
    });
    expect(parseActivity(activity("month")).ok).toBe(false);
    const inResults = parseActivity(activity("day", "  - self skill -1\n"));
    expect(!inResults.ok && inResults.issue).toBe("COST_IN_RESULTS");
    const purse = parseActivity(activity("day", "  - purse -3\n"));
    expect(purse.ok && purse.rule.costs).toEqual([
      { kind: "purse", amount: 3 },
    ]);
    expect(parseActivity(activity("day", "  - self coin +1\n")).ok).toBe(false);
  });
});

describe("decideDowntime", () => {
  it("runs the clock whole periods and rolls each one's check once a period (property)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("day", "week"),
        fc.integer({ min: 1, max: MAX_DOWNTIME_PERIODS }),
        fc.boolean(),
        fc.integer({ min: 1, max: 1e6 }),
        (every, asked, both, seed) => {
          // a downtime runs at most 100 days, as time advance does: 14 weeks
          const periods = every === "week" ? Math.min(asked, 14) : asked;
          const days = every === "week" ? periods * 7 : periods;
          const w = world(every, 1000);
          const p = decideDowntime(
            {
              who: "ana",
              with: both ? ["bo"] : [],
              activity: "drill",
              duration: `${days}d`,
              reason: null,
            },
            w,
            ctx,
            lcgRng(seed),
          );
          if (isRefusal(p)) throw new Error(`${p.code}: ${p.message}`);
          const doers = both ? 2 : 1;
          expect(p.state?.clock).toBe(600 + days * 1440);
          expect(p.rolls.filter((r) => r.check === "practice")).toHaveLength(
            periods * doers,
          );
          expect(p.output.periods).toHaveLength(periods * doers);
          const coin = p.output.periods
            .flatMap((x) => x.applied)
            .filter((a) => a.kind === "counter" && a.counter === "coin");
          expect(coin).toHaveLength(periods * doers);
          expect(new Set(p.rolls.map((r) => r.id)).size).toBe(p.rolls.length);
        },
      ),
      { numRuns: 120 },
    );
  });

  it("refuses before the first die: a part period, too many, a cost it cannot pay (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 40 }),
        fc.integer({ min: 0, max: 40 }),
        (days, coin) => {
          const c = counting(lcgRng(days * 7 + coin));
          const p = decideDowntime(
            {
              who: "ana",
              with: [],
              activity: "drill",
              duration: `${days}d`,
              reason: null,
            },
            world("day", coin),
            ctx,
            c.rng,
          );
          const fine =
            days >= 1 && days <= MAX_DOWNTIME_PERIODS && coin >= days;
          expect(isRefusal(p)).toBe(!fine);
          if (isRefusal(p)) expect(c.draws()).toBe(0);
        },
      ),
      { numRuns: 200 },
    );
  });
});
