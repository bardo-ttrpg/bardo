import { isNewId, isValidId } from "../campaign/path.ts";
import {
  canonicalExpr,
  type Expr,
  exprRange,
  parseExpr,
} from "../dice/expr.ts";
import {
  ENCOUNTER_KEYS,
  type EncounterConditions,
  encounterValue,
  NO_CONDITIONS,
  serializeConditions,
} from "../encounters/conditions.ts";
import { groupAt } from "../guards.ts";
import { withoutComment } from "../lineText.ts";
import { gmOnlyLines, stripGmOnly } from "../secrets.ts";
import { LINE_CONTROL, utf8Length } from "../text.ts";

export const MAX_TABLE_FILE_BYTES = 64 * 1024;
export const MAX_TABLE_ENTRIES = 200;
export const MAX_ENTRY_CHARS = 300;
export const MAX_PLACEHOLDERS = 8;
/** The most a weighted table's weights add up to: it is rolled as one die of that many sides. */
export const MAX_TOTAL_WEIGHT = 1000;
/** How deep table references go: a table, a table it names, ... */
export const MAX_TABLE_DEPTH = 4;
/** The most rolls one table roll may make, its inline dice and the tables it names included. */
export const MAX_TABLE_ROLLS = 200;

export const tablePath = (id: string) => `tables/${id}.md`;

/** A part of an entry's text: plain words, inline dice rolled with it, or another table rolled on. */
export type Piece =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "dice"; readonly expr: Expr; readonly notation: string }
  | { readonly kind: "table"; readonly id: string };

export interface TableEntry {
  /** For a table with dice: the totals it covers, lowest and highest. */
  readonly min: number | null;
  readonly max: number | null;
  /** For a weighted table: how many shares of the roll it has (1 when not given). */
  readonly weight: number;
  readonly text: string;
  readonly pieces: readonly Piece[];
}

/** How a table is rolled: its dice expression, d66 (tens and units), or by weight. */
export type TableDice =
  | { readonly kind: "expr"; readonly expr: Expr; readonly notation: string }
  | { readonly kind: "d66" }
  | { readonly kind: "weighted" };

export interface Table {
  readonly id: string;
  readonly name: string;
  readonly dice: TableDice;
  /** A GM-only table (`gm: true`): no player view shows what it gives. */
  readonly gm: boolean;
  readonly entries: readonly TableEntry[];
  /** The body without its entries' list lines: what the table is for, its GM-only notes. */
  readonly body: string;
  /** An encounter table's conditions (encounter: true, terrain:, time: ...); absent on any other table. */
  readonly encounter?: EncounterConditions;
}

export type TableParse =
  | { readonly ok: true; readonly table: Table }
  | { readonly ok: false; readonly issue: string; readonly line?: number };

const ENTRY_WITH_RANGE = /^(\d{1,4})(?:-(\d{1,4}))?:\s+(.*)$/;
const ENTRY_WITH_WEIGHT = /^(\d{1,4}):\s+(.*)$/;
const PLACEHOLDER = /\{([^{}]*)\}/g;
const TABLE_REF = /^table:([a-z][a-z0-9_-]{0,63})$/;

/** The pieces of an entry's text, or the issue with one of its placeholders. */
export function entryPieces(text: string): readonly Piece[] | string {
  const pieces: Piece[] = [];
  let at = 0;
  let count = 0;
  for (const m of text.matchAll(PLACEHOLDER)) {
    const inner = groupAt(m, 1).trim();
    if (++count > MAX_PLACEHOLDERS) return "TOO_MANY_PLACEHOLDERS";
    if (m.index > at)
      pieces.push({ kind: "text", text: text.slice(at, m.index) });
    at = m.index + m[0].length;
    const ref = TABLE_REF.exec(inner);
    if (ref) {
      const id = groupAt(ref, 1);
      if (!isValidId(id)) return "BAD_PLACEHOLDER";
      pieces.push({ kind: "table", id });
      continue;
    }
    const p = parseExpr(inner);
    if (!p.ok || p.expr.terms.some((t) => t.kind === "stat"))
      return "BAD_PLACEHOLDER";
    pieces.push({
      kind: "dice",
      expr: p.expr,
      notation: canonicalExpr(p.expr),
    });
  }
  const rest = text.slice(at);
  if (rest.includes("{") || rest.includes("}")) return "BAD_PLACEHOLDER";
  if (rest !== "") pieces.push({ kind: "text", text: rest });
  return pieces;
}

