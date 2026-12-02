/**
 * Experience and advancement by the campaign's advancement rule (rules/growth.ts). Experience is
 * a counter, so `xp` is a counter change and joins the belief machinery unchanged. `advance`
 * applies the next level when its threshold is met, as one event: its counters (the level, and
 * those the level gives) and its facts (stats, abilities), which the counter and fact rules show.
 */

import {
  type EntityHeader,
  MAX_ENTITY_FILE_BYTES,
  type Scalar,
  serializeEntityFile,
} from "../entity/entityFile.ts";
import { type Refusal, refuse } from "../errors.ts";
import type { FactChange } from "../log/factChanges.ts";
import { changeText } from "../log/factChanges.ts";
import { counterChangeWords, isSecretCounter } from "../log/heldText.ts";
import {
  ABILITY_PREFIX,
  type AdvancementRule,
  type Gain,
  type Level,
} from "../rules/growth.ts";
import { utf8Length } from "../text.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { presentAt } from "../world/perception.ts";
import type { CommitContext, Entity } from "../world.ts";
import { type CounterOutput, decideCounter, MAX_COUNTER } from "./counter.ts";
import { type Plan, plan, validLine } from "./plan.ts";
import { type Beliefs, believedAt } from "./set.ts";

export const MAX_XP_STEP = 1_000_000;

const noRule = () =>
  refuse(
    "NO_ADVANCEMENT_RULE",
    "This campaign has no advancement rule, so Bardo cannot tell experience or levels.",
    "Write one from the player's rulebook, in your own words: rules/<id>.md with bardo: advancement (the guide's \"Advancement\" shows the format), then bardo check --accept.",
  );

const isPerson = (e: Entity) =>
  e.header.kind === "character" || e.header.kind === "npc";

