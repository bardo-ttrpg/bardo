// A rule may state what each outcome does (ADR 0005): counter changes, conditions and a cost.
// Bardo rolls and applies them in the check's own event; every refusal comes before any die.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import type { EffectWorld } from "../src/commands/effects.ts";
import type { Plan } from "../src/commands/plan.ts";
import {
  decideRoll,
  effectsView,
  effectsWarnings,
  type RollInput,
  type RollOutput,
  type RuleLookup,
} from "../src/commands/roll.ts";
import { decideRulesAdd, ruleShow } from "../src/commands/rules.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal } from "../src/errors.ts";
import type { Rng } from "../src/rng.ts";
import {
  actionText,
  type EffectAction,
  effectText,
  MAX_COSTS,
  parseAction,
  parseEffect,
} from "../src/rules/effects.ts";
import {
  approveRuleText,
  parseRuleFile,
  ruleApproval,
  ruleHash,
} from "../src/rules/rule.ts";
import { defaultEngine, type EngineState } from "../src/state.ts";
import { makeLens } from "../src/views/lens.ts";
import type { CommitContext, Entity } from "../src/world.ts";
import { lcgRng, written } from "./helpers.ts";

const ctx: CommitContext = {
  seq: 9,
  ts: "2026-11-23T10:00:00.000Z",
  today: "2026-11-23",
  minute: 0,
};

const person = (
  id: string,
  extra: string,
  kind = "character",
  at = "yard",
): Entity => {
  const { header, body } = parseEntityFile(
    `---\nbardo: ${kind}\nid: ${id}\nname: "${id[0]?.toUpperCase()}${id.slice(1)}"\nat: ${at}\n${extra}---\n`,
  );
  if (!header) throw new Error("no header");
  return {
    path: `${kind === "npc" ? "npcs" : "characters"}/${id}.md`,
    header,
    body,
  };
};

const ruleFile = (head: string, bands = "  - 15+: hit\n  - -14: miss\n") =>
  `---\nbardo: rule\nid: strike\nstatus: draft\nroll: d20+STR\ntie: stalemate\n${head}bands:\n${bands}`;

/** An approved rule's file: effects and the rest of its header as given. */
const approved = (head: string, effects: string, bands?: string) => {
  const text = approveRuleText(
    `${ruleFile(head, bands)}${effects ? `effects:\n${effects}` : ""}---\n\n# Strike\n`,
  );
  const p = parseRuleFile(text);
  if (!p.ok || !p.rule) throw new Error(`rule: ${p.ok ? "none" : p.issue}`);
  return {
    lookup: { text, parse: p } as RuleLookup,
    recorded: new Set([`strike:${ruleHash(text)}`]),
  };
};

/** An Rng that counts its draws. */
const counting = (inner: Rng) => {
  let n = 0;
  return {
    rng: {
      int: (k: number) => {
        n++;
        return inner.int(k);
      },
    } as Rng,
    draws: () => n,
  };
};

const ana = person("ana", "facts:\n  str: 3\ncounters:\n  ammo: 2\n  hp: 10\n");
const gob = person("gob", "counters:\n  hp: 7\n", "npc");
const far = person("far", "counters:\n  hp: 7\n", "npc", "road");