/** The tables an entry names. */
export const entryRefs = (e: TableEntry) =>
  e.pieces.flatMap((p) => (p.kind === "table" ? [p.id] : []));

/** Every table a table names, once each, in order. */
export const tableRefs = (t: Table) => [
  ...new Set(t.entries.flatMap(entryRefs)),
];

const unquote = (v: string) => {
  if (!v.startsWith('"')) return v;
  try {
    const s = JSON.parse(v);
    return typeof s === "string" ? s : null;
  } catch {
    return null;
  }
};

/** A table's dice, or null when they are not dice a table can be rolled with. */
export function tableDiceOf(text: string): TableDice | null {
  if (text === "d66") return { kind: "d66" };
  const p = parseExpr(text);
  if (!p.ok) return null;
  for (const t of p.expr.terms) {
    if (t.kind === "stat") return null;
    if (t.kind === "dice") {
      if (t.sign !== 1 || t.pool !== undefined) return null;
      if (t.spec.explode || t.spec.fudge) return null;
    }
  }
  const range = exprRange(p.expr);
  if (range === null || range.min < 0 || range.max > 9999) return null;
  return { kind: "expr", expr: p.expr, notation: canonicalExpr(p.expr) };
}

/** Every total the dice can make, lowest first. */
export function outcomes(dice: TableDice): number[] {
  if (dice.kind === "d66")
    return [1, 2, 3, 4, 5, 6].flatMap((t) =>
      [1, 2, 3, 4, 5, 6].map((u) => t * 10 + u),
    );
  if (dice.kind === "weighted") return [];
  const range = exprRange(dice.expr);
  if (range === null) return [];
  return Array.from(
    { length: range.max - range.min + 1 },
    (_, i) => range.min + i,
  );
}

/**
 * Whether ranges cover every total the dice can make exactly once: no gap, no overlap, and no
 * range holding no total the dice can make.
 */
export function rangeIssue(
  entries: readonly Pick<TableEntry, "min" | "max">[],
  dice: TableDice,
): string | null {
  const all = outcomes(dice);
  const possible = new Set(all);
  const covered = new Map<number, number>();
  for (const [i, e] of entries.entries()) {
    const { min, max } = e;
    if (min === null || max === null) return "MISSING_RANGE";
    const hits = all.filter((n) => n >= min && n <= max);
    if (hits.length === 0 || !possible.has(min) || !possible.has(max))
      return "RANGE_OUT_OF_DICE";
    for (const n of hits) {
      if (covered.has(n)) return "RANGE_OVERLAP";
      covered.set(n, i);
    }
  }
  return covered.size === all.length ? null : "RANGE_GAP";
}

function header(text: string): { lines: string[]; end: number } | null {
  const lines = text.split("\n");
  if ((lines[0] ?? "").replace(/\r$/, "") !== "---") return null;
  const end = lines.findIndex(
    (l, i) => i > 0 && l.replace(/\r$/, "") === "---",
  );
  return end < 0 ? null : { lines, end };
}

