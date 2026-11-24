import { parseExpr, rollExpr } from "../dice/expr.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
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
import { starterTableText } from "../tables/starter.ts";
import { parseTableFile, type Table, tablePath } from "../tables/table.ts";
import type { CommitContext } from "../world.ts";
import {
  type FileSet,
  type Plan,
  plan,
  type RollDraft,
  validLine,
} from "./plan.ts";
import { rollIdFor } from "./roll.ts";
import {
  reachable,
  readTables,
  type TableFiles,
  tableOf,
  tableRollRefusal,
} from "./table.ts";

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
  /** The starter tables a twist copied into the campaign, because it had none of its own. */
  readonly twistCopied: readonly string[];
  readonly gm: boolean;
}

const die = (text: string) => {
  const p = parseExpr(text);
  if (!p.ok) throw new Error(text);
  return p.expr;
};
const D100 = die("1d100");
const TWIST = die(TWIST_DIE);

/**
 * One question put to the oracle at the odds the GM chose: a d100 for the answer, a d20 for a
 * twist, and on a twist one word from each inspiration table. A campaign without its own
 * inspiration table gets the starter one copied into tables/ in the same event, so every later
 * twist rolls the same words. Logged like a roll, with the question as its reason.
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
  const copies: FileSet[] = [];
  const twistTables: Table[] = [];
  for (const id of TWIST_TABLES) {
    if (world.files.has(id)) {
      const t = tableOf(id, world.files);
      if (isRefusal(t)) return t;
      if (!input.gm && [t, ...reachable(t, tables)].some((x) => x.gm))
        return refuse(
          "TABLE_GM_ONLY",
          `The oracle's twist rolls on ${id}, which is GM-only or names a GM-only table, so a player-visible question could show a GM-only entry.`,
          "Ask with --gm, or make the table one the player may see.",
        );
      twistTables.push(t);
      continue;
    }
    const content = starterTableText(id) ?? "";
    const parsed = parseTableFile(content);
    if (!parsed.ok)
      throw new Error(`decideOracle: the starter ${id} does not read`);
    copies.push({ path: tablePath(id), content });
    twistTables.push(parsed.table);
  }
  const all = new Map(tables);
  for (const t of twistTables) all.set(t.id, t);
  const lookup = (id: string) => all.get(id) ?? null;
  // Whether a twist could roll is settled before the d100, so no answer depends on it.
  for (const t of twistTables) {
    const issue = tableRollIssue(t.id, 1, lookup);
    if (issue) return tableRollRefusal(t.id, 1, issue);
  }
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
  const copied = twist
    ? copies.map((c) => c.path.slice("tables/".length, -".md".length))
    : [];
  const warnings: Warning[] = copied.length
    ? [
        {
          code: "TABLE_COPIED",
          message: `The twist copied Bardo's starter ${copied.join(" and ")} into tables/, since the campaign had none: edit ${copied.length > 1 ? "them" : "it"} to fit the setting.`,
        },
      ]
    : [];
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
    changes: twist ? copies : [],
    rolls,
    output: {
      oracleQuestion: question,
      oracleOdds: odds,
      oracleRoll: answerRoll.id,
      oracleTotal: answerRoll.total,
      oracleAnswer: answer,
      oracleTwist: twist,
      twistWords: twist ? words : null,
      twistCopied: copied,
      gm: input.gm,
    },
    warnings,
  });
}
