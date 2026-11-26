import {
  conditionCount,
  type EncounterConditions,
  serializeConditions,
} from "../encounters/conditions.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import type { EventLine } from "../log/events.ts";
import type { Rng } from "../rng.ts";
import {
  rollTable,
  type TablePick,
  type TableRollIssue,
} from "../tables/roll.ts";
import { STARTER_NAMES, starterTableText } from "../tables/starter.ts";
import {
  crossTableIssues,
  diceNotation,
  entryKey,
  GM_TABLE,
  isGmTableText,
  isTableId,
  MAX_TABLE_DEPTH,
  MAX_TABLE_ROLLS,
  parseTableFile,
  playerBody,
  type Table,
  type TableParse,
  tableIssueText,
  tablePath,
  tableRefs,
  worstRolls,
} from "../tables/table.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { presentAt } from "../world/perception.ts";
import type { CommitContext, Entity } from "../world.ts";
import { engineOf, type Plan, plan, validLine, validProse } from "./plan.ts";
import { rollIdFor } from "./roll.ts";

/** tables/<id>.md as the CLI read it: its text and parse, or null when there is none. */
export type TableLookup = {
  readonly text: string;
  readonly parse: TableParse;
  /** The log made it with --gm (table add --gm), whatever the file says now. */
  readonly gmLogged?: boolean;
} | null;

/** The ids of the tables the log made with --gm: GM-only even after the file is broken or deleted. */
export const gmLoggedTables = (
  events: readonly EventLine[],
): ReadonlySet<string> =>
  new Set(
    events.flatMap((e) =>
      e.command === "table" &&
      e.data.action === "add" &&
      e.data.gm === true &&
      typeof e.data.table === "string"
        ? [e.data.table]
        : [],
    ),
  );

/** Whether a table file is GM-only: the log made it with --gm, or its header says so (isGmTableText). */
export const isGmTableFile = (f: NonNullable<TableLookup>): boolean =>
  f.gmLogged === true || isGmTableText(f.text);

/** Every table file of the campaign by id, as read (a file that does not read is still listed). */
export type TableFiles = ReadonlyMap<string, NonNullable<TableLookup>>;

/** The tables of `files` that read, by id. */
export const readTables = (files: TableFiles): Map<string, Table> =>
  new Map(
    [...files.entries()].flatMap(([id, f]) =>
      f.parse.ok && f.parse.table.id === id ? [[id, f.parse.table]] : [],
    ),
  );

/** The table `id`, or why it cannot be rolled or shown; a party view's refusal never names a GM-only one. */
export function tableOf(
  id: string,
  files: TableFiles,
  gm: boolean,
): Table | Refusal {
  if (!isTableId(id))
    return refuse("UNKNOWN_TABLE", `“${id}” is not a table id.`);
  const f = files.get(id);
  if (!f)
    return refuse(
      "UNKNOWN_TABLE",
      `No table file tables/${id}.md.`,
      "List the tables with bardo table, write one with bardo table add, or copy a starter table (bardo table add <id> --from starter:<name>).",
    );
  const named = !gm && isGmTableFile(f) ? GM_TABLE : `tables/${id}.md`;
  const fix =
    gm || named !== GM_TABLE
      ? "Fix the file by hand, then run bardo check --accept."
      : "Fix the file by hand (bardo check --gm names it), then run bardo check --accept.";
  if (!f.parse.ok)
    return refuse(
      "BAD_FILE",
      `${named} does not read: ${tableIssueText(f.parse.issue)}${f.parse.line ? ` (line ${f.parse.line})` : ""}.`,
      fix,
    );
  if (f.parse.table.id !== id)
    return refuse("BAD_FILE", `${named} names a different id.`, fix);
  return f.parse.table;
}

/** Every table `t` names, and the ones those name, once each. */
export function reachable(
  t: Table,
  tables: ReadonlyMap<string, Table>,
): Table[] {
  const out = new Map<string, Table>();
  const walk = (x: Table) => {
    for (const id of tableRefs(x)) {
      const next = tables.get(id);
      if (next && !out.has(id) && next.id !== t.id) {
        out.set(id, next);
        walk(next);
      }
    }
  };
  walk(t);
  return [...out.values()];
}

