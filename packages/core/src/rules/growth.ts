/**
 * The campaign's rules for how characters grow and how they are made, written by the agent from
 * the player's rulebook in its own words: an advancement rule (`bardo: advancement`) and a
 * creation rule (`bardo: creation`), each a file in `rules/` with a header like a check's.
 * Bardo validates them, rolls and applies; it holds no rulebook text.
 */

import { canonicalExpr, parseExpr } from "../dice/expr.ts";
import { isManagedKey, validKey } from "../entity/entityFile.ts";
import { groupAt } from "../guards.ts";
import { utf8Length } from "../text.ts";
import { MAX_RULE_FILE_BYTES } from "./rule.ts";

export const MAX_LEVELS = 30;
export const MAX_GAINS = 12;
export const MAX_GROWTH_AMOUNT = 1_000_000;
export const MAX_THRESHOLD = 1_000_000_000;
export const MAX_CREATION_STATS = 24;
export const MAX_START_ITEMS = 24;
export const MAX_POINTS = 1000;
export const MAX_ABILITY_TEXT = 80;
/** The fact key an ability is kept under: `ability.<key>`. */
export const ABILITY_PREFIX = "ability.";

/** What one level gives. */
export type Gain =
  | {
      readonly kind: "counter";
      readonly name: string;
      readonly op: "+" | "-" | "=";
      readonly n: number;
    }
  | {
      readonly kind: "stat";
      readonly name: string;
      readonly op: "+" | "-" | "=";
      readonly n: number;
    }
  | { readonly kind: "ability"; readonly key: string; readonly text: string };

export interface Level {
  readonly level: number;
  readonly at: number;
  readonly gains: readonly Gain[];
}

export interface AdvancementRule {
  readonly id: string;
  /** The experience counter's name. */
  readonly experience: string;
  /** The level counter's name. */
  readonly level: string;
  /** Advancing spends the threshold's experience, instead of keeping a running total. */
  readonly spend: boolean;
  readonly levels: readonly Level[];
}

/** How one stat is made: rolled, or bought within bounds. */
export type StatMaking =
  | { readonly kind: "roll"; readonly name: string; readonly roll: string }
  | {
      readonly kind: "buy";
      readonly name: string;
      readonly min: number;
      readonly max: number;
    };

export interface CreationRule {
  readonly id: string;
  readonly stats: readonly StatMaking[];
  /** The point-buy budget, for the stats bought. */
  readonly points: number | null;
  /** What each bought value costs, when not one point a step above its minimum. */
  readonly costs: ReadonlyMap<number, number> | null;
  /** The player may place the rolled values among the rolled stats as they choose. */
  readonly assign: boolean;
  readonly counters: Readonly<Record<string, number>>;
  readonly facts: Readonly<Record<string, string | number | boolean>>;
}

export type GrowthParse<R> =
  | { readonly ok: true; readonly rule: R }
  | {
      readonly ok: false;
      readonly issue: string;
      readonly line?: number | undefined;
    };

/** The kind a rules file's header names: `rule`, `advancement`, `creation`, or null. */
export function ruleKindOf(text: string): string | null {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines[0] !== "---") return null;
  for (const l of lines.slice(1)) {
    if (l === "---") return null;
    const m = /^bardo:\s*([a-z]+)\s*$/.exec(l);
    if (m) return groupAt(m, 1);
  }
  return null;
}

const ID = /^[a-z][a-z0-9_-]{0,63}$/;
const ABILITY_KEY = /^[a-z][a-z0-9_-]{0,39}$/;
const usable = (k: string) => validKey(k) && !isManagedKey(k);

export interface Header {
  readonly values: ReadonlyMap<string, { value: string; line: number }>;
  readonly blocks: ReadonlyMap<
    string,
    readonly { text: string; line: number }[]
  >;
}

const BLOCKS = new Set(["levels", "stats", "counters", "facts", "spend"]);