const worldOf = (
  rule: ReturnType<typeof approved>,
  extra: {
    roller?: Entity | null;
    opponent?: Entity | null;
    target?: Entity | null;
    engine?: EngineState;
    combatOn?: boolean;
    defeat?: { counter: string; atMost: number } | null;
  } = {},
) => {
  const entities = new Map(
    [
      extra.roller ?? ana,
      gob,
      far,
      ...(extra.opponent ? [extra.opponent] : []),
    ].map((e) => [e.header.id, e] as const),
  );
  // a place has no at:
  const yard = parseEntityFile(
    '---\nbardo: place\nid: yard\nname: "Yard"\n---\n',
  );
  const road = parseEntityFile(
    '---\nbardo: place\nid: road\nname: "Road"\n---\n',
  );
  entities.set("yard", {
    path: "places/yard.md",
    header: yard.header!,
    body: "",
  });
  entities.set("road", {
    path: "places/road.md",
    header: road.header!,
    body: "",
  });
  const effects: EffectWorld & {
    entities: ReadonlyMap<string, Entity>;
    calendar: null;
  } = {
    engine: extra.engine ?? defaultEngine,
    combatOn: extra.combatOn ?? true,
    defeat: extra.defeat ?? null,
    minutesPerDay: 1440,
    entities,
    calendar: null,
  };
  return {
    roller: extra.roller === undefined ? ana : extra.roller,
    opponent: extra.opponent ?? null,
    target: extra.target ?? null,
    rule: () => rule.lookup,
    recorded: rule.recorded,
    effects,
  };
};

const input = (over: Partial<RollInput> = {}): RollInput => ({
  expr: null,
  who: "ana",
  reason: "a swing",
  check: "strike",
  ...over,
});

const ok = (r: unknown): Plan<RollOutput> => {
  if (isRefusal(r)) throw new Error(`${r.code}: ${r.message}`);
  return r as Plan<RollOutput>;
};
const counterIn = (p: Plan, path: string, name: string) => {
  const w = p.changes.find((c) => c.path === path);
  return parseEntityFile(written(w)).header?.counters[name];
};

describe("the effect syntax", () => {
  it("reads and writes each form", () => {
    for (const t of [
      "hit: target hp -1d8+STR",
      "hit: target hp -3",
      "hit: self hp +2",
      "miss: self hp =0",
      "strong hit: target gains bleeding for 2r",
      "hit: target gains hidden for 1d4h",
      "hit: target gains prone",
      "miss: self loses hidden",
      "cost: self ammo -1",
    ]) {
      const e = parseEffect(t);
      expect(typeof e === "string" ? e : effectText(e)).toBe(t);
    }
  });
  it("refuses what is not an effect", () => {
    for (const t of [
      "hit target hp -1",
      "hit: someone hp -1",
      "hit: target HP -1",
      "hit: target hp 3",
      "hit: target hp *2",
      "hit: target hp -1d0",
      "hit: target hp =1d6",
      "hit: target gains Bleeding",
      "hit: target gains bleeding for 0r",
      "hit: target gains bleeding for 101r",
      "hit: target gains bleeding 2r",
      "hit: target loses prone for 1r",
      "hit: target check -1",
      ": target hp -1",
      `hit: target hp -${"1".repeat(120)}`,
    ])
      expect(parseEffect(t)).toBe("BAD_EFFECT");
    for (const t of [
      "cost: self ammo -1d4",
      "cost: target ammo -1",
      "cost: self ammo +1",
      "cost: self gains tired",
    ])
      expect(parseEffect(t)).toBe("BAD_COST");
  });
  it("round-trips any effect it can write (property)", () => {
    const name = fc.stringMatching(/^[a-z][a-z0-9_-]{0,10}$/);
    const action: fc.Arbitrary<EffectAction> = fc.oneof(
      fc.record({
        kind: fc.constant("counter" as const),
        who: fc.constantFrom("self" as const, "target" as const),
        counter: name.filter((n) => !/^(check|status|time|rule)/.test(n)),
        change: fc.oneof(
          fc.record({
            kind: fc.constant("set" as const),
            value: fc.nat(1000),
          }),
          fc.record({
            kind: fc.constant("by" as const),
            sign: fc.constantFrom(1 as const, -1 as const),
            amount: fc.nat(1000),
          }),
        ),
      }),
      fc.record({
        kind: fc.constant("condition" as const),
        who: fc.constantFrom("self" as const, "target" as const),
        op: fc.constant("add" as const),
        condition: name,
        duration: fc.oneof(
          fc.constant(null),
          fc.record({
            kind: fc.constant("rounds" as const),
            rounds: fc.integer({ min: 1, max: 100 }),
          }),
          fc.constantFrom(
            { kind: "clock" as const, text: "10m" },
            { kind: "clock" as const, text: "3d" },
          ),
        ),
      }),
    );
    fc.assert(
      fc.property(action, (a) => {
        expect(parseAction(actionText(a))).toEqual(a);
      }),
      { numRuns: 500 },
    );
    for (const t of ["target hp -2d6+STR", "self hp +1d4!", "target hp -4dF"]) {
      const a = parseAction(t);
      expect(a && actionText(a)).toBe(t);
    }
  });
});

