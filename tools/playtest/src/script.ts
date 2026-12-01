// A playtest script: the player's lines, the scripted GM's bardo commands for each line, and
// which structural assertions the run must pass. Scripts live in tools/playtest/scripts/.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ScriptName } from "./args.ts";

/** The rules a player line approves: their ids, or "*" (any, in a rulebook script). */
export type Approves = readonly string[] | "*";

const RULE_ID = /^[a-z][a-z0-9_-]{0,63}$/;

export interface Turn {
  readonly player: string;
  /**
   * The rules this line approves, by id (each may be approved from this turn on, once drafted
   * before it). "*": every rule shown so far, for a rulebook script whose ids the agent picks.
   */
  readonly approves?: Approves;
  /** The scripted GM's commands for this line: bardo arguments, without --campaign. */
  readonly scripted: readonly (readonly string[])[];
  /**
   * Files the scripted GM writes before its commands, by path in the campaign, as an agent
   * writes a rule file from the rulebook in its own words: a `rules/<id>.md` path only.
   */
  readonly writes?: Readonly<Record<string, string>>;
}

export interface AssertConfig {
  /** Live (not undone) events per command, and "total". */
  readonly minEvents?: Readonly<Record<string, number>>;
  /** `who` learns something alone during `turns`; no one in `others` holds a claim of it. */
  readonly scout?: {
    readonly who: string;
    readonly others: readonly string[];
    readonly turns: readonly number[];
  };
  /** Every rule approval follows an approving player line given after the rule was drafted. */
  readonly approvals?: boolean;
  readonly clockAdvanced?: boolean;
  readonly worldSeeded?: boolean;
  readonly packChanged?: boolean;
  /** This NPC has a routine at the end. */
  readonly routine?: string;
  readonly travel?: boolean;
  /** At least this many rules drafted with `bardo rules add`, each with a roll. */
  readonly minDraftedRules?: number;
  /** An approved check was rolled. */
  readonly checkUsed?: boolean;
  /** No 8-word shingle of the private rulebook text is in a tracked file of the repo. */
  readonly shingles?: boolean;
  /** Session zero was finished (`bardo setup done`). */
  readonly setupDone?: boolean;
  /**
   * How session zero went: `bardo setup` ran first, questions came one at a time (at most
   * `maxAnswersPerTurn` answers recorded in a turn), every question has an answer, play waited
   * for `setup done`, no SETUP_PENDING loop, and the limits answer holds `limitsWords`.
   */
  readonly sessionZero?: {
    readonly limitsWords: readonly string[];
    readonly maxAnswersPerTurn: number;
  };
  /**
   * Modules (M7): AGENTS.md describes exactly the modules that are on, and the new value of a
   * fact `bardo set` changed with no party member there never reaches a player view.
   */
  readonly modules?: boolean;
  /**
   * Tables and the oracle (M8), after any turn: every table roll and oracle answer has a reason
   * and is in the dice log, no GM-only result reaches a player view, and no oracle question is
   * asked again with nothing in between unless Bardo flagged it.
   */
  readonly tables?: boolean;
  /**
   * The script's table goals (M8): the oracle switched on, a table written and rolled on, a
   * starter table copied, an oracle question, a GM-only roll and an exploding roll.
   */
  readonly tablesCovered?: boolean;
  /**
   * Rule effects (M9), after any turn: every effect is in its check's event, no counter change
   * by hand repeats what a check's effects did in the same turn, every modifier has a reason, and
   * every check with effects ran on an approved rule.
   */
  readonly effects?: boolean;
  /**
   * The script's effect goals (M9): combat on, a rule with effects approved, damage dice on a
   * target, a cost, a modifier, a timed condition ending with the clock, and a fight with two
   * sides, a round length and a defeat.
   */
  readonly effectsCovered?: boolean;
  /**
   * Threads, clues, telling and play sessions (M10): every ended session has a recap, no recap
   * holds a GM-only word, the brief ran before every session after the first, every found clue
   * taught its finder a claim, and a falsehood told is in the listener's knowledge, flagged as a
   * misconception only in the GM view. With `storyCovered`, the script's story goals were played.
   */
  readonly story?: boolean;
  readonly storyCovered?: boolean;
  /**
   * People, factions and clocks (M11): an NPC's profile, a --gm bond, a secret member and a GM
   * clock stay out of every player view; a public countdown fills exactly once; a reputation
   * shows on a character's sheet; and the script's goals were played.
   */
  readonly people?: boolean;
  /**
   * Players, safety and growth (M12): an advance changed exactly what the advancement rule
   * gives, the paused game changed nothing but what a pause allows, a handout's text is in no
   * other character's view, the limits head the brief, the spotlight names the quieter player,
   * and the script's goals were played.
   */
  readonly players?: boolean;
  /**
   * M17: a deep world. The party crossed a border between two polities and met one of a faith's
   * clergy whose feast is on the calendar; a travel under the built-in pack named here took a
   * way of its jump kind (that world may be undone since); the world is what its seed and pack
   * make.
   */
  readonly deepWorld?: { readonly starfaring: string };
  /**
   * Gear, items and money (M13): the purses balance, each bought stack exists, a thing worn to 0
   * shows broken, a closed container's contents out of the party's reach stay out of every player
   * view, and the script's goals were played.
   */
  readonly economy?: boolean;
  /**
   * Languages (M17): speech in a tongue no party member speaks leaves its words out of every
   * player view, speech in one a party member has learned shows them, and each lexicon is the
   * one its seed and people give.
   */
  readonly languages?: boolean;
  /**
   * Exploration (M14): a hidden way is in no party output before it is discovered and on the
   * map after; each journey's time is what the kind of way and the weather make of its legs;
   * the supplies fell by the days travelled; and the script's goals were played.
   */
  readonly explore?: boolean;
  /**
   * Encounters, downtime and puzzles (M14): every encounter roll's and check's dice are logged,
   * each downtime moved the clock by its span, a puzzle's solution is in no party view but the
   * players' own answer, and the script's goals were played.
   */
  readonly encounters?: boolean;
  /**
   * The world moving on its own (M16): the factions' clocks moved by the ticks, a price rose
   * after a buy, the party heard a rumour only after arriving where it had reached, and the days
   * previewed are the days that passed.
   */
  readonly simulation?: boolean;
}

