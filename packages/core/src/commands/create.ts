/**
 * Character creation by the campaign's creation rule (rules/growth.ts): Bardo rolls each rolled
 * stat (logged dice) or checks the point buy, and makes the party character as `bardo add
 * character` would, in one event. When the rule lets the player place the rolled values, a
 * second `create <id> --assign` moves them among the rolled stats, and nothing else.
 */

import { parseExpr, rollExpr } from "../dice/expr.ts";
import type { Scalar } from "../entity/entityFile.ts";
import { serializeEntityFile } from "../entity/entityFile.ts";
import { type Refusal, refuse } from "../errors.ts";
import { type EventLine, undoneSeqs } from "../log/events.ts";
import { changeText, type FactChange } from "../log/factChanges.ts";
import type { Rng } from "../rng.ts";
import { type CreationRule, costOf } from "../rules/growth.ts";
import { presentAt } from "../world/perception.ts";
import type { CommitContext } from "../world.ts";
import { type AddWorld, decideAdd } from "./add.ts";
import { type Plan, plan, type RollDraft } from "./plan.ts";
import { type Beliefs, believedAt } from "./set.ts";
import { rollIdFor } from "./stats.ts";

/** One stat as creation made it: its value, and the roll that made it (a rolled stat's). */
export interface MadeStat {
  readonly name: string;
  readonly value: number;
  readonly roll?: string;
  readonly expr?: string;
  /** What it cost, for a bought stat. */
  readonly cost?: number;
}

export interface CreateOutput {
  readonly id: string;
  readonly name: string;
  readonly rule: string;
  readonly madeStats: readonly MadeStat[];
  /** The points the buy spent, of the rule's budget. */
  readonly pointsSpent: number | null;
  readonly pointsBudget: number | null;
  /** The player may place the rolled values among the rolled stats (bardo create <id> --assign). */
  readonly placeable: boolean;
}

const noRule = () =>
  refuse(
    "NO_CREATION_RULE",
    "This campaign has no creation rule to make a character by.",
    "Write one from the player's rulebook, in your own words (rules/<id>.md with bardo: creation; the guide's \"Character creation by rule\" shows the format), then bardo check --accept. Or make the character by hand: bardo add character.",
  );

/** `stat=value` pairs, each a number, each stat once. */
function assignments(list: readonly string[]): Map<string, number> | Refusal {
  const out = new Map<string, number>();
  for (const raw of list.flatMap((s) => s.split(","))) {
    const m = /^\s*([a-z][a-z0-9_.-]{0,79})\s*=\s*(-?\d{1,6})\s*$/.exec(raw);
    if (!m)
      return refuse(
        "USAGE",
        `--assign takes stat=value, such as grit=2 (got “${raw.trim()}”).`,
      );
    const k = m[1] ?? "";
    if (out.has(k)) return refuse("USAGE", `${k} is assigned twice.`);
    out.set(k, Number(m[2]));
  }
  return out;
}