describe("a rule's effects and modifiers in its file", () => {
  it("are read from effects: and modifiers:, and written back the same", () => {
    const text = `${ruleFile("modifiers: -2..+2\n")}effects:\n  - cost: self ammo -1\n  - hit: target hp -1d8+STR\n  - miss: self gains off-balance for 1r\n---\n\n# Strike\n`;
    const p = parseRuleFile(text);
    expect(p.ok && p.rule?.modifiers).toEqual({ min: -2, max: 2 });
    expect(p.ok && p.rule?.effects.map(effectText)).toEqual([
      "cost: self ammo -1",
      "hit: target hp -1d8+STR",
      "miss: self gains off-balance for 1r",
    ]);
    const add = decideRulesAdd(
      {
        id: "strike",
        roll: "d20+STR",
        bands: ["15+:hit", "-14:miss"],
        tie: "stalemate",
        text: null,
        effects: [
          "cost: self ammo -1",
          "hit: target hp -1d8+STR",
          "miss: self gains off-balance for 1r",
        ],
        modifiers: "-2..+2",
      },
      { exists: false },
      ctx,
    );
    if (isRefusal(add)) throw new Error(add.message);
    const again = parseRuleFile(written(add.changes[0]));
    expect(again.ok && again.rule?.effects).toEqual(p.ok && p.rule?.effects);
    expect(again.ok && again.rule?.modifiers).toEqual({ min: -2, max: 2 });
    expect(add.output.effects).toEqual([
      "cost: self ammo -1",
      "hit: target hp -1d8+STR",
      "miss: self gains off-balance for 1r",
    ]);
    expect(add.output.modifiers).toBe("-2..+2");
  });
  it("names only the rule's bands, within the caps, and says which line is wrong", () => {
    const issue = (effects: string, head = "", bands?: string) => {
      const p = parseRuleFile(
        `${ruleFile(head, bands)}effects:\n${effects}---\n`,
      );
      return p.ok ? "OK" : `${p.issue}${p.line ? `@${p.line}` : ""}`;
    };
    expect(issue("  - hit: target hp -1\n")).toBe("OK");
    expect(issue("  - graze: target hp -1\n")).toBe("EFFECT_BAND@11");
    expect(issue("  - hit: target hp *1\n")).toBe("BAD_EFFECT@11");
    expect(issue("  - cost: self ammo -1d4\n")).toBe("BAD_COST@11");
    expect(issue("  - hit: target hp -1\n".repeat(25))).toBe(
      "TOO_MANY_EFFECTS",
    );
    expect(issue("  - cost: self ammo -1\n".repeat(5))).toBe(
      "TOO_MANY_EFFECTS",
    );
    expect(
      issue("  - cost: target hp -1\n", "", "  - 15+: cost\n  - -14: miss\n"),
    ).toBe("BAD_COST@11");
    expect(
      issue("  - miss: target hp -1\n", "", "  - 15+: cost\n  - -14: miss\n"),
    ).toBe("EFFECT_BAND");
    expect(issue("", "modifiers: +2..+4\n")).toBe("BAD_MODIFIERS@7");
    expect(
      parseRuleFile(
        `---\nbardo: rule\nid: strike\nroll: 1d20\nmodifiers: -2..+2\nbands:\n  - 15-20: hit\n  - 1-14: miss\n---\n`,
      ),
    ).toMatchObject({ ok: false, issue: "BANDS_DO_NOT_COVER_RANGE" });
    expect(
      parseRuleFile(
        `---\nbardo: rule\nid: strike\nroll: 1d20\neffects:\n  - hit: target hp -1\n---\n`,
      ),
    ).toMatchObject({ ok: false, issue: "EFFECT_BAND" });
    expect(
      parseRuleFile(
        `---\nbardo: rule\nid: strike\nroll: 1d20\neffects:\n  - cost: self ammo -1\n---\n`,
      ).ok,
    ).toBe(true);
  });
  it("are part of the approval: changing an effect or the range needs approval again", () => {
    const { lookup, recorded } = approved(
      "modifiers: -2..+2\n",
      "  - hit: target hp -1d8\n",
    );
    const p = lookup?.parse;
    if (!p?.ok || !p.rule || !lookup) throw new Error("no rule");
    expect(ruleApproval(p.rule, lookup.text, recorded)).toBe("approved");
    for (const edited of [
      lookup.text.replace("-1d8", "-2d8"),
      lookup.text.replace("-2..+2", "-3..+3"),
      lookup.text.replace("  - hit: target hp -1d8\n", ""),
    ]) {
      const q = parseRuleFile(edited);
      if (!q.ok || !q.rule) throw new Error("no rule");
      expect(ruleApproval(q.rule, edited, recorded)).toBe("changed");
    }
  });
  it("are shown by rules show, in the party and GM views alike", () => {
    const { lookup, recorded } = approved(
      "modifiers: -2..+2\n",
      "  - cost: self ammo -1\n  - hit: target hp -1d8\n",
    );
    for (const gm of [false, true]) {
      const s = ruleShow("strike", lookup, recorded, gm);
      if (isRefusal(s)) throw new Error(s.message);
      expect(s.effects).toEqual(["cost: self ammo -1", "hit: target hp -1d8"]);
      expect(s.modifiers).toBe("-2..+2");
    }
    const plain = approved("", "");
    const s = ruleShow("strike", plain.lookup, plain.recorded, false);
    expect(isRefusal(s) ? s : "effects" in s).toBe(false);
  });
});