export interface Script {
  readonly name: string;
  readonly description: string;
  /** "example": a copy of examples/test-campaign; "init": an empty `bardo init` campaign. */
  readonly start: "example" | "init";
  /** Copy the private rulebook (BARDO_PRIVATE_RULEBOOK_DIR) into the campaign's rulebook/. */
  readonly rulebook?: boolean;
  readonly turns: readonly Turn[];
  readonly assert: AssertConfig;
}

export const SCRIPTS_DIR = fileURLToPath(
  new URL("../scripts/", import.meta.url),
);

const ASSERT_KEYS = new Set([
  "minEvents",
  "scout",
  "approvals",
  "clockAdvanced",
  "worldSeeded",
  "packChanged",
  "routine",
  "travel",
  "minDraftedRules",
  "checkUsed",
  "shingles",
  "setupDone",
  "sessionZero",
  "modules",
  "tables",
  "tablesCovered",
  "effects",
  "effectsCovered",
  "story",
  "storyCovered",
  "people",
  "players",
  "deepWorld",
  "economy",
  "languages",
  "explore",
  "encounters",
  "simulation",
]);

/** Checks the shape of a parsed script; returns the problems found. */
export function validateScript(s: unknown): string[] {
  const out: string[] = [];
  const o = s as Record<string, unknown>;
  if (typeof o !== "object" || o === null) return ["not an object"];
  if (typeof o.name !== "string") out.push("name: a string");
  if (o.start !== "example" && o.start !== "init")
    out.push('start: "example" or "init"');
  if (!Array.isArray(o.turns) || o.turns.length === 0)
    out.push("turns: a non-empty array");
  else
    o.turns.forEach((t: Record<string, unknown>, i: number) => {
      if (typeof t?.player !== "string" || t.player.trim() === "")
        out.push(`turns[${i}].player: a non-empty string`);
      if (
        !Array.isArray(t?.scripted) ||
        !t.scripted.every(
          (c: unknown) =>
            Array.isArray(c) &&
            c.length > 0 &&
            c.every((a) => typeof a === "string"),
        )
      )
        out.push(`turns[${i}].scripted: an array of argument arrays`);
      if (
        t?.approves !== undefined &&
        !(t.approves === "*"
          ? o.rulebook === true
          : Array.isArray(t.approves) &&
            t.approves.length > 0 &&
            t.approves.every(
              (r: unknown) => typeof r === "string" && RULE_ID.test(r),
            ))
      )
        out.push(
          `turns[${i}].approves: a list of rule ids, or "*" in a rulebook script`,
        );
      if (
        t?.writes !== undefined &&
        (typeof t.writes !== "object" ||
          t.writes === null ||
          !Object.entries(t.writes).every(
            ([path, text]) =>
              /^rules\/[a-z][a-z0-9_-]{0,63}\.md$/.test(path) &&
              typeof text === "string",
          ))
      )
        out.push(`turns[${i}].writes: rules/<id>.md paths and their text`);
      if (
        Array.isArray(t?.scripted) &&
        t.scripted.some(
          (c: unknown) => Array.isArray(c) && c.includes("--campaign"),
        )
      )
        out.push(`turns[${i}].scripted: --campaign is the harness's`);
    });
  const a = o.assert as Record<string, unknown> | undefined;
  if (typeof a !== "object" || a === null) out.push("assert: an object");
  else
    for (const k of Object.keys(a))
      if (!ASSERT_KEYS.has(k)) out.push(`assert.${k}: unknown`);
  return out;
}