export interface TableAddInput {
  readonly id: string;
  readonly name: string | null;
  readonly entries: readonly string[];
  readonly dice: string | null;
  readonly gm: boolean;
  readonly text: string | null;
  /** `starter:<name>`: copy one of Bardo's starter tables. */
  readonly from: string | null;
  /** An encounter table's conditions (bardo encounter add); absent for a plain table. */
  readonly encounter?: EncounterConditions;
}

export interface TableAddOutput {
  readonly tableId: string;
  /** A GM-only table's output is the GM view, so it names the table too. */
  readonly tableName: string;
  readonly tableDice: string;
  readonly gm: boolean;
  readonly entryCount: number;
  readonly path: string;
  readonly starterFrom: string | null;
  /** An encounter table: it fitsSituation where and when its conditions say (absent for a plain table). */
  readonly encounter?: true;
}

export function decideTableAdd(
  input: TableAddInput,
  world: { readonly exists: boolean; readonly files: TableFiles },
  _ctx: CommitContext,
): Plan<TableAddOutput> | Refusal {
  if (!isTableId(input.id)) return refuse("BAD_ID");
  if (world.exists) {
    const theirs = world.files.get(input.id);
    return !input.gm && theirs && isGmTableFile(theirs)
      ? refuse(
          "TABLE_EXISTS",
          `That id belongs to ${GM_TABLE}.`,
          "Pick another id, or add --gm to work on it as the GM.",
        )
      : refuse(
          "TABLE_EXISTS",
          `tables/${input.id}.md already exists.`,
          "Show it with bardo table show, edit the file and run bardo check --accept, or pick another id.",
        );
  }
  let content: string;
  let starter: string | null = null;
  if (input.from !== null) {
    const m = /^starter:(.+)$/.exec(input.from);
    const name = m?.[1] ?? "";
    if (!m || !STARTER_NAMES.includes(name))
      return refuse(
        "USAGE",
        `--from names a starter table: starter:${STARTER_NAMES.join(", starter:")}.`,
      );
    if (
      input.entries.length ||
      input.dice !== null ||
      input.name !== null ||
      input.text !== null ||
      input.gm ||
      (input.encounter !== undefined &&
        conditionCount(input.encounter) +
          (input.encounter.chance === null ? 0 : 1) >
          0)
    )
      return refuse(
        "USAGE",
        "--from copies a starter table as it is: leave out --name, --entry, --dice, --text, --gm and the conditions, then edit the copy and run bardo check --accept.",
      );
    content = starterTableText(name, input.id) ?? "";
    starter = name;
  } else {
    if (input.name === null || !validLine(input.name, 200))
      return refuse(
        "USAGE",
        "--name is the table's name, one line of up to 200 characters.",
      );
    if (input.entries.length === 0)
      return refuse(
        "USAGE",
        'Give the entries with --entry "<text>" (repeatable): "3-5: <text>" with --dice, or "<weight>: <text>" or just "<text>" without.',
      );
    for (const e of input.entries)
      if (!validLine(e, 320))
        return refuse(
          "BAD_TEXT",
          "Each --entry is one line of up to 300 characters.",
        );
    if (input.text !== null && !validProse(input.text))
      return refuse(
        "BAD_TEXT",
        "--text must be prose of up to 8,000 characters.",
      );
    content = serializeTableInput(input);
  }
  const parsed = parseTableFile(content);
  if (!parsed.ok)
    return refuse(
      "BAD_TABLE",
      `The table does not read: ${tableIssueText(parsed.issue)}.`,
      "Fix the entries or the dice and run the command again.",
    );
  const t = parsed.table;
  const tables = readTables(world.files);
  const key = (i: readonly string[]) => i.join("\u0000");
  const before = new Set(crossTableIssues(tables).map(key));
  tables.set(t.id, t);
  const after = crossTableIssues(tables);
  const own = after.find(([id]) => id === t.id);
  if (own) {
    const named = world.files.get(own[2]);
    return refuse(
      "BAD_TABLE",
      crossIssueText(
        own[1],
        own[2],
        input.gm,
        named !== undefined && isGmTableFile(named),
      ),
      "Fix the entries and run the command again.",
    );
  }
  // A table another one names can push that one past a cap it kept before.
  const caused = after.find(
    (i) => i[1] === "TABLE_TOO_MANY_ROLLS" && !before.has(key(i)),
  );
  if (caused)
    return refuse(
      "BAD_TABLE",
      `With it, ${!input.gm && tables.get(caused[0])?.gm ? GM_TABLE : caused[0]} could make up to ${caused[2]} rolls in one roll; at most ${MAX_TABLE_ROLLS}.`,
      "Fix the entries and run the command again.",
    );
  const limit = tableCountLimit(t, tables);
  return plan({
    warnings: limit < MAX_TABLE_COUNT ? [countLimitedWarning(t.id, limit)] : [],
    command: "table",
    summary: `Added the table ${t.id}${t.gm ? " (GM only)" : ""}${starter ? ` from the starter ${starter}` : ""}`,
    data: {
      action: "add",
      table: t.id,
      ...(starter ? { from: starter } : {}),
      ...(t.gm ? { gm: true } : {}),
      ...(t.encounter ? { encounter: true } : {}),
    },
    changes: [{ path: tablePath(t.id), content }],
    output: {
      tableId: t.id,
      tableName: t.name,
      tableDice: diceNotation(t),
      gm: t.gm,
      entryCount: t.entries.length,
      path: tablePath(t.id),
      starterFrom: starter,
      ...(t.encounter ? { encounter: true as const } : {}),
    },
  });
}