describe("rolling a check with effects", () => {
  const rule = approved(
    "",
    "  - cost: self ammo -1\n  - hit: target hp -1d8+STR\n  - hit: target gains bleeding for 10m\n  - miss: self gains off-balance\n",
  );
  it("applies the band's effects in the check's event and logs their dice with it", () => {
    // d20 face 20 (index 19) -> 23: hit; d8 face 4 (index 3) -> 4 + 3 = 7
    const rng = {
      int: (
        (q: number[]) => () =>
          q.shift() ?? 0
      )([19, 3]),
    };
    const p = ok(
      decideRoll(
        input({ target: "gob" }),
        worldOf(rule, { target: gob }),
        ctx,
        rng,
      ),
    );
    expect(p.rolls.map((r) => r.id)).toEqual(["r-9", "r-9-2"]);
    expect(p.rolls[1]).toMatchObject({
      expr: "1d8+STR",
      total: 7,
      check: "strike",
      effect: "hit: target hp -1d8+STR",
      who: "ana",
    });
    expect(counterIn(p, "npcs/gob.md", "hp")).toBe(0);
    expect(counterIn(p, "characters/ana.md", "ammo")).toBe(1);
    expect(
      parseEntityFile(written(p.changes.find((c) => c.path === "npcs/gob.md")))
        .header?.conditions,
    ).toEqual(["bleeding"]);
    expect(p.state?.timers).toEqual([
      { holder: "gob", condition: "bleeding", minute: 10 },
    ]);
    expect(p.summary).toContain("Gob hp 7 to 0 (1d8+STR = 7)");
    expect(p.summary).toContain("Ana ammo 2 to 1");
    const fx = "effects" in p.output ? p.output.effects : undefined;
    // the warning follows the view: the GM's sees Gob reach 0
    expect(
      fx &&
        effectsWarnings(
          effectsView(
            fx,
            makeLens(
              { kind: "gm" },
              { config: defaultConfig("T"), entities: new Map(), claims: [] },
            ),
          ),
        ).map((w) => w.code),
    ).toEqual(["COUNTER_AT_ZERO"]);
    expect(fx?.band).toBe("hit");
    expect(fx?.applied.map((a) => a.band)).toEqual(["cost", "hit", "hit"]);
  });
  it("applies the miss band's effects and still pays the cost", () => {
    const rng = { int: () => 0 }; // d20 face 1 -> 4: miss
    const p = ok(
      decideRoll(
        input({ target: "gob" }),
        worldOf(rule, { target: gob }),
        ctx,
        rng,
      ),
    );
    expect(p.rolls).toHaveLength(1);
    expect(counterIn(p, "characters/ana.md", "ammo")).toBe(1);
    expect(
      parseEntityFile(
        written(p.changes.find((c) => c.path === "characters/ana.md")),
      ).header?.conditions,
    ).toEqual(["off-balance"]);
    expect(p.changes.some((c) => c.path === "npcs/gob.md")).toBe(false);
  });
  it("refuses before any die: no target, an unpaid cost, a target elsewhere, a missing counter", () => {
    const cases: [Partial<RollInput>, Parameters<typeof worldOf>[1], string][] =
      [
        [{}, {}, "TARGET_REQUIRED"],
        [{ target: "far" }, { target: far }, "NOT_TOGETHER"],
        [
          { target: "gob" },
          {
            target: gob,
            roller: person("ana", "facts:\n  str: 3\ncounters:\n  ammo: 0\n"),
          },
          "COST_UNPAID",
        ],
        [
          { target: "gob" },
          { target: gob, roller: person("ana", "facts:\n  str: 3\n") },
          "COST_UNPAID",
        ],
        [
          { target: "ana", who: "gob" },
          {
            target: ana,
            roller: person("gob", "counters:\n  ammo: 3\n", "npc"),
          },
          "UNKNOWN_STAT",
        ],
        [
          { target: "gob", who: null },
          { roller: null, target: gob },
          "STAT_NEEDS_WHO",
        ],
        [
          { target: "ana", who: "gob" },
          {
            target: person("ana", ""),
            roller: person(
              "gob",
              "facts:\n  str: 1\ncounters:\n  ammo: 3\n",
              "npc",
            ),
          },
          "UNKNOWN_COUNTER",
        ],
        [
          { target: "yard" },
          { target: worldOf(rule).effects.entities.get("yard") ?? null },
          "USAGE",
        ],
      ];
    for (const [over, extra, code] of cases) {
      const c = counting({ int: () => 0 });
      const r = decideRoll(input(over), worldOf(rule, extra), ctx, c.rng);
      expect(isRefusal(r) ? r.code : "OK").toBe(code);
      expect(c.draws()).toBe(0);
    }
  });
  it("reaches a target elsewhere only with --force and a reason", () => {
    const rng = { int: () => 0 };
    const r = decideRoll(
      input({ target: "far", force: true, reason: null }),
      worldOf(rule, { target: far }),
      ctx,
      rng,
    );
    expect(isRefusal(r) && r.code).toBe("REASON_REQUIRED");
    const p = ok(
      decideRoll(
        input({ target: "far", force: true }),
        worldOf(rule, { target: far }),
        ctx,
        rng,
      ),
    );
    expect(p.data.forced).toBe(true);
  });
  it("refuses round durations outside a fight or with combat off, before any die", () => {
    const r = approved("", "  - hit: target gains stunned for 1r\n");
    for (const [extra, code] of [
      [{ target: gob }, "NO_FIGHT"],
      [{ target: gob, combatOn: false }, "MODULE_OFF"],
    ] as const) {
      const c = counting({ int: () => 0 });
      const out = decideRoll(
        input({ target: "gob" }),
        worldOf(r, extra),
        ctx,
        c.rng,
      );
      expect(isRefusal(out) ? out.code : "OK").toBe(code);
      expect(c.draws()).toBe(0);
    }
  });
  it("takes a target its effects defeat out of the running fight, in the same event", () => {
    const engine: EngineState = {
      ...defaultEngine,
      fight: {
        started: 1,
        startedAt: 0,
        round: 1,
        current: 0,
        turns: 0,
        order: [
          { id: "ana", init: null, left: null, side: "a" },
          { id: "gob", init: null, left: null, side: "b" },
        ],
      },
    };
    const q = [19, 7]; // a hit, and 8 + 3 damage: gob's 7 hp to -4
    const p = ok(
      decideRoll(
        input({ target: "gob" }),
        worldOf(rule, {
          target: gob,
          engine,
          defeat: { counter: "hp", atMost: 0 },
        }),
        ctx,
        { int: () => q.shift() ?? 0 },
      ),
    );
    const fx = "effects" in p.output ? p.output.effects : undefined;
    expect(fx?.defeated).toEqual(["gob"]);
    expect(p.state?.fight?.order[1]?.left).toEqual({ reason: "defeated" });
    expect(
      parseEntityFile(written(p.changes.find((c) => c.path === "npcs/gob.md")))
        .header?.conditions,
    ).toEqual(["bleeding", "defeated"]);
    expect(p.summary).toContain("Gob is defeated and out of the fight");
    expect(p.warnings.map((w) => w.code)).toContain("ONE_SIDE_LEFT");
  });
  it("leaves a rule without effects exactly as before: no changes, no state", () => {
    const plain = approved("", "");
    const p = ok(decideRoll(input(), worldOf(plain), ctx, { int: () => 0 }));
    expect(p.changes).toEqual([]);
    expect(p.state).toBeUndefined();
    expect("effects" in p.output).toBe(false);
    expect(p.data.rolls).toBeUndefined();
  });
  it("either refuses with no die rolled, or logs every die it rolled (property)", () => {
    const effectLine = fc.constantFrom(
      "  - cost: self ammo -1\n",
      "  - hit: target hp -1d8+STR\n",
      "  - hit: target hp -2d6!\n",
      "  - hit: target hp -999999\n",
      "  - hit: target mana -1d4\n",
      "  - miss: self hp -1d4+DEX\n",
      "  - hit: target gains bleeding for 2r\n",
      "  - miss: self gains off-balance for 10m\n",
      "  - hit: target loses hidden\n",
    );
    fc.assert(
      fc.property(
        fc
          .array(effectLine, { minLength: 1, maxLength: 6 })
          .filter(
            (ls) => ls.filter((l) => l.includes("cost:")).length <= MAX_COSTS,
          ),
        fc.integer({ min: 0, max: 3 }),
        fc.boolean(),
        fc.integer(),
        (lines, ammo, fighting, seed) => {
          const r = approved("", lines.join(""));
          const roller = person(
            "ana",
            `facts:\n  str: 3\ncounters:\n  ammo: ${ammo}\n  hp: 10\n`,
          );
          const engine: EngineState = fighting
            ? {
                ...defaultEngine,
                fight: {
                  started: 1,
                  startedAt: 0,
                  round: 1,
                  current: 0,
                  turns: 0,
                  order: [],
                },
              }
            : defaultEngine;
          const c = counting(lcgRng(seed));
          const out = decideRoll(
            input({ target: "gob" }),
            worldOf(r, { roller, target: gob, engine }),
            ctx,
            c.rng,
          );
          if (isRefusal(out)) {
            expect(c.draws()).toBe(0);
            return;
          }
          const faces = out.rolls
            .flatMap((d) => d.terms)
            .reduce((n, t) => n + (t.kind === "dice" ? t.dice.length : 0), 0);
          expect(faces).toBe(c.draws());
        },
      ),
      { numRuns: 400 },
    );
  });
});