/** A whole table file: its header, entries and body, or the first issue found (with its line). */
export function parseTableFile(text: string): TableParse {
  if (typeof text !== "string" || utf8Length(text) > MAX_TABLE_FILE_BYTES)
    return { ok: false, issue: "TOO_LARGE" };
  const h = header(text);
  if (!h) return { ok: false, issue: "NO_HEADER", line: 1 };
  const seen = new Set<string>();
  let kind = false;
  let id = "";
  let name: string | null = null;
  let diceText: string | null = null;
  let gm = false;
  let encounter: EncounterConditions | null = null;
  for (let i = 1; i < h.end; i++) {
    const raw = (h.lines[i] ?? "").replace(/\r$/, "");
    const line = i + 1;
    const fail = (issue: string) => ({ ok: false as const, issue, line });
    if (raw.trim() === "" || raw.trimStart().startsWith("#")) continue;
    const m = /^([a-z_]+):(?: (.*))?$/.exec(raw);
    if (!m) return fail("BAD_LINE");
    const key = groupAt(m, 1);
    const given = (m[2] ?? "").trim();
    const value = given.startsWith('"') ? given : withoutComment(given).trim();
    if (seen.has(key)) return fail("DUPLICATE_KEY");
    seen.add(key);
    switch (key) {
      case "bardo":
        if (value !== "table") return fail("BAD_KIND");
        kind = true;
        break;
      case "id":
        if (!isValidId(value)) return fail("BAD_ID");
        id = value;
        break;
      case "name": {
        const v = unquote(value);
        if (
          v === null ||
          v.trim() === "" ||
          v.length > 200 ||
          LINE_CONTROL.test(v)
        )
          return fail("BAD_NAME");
        name = v;
        break;
      }
      case "dice":
        if (tableDiceOf(value) === null) return fail("BAD_DICE");
        diceText = value;
        break;
      case "gm":
        if (value !== "true" && value !== "false") return fail("BAD_GM");
        gm = value === "true";
        break;
      default: {
        if (!ENCOUNTER_KEYS.includes(key)) return fail("UNKNOWN_KEY");
        const next = encounterValue(encounter ?? NO_CONDITIONS, key, value);
        if (typeof next === "string") return fail(next);
        encounter = next;
      }
    }
  }
  if (!kind) return { ok: false, issue: "BAD_KIND", line: 2 };
  if (!id) return { ok: false, issue: "MISSING_ID" };
  if (name === null) return { ok: false, issue: "MISSING_NAME" };
  const dice: TableDice =
    diceText === null
      ? { kind: "weighted" }
      : (tableDiceOf(diceText) ?? { kind: "weighted" });
  const bodyLines = h.lines.slice(h.end + 1).map((l) => l.replace(/\r$/, ""));
  const gmLines = gmOnlyLines(bodyLines.join("\n"));
  const entries: TableEntry[] = [];
  const kept: string[] = [];
  for (const [i, raw] of bodyLines.entries()) {
    const line = h.end + 2 + i;
    const fail = (issue: string) => ({ ok: false as const, issue, line });
    const item = /^- (.*)$/.exec(raw);
    if (!item) {
      kept.push(raw);
      continue;
    }
    if (gmLines[i]) return fail("ENTRY_IN_GM_SECTION");
    if (entries.length >= MAX_TABLE_ENTRIES) return fail("TOO_MANY_ENTRIES");
    const body = groupAt(item, 1).trim();
    let min: number | null = null;
    let max: number | null = null;
    let weight = 1;
    let entryText = body;
    if (dice.kind === "weighted") {
      const w = ENTRY_WITH_WEIGHT.exec(body);
      if (w) {
        weight = Number(groupAt(w, 1));
        entryText = groupAt(w, 2).trim();
        if (weight < 1) return fail("BAD_WEIGHT");
      }
    } else {
      const r = ENTRY_WITH_RANGE.exec(body);
      if (!r) return fail("MISSING_RANGE");
      min = Number(groupAt(r, 1));
      max = r[2] === undefined ? min : Number(r[2]);
      if (min > max) return fail("BAD_RANGE");
      entryText = groupAt(r, 3).trim();
    }
    if (
      entryText === "" ||
      entryText.length > MAX_ENTRY_CHARS ||
      LINE_CONTROL.test(entryText)
    )
      return fail("BAD_ENTRY");
    const pieces = entryPieces(entryText);
    if (typeof pieces === "string") return fail(pieces);
    entries.push({ min, max, weight, text: entryText, pieces });
  }
  if (entries.length === 0) return { ok: false, issue: "NO_ENTRIES" };
  if (dice.kind === "weighted") {
    const total = entries.reduce((s, e) => s + e.weight, 0);
    if (total > MAX_TOTAL_WEIGHT)
      return { ok: false, issue: "WEIGHT_TOO_LARGE" };
    if (entries.length === 1 && total < 2)
      return { ok: false, issue: "ONE_ENTRY" };
  } else {
    const issue = rangeIssue(entries, dice);
    if (issue) return { ok: false, issue };
  }
  return {
    ok: true,
    table: {
      id,
      name,
      dice,
      gm,
      entries,
      body: kept.join("\n"),
      ...(encounter ? { encounter } : {}),
    },
  };
}