const serializeTableInput = (input: TableAddInput) =>
  [
    "---",
    "bardo: table",
    `id: ${input.id}`,
    `name: ${JSON.stringify(input.name)}`,
    ...(input.dice === null ? [] : [`dice: ${input.dice}`]),
    ...(input.gm ? ["gm: true"] : []),
    ...(input.encounter ? serializeConditions(input.encounter) : []),
    "---",
    "",
    `# ${(input.name ?? input.id).replace(/^#+/, "")}`,
    "",
    ...(input.text === null ? [] : [input.text.trim(), ""]),
    ...input.entries.map((e) => `- ${e.trim()}`),
    "",
  ].join("\n");

/**
 * What a cross-table issue means; only the GM's view (`gm`) names the GM-only table a player table
 * names. `hidden`: the table it names is GM-only, or so is the table with the issue, so a party
 * view does not name it.
 */
export const crossIssueText = (
  issue: string,
  detail: string,
  gm: boolean,
  hidden = false,
) =>
  issue === "UNKNOWN_TABLE"
    ? hidden && !gm
      ? "It names a table that does not read."
      : `It names {table:${detail}}, which is not a table that reads.`
    : issue === "GM_TABLE_REF"
      ? `It names ${gm ? `the GM-only table ${detail}` : GM_TABLE}, so a player-visible roll would show a GM-only entry. Make this table GM-only too (gm: true), or name another table.`
      : issue === "TABLE_CYCLE"
        ? "Its tables name each other in a loop, so a roll would never end."
        : issue === "TABLE_TOO_MANY_ROLLS"
          ? `One roll on it can make up to ${detail} rolls, its inline dice and the tables it names included; at most ${MAX_TABLE_ROLLS}.`
          : `Its tables name each other ${detail} deep; at most 4.`;

export interface TableRollInput {
  readonly id: string;
  readonly count: number;
  readonly who: string | null;
  readonly reason: string | null;
  readonly gm: boolean;
}

/** One pick as an output shows it: the roll, its total, the entry with its placeholders filled in. */
export interface PickView {
  readonly pickRoll: string;
  readonly pickTotal: number;
  readonly pickText: string;
  readonly pickNested: readonly PickView[];
  readonly tableId: string;
}

export interface TableRollOutput {
  readonly tableId: string;
  readonly tableName: string;
  readonly tableDice: string;
  readonly gm: boolean;
  readonly who: string | null;
  readonly reason: string | null;
  readonly tablePicks: readonly PickView[];
}