describe("an opposed check with effects", () => {
  const rule = approved("", "  - hit: target hp -2\n  - cost: self ammo -1\n");
  const bob = person(
    "bob",
    "facts:\n  str: 0\ncounters:\n  hp: 5\n  ammo: 1\n",
  );
  it("applies the winner's band, with the winner as self and the loser as target", () => {
    // attacker d20 1 -> 4 (miss), defender d20 20 -> 20 (hit): bob wins, ana loses 2 hp
    const q = [0, 19];
    const p = ok(
      decideRoll(input({ vs: "bob" }), worldOf(rule, { opponent: bob }), ctx, {
        int: () => q.shift() ?? 0,
      }),
    );
    expect(counterIn(p, "characters/ana.md", "hp")).toBe(8);
    // the cost is the roller's, whoever wins
    expect(counterIn(p, "characters/ana.md", "ammo")).toBe(1);
    expect(p.changes.some((c) => c.path === "characters/bob.md")).toBe(false);
  });
  it("applies only the cost on a stalemate", () => {
    const same = person("bob", "facts:\n  str: 3\ncounters:\n  hp: 5\n");
    const p = ok(
      decideRoll(input({ vs: "bob" }), worldOf(rule, { opponent: same }), ctx, {
        int: () => 19,
      }),
    );
    expect(p.data.winner).toBe("stalemate");
    const fx = "effects" in p.output ? p.output.effects : undefined;
    expect(fx?.band).toBeNull();
    expect(fx?.applied.map((a) => a.band)).toEqual(["cost"]);
    expect(p.changes.map((c) => c.path)).toEqual(["characters/ana.md"]);
  });
  it("lands target effects on --target instead of the loser when it is given", () => {
    const q = [19, 0];
    const p = ok(
      decideRoll(
        input({ vs: "bob", target: "gob" }),
        worldOf(rule, { opponent: bob, target: gob }),
        ctx,
        { int: () => q.shift() ?? 0 },
      ),
    );
    expect(counterIn(p, "npcs/gob.md", "hp")).toBe(5);
    expect(p.changes.some((c) => c.path === "characters/bob.md")).toBe(false);
  });
});