export function decideCreate(
  input: {
    readonly id: string;
    readonly name: string;
    readonly at?: string | undefined;
    readonly text?: string | undefined;
    readonly assign: readonly string[];
  },
  world: AddWorld & { readonly rule: CreationRule | null },
  ctx: CommitContext,
  rng: Rng,
): Plan<CreateOutput> | Refusal {
  const rule = world.rule;
  if (rule === null) return noRule();
  const given = assignments(input.assign);
  if ("_tag" in given) return given;
  for (const k of given.keys()) {
    const s = rule.stats.find((x) => x.name === k);
    if (s === undefined)
      return refuse(
        "USAGE",
        `The rule ${rule.id} makes no stat “${k}”: it makes ${rule.stats.map((x) => x.name).join(", ")}.`,
      );
    if (s.kind === "roll")
      return refuse(
        "USAGE",
        `${k} is rolled, not bought: Bardo rolls it.${rule.assign ? ` The player places the rolled values after the roll: bardo create ${input.id} --assign ${k}=<value>.` : ""}`,
      );
  }
  const made: MadeStat[] = [];
  const rolls: RollDraft[] = [];
  let spent = 0;
  for (const s of rule.stats) {
    if (s.kind === "buy") {
      const v = given.get(s.name) ?? s.min;
      if (v < s.min || v > s.max)
        return refuse(
          "BAD_POINT_BUY",
          `${s.name} is bought from ${s.min} to ${s.max} (got ${v}).`,
        );
      const cost = costOf(rule, s, v);
      spent += cost;
      made.push({ name: s.name, value: v, cost });
      continue;
    }
    const p = parseExpr(s.roll);
    if (!p.ok) return refuse("BAD_DICE");
    const r = rollExpr(rng, p.expr, {});
    const id = rollIdFor(ctx.seq, rolls.length);
    rolls.push({
      id,
      expr: r.expr,
      who: input.id,
      reason: `${rule.id}: ${s.name}`,
      check: null,
      terms: r.terms,
      total: r.total,
    });
    made.push({ name: s.name, value: r.total, roll: id, expr: r.expr });
  }
  if (rule.points !== null && spent > rule.points)
    return refuse(
      "BAD_POINT_BUY",
      `The buy costs ${spent} points, over the rule's ${rule.points}: ${made
        .filter((m) => m.cost !== undefined)
        .map((m) => `${m.name} ${m.value} (${m.cost})`)
        .join(", ")}.`,
    );
  const facts = {
    ...rule.facts,
    ...Object.fromEntries(made.map((m) => [m.name, m.value])),
  };
  const added = decideAdd(
    {
      kind: "character",
      name: input.name,
      id: input.id,
      at: input.at,
      text: input.text,
      facts: Object.entries(facts).map(([k, v]) => `${k}=${String(v)}`),
      counters: Object.entries(rule.counters).map(([k, v]) => `${k}=${v}`),
    },
    world,
    ctx,
  );
  if ("_tag" in added) return added;
  const id = added.output.id;
  const statText = made
    .map((m) =>
      m.expr !== undefined
        ? `${m.name} ${m.expr} = ${m.value}`
        : `${m.name} ${m.value} (bought)`,
    )
    .join("; ");
  const counterText = Object.entries(rule.counters)
    .map(([k, v]) => `${k} ${v}`)
    .join("; ");
  const leftover =
    rule.points !== null && spent < rule.points
      ? [
          {
            code: "POINTS_LEFT",
            message: `The buy spent ${spent} of ${rule.points} points: ${rule.points - spent} left unspent.`,
          },
        ]
      : [];
  return plan({
    ...added,
    command: "create",
    summary: `${input.name} was made by the rule ${rule.id}: ${statText}${counterText ? `; ${counterText}` : ""}`,
    data: {
      action: "make",
      id,
      rule: rule.id,
      stats: made,
      ...(rule.assign ? { placeable: true } : {}),
    },
    rolls,
    output: {
      id,
      name: input.name,
      rule: rule.id,
      madeStats: made,
      pointsSpent: rule.points === null ? null : spent,
      pointsBudget: rule.points,
      placeable: rule.assign && made.some((m) => m.roll !== undefined),
    },
    warnings: [...added.warnings, ...leftover],
  });
}

/** The standing creation of `id`: the latest create of it that no undo took back. */
export function madeBy(
  events: readonly EventLine[],
  id: string,
): { readonly stats: readonly MadeStat[]; readonly placeable: boolean } | null {
  const undone = undoneSeqs(events);
  const e = events.findLast(
    (x) =>
      x.command === "create" &&
      x.data.action === "make" &&
      x.data.id === id &&
      x.undoes === null &&
      !undone.has(x.seq),
  );
  if (e === undefined || !Array.isArray(e.data.stats)) return null;
  const stats = e.data.stats.flatMap((s): MadeStat[] =>
    typeof s === "object" &&
    s !== null &&
    "name" in s &&
    "value" in s &&
    typeof s.name === "string" &&
    typeof s.value === "number"
      ? [
          {
            name: s.name,
            value: s.value,
            ...("roll" in s && typeof s.roll === "string"
              ? { roll: s.roll }
              : {}),
          },
        ]
      : [],
  );
  return { stats, placeable: e.data.placeable === true };
}