/** The header's `key: value` lines and its `key:` blocks of `  - ` items (the keys in `blockKeys`). */
export function headerOf(
  text: string,
  blockKeys: ReadonlySet<string> = BLOCKS,
): { ok: true; header: Header } | { ok: false; issue: string; line?: number } {
  if (utf8Length(text) > MAX_RULE_FILE_BYTES)
    return { ok: false, issue: "TOO_LARGE" };
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const end = lines.findIndex((l, i) => i > 0 && l === "---");
  if (lines[0] !== "---" || end < 0) return { ok: false, issue: "BAD_HEADER" };
  const values = new Map<string, { value: string; line: number }>();
  const blocks = new Map<string, { text: string; line: number }[]>();
  let block: { text: string; line: number }[] | null = null;
  for (let i = 1; i < end; i++) {
    const raw = lines[i] ?? "";
    const line = i + 1;
    if (raw.trim() === "" || raw.trimStart().startsWith("#")) continue;
    if (block !== null && raw.startsWith("  ")) {
      const m = /^ {2}- (.+)$/.exec(raw);
      if (!m) return { ok: false, issue: "BAD_LINE", line };
      block.push({ text: groupAt(m, 1).trim(), line });
      continue;
    }
    block = null;
    const m = /^([a-z_]+):(?: (.*))?$/.exec(raw);
    if (!m) return { ok: false, issue: "BAD_LINE", line };
    const key = groupAt(m, 1);
    const value = (m[2] ?? "").trim();
    if (values.has(key) || blocks.has(key))
      return { ok: false, issue: "DUPLICATE_KEY", line };
    if (blockKeys.has(key) && value === "") {
      block = [];
      blocks.set(key, block);
    } else values.set(key, { value, line });
  }
  return { ok: true, header: { values, blocks } };
}

const quoted = (v: string): string | null => {
  if (!v.startsWith('"')) return null;
  try {
    const s: unknown = JSON.parse(v);
    return typeof s === "string" ? s : null;
  } catch {
    return null;
  }
};

const countOf = (s: string, max: number) =>
  /^\d{1,10}$/.test(s) && Number(s) <= max ? Number(s) : null;

function gainOf(text: string): Gain | null {
  const change =
    /^(counter|stat) ([a-z][a-z0-9_.-]{0,79}) ([+=-])(\d{1,7})$/.exec(text);
  if (change) {
    const name = groupAt(change, 2);
    const n = countOf(groupAt(change, 4), MAX_GROWTH_AMOUNT);
    if (!usable(name) || n === null || name.startsWith(ABILITY_PREFIX))
      return null;
    const op = groupAt(change, 3) as "+" | "-" | "=";
    return groupAt(change, 1) === "counter"
      ? { kind: "counter", name, op, n }
      : { kind: "stat", name, op, n };
  }
  const ability = /^ability ([a-z][a-z0-9_-]{0,39})(?: (".*"))?$/.exec(text);
  if (!ability) return null;
  const key = groupAt(ability, 1);
  const named = ability[2] === undefined ? null : quoted(ability[2]);
  if (ability[2] !== undefined && named === null) return null;
  const words = (named ?? key).trim();
  if (
    !ABILITY_KEY.test(key) ||
    words === "" ||
    words.length > MAX_ABILITY_TEXT ||
    /[\p{Cc}"]/u.test(words)
  )
    return null;
  return { kind: "ability", key, text: words };
}

/** One gain as the rule states it: `counter hp_max +6`, `stat grit +1`, `ability second-wind "Second Wind"`. */
export const gainText = (g: Gain) =>
  g.kind === "ability"
    ? `ability ${g.key} ${JSON.stringify(g.text)}`
    : `${g.kind} ${g.name} ${g.op}${g.n}`;

export function parseAdvancement(text: string): GrowthParse<AdvancementRule> {
  const h = headerOf(text);
  if (!h.ok) return h;
  const { values, blocks } = h.header;
  for (const [k, v] of values)
    if (!["bardo", "id", "experience", "level", "spend"].includes(k))
      return { ok: false, issue: "UNKNOWN_KEY", line: v.line };
  for (const [k, items] of blocks)
    if (k !== "levels")
      return { ok: false, issue: "UNKNOWN_KEY", line: items[0]?.line };
  if (values.get("bardo")?.value !== "advancement")
    return { ok: false, issue: "BAD_KIND" };
  const id = values.get("id")?.value ?? "";
  if (!ID.test(id)) return { ok: false, issue: "BAD_ID" };
  const experience = values.get("experience")?.value ?? "xp";
  const level = values.get("level")?.value ?? "level";
  if (!usable(experience) || !usable(level) || experience === level)
    return {
      ok: false,
      issue: "BAD_COUNTER",
      line: values.get("experience")?.line,
    };
  const spendText = values.get("spend")?.value ?? "false";
  if (spendText !== "true" && spendText !== "false")
    return { ok: false, issue: "BAD_SPEND", line: values.get("spend")?.line };
  const items = blocks.get("levels") ?? [];
  if (items.length === 0) return { ok: false, issue: "NO_LEVELS" };
  if (items.length > MAX_LEVELS) return { ok: false, issue: "TOO_MANY_LEVELS" };
  const levels: Level[] = [];
  for (const item of items) {
    const m = /^(\d{1,3}) at (\d{1,10}): (.+)$/.exec(item.text);
    const at = m ? countOf(groupAt(m, 2), MAX_THRESHOLD) : null;
    if (!m || at === null)
      return { ok: false, issue: "BAD_LEVEL", line: item.line };
    const no = Number(groupAt(m, 1));
    const prev = levels.at(-1);
    if (prev !== undefined && (no !== prev.level + 1 || at <= prev.at))
      return { ok: false, issue: "LEVEL_ORDER", line: item.line };
    const parts = groupAt(m, 3)
      .split(";")
      .map((p) => p.trim())
      .filter((p) => p !== "");
    if (parts.length === 0 || parts.length > MAX_GAINS)
      return { ok: false, issue: "BAD_GAIN", line: item.line };
    const gains: Gain[] = [];
    for (const p of parts) {
      const g = gainOf(p);
      if (g === null || (g.kind === "counter" && g.name === level))
        return { ok: false, issue: "BAD_GAIN", line: item.line };
      gains.push(g);
    }
    levels.push({ level: no, at, gains });
  }
  return {
    ok: true,
    rule: { id, experience, level, spend: spendText === "true", levels },
  };
}

const scalarOf = (v: string): string | number | boolean | null => {
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^-?\d{1,9}$/.test(v)) return Number(v);
  const q = quoted(v);
  return q !== null && q.trim() !== "" && q.length <= 200 && !/\p{Cc}/u.test(q)
    ? q
    : null;
};