describe("situational modifiers", () => {
  const rule = approved(
    "modifiers: -2..+2\n",
    "",
    "  - 15+: hit\n  - -14: miss\n",
  );
  it("add to the total, are logged with the roll and need a reason", () => {
    // d20 face 10 -> 13, +2 -> 15: hit
    const p = ok(
      decideRoll(
        input({ mod: "+2", modReason: "high ground" }),
        worldOf(rule),
        ctx,
        { int: () => 9 },
      ),
    );
    expect(p.rolls[0]).toMatchObject({
      total: 15,
      band: "hit",
      mod: 2,
      modReason: "high ground",
    });
    expect(p.data).toMatchObject({
      mod: 2,
      modReason: "high ground",
      band: "hit",
    });
    expect(p.summary).toContain("(+2 high ground)");
  });
  it("are refused before any die outside the range, without a reason, or on a rule without them", () => {
    const plain = approved("", "");
    const cases: [Partial<RollInput>, ReturnType<typeof approved>, string][] = [
      [{ mod: "+3", modReason: "x" }, rule, "BAD_MODIFIER"],
      [{ mod: "-3", modReason: "x" }, rule, "BAD_MODIFIER"],
      [{ mod: "+1" }, rule, "REASON_REQUIRED"],
      [{ mod: "two", modReason: "x" }, rule, "BAD_MODIFIER"],
      [{ mod: "+1", modReason: "x" }, plain, "BAD_MODIFIER"],
      [{ modReason: "x" }, rule, "USAGE"],
      [{ check: null, expr: "1d6", mod: "+1", modReason: "x" }, rule, "USAGE"],
    ];
    for (const [over, r, code] of cases) {
      const c = counting({ int: () => 0 });
      const out = decideRoll(input(over), worldOf(r), ctx, c.rng);
      expect(isRefusal(out) ? out.code : "OK").toBe(code);
      expect(c.draws()).toBe(0);
    }
  });
});