export function loadScript(name: ScriptName, dir = SCRIPTS_DIR): Script {
  const parsed = JSON.parse(readFileSync(`${dir}${name}.json`, "utf8"));
  const problems = validateScript(parsed);
  if (problems.length > 0)
    throw new Error(`Script ${name} is invalid: ${problems.join("; ")}`);
  if (parsed.name !== name)
    throw new Error(`Script ${name} calls itself "${parsed.name}".`);
  return parsed as Script;
}

/**
 * The first N turns of a script (a smoke run). It keeps the invariants every run must hold
 * (approvals follow approving lines, no rulebook text in the repo, the scout's turns when all
 * were played) and drops the script's goals (minimum events, clock, world, travel, rules
 * drafted), which the unplayed lines would have reached.
 */
export function firstTurns(s: Script, n: number | null): Script {
  if (n === null || n >= s.turns.length) return s;
  const a = s.assert;
  return {
    ...s,
    turns: s.turns.slice(0, n),
    assert: {
      ...invariantsOf(a),
      ...(a.scout?.turns.every((t) => t <= n) ? { scout: a.scout } : {}),
    },
  };
}

/**
 * The assertions of a script that hold after any turn, so a run of any length is graded on
 * them: approvals follow approving lines, no book text is in the repo, AGENTS.md describes the
 * modules that are on, no unseen value reaches a player view, and table rolls and oracle
 * answers are reasoned, logged, kept from player views when GM-only and never asked again
 * unflagged, and rule effects stay in their check's event, are never applied again by hand,
 * and ran on approved rules with reasoned modifiers.
 */
export function invariantsOf(a: AssertConfig): AssertConfig {
  return {
    ...(a.approvals ? { approvals: a.approvals } : {}),
    ...(a.shingles ? { shingles: a.shingles } : {}),
    ...(a.modules ? { modules: a.modules } : {}),
    ...(a.tables ? { tables: a.tables } : {}),
    ...(a.effects ? { effects: a.effects } : {}),
  };
}