/** What each issue means, for `check` and refusals. */
export const TABLE_ISSUE_TEXT: Readonly<Record<string, string>> = {
  TOO_LARGE: "the file is larger than 64 KB",
  NO_HEADER: "it has no --- header",
  BAD_LINE: "a header line is not key: value",
  DUPLICATE_KEY: "a header key is given twice",
  BAD_KIND: "the header does not say bardo: table",
  BAD_ID: "the id is not a valid id",
  BAD_NAME: "the name is empty, too long or not one line",
  BAD_DICE:
    "dice: is d66 or dice and numbers that add (2d6, 1d100, d20+1), with no stat, pool, Fudge or exploding dice, and totals from 0 to 9999",
  BAD_GM: "gm: is true or false",
  UNKNOWN_KEY:
    "the header has a key other than bardo, id, name, dice, gm and an encounter table's encounter, terrain, place, region, time, season, weather and chance",
  BAD_ENCOUNTER: "encounter: is true",
  BAD_CONDITION:
    "an encounter condition is a list of up to 12 words, split by commas (terrain: forest, hills)",
  BAD_TIME_OF_DAY:
    "time: lists times of day: morning, afternoon, evening, night or day",
  BAD_CHANCE: "chance: is a whole percent from 0 to 50 (chance: 15)",
  MISSING_ID: "the header has no id",
  MISSING_NAME: "the header has no name",
  ENTRY_IN_GM_SECTION:
    "an entry sits under a GM-only heading; make the whole table GM-only with gm: true instead",
  TOO_MANY_ENTRIES: "it has more than 200 entries",
  BAD_WEIGHT: "a weight is less than 1",
  MISSING_RANGE:
    "with dice:, every entry starts with the totals it covers (3-5: or 7:)",
  BAD_RANGE: "a range's first total is above its last",
  BAD_ENTRY:
    "an entry is empty, longer than 300 characters or holds control characters",
  TOO_MANY_PLACEHOLDERS: "an entry holds more than 8 {…} placeholders",
  BAD_PLACEHOLDER:
    "a {…} placeholder is neither dice ({1d4}, {2d6+1}) nor a table ({table:<id>}), or a brace stands alone",
  NO_ENTRIES: "it has no entries (lines starting with - )",
  WEIGHT_TOO_LARGE: "its weights add up to more than 1,000",
  ONE_ENTRY: "a weighted table needs two entries, or a weight of 2 or more",
  RANGE_GAP: "a total the dice can make is covered by no entry",
  RANGE_OVERLAP: "a total is covered by two entries",
  RANGE_OUT_OF_DICE: "a range starts or ends at a total the dice cannot make",
};

export const tableIssueText = (issue: string) =>
  TABLE_ISSUE_TEXT[issue] ?? issue;

/**
 * What is wrong with a set of tables together: a reference to a table that does not exist or
 * does not read, a cycle, a chain deeper than MAX_TABLE_DEPTH, a table one roll of which can make
 * more than MAX_TABLE_ROLLS rolls, and a player table that names a GM-only table (its roll would
 * show the GM-only entry). Each as [table id, issue, detail].
 */
export function crossTableIssues(
  tables: ReadonlyMap<string, Table>,
): readonly (readonly [string, string, string])[] {
  const out: (readonly [string, string, string])[] = [];
  for (const t of tables.values())
    for (const ref of tableRefs(t)) {
      const other = tables.get(ref);
      if (!other) out.push([t.id, "UNKNOWN_TABLE", ref]);
      else if (other.gm && !t.gm) out.push([t.id, "GM_TABLE_REF", ref]);
    }
  const depthOf = new Map<string, number>();
  const visiting = new Set<string>();
  const cyclic = new Set<string>();
  const depth = (id: string): number => {
    const known = depthOf.get(id);
    if (known !== undefined) return known;
    const t = tables.get(id);
    if (!t) return 0;
    if (visiting.has(id)) {
      cyclic.add(id);
      return Number.POSITIVE_INFINITY;
    }
    visiting.add(id);
    const d = 1 + Math.max(0, ...tableRefs(t).map(depth));
    visiting.delete(id);
    depthOf.set(id, d);
    return d;
  };
  for (const t of tables.values()) {
    const d = depth(t.id);
    if (d === Number.POSITIVE_INFINITY) out.push([t.id, "TABLE_CYCLE", ""]);
    else if (d > MAX_TABLE_DEPTH) out.push([t.id, "TABLE_TOO_DEEP", String(d)]);
    else {
      const w = worstRolls(t.id, (id) => tables.get(id) ?? null);
      if (typeof w === "number" && w > MAX_TABLE_ROLLS)
        out.push([t.id, "TABLE_TOO_MANY_ROLLS", String(w)]);
    }
  }
  return out;
}