/** Experience added: a counter change of the rule's experience counter. */
export function decideXp(
  input: {
    readonly id: string;
    readonly amount: string;
    readonly reason: string | null;
  },
  world: Parameters<typeof decideCounter>[1] & {
    readonly rule: AdvancementRule | null;
  },
  ctx: CommitContext,
): Plan<CounterOutput> | Refusal {
  if (world.rule === null) return noRule();
  const e = world.entity;
  if (e === null)
    return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.id}”.`);
  if (!isPerson(e))
    return refuse(
      "NOT_A_CHARACTER",
      `“${input.id}” is a ${e.header.kind}: only characters and NPCs gain experience.`,
    );
  const n = /^\+?(\d{1,7})$/.exec(input.amount.trim());
  const amount = n ? Number(n[1]) : 0;
  if (amount < 1 || amount > MAX_XP_STEP)
    return refuse(
      "USAGE",
      `Experience is added as a whole number from 1 to ${MAX_XP_STEP.toLocaleString("en")}.`,
    );
  const name = world.rule.experience;
  const has = Object.hasOwn(e.header.counters, name);
  return decideCounter(
    {
      id: input.id,
      name,
      change: has ? `+${amount}` : `=${amount}`,
      reason: input.reason,
    },
    world,
    ctx,
  );
}

/** One counter an advance changed. */
export interface AdvanceCounter {
  readonly name: string;
  readonly before: number | null;
  readonly after: number;
  /** A secret counter: no player view reads its values. */
  readonly secret?: true;
}

export interface AdvanceOutput {
  readonly id: string;
  readonly name: string;
  readonly rule: string;
  readonly levelBefore: number | null;
  readonly levelAfter: number;
  readonly counters: readonly AdvanceCounter[];
  readonly changes: readonly FactChange[];
  readonly party: boolean;
}

export interface AdvanceWorld {
  readonly entity: Entity | null;
  readonly rule: AdvancementRule | null;
  readonly party: readonly string[];
  readonly entities: ReadonlyMap<string, Entity>;
  readonly calendar?: CalendarDef | null;
  readonly beliefs: Beliefs;
}

const valueText = (v: Scalar) =>
  typeof v === "string" ? JSON.stringify(v) : String(v);

/** The level a character stands at: its level counter, or one below the rule's first level. */
export const levelOf = (rule: AdvancementRule, h: EntityHeader) => {
  const first = rule.levels[0]?.level ?? 1;
  const own = h.counters[rule.level];
  return own === undefined ? first - 1 : own;
};

/** The next level the rule gives a character, or null at the top. */
export const nextLevel = (
  rule: AdvancementRule,
  h: EntityHeader,
): Level | null =>
  rule.levels.find((l) => l.level === levelOf(rule, h) + 1) ?? null;

const step = (op: "+" | "-" | "=", before: number, n: number) =>
  op === "=" ? n : op === "+" ? before + n : before - n;

/**
 * The next level, applied: refused with the gap when the threshold is not met, at the top level,
 * or when a stat the rule changes is not a number. One event, so undo takes it all back.
 */
export function decideAdvance(
  input: {
    readonly id: string;
    readonly reason: string | null;
    /** The reply is the GM's (--gm-reply): a refusal may give the values no player view reads. */
    readonly gm?: boolean;
  },
  world: AdvanceWorld,
  ctx: CommitContext,
): Plan<AdvanceOutput> | Refusal {
  const rule = world.rule;
  if (rule === null) return noRule();
  const e = world.entity;
  if (e === null)
    return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.id}”.`);
  if (!isPerson(e))
    return refuse(
      "NOT_A_CHARACTER",
      `“${input.id}” is a ${e.header.kind}: only characters and NPCs advance.`,
    );
  if (input.reason !== null && !validLine(input.reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  const h = e.header;
  const party = world.party.includes(h.id);
  // a counter's value is the party's when it is a party character's and not secret (counterSeen)
  const shows = (name: string) =>
    input.gm === true || (party && !isSecretCounter(h, name));
  const gmGap =
    input.gm === true
      ? ""
      : " --gm-reply gives the numbers (never to the player).";
  const level = levelOf(rule, h);
  const next = nextLevel(rule, h);
  if (next === null)
    return refuse(
      "TOP_LEVEL",
      shows(rule.level)
        ? `${h.name} is at level ${level}, the highest the rule ${rule.id} gives.`
        : `${h.name} is at the highest level the rule ${rule.id} gives.`,
    );
  const xp = h.counters[rule.experience] ?? 0;
  const hint = `Add experience as the rules give it: bardo xp ${h.id} <n> --reason "<why>".`;
  if (xp < next.at)
    return shows(rule.experience) && shows(rule.level)
      ? refuse(
          "NOT_ENOUGH_XP",
          `${h.name} has ${xp} ${rule.experience} of the ${next.at} level ${next.level} needs: ${next.at - xp} to go.`,
          hint,
        )
      : refuse(
          "NOT_ENOUGH_XP",
          `${h.name} cannot advance yet: the next level needs more ${rule.experience}.`,
          `${hint}${gmGap}`,
        );
  const counters: Record<string, number> = { ...h.counters };
  const facts: Record<string, Scalar> = { ...h.facts };
  const secret: Record<string, Scalar> = { ...h.secret };
  const changed: AdvanceCounter[] = [];
  const setCounter = (name: string, after: number) => {
    const before = Object.hasOwn(counters, name)
      ? (counters[name] ?? null)
      : null;
    const at = changed.findIndex((c) => c.name === name);
    const first = at >= 0 ? (changed[at]?.before ?? null) : before;
    if (at >= 0) changed.splice(at, 1);
    changed.push({
      name,
      before: first,
      after,
      ...(isSecretCounter(h, name) ? { secret: true as const } : {}),
    });
    counters[name] = after;
  };
  setCounter(rule.level, next.level);
  if (rule.spend) setCounter(rule.experience, xp - next.at);
  const made: FactChange[] = [];
  const setFact = (key: string, after: Scalar) => {
    if (Object.hasOwn(secret, key)) {
      if (secret[key] === after) return;
      secret[key] = after;
      made.push({ key, before: null, after: null, secret: true });
      return;
    }
    const before = Object.hasOwn(facts, key) ? (facts[key] ?? null) : null;
    if (before === after) return;
    const at = made.findIndex((c) => c.key === key);
    const first = at >= 0 ? (made[at]?.before ?? null) : before;
    if (at >= 0) made.splice(at, 1);
    made.push({ key, before: first, after, secret: false });
    facts[key] = after;
  };
  for (const g of next.gains) {
    const fail = applyGain(g, { counters, facts, secret }, setCounter, setFact);
    if (fail !== null) return refuse(fail.code, fail.message);
  }
  if (Object.values(counters).some((v) => Math.abs(v) > MAX_COUNTER))
    return refuse(
      "USAGE",
      "A counter stays between -1,000,000,000 and 1,000,000,000.",
    );
  const present = presentAt(
    e,
    world.entities,
    world.calendar ?? null,
    ctx.minute,
    world.party,
  );
  const changes = made.map(
    (c): FactChange =>
      c.secret
        ? c
        : {
            ...c,
            believed: believedAt(
              h.id,
              c.key,
              world.party,
              world.beliefs,
              ctx.seq,
              c.before,
            ),
          },
  );
  const header: EntityHeader = { ...h, counters, facts, secret };
  const content = serializeEntityFile(header, e.body);
  if (utf8Length(content) > MAX_ENTITY_FILE_BYTES)
    return refuse("TOO_LARGE", `${e.path} would be larger than 64 KB.`);
  const why = input.reason ? ` (${input.reason})` : "";
  const secretLevel = isSecretCounter(h, rule.level);
  const parts = [
    ...changed.map((c) =>
      counterChangeWords(c.name, c.before, c.after, c.secret === true),
    ),
    ...changes.map((c) =>
      c.secret
        ? `the secret ${c.key} changed`
        : changeText(c.key, c.before, c.after),
    ),
  ];
  return plan({
    command: "advance",
    summary: `${h.name} ${secretLevel ? "advanced" : `reached level ${next.level}`} (${rule.id}): ${parts.join("; ")}${why}`,
    data: {
      id: h.id,
      name: h.name,
      rule: rule.id,
      level: next.level,
      ...(secretLevel ? { secretLevel: true } : {}),
      counters: changed,
      changes,
      // the counters are its holder's (a party character's are the party's); the facts are
      // seen by those there, as a set's
      witnesses: present,
      ...(party ? { party: true } : {}),
      reason: input.reason,
    },
    changes: [{ path: e.path, content }],
    output: {
      id: h.id,
      name: h.name,
      rule: rule.id,
      levelBefore: Object.hasOwn(h.counters, rule.level) ? level : null,
      levelAfter: next.level,
      counters: changed,
      changes,
      party,
    },
  });
}

function applyGain(
  g: Gain,
  now: {
    readonly counters: Record<string, number>;
    readonly facts: Record<string, Scalar>;
    readonly secret: Record<string, Scalar>;
  },
  setCounter: (name: string, after: number) => void,
  setFact: (key: string, after: Scalar) => void,
): { code: "STAT_NOT_NUMBER"; message: string } | null {
  if (g.kind === "counter") {
    setCounter(g.name, step(g.op, now.counters[g.name] ?? 0, g.n));
    return null;
  }
  if (g.kind === "ability") {
    setFact(`${ABILITY_PREFIX}${g.key}`, g.text);
    return null;
  }
  const v = Object.hasOwn(now.secret, g.name)
    ? now.secret[g.name]
    : now.facts[g.name];
  if (v !== undefined && typeof v !== "number")
    return {
      code: "STAT_NOT_NUMBER",
      message: `The rule changes ${g.name} by a number, but it holds ${valueText(v)}.`,
    };
  setFact(g.name, step(g.op, v ?? 0, g.n));
  return null;
}
