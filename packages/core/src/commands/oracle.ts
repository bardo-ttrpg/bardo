import { parseExpr, rollExpr } from "../dice/expr.ts";
import { isRefusal, type Refusal, refuse } from "../errors.ts";
import { isMember } from "../guards.ts";
import {
  answerFor,
  ODDS,
  type Odds,
  type OracleAnswer,
  TWIST_DIE,
  TWIST_FACE,
} from "../oracle/oracle.ts";
import type { Rng } from "../rng.ts";
import { rollTable, tableRollIssue } from "../tables/roll.ts";
import { MAX_TABLE_ROLLS, type Table, worstRolls } from "../tables/table.ts";
import type { CommitContext } from "../world.ts";
import { type Plan, plan, type RollDraft, validLine } from "./plan.ts";
import { rollIdFor } from "./roll.ts";
import {
  reachable,
  reachedName,
  readTables,
  type TableFiles,
  tableOf,
  tableRollRefusal,
} from "./table.ts";

/** The refusal when a twist table is missing: switching the oracle on copied it, so it was deleted by hand. */
export const missingTwistTable = (id: string): Refusal =>
  refuse(
    "UNKNOWN_TABLE",
    `The oracle's twist rolls on tables/${id}.md, which is missing.`,
    `Copy the starter one back with bardo table add ${id} --from starter:${id}, edit it to fit the setting if you like, then ask again.`,
  );

/** The tables a twist rolls on, one word each: an action, then a subject. */
export const TWIST_TABLES = [
  "inspiration-action",
  "inspiration-subject",
] as const;

export interface OracleInput {
  readonly question: string;
  readonly odds: string;
  readonly gm: boolean;
}

export interface OracleOutput {
  readonly oracleQuestion: string;
  readonly oracleOdds: Odds;
  readonly oracleRoll: string;
  readonly oracleTotal: number;
  readonly oracleAnswer: OracleAnswer;
  readonly oracleTwist: boolean;
  /** The twist's two words, an action and a subject; null without a twist. */
  readonly twistWords: readonly string[] | null;
  readonly gm: boolean;
}

/**
 * The most rolls one question can make whatever the dice: the d100, the d20 and, on a twist, the
 * worst pick on each twist table. Null when a twist table is missing or some dice could not roll it.
 */
export function questionWorstRolls(
  tables: ReadonlyMap<string, Table>,
): number | null {
  let most = 2;
  for (const id of TWIST_TABLES) {
    const w = worstRolls(id, (t) => tables.get(t) ?? null);
    if (typeof w !== "number") return null;
    most += w;
  }
  return most;
}

/** The refusal for a question whose twist could pass the cap: the two twist tables together make too many rolls. */
export const twistTooManyRolls = (most: number): Refusal =>
  refuse(
    "BAD_TABLE",
    `A question rolls a d100, a d20 and, on a twist, one pick on each of ${TWIST_TABLES.join(" and ")}, which together can make up to ${most} rolls; one event makes at most ${MAX_TABLE_ROLLS}.`,
    "Cut the inline dice or the tables those two name, then run bardo check.",
  );

const die = (text: string) => {
  const p = parseExpr(text);
  if (!p.ok) throw new Error(text);
  return p.expr;
};
const D100 = die("1d100");
const TWIST = die(TWIST_DIE);

/**
 * One question put to the oracle at the odds the GM chose: a d100 for the answer, a d20 for a
 * twist, and on a twist one word from each inspiration table. Switching the oracle on copied the
 * starter inspiration tables in; a question never writes a file, so nothing the party can see
 * tells a twist from none. Logged like a roll, with the question as its reason.
 */
export function decideOracle(
  input: OracleInput,
  world: { readonly files: TableFiles },
  ctx: CommitContext,
  rng: Rng,
): Plan<OracleOutput> | Refusal {
  const question = input.question.trim();
  if (!validLine(question, 200))
    return refuse(
      "BAD_TEXT",
      "The question is one line of up to 200 characters.",
    );
  if (!isMember(ODDS, input.odds))
    return refuse(
      "USAGE",
      `--odds is ${ODDS.join(", ")}: how likely a yes is, judged from the fiction.`,
    );
  const odds = input.odds;
  const tables = readTables(world.files);
  const twistTables: Table[] = [];
  for (const id of TWIST_TABLES) {
    if (!world.files.has(id)) return missingTwistTable(id);
    const t = tableOf(id, world.files, input.gm);
    if (isRefusal(t)) return t;
    if (!input.gm && [t, ...reachable(t, tables)].some((x) => x.gm))
      return refuse(
        "TABLE_GM_ONLY",
        `The oracle's twist rolls on ${id}, which is GM-only or names a GM-only table, so a player-visible question could show a GM-only entry.`,
        "Ask with --gm, or make the table one the player may see.",
      );
    twistTables.push(t);
  }
  const lookup = (id: string) => tables.get(id) ?? null;
  // Whether a twist could roll is settled before the d100, so no answer depends on it.
  for (const t of twistTables) {
    const issue = tableRollIssue(t.id, 1, lookup);
    if (issue)
      return tableRollRefusal(
        t.id,
        1,
        issue,
        reachedName(world.files, input.gm),
      );
  }
  const most = questionWorstRolls(tables);
  if (most === null)
    throw new Error("decideOracle: a twist table passed tableRollIssue");
  if (most > MAX_TABLE_ROLLS) return twistTooManyRolls(most);
  const rolls: RollDraft[] = [];
  const draft = (expr: string, r: ReturnType<typeof rollExpr>): RollDraft => {
    const d: RollDraft = {
      id: rollIdFor(ctx.seq, rolls.length),
      expr,
      who: null,
      reason: question,
      check: null,
      terms: r.terms,
      total: r.total,
      ...(input.gm ? { gm: true } : {}),
    };
    rolls.push(d);
    return d;
  };
  const answerRoll = draft("1d100", rollExpr(rng, D100, {}));
  const answer = answerFor(answerRoll.total, odds);
  const twist = draft(TWIST_DIE, rollExpr(rng, TWIST, {})).total === TWIST_FACE;
  const words: string[] = [];
  if (twist) {
    for (const t of twistTables) {
      const r = rollTable(rng, t.id, 1, {
        lookup,
        who: null,
        reason: question,
        gm: input.gm,
        rollId: (n) => rollIdFor(ctx.seq, rolls.length + n),
      });
      if (!r.ok)
        throw new Error(
          `decideOracle: ${t.id} passed tableRollIssue, then ${r.issue}`,
        );
      rolls.push(...r.rolls);
      words.push(r.picks[0]?.text ?? "");
    }
  }
  return plan({
    command: "oracle",
    summary: `${input.gm ? "GM-only: " : ""}Asked the oracle (${odds}): ${question} ${answer} (${answerRoll.total})${twist ? `; a twist: ${words.join(" / ")}` : ""}`,
    data: {
      question,
      odds,
      answer,
      total: answerRoll.total,
      twist,
      ...(twist ? { words } : {}),
      ...(input.gm ? { gm: true } : {}),
    },
    rolls,
    output: {
      oracleQuestion: question,
      oracleOdds: odds,
      oracleRoll: answerRoll.id,
      oracleTotal: answerRoll.total,
      oracleAnswer: answer,
      oracleTwist: twist,
      twistWords: twist ? words : null,
      gm: input.gm,
    },
  });
}