export function parseCreation(text: string): GrowthParse<CreationRule> {
  const h = headerOf(text);
  if (!h.ok) return h;
  const { values, blocks } = h.header;
  for (const [k, v] of values)
    if (!["bardo", "id", "points", "costs", "assign"].includes(k))
      return { ok: false, issue: "UNKNOWN_KEY", line: v.line };
  if (values.get("bardo")?.value !== "creation")
    return { ok: false, issue: "BAD_KIND" };
  const id = values.get("id")?.value ?? "";
  if (!ID.test(id)) return { ok: false, issue: "BAD_ID" };
  const statItems = blocks.get("stats") ?? [];
  if (statItems.length === 0) return { ok: false, issue: "NO_STATS" };
  if (statItems.length > MAX_CREATION_STATS)
    return { ok: false, issue: "TOO_MANY_STATS" };
  const stats: StatMaking[] = [];
  for (const item of statItems) {
    const m = /^([a-z][a-z0-9_.-]{0,79}): (.+)$/.exec(item.text);
    const name = m ? groupAt(m, 1) : "";
    if (!m || !usable(name) || stats.some((s) => s.name === name))
      return { ok: false, issue: "BAD_STAT", line: item.line };
    const how = groupAt(m, 2).trim();
    const bounds = /^(-?\d{1,6})\.\.(-?\d{1,6})$/.exec(how);
    if (bounds) {
      const min = Number(groupAt(bounds, 1));
      const max = Number(groupAt(bounds, 2));
      if (min > max) return { ok: false, issue: "BAD_STAT", line: item.line };
      stats.push({ kind: "buy", name, min, max });
      continue;
    }
    const p = parseExpr(how);
    if (!p.ok || p.expr.terms.some((t) => t.kind === "stat"))
      return { ok: false, issue: "BAD_ROLL", line: item.line };
    stats.push({ kind: "roll", name, roll: canonicalExpr(p.expr) });
  }
  const bought = stats.some((s) => s.kind === "buy");
  const pointsText = values.get("points");
  const points =
    pointsText === undefined ? null : countOf(pointsText.value, MAX_POINTS);
  if (pointsText !== undefined && points === null)
    return { ok: false, issue: "BAD_POINTS", line: pointsText.line };
  if (bought !== (points !== null))
    return { ok: false, issue: "BAD_POINTS", line: pointsText?.line };
  const costsText = values.get("costs");
  let costs: Map<number, number> | null = null;
  if (costsText !== undefined) {
    costs = new Map();
    for (const part of costsText.value.split(",")) {
      const c = /^\s*(-?\d{1,6})=(\d{1,4})\s*$/.exec(part);
      if (!c || costs.has(Number(groupAt(c, 1))))
        return { ok: false, issue: "BAD_COSTS", line: costsText.line };
      costs.set(Number(groupAt(c, 1)), Number(groupAt(c, 2)));
    }
    for (const s of stats)
      if (s.kind === "buy")
        for (let v = s.min; v <= s.max; v++)
          if (!costs.has(v))
            return { ok: false, issue: "BAD_COSTS", line: costsText.line };
  }
  const assignText = values.get("assign")?.value ?? "false";
  if (assignText !== "true" && assignText !== "false")
    return { ok: false, issue: "BAD_ASSIGN", line: values.get("assign")?.line };
  const named = (key: "counters" | "facts") => {
    const out: Record<string, string> = {};
    const list = blocks.get(key) ?? [];
    if (list.length > MAX_START_ITEMS)
      return { issue: "TOO_MANY_ITEMS", line: list[0]?.line };
    for (const item of list) {
      const m = /^([a-z][a-z0-9_.-]{0,79}): (.+)$/.exec(item.text);
      const k = m ? groupAt(m, 1) : "";
      if (!m || !usable(k) || Object.hasOwn(out, k))
        return { issue: "BAD_START", line: item.line };
      out[k] = groupAt(m, 2).trim();
    }
    return { out };
  };
  const counterText = named("counters");
  if (!("out" in counterText)) return { ok: false, ...counterText };
  const factText = named("facts");
  if (!("out" in factText)) return { ok: false, ...factText };
  const counters: Record<string, number> = {};
  for (const [k, v] of Object.entries(counterText.out)) {
    if (!/^-?\d{1,9}$/.test(v)) return { ok: false, issue: "BAD_START" };
    counters[k] = Number(v);
  }
  const facts: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(factText.out)) {
    const s = scalarOf(v);
    if (s === null || stats.some((x) => x.name === k))
      return { ok: false, issue: "BAD_START" };
    facts[k] = s;
  }
  return {
    ok: true,
    rule: {
      id,
      stats,
      points,
      costs,
      assign: assignText === "true",
      counters,
      facts,
    },
  };
}