/** What some dice would meet on a table's way: a table it reaches that does not read, or a chain too deep. */
export interface ReachIssue {
  readonly issue: "UNKNOWN_TABLE" | "TOO_DEEP";
  readonly table: string;
}

/**
 * The most rolls one pick on table `id` can make whatever the dice: its own roll, each inline die
 * and each pick of a table it names, along the entry that makes the most. Or the issue some dice
 * would meet on the way: a table it can reach that does not read, or a chain deeper than
 * MAX_TABLE_DEPTH (which a loop always is). Every entry counts, so the answer never depends on
 * the dice, and a roll can be refused or allowed before its first die.
 */
export function worstRolls(
  id: string,
  lookup: (id: string) => Table | null,
): number | ReachIssue {
  const memo = new Map<string, number | ReachIssue>();
  const walk = (tid: string, depth: number): number | ReachIssue => {
    const key = `${depth}:${tid}`;
    const known = memo.get(key);
    if (known !== undefined) return known;
    const t = lookup(tid);
    let out: number | ReachIssue;
    if (!t) out = { issue: "UNKNOWN_TABLE", table: tid };
    else if (depth > MAX_TABLE_DEPTH) out = { issue: "TOO_DEEP", table: tid };
    else {
      let most = 0;
      out = 0;
      entries: for (const e of t.entries) {
        let n = 0;
        for (const p of e.pieces) {
          if (p.kind === "dice") n += 1;
          else if (p.kind === "table") {
            const w = walk(p.id, depth + 1);
            if (typeof w !== "number") {
              out = w;
              break entries;
            }
            n += w;
          }
        }
        most = Math.max(most, n);
      }
      if (typeof out === "number") out = 1 + most;
    }
    memo.set(key, out);
    return out;
  };
  return walk(id, 1);
}

/** How a party view names a GM-only table, in place of its id or its path. */
export const GM_TABLE = "a GM-only table";

/**
 * Whether a table file is GM-only: its header says gm: true. Read from the header lines alone
 * when the file does not read, so a broken GM-only table is still kept from the party.
 */
export function isGmTableText(text: string): boolean {
  const p = parseTableFile(text);
  if (p.ok) return p.table.gm;
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  return /^gm:\s*true\s*$/m.test(head);
}

/** A table file in the format parseTableFile reads. */
export function serializeTable(t: {
  readonly id: string;
  readonly name: string;
  readonly dice: string | null;
  readonly gm: boolean;
  readonly entries: readonly string[];
  readonly text: string | null;
  readonly encounter?: EncounterConditions | null;
}): string {
  return [
    "---",
    "bardo: table",
    `id: ${t.id}`,
    `name: ${JSON.stringify(t.name)}`,
    ...(t.dice === null ? [] : [`dice: ${t.dice}`]),
    ...(t.gm ? ["gm: true"] : []),
    ...(t.encounter ? serializeConditions(t.encounter) : []),
    "---",
    "",
    `# ${t.name.replace(/^#+/, "")}`,
    "",
    ...(t.text === null ? [] : [t.text.trim(), ""]),
    ...t.entries.map((e) => `- ${e}`),
    "",
  ].join("\n");
}

/** A new id for a table: valid, and not a name an agent loads as instructions. */
export const isTableId = (id: string) => isNewId(id);

/** The body as a player view may read it: its GM-only notes left out. */
export const playerBody = (t: Table) => stripGmOnly(t.body).trim();

/** The table's dice as written: d66, the expression, or the weighted die. */
export const diceNotation = (t: Table) =>
  t.dice.kind === "d66"
    ? "d66"
    : t.dice.kind === "expr"
      ? t.dice.notation
      : `1d${t.entries.reduce((s, e) => s + e.weight, 0)}`;

/** An entry's place on the dice, as written: 3-5, 7, or its weight. */
export const entryKey = (t: Table, e: TableEntry) =>
  t.dice.kind === "weighted"
    ? `${e.weight}`
    : e.min === e.max
      ? `${e.min}`
      : `${e.min}-${e.max}`;