export const pickView = (p: TablePick): PickView => ({
  pickRoll: p.roll,
  pickTotal: p.total,
  pickText: p.text,
  pickNested: p.nested.map(pickView),
  tableId: p.table,
});

export const MAX_TABLE_COUNT = 20;

/**
 * TABLE_COUNT_LIMITED: one roll on the table can make so many rolls that --count must stay low.
 * `id` null: a GM-only table in a party view, which never names it.
 */
export const countLimitedWarning = (
  id: string | null,
  limit: number,
): Warning => ({
  code: "TABLE_COUNT_LIMITED",
  message: `One roll on ${id ?? "it"} can make many rolls (its inline dice and the tables it names), so bardo table roll ${id ?? "<id>"} takes --count ${limit} at most: an event makes at most ${MAX_TABLE_ROLLS} rolls.`,
});

/** The largest --count table `t` can be rolled with: fewer than MAX_TABLE_COUNT when its rolls are many. */
export function tableCountLimit(
  t: Table,
  tables: ReadonlyMap<string, Table>,
): number {
  const w = worstRolls(t.id, (id) =>
    id === t.id ? t : (tables.get(id) ?? null),
  );
  return typeof w === "number"
    ? Math.min(MAX_TABLE_COUNT, Math.floor(MAX_TABLE_ROLLS / w))
    : 0;
}