/** What a bought value costs: its table's price, or one point a step above the minimum. */
export const costOf = (
  rule: Pick<CreationRule, "costs">,
  s: Extract<StatMaking, { kind: "buy" }>,
  value: number,
) => rule.costs?.get(value) ?? value - s.min;

/** Why a rule file cannot be read, in plain words, for check and the refusals. */
export const GROWTH_ISSUE_TEXT: Readonly<Record<string, string>> = {
  TOO_LARGE: "it is larger than 64 KB",
  BAD_HEADER: "it has no header between --- lines",
  BAD_LINE: "a header line is not `key: value` or a `  - ` item",
  DUPLICATE_KEY: "a key is given twice",
  UNKNOWN_KEY: "a key is not one this kind of rule takes",
  BAD_KIND: "its bardo: line names another kind",
  BAD_ID: "its id is not lowercase letters, digits, - or _",
  BAD_COUNTER:
    "experience and level must be two different counter names Bardo can use",
  BAD_SPEND: "spend is true or false",
  NO_LEVELS: "it lists no levels",
  TOO_MANY_LEVELS: `it lists more than ${MAX_LEVELS} levels`,
  BAD_LEVEL: "a level is `<level> at <experience>: <gains>`",
  LEVEL_ORDER:
    "each level is one more than the last, at more experience than the last",
  BAD_GAIN: `a level gives 1 to ${MAX_GAINS} gains, each \`counter <name> +n\`, \`stat <name> +n\` (or -n, =n) or \`ability <key> "<text>"\`, and never the level counter itself`,
  NO_STATS: "it lists no stats",
  TOO_MANY_STATS: `it lists more than ${MAX_CREATION_STATS} stats`,
  BAD_STAT:
    "a stat is `<name>: <dice>` or `<name>: <min>..<max>`, each named once",
  BAD_ROLL: "a stat's dice do not parse, or name a stat",
  BAD_POINTS: `points (0 to ${MAX_POINTS}) are given exactly when a stat is bought`,
  BAD_COSTS:
    "costs is `<value>=<cost>, ...`, with a cost for every value a stat may be bought at",
  BAD_ASSIGN: "assign is true or false",
  TOO_MANY_ITEMS: `it starts with more than ${MAX_START_ITEMS} counters or facts`,
  BAD_START:
    'a starting counter is `<name>: <whole number>`, and a fact `<name>: <number, true, false or "text">`, named once and not a stat',
};