export interface PlaceOutput {
  readonly id: string;
  readonly name: string;
  readonly factChanges: readonly {
    readonly factKey: string;
    readonly factBefore: Scalar | null;
    readonly factAfter: Scalar | null;
  }[];
}

/**
 * The player places the rolled values: the rolled stats take the values named, and together they
 * hold exactly the values rolled. Only a character made by a rule that allows it.
 */
export function decidePlace(
  input: { readonly id: string; readonly assign: readonly string[] },
  world: {
    readonly entities: AddWorld["entities"];
    readonly events: readonly EventLine[];
    readonly party: readonly string[];
    readonly beliefs: Beliefs;
  },
  ctx: CommitContext,
): Plan<PlaceOutput> | Refusal {
  const e = world.entities.get(input.id);
  if (e === undefined)
    return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.id}”.`);
  const made = madeBy(world.events, input.id);
  const rolled = made?.stats.filter((s) => s.roll !== undefined) ?? [];
  if (made === null || !made.placeable || rolled.length === 0)
    return refuse(
      "NOT_PLACEABLE",
      `${e.header.name} was not made by a creation rule that lets the player place rolled values.`,
    );
  const given = assignments(input.assign);
  if ("_tag" in given) return given;
  if (given.size === 0)
    return refuse("USAGE", "Name where each value goes: --assign grit=12.");
  const now = new Map<string, number>();
  for (const s of rolled) {
    const v = e.header.facts[s.name];
    now.set(s.name, typeof v === "number" ? v : s.value);
  }
  for (const [k, v] of given) {
    if (!now.has(k))
      return refuse(
        "USAGE",
        `${k} is not a rolled stat: the rolled ones are ${rolled.map((s) => s.name).join(", ")}.`,
      );
    now.set(k, v);
  }
  const sorted = (xs: readonly number[]) => [...xs].sort((a, b) => a - b);
  const pool = sorted(rolled.map((s) => s.value));
  if (JSON.stringify(sorted([...now.values()])) !== JSON.stringify(pool))
    return refuse(
      "NOT_PLACEABLE",
      `The rolled values are ${pool.join(", ")}: each goes to one rolled stat, once.`,
      `Name them all, such as bardo create ${input.id} --assign ${rolled.map((s, i) => `${s.name}=${pool[i]}`).join(" --assign ")}.`,
    );
  const facts: Record<string, Scalar> = { ...e.header.facts };
  const changes: FactChange[] = [];
  for (const [k, v] of now) {
    const before = Object.hasOwn(facts, k) ? (facts[k] ?? null) : null;
    if (before === v) continue;
    facts[k] = v;
    changes.push({
      key: k,
      before,
      after: v,
      secret: false,
      believed: believedAt(
        input.id,
        k,
        world.party,
        world.beliefs,
        ctx.seq,
        before,
      ),
    });
  }
  const output: PlaceOutput = {
    id: input.id,
    name: e.header.name,
    factChanges: changes.map((c) => ({
      factKey: c.key,
      factBefore: c.before,
      factAfter: c.after,
    })),
  };
  if (changes.length === 0)
    return refuse("USAGE", "The values already stand where you named them.");
  const present = presentAt(e, world.entities, null, ctx.minute, world.party);
  return plan({
    command: "create",
    summary: `${e.header.name} placed the rolled values: ${changes.map((c) => changeText(c.key, c.before, c.after)).join("; ")}`,
    data: {
      action: "assign",
      id: input.id,
      name: e.header.name,
      changes,
      witnesses: present,
    },
    changes: [
      {
        path: e.path,
        content: serializeEntityFile({ ...e.header, facts }, e.body),
      },
    ],
    output,
  });
}