export function decideTableRoll(
  input: TableRollInput,
  world: {
    readonly files: TableFiles;
    /**
     * Where the roller stands, for who saw it: someone's roll is seen by its roller's perceivers
     * (world/perception.ts), as a plain roll is. Absent: no one is recorded.
     */
    readonly present?: {
      readonly roller: Entity;
      readonly entities: ReadonlyMap<string, Entity>;
      readonly calendar: CalendarDef | null;
      readonly party: readonly string[];
    };
  },
  ctx: CommitContext,
  rng: Rng,
): Plan<TableRollOutput> | Refusal {
  const t = tableOf(input.id, world.files, input.gm);
  if (isRefusal(t)) return t;
  if (
    !Number.isInteger(input.count) ||
    input.count < 1 ||
    input.count > MAX_TABLE_COUNT
  )
    return refuse("USAGE", "--count is between 1 and 20.");
  if (input.reason !== null && !validLine(input.reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  const tables = readTables(world.files);
  if (!input.gm) {
    if (t.gm)
      return refuse(
        "TABLE_GM_ONLY",
        `That is ${GM_TABLE}: no player view may show what it gives.`,
        "Roll it with --gm, and never show that output to the player.",
      );
    const hidden = reachable(t, tables).find((x) => x.gm);
    if (hidden)
      return refuse(
        "TABLE_GM_ONLY",
        `The table ${t.id} names ${GM_TABLE}, so a player-visible roll could show a GM-only entry.`,
        `Roll it with --gm, or make ${t.id} name another table.`,
      );
  }
  const r = rollTable(rng, t.id, input.count, {
    lookup: (id) => tables.get(id) ?? null,
    who: input.who,
    reason: input.reason,
    gm: input.gm,
    rollId: (n) => rollIdFor(ctx.seq, n),
  });
  if (!r.ok)
    return tableRollRefusal(
      t.id,
      input.count,
      r,
      reachedName(world.files, input.gm),
    );
  const warnings: Warning[] = [];
  if (input.reason === null)
    warnings.push({
      code: "ROLL_WITHOUT_REASON",
      message: "Give every roll a --reason, so history explains it.",
    });
  const why = input.reason ? ` (${input.reason})` : "";
  const results = r.picks.map((p) => p.text);
  return plan({
    command: "table",
    summary: `${input.gm ? "GM-only: " : ""}${input.who ?? "GM"} rolled on ${t.name} (${diceNotation(t)}): ${r.picks.map((p) => `${p.total}: ${p.text}`).join("; ")}${why}`,
    data: {
      action: "roll",
      table: t.id,
      count: input.count,
      who: input.who,
      reason: input.reason,
      results,
      ...(input.gm ? { gm: true } : {}),
      // someone's roll in front of the party is theirs to see, and to weigh for re-rolls (review
      // m10-fixes-8 P3-2); a --gm one nobody saw
      ...(world.present
        ? {
            seen: input.gm
              ? []
              : presentAt(
                  world.present.roller,
                  world.present.entities,
                  world.present.calendar,
                  engineOf(ctx).clock,
                  world.present.party,
                ),
          }
        : {}),
    },
    rolls: r.rolls,
    output: {
      tableId: t.id,
      tableName: t.name,
      tableDice: diceNotation(t),
      gm: input.gm,
      who: input.who,
      reason: input.reason,
      tablePicks: r.picks.map(pickView),
    },
    warnings,
  });
}

/** How a view names a table a roll reaches: a party view never names a GM-only one. */
export const reachedName =
  (files: TableFiles, gm: boolean) =>
  (id: string): string => {
    const f = files.get(id);
    return !gm && f && isGmTableFile(f) ? GM_TABLE : `{table:${id}}`;
  };

/** Why a roll on `id` is refused: whatever the dice would show, as tableRollIssue found before the first die. */
export function tableRollRefusal(
  id: string,
  count: number,
  r: TableRollIssue,
  /** How the view names a table the roll reaches: a party view says GM_TABLE for a GM-only one. */
  named: (id: string) => string = (t) => `{table:${t}}`,
): Refusal {
  if (r.issue !== "TOO_MANY_ROLLS")
    return r.issue === "UNKNOWN_TABLE"
      ? refuse(
          "UNKNOWN_TABLE",
          `The table ${id} can reach ${named(r.table)}, which is not a table that reads.`,
          "Fix the entry, or add that table, then run bardo check.",
        )
      : refuse(
          "BAD_TABLE",
          `The tables ${id} names go more than ${MAX_TABLE_DEPTH} deep.`,
          "Fix the tables, then run bardo check.",
        );
  const most = Math.floor(MAX_TABLE_ROLLS / r.worst);
  return refuse(
    "BAD_TABLE",
    `One roll on ${id} can make up to ${r.worst} rolls, so ${count} could make ${r.worst * count}; at most ${MAX_TABLE_ROLLS}.`,
    most > 0
      ? `Roll it at most ${most} at once (--count ${most}).`
      : "Fix the tables, then run bardo check.",
  );
}

export interface TableSummary {
  readonly tableId: string;
  readonly tableName: string;
  readonly tableDice: string;
  readonly gm: boolean;
  readonly entryCount: number;
}

const summaryOf = (t: Table): TableSummary => ({
  tableId: t.id,
  tableName: t.name,
  tableDice: diceNotation(t),
  gm: t.gm,
  entryCount: t.entries.length,
});

/** The tables a view may list: GM-only ones for the GM alone; files that do not read, by path. */
export function tableList(
  files: TableFiles,
  gm: boolean,
): {
  readonly tableList: readonly TableSummary[];
  readonly unreadable: readonly string[];
  readonly starterNames: readonly string[];
} {
  const tables = [...readTables(files).values()].filter((t) => gm || !t.gm);
  return {
    tableList: tables.map(summaryOf),
    unreadable: [...files.entries()]
      .filter(
        ([id, f]) =>
          (!f.parse.ok || f.parse.table.id !== id) && (gm || !isGmTableFile(f)),
      )
      .map(([id]) => tablePath(id)),
    starterNames: STARTER_NAMES,
  };
}

export interface TableShow extends TableSummary {
  readonly tableText: string;
  readonly tableEntries: readonly {
    readonly entryKey: string;
    readonly entryText: string;
  }[];
}

/** One table as a view may see it: a GM-only table is the GM's alone, GM-only notes too. */
export function tableShow(
  id: string,
  files: TableFiles,
  gm: boolean,
): TableShow | Refusal {
  const t = tableOf(id, files, gm);
  if (isRefusal(t)) return t;
  if (t.gm && !gm)
    return refuse(
      "TABLE_GM_ONLY",
      `That is ${GM_TABLE}.`,
      "Add --gm to show it, and never show that output to the player.",
    );
  return {
    ...summaryOf(t),
    tableText: gm ? t.body.trim() : playerBody(t),
    tableEntries: t.entries.map((e) => ({
      entryKey: entryKey(t, e),
      entryText: e.text,
    })),
  };
}
