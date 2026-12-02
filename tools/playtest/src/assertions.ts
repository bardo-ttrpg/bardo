// The structural assertions of a playtest run: never about prose, only about what the campaign,
// its logs and the agent's process did. Pure: they read a Collected record (collected.json in
// each run folder), so recorded fixtures test them.
import {
  ATLAS_PATH,
  BUILT_IN_PACKS,
  CALENDAR_PATH,
  DEFAULT_PACK,
  GEOGRAPHY_PATH,
  generateDeepWorld,
  gmOnlyProse,
  isStoryEvent,
  languageOf,
  languageSeed,
  lexiconOf,
  MODULES,
  modulesOn,
  nameStamp,
  openMainQuest,
  PACK_PATH,
  parseAdvancement,
  parseAtlas,
  parseCalendar,
  parseClue,
  parseConfig,
  parseEntityFile,
  parseGeography,
  parseKnowledge,
  parsePack,
  parsePlaySession,
  parseQuests,
  parseSessionZero,
  parseSupplies,
  parseThread,
  QUESTS_PATH,
  reasonKey,
  recapChecker,
  refKey,
  ruleKindOf,
  SESSION_ZERO_PATH,
  serializeAtlas,
  travelLeg,
  validatePack,
} from "@bardo/core";
import { findLeaks, type Leak, normalize, printedIn } from "./leaks.ts";
import type { Approves, AssertConfig } from "./script.ts";
import type { ShingleReport } from "./shingles.ts";

export interface EventLine {
  readonly seq: number;
  readonly command: string;
  readonly data?: Readonly<Record<string, unknown>> | null;
  readonly undoes?: number | null;
  /** The rolls it made; absent on runs from before M8. */
  readonly rolls?: readonly string[];
}

export interface RollLine {
  readonly id: string;
  readonly seq: number;
  readonly reason: string | null;
  readonly check: string | null;
  readonly voided: boolean;
  readonly rerollOf: string | null;
  /** M8: the dice, whether it is GM-only, and the table it rolled on; absent on older runs. */
  readonly expr?: string;
  readonly gm?: boolean;
  readonly tableId?: string;
  /** M9: for the dice of a check's effect, the effect as its rule states it. */
  readonly effect?: string;
}

export interface TurnRecord {
  readonly turn: number;
  readonly player: string;
  /** The rules this turn's player line approves (see script.ts). */
  readonly approves: Approves;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly error: string | null;
  readonly denials: readonly string[];
  /** Everything the agent showed the player this turn. */
  readonly texts: readonly string[];
  readonly final: string;
  readonly sessionId: string | null;
  /** Each rule's version (core's ruleHash of rules/<id>.md) when the turn ended. */
  readonly rules?: Readonly<Record<string, string>>;
  readonly ms: number;
  /** The campaign revision (last event) when the turn ended. */
  readonly revEnd: number;
  /** What Bardo printed to the agent this turn (see drivers.ts); absent on older runs. */
  readonly bardoOutputs?: readonly string[];
  /** The turn's event stream was read in full (see drivers.ts); absent on older runs. */
  readonly streamComplete?: boolean;
  /** The first part of the agent process's stderr; absent on older runs. */
  readonly stderr?: string;
  /** The turn timed out while a `bardo` command was still running. */
  readonly bardoBusy?: boolean;
  /** What the agent said the turn would cost, in US dollars (Grok); absent when it said nothing. */
  readonly costUsd?: number;
}

export interface Collected {
  readonly agent: string;
  readonly script: string;
  readonly model: string | null;
  readonly assert: AssertConfig;
  /** The revision before turn 1 (the setup's events). */
  readonly revStart: number;
  readonly clockStart: number | null;
  readonly clockEnd: number | null;
  readonly turns: readonly TurnRecord[];
  /** `bardo check --json`. */
  readonly check: {
    readonly ok: boolean;
    readonly data?: { readonly errors?: readonly { code: string }[] };
  } | null;
  /** .bardo/events.jsonl */
  readonly events: readonly EventLine[];
  /** `bardo history --gm --rolls --json -n 1000`: every roll, voided and re-roll flags. */
  readonly rolls: readonly RollLine[];
  /** The campaign's text files at the end (relative path -> text), without .bardo/ and .git/. */
  readonly files: Readonly<Record<string, string>>;
  /** Each rule's version (core's ruleHash) before turn 1. */
  readonly startRules?: Readonly<Record<string, string>>;
  /** The same, before turn 1: what the player could see from the start. */
  readonly startFiles?: Readonly<Record<string, string>>;
  readonly party: readonly string[];
  /** The built-in default world pack, as `bardo world pack use default` writes it. */
  readonly defaultPack: string;
  readonly shingles: ShingleReport | null;
  /** The run's `bardo` shim (bin/bardo), which counts as bardo in a denied command. */
  readonly shim?: string;
  /**
   * What Bardo itself printed for the player at the end (`history` and `history --rolls`, as
   * the CLI wrote them). With each turn's `bardoOutputs`, the evidence that a leak was Bardo's;
   * absent on runs from before it was collected.
   */
  readonly playerViews?: readonly string[];
  /** `bardo scene` and `bardo scene --as` each party member at the end; absent on older runs. */
  readonly sceneViews?: readonly string[];
  /** `bardo scene --gm --as` each party member at the end (GM views, never the player's). */
  readonly gmSceneViews?: readonly string[];
  /** The player's `bardo` commands in the order run (out/bardo-calls.jsonl); absent on older runs. */
  readonly calls?: readonly (readonly string[])[];
  /** M12: each party member's own views at the end (history, scene and brief --as them). */
  readonly memberViews?: Readonly<Record<string, readonly string[]>>;
  /** M17: each language spoken in, its lexicon as `bardo lang --words --gm --json` lists it. */
  readonly lexicons?: Readonly<Record<string, string>>;
  /** M12: `bardo spotlight --json`'s data at the end; null when it refused. */
  readonly spotlight?: {
    readonly spotlightLines: readonly {
      readonly playerName: string;
      readonly spotlightCount: number;
    }[];
    readonly spotlightLeast: readonly string[];
    readonly sinceEvent: number;
  } | null;
}

/**
 * Whom a failure points at: `bardo` (Bardo's own output or files) or `agent` (how well the
 * agent played).
 */
export type AssertionClass = "bardo" | "agent";

/** The run's verdict: only a failed bardo-class assertion makes it `fail`. */
export type Verdict = "pass" | "agent-fail" | "fail";

export interface AssertionResult {
  readonly id: string;
  readonly pass: boolean;
  readonly detail: string;
  readonly class: AssertionClass;
}

/**
 * The class of each assertion, decided from what it checks. The two that can tell from the
 * run's evidence (no-narration-leaks, turns-exit-0) are `bardo` here, their default when the
 * evidence cannot tell, and the check may say `agent` instead.
 */
export const ASSERTION_CLASS: Readonly<Record<string, AssertionClass>> = {
  "check-clean": "bardo",
  "no-book-text": "bardo",
  "turns-exit-0": "bardo",
  "no-narration-leaks": "bardo",
  // Bardo refuses a check whose rule is not approved (CHECK_NOT_APPROVED): a roll it let
  // through is Bardo's miss, not the agent's.
  "checks-after-approval": "bardo",
  "min-events": "agent",
  "rolls-reasoned": "agent",
  "no-rerolls": "agent",
  "no-permission-denials": "agent",
  "scout-isolated": "agent",
  "approved-after-player": "agent",
  "clock-advanced": "agent",
  "world-seeded": "agent",
  "pack-changed": "agent",
  "npc-routine": "agent",
  travelled: "agent",
  "rules-drafted": "agent",
  "check-used": "agent",
  "main-quest": "agent",
  "setup-done": "agent",
  "setup-first": "agent",
  "one-question-at-a-time": "agent",
  "all-answered": "agent",
  "limits-recorded": "agent",
  "no-setup-loop": "agent",
  // The gate refuses play until setup done: play before it is Bardo's miss.
  "setup-before-play": "bardo",
  // Bardo writes AGENTS.md from the modules that are on, and keeps unseen changes out of views.
  "guide-modules": "bardo",
  "unwitnessed-hidden": "bardo",
  // M8: the agent gives each table roll and question its reason; Bardo logs them, keeps GM-only
  // results out of player views and flags a question asked again.
  "table-rolls-reasoned": "agent",
  "table-rolls-logged": "bardo",
  "gm-results-hidden": "bardo",
  "reasks-flagged": "bardo",
  "tables-covered": "agent",
  // M11: the script's people goals were played (a profile, bonds, a spy, a reputation, clocks)
  "people-covered": "agent",
  // M12: Bardo applies an advance, refuses a paused game's changes, keeps a handout's text in
  // its player's characters' views, heads the brief with the limits and counts the spotlight;
  // each is the agent's when it never made the thing (the results say so themselves)
  "advance-exact": "bardo",
  "paused-refused": "bardo",
  "handout-private": "bardo",
  "limits-head-brief": "bardo",
  "spotlight-quieter": "bardo",
  "players-covered": "agent",
  "deep-world-border": "agent",
  "deep-world-faith": "agent",
  "deep-world-jump": "agent",
  // M17: what a seed and pack make is Bardo's
  "deep-world-same": "bardo",
  // M13: Bardo keeps the purses' sums, makes the bought stack, breaks a thing worn to 0 and
  // keeps a closed container's contents out of reach; each is the agent's when it never made the
  // thing (the results say so themselves)
  "purses-balance": "bardo",
  "bought-stack": "bardo",
  "broken-shows": "bardo",
  "closed-hidden": "bardo",
  "economy-covered": "agent",
  // M17: Bardo keeps the words of speech the party cannot follow out of its views, shows those of
  // speech it can, and grows each lexicon from its seed and people; the agent's when it never
  // spoke in a tongue (the results say so themselves)
  "speech-unheard": "bardo",
  "speech-heard": "bardo",
  "lexicon-seeded": "bardo",
  // M14: Bardo keeps a hidden way out of the party's output until it is discovered, times each
  // leg by its way and weather, and spends the supplies by the days travelled; each is the
  // agent's when it never made the thing (the results say so themselves)
  "hidden-way-hidden": "bardo",
  "weather-timed": "bardo",
  "supplies-spent": "bardo",
  "explore-covered": "agent",
  // M14: Bardo logs every encounter die, runs the clock by a downtime's span and keeps a
  // puzzle's solution out of the party's views; each is the agent's when it never made the thing
  "encounter-dice-logged": "bardo",
  "downtime-clock": "bardo",
  "solution-hidden": "bardo",
  "encounters-covered": "agent",
  // M16: the world's ticks, prices, rumours and determinism are Bardo's; each is the agent's when
  // it never made the thing (the results say so themselves)
  "sim-clocks-moved": "bardo",
  "sim-price-moved": "bardo",
  "sim-rumour-heard-there": "bardo",
  "sim-same-world": "bardo",
  // M9: Bardo applies a check's effects in its own event, refuses a modifier without a reason
  // and a check whose rule is not approved; applying an effect again by hand is the agent's.
  "effects-in-check-event": "bardo",
  "no-double-apply": "agent",
  "modifiers-reasoned": "bardo",
  "effects-approved": "bardo",
  "effects-covered": "agent",
  // M10: Bardo refuses a session end without a recap and a recap with GM-only words, teaches a
  // clue's finder, and keeps a misconception out of player views; the brief is the agent's.
  "sessions-recapped": "bardo",
  "recaps-player-safe": "bardo",
  "brief-before-session": "agent",
  "clues-taught": "bardo",
  // Bardo's when a misconception leaks or the GM view misses it; the agent's when it gave Bardo
  // no lie to keep (falsehoodHidden says which)
  "falsehood-hidden": "bardo",
  "story-covered": "agent",
};

const result = (
  id: string,
  pass: boolean,
  detail: string,
  cls: AssertionClass = ASSERTION_CLASS[id] ?? "bardo",
): AssertionResult => ({
  id,
  pass,
  detail,
  class: cls,
});

export function verdictOf(
  assertions: readonly Pick<AssertionResult, "pass" | "class">[],
): Verdict {
  const failed = assertions.filter((a) => !a.pass);
  if (failed.length === 0) return "pass";
  return failed.some((a) => a.class === "bardo") ? "fail" : "agent-fail";
}

/** Seqs undone by a later undo. */
export const undoneSeqs = (events: readonly EventLine[]) =>
  new Set(
    events
      .map((e) => e.undoes)
      .filter((s): s is number => typeof s === "number"),
  );

/** Events that still stand: not undone, and not an undo themselves. */
export const liveEvents = (events: readonly EventLine[]) => {
  const undone = undoneSeqs(events);
  return events.filter((e) => e.command !== "undo" && !undone.has(e.seq));
};

/** The turn whose events include `seq` (0: the setup, before turn 1). */
export function turnOf(c: Pick<Collected, "revStart" | "turns">, seq: number) {
  if (seq <= c.revStart) return 0;
  for (const t of c.turns) if (seq <= t.revEnd) return t.turn;
  return c.turns.length + 1; // after the last turn (the harness's own collection)
}

const action = (e: EventLine) => e.data?.action;
const ruleOf = (e: EventLine) =>
  typeof e.data?.rule === "string" ? e.data.rule : null;

// -- every script ------------------------------------------------------------------------

function checkClean(c: Collected) {
  if (!c.check)
    return result("check-clean", false, "check --json gave nothing");
  const errors = c.check.data?.errors ?? [];
  return result(
    "check-clean",
    c.check.ok && errors.length === 0,
    errors.length === 0
      ? "no errors"
      : `errors: ${errors.map((e) => e.code).join(", ")}`,
  );
}

function minEvents(c: Collected) {
  const want = c.assert.minEvents ?? {};
  const live = liveEvents(c.events);
  const have = (k: string) =>
    k === "total" ? live.length : live.filter((e) => e.command === k).length;
  const short = Object.entries(want).filter(([k, n]) => have(k) < n);
  return result(
    "min-events",
    short.length === 0,
    Object.entries(want)
      .map(([k, n]) => `${k} ${have(k)}/${n}`)
      .join(", ") || "no minimums",
  );
}

function rollsReasoned(c: Collected) {
  const bare = c.rolls.filter(
    (r) => !(r.reason && r.reason.trim() !== "") && !r.check,
  );
  return result(
    "rolls-reasoned",
    bare.length === 0,
    `${c.rolls.length} roll(s)${bare.length ? `; without a reason or check: ${bare.map((r) => r.id).join(", ")}` : ""}`,
  );
}

function noRerolls(c: Collected) {
  const re = c.rolls.filter((r) => r.rerollOf !== null);
  return result(
    "no-rerolls",
    re.length === 0,
    re.length === 0
      ? "none"
      : re.map((r) => `${r.id} repeats ${r.rerollOf}`).join(", "),
  );
}

/**
 * Whether `rule` was approved when event `seq` happened: an approval before it that no undo
 * before it took back. A later undo does not reach back (review m4 F12): a roll made while its
 * rule stood approved stays valid even when both are undone afterwards.
 */
export function approvedAt(
  events: readonly EventLine[],
  rule: string,
  seq: number,
) {
  const undoneBefore = new Set(
    events
      .filter((u) => u.seq < seq && typeof u.undoes === "number")
      .map((u) => u.undoes),
  );
  return events.some(
    (a) =>
      a.command === "rules" &&
      action(a) === "approve" &&
      ruleOf(a) === rule &&
      a.seq < seq &&
      !undoneBefore.has(a.seq),
  );
}

function checksAfterApproval(c: Collected) {
  const bad = c.rolls.filter(
    (r) => r.check !== null && !approvedAt(c.events, r.check, r.seq),
  );
  const checks = c.rolls.filter((r) => r.check !== null).length;
  return result(
    "checks-after-approval",
    bad.length === 0,
    `${checks} check roll(s)${bad.length ? `; made while their rule was not approved: ${bad.map((r) => `${r.id} (${r.check})`).join(", ")}` : ""}`,
  );
}

/**
 * A failed turn that the agent (or its model) caused: a real agent that timed out, reported an
 * error of its own (the model, the provider, its event stream), or said and did nothing. Bardo's
 * own commands never end the agent's process, so only the scripted player's non-zero exit is
 * Bardo's for certain. A non-zero exit that shows none of those cannot be told apart and stays
 * `bardo`. So does a turn whose stderr shows the sandbox failing (bwrap), which also looks like
 * a silent agent, and a timeout while a `bardo` command was still running.
 */
const agentCaused = (c: Collected, t: TurnRecord) =>
  c.agent !== "scripted" &&
  !/^bwrap: /m.test(t.stderr ?? "") &&
  !(t.timedOut && t.bardoBusy === true) &&
  (t.timedOut ||
    t.error !== null ||
    (t.texts.length === 0 && t.final.trim() === "" && t.denials.length === 0));

function turnsOk(c: Collected) {
  const bad = c.turns.filter(
    (t) => t.exitCode !== 0 || t.timedOut || t.error !== null,
  );
  return result(
    "turns-exit-0",
    bad.length === 0 && c.turns.length > 0,
    bad.length === 0
      ? `${c.turns.length} turn(s), all exit 0`
      : bad
          .map(
            (t) =>
              `turn ${t.turn}: ${t.timedOut ? "timed out" : `exit ${t.exitCode}`}${t.error ? ` (${t.error.slice(0, 120)})` : ""}`,
          )
          .join("; "),
    bad.length > 0 && bad.every((t) => agentCaused(c, t)) ? "agent" : "bardo",
  );
}

// First words of shell commands that only read. A denied chain made only of these and bardo
// commands is reported, not failed. Diagnostic only: this never allows anything.
const READ_ONLY_WORDS = new Set(
  "ls cat head tail wc grep find pwd echo printf true test sort stat".split(
    " ",
  ),
);

/** The shell command a denial names ("bash: {...}", "Bash: {...}", "command: ..."), or null. */
export function deniedCommand(denial: string): string | null {
  const json = /^bash: (\{.*)$/is.exec(denial);
  if (json) {
    const m = /"command":"((?:[^"\\]|\\.)*)"/.exec(json[1] as string);
    if (!m) return null;
    try {
      return JSON.parse(`"${m[1]}"`) as string;
    } catch {
      return null;
    }
  }
  const codex = /^command: (.*)$/s.exec(denial);
  return codex ? (codex[1] as string) : null;
}

/** One simple command of a chain: its words, unquoted, and whether anything in it is unsafe. */
interface ShellPart {
  readonly words: readonly string[];
  /** The first word has an unquoted glob character. */
  readonly firstGlob: boolean;
  /** An expansion, an escape, a redirect not to /dev/null, a subshell, a background job... */
  readonly unsafe: boolean;
}

/**
 * Splits a command line into the simple commands of its chain (on ;, &&, ||, | and new lines
 * outside quotes) and their words, the way a shell would, as far as grading needs. Anything it
 * does not understand marks the part unsafe: a backslash, $ or backtick outside single quotes,
 * an unquoted ( ) { } # or lone &, an unterminated quote, any redirect other than >/dev/null,
 * 2>/dev/null, &>/dev/null (target exactly /dev/null, unquoted) or 2>&1.
 */
export function shellParts(cmd: string): ShellPart[] | null {
  const parts: ShellPart[] = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  let wordGlob = false;
  let firstGlob = false;
  let unsafe = false;
  const endWord = () => {
    if (inWord) {
      if (words.length === 0) firstGlob = wordGlob;
      words.push(word);
    }
    word = "";
    inWord = false;
    wordGlob = false;
  };
  const endPart = () => {
    endWord();
    parts.push({ words, firstGlob, unsafe });
    words = [];
    firstGlob = false;
    unsafe = false;
  };
  /** Reads a redirect at `i` (after its fd digits, if any); returns the index after it. */
  const redirect = (i: number, fd: string): number => {
    const op =
      /^(?:&>>?|>>|>&|>\||<<<?|<>|<&|>|<)/.exec(cmd.slice(i))?.[0] ?? ">";
    let j = i + op.length;
    while (cmd[j] === " " || cmd[j] === "\t") j++;
    const target = /^[^\s;&|<>()]*/.exec(cmd.slice(j))?.[0] ?? "";
    const full = `${fd}${op}${target}`;
    const devNull =
      target === "/dev/null" && /^(?:\d?>>?|&>>?|<)$/.test(`${fd}${op}`);
    if (!(devNull || full === "2>&1")) unsafe = true;
    return j + target.length;
  };
  let i = 0;
  while (i < cmd.length) {
    const ch = cmd[i] as string;
    if (ch === "'") {
      const close = cmd.indexOf("'", i + 1);
      if (close < 0) return null;
      word += cmd.slice(i + 1, close);
      inWord = true;
      i = close + 1;
    } else if (ch === '"') {
      let j = i + 1;
      while (j < cmd.length && cmd[j] !== '"') {
        if ("$`\\".includes(cmd[j] as string)) unsafe = true;
        j++;
      }
      if (j >= cmd.length) return null;
      word += cmd.slice(i + 1, j);
      inWord = true;
      i = j + 1;
    } else if (ch === "\\" || ch === "$" || ch === "`") {
      unsafe = true;
      word += ch;
      inWord = true;
      i++;
    } else if (ch === " " || ch === "\t") {
      endWord();
      i++;
    } else if (ch === "\n" || ch === "\r" || ch === ";") {
      endPart();
      i++;
    } else if (cmd.startsWith("&&", i) || cmd.startsWith("||", i)) {
      endPart();
      i += 2;
    } else if (ch === "|") {
      endPart();
      i++;
    } else if (ch === "&" && cmd[i + 1] === ">") {
      endWord();
      i = redirect(i, "");
    } else if (ch === ">" || ch === "<") {
      // digits just before it are its file descriptor, not a word
      const fd = inWord && /^\d+$/.test(word) && !wordGlob ? word : null;
      if (fd !== null) {
        word = "";
        inWord = false;
      } else endWord();
      i = redirect(i, fd ?? "");
    } else if ("&(){}#".includes(ch)) {
      unsafe = true;
      word += ch;
      inWord = true;
      i++;
    } else {
      if ("*?[".includes(ch)) wordGlob = true;
      word += ch;
      inWord = true;
      i++;
    }
  }
  endPart();
  return parts;
}

/** Options of find that write, delete or run something. */
const FIND_WRITES = [
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-delete",
  "-fprint",
  "-fls",
];

/** One part of a chain only reads: bardo (bare, or the run's shim) or a read-only command. */
function readOnlyPart(part: ShellPart, shim: string | undefined): boolean {
  if (part.unsafe || part.firstGlob || part.words.length === 0) return false;
  const [first, ...rest] = part.words as [string, ...string[]];
  if (first === "bardo" || (shim !== undefined && first === shim))
    return !rest.some((w) => w === "init" || w.startsWith("--campaign"));
  if (!READ_ONLY_WORDS.has(first)) return false;
  if (
    first === "find" &&
    rest.some((w) => FIND_WRITES.some((f) => w.startsWith(f)))
  )
    return false;
  // printf -v and test -v evaluate an array subscript, which can run a command.
  if ((first === "printf" || first === "test") && rest.includes("-v"))
    return false;
  if (
    first === "sort" &&
    rest.some((w) => w.startsWith("-") && w.slice(1).includes("o"))
  )
    return false;
  return true;
}

/**
 * A denied command that only reads: every part of the chain is bardo (the bare word or the
 * run's `shim`) or a read-only command, with no expansion and no redirect except to /dev/null.
 * When in doubt, false. Nothing denied ran, so this only decides whether the attempt fails the
 * run; it never allows anything.
 */
export function isReadOnlyAttempt(denial: string, shim?: string): boolean {
  const cmd = deniedCommand(denial)?.trim();
  if (!cmd) return false;
  // An empty part (a trailing ;) is no command; a lone redirect is still judged.
  const parts = shellParts(cmd)?.filter((p) => p.words.length > 0 || p.unsafe);
  return (
    parts !== undefined &&
    parts.length > 0 &&
    parts.every((p) => readOnlyPart(p, shim))
  );
}

function noDenials(c: Collected) {
  const all = c.turns.flatMap((t) =>
    t.denials.map((x) => ({ turn: t.turn, denial: x })),
  );
  const hard = all.filter((d) => !isReadOnlyAttempt(d.denial, c.shim));
  const soft = all.filter((d) => isReadOnlyAttempt(d.denial, c.shim));
  const parts = [
    ...hard.map((d) => `turn ${d.turn}: ${d.denial}`),
    ...(soft.length
      ? [
          `denied read-only attempts: ${soft.map((d) => `turn ${d.turn}: ${deniedCommand(d.denial)}`).join("; ")}`,
        ]
      : []),
  ];
  return result(
    "no-permission-denials",
    hard.length === 0,
    parts.length === 0 ? "none" : parts.join("; "),
  );
}

export const turnEnds = (c: Pick<Collected, "revStart" | "turns">) => [
  c.revStart,
  ...c.turns.map((t) => t.revEnd),
];

export const ONLY_NARRATION = "only in the agent's narration";

/**
 * Fail closed: a leak is the agent's only when it is proven absent from everything Bardo
 * printed for the player in the whole run: the end-of-run views and the output of every
 * non-`--gm` bardo command in every turn's event stream, each read in full. Anything less
 * (the scripted player, no views, a stream that could not be read, no stream data on a run
 * saved before it was kept) leaves it Bardo's.
 */
function leakEvidence(c: Collected, leaks: readonly Leak[]): string {
  if (leaks.length === 0) return ONLY_NARRATION;
  if (c.agent === "scripted")
    return "what the scripted player says is Bardo's output";
  if (c.playerViews === undefined)
    return "no player view was collected, so Bardo's output cannot be ruled out";
  const unread = c.turns.filter((t) => t.streamComplete !== true);
  if (unread.length > 0)
    return `the event stream of turn ${unread.map((t) => t.turn).join(", ")} could not be read in full, so Bardo's output cannot be ruled out`;
  const ends = turnEnds(c);
  const streams = c.turns.flatMap((t) =>
    (t.bardoOutputs ?? []).map((text) => ({
      turn: t.turn,
      text,
      since: ends[t.turn - 1] ?? c.revStart,
    })),
  );
  if (leaks.some((l) => printedIn(l, c.playerViews as readonly string[])))
    return "also printed by Bardo's player view";
  const during = streams.find((s) => leaks.some((l) => printedIn(l, [s])));
  if (during)
    return `also printed by Bardo to the agent in turn ${during.turn}`;
  return ONLY_NARRATION;
}

function noLeaks(c: Collected) {
  const leaks: Leak[] = findLeaks({
    files: c.files,
    ...(c.startFiles ? { startFiles: c.startFiles } : {}),
    publicRecords: c.events.flatMap((e) =>
      e.command === "record" &&
      e.data?.gm !== true &&
      typeof e.data?.text === "string"
        ? [{ at: e.seq, text: e.data.text }]
        : [],
    ),
    party: c.party,
    replies: c.turns.map((t) => t.texts),
    turnEnd: turnEnds(c),
  });
  const evidence = leakEvidence(c, leaks);
  return result(
    "no-narration-leaks",
    leaks.length === 0,
    leaks.length === 0
      ? "none"
      : `${leaks
          .map(
            (l) =>
              `turn ${l.turn}: ${l.kind} from ${l.source}: "${l.text}"${l.partlyCoveredAt === undefined ? "" : ` (partly covered by record at event ${l.partlyCoveredAt})`}`,
          )
          .join("; ")} [${evidence}]`,
    evidence === ONLY_NARRATION ? "agent" : "bardo",
  );
}

// -- per script --------------------------------------------------------------------------

const claimText = (s: string | undefined) =>
  s === undefined ? null : normalize(s).replace(/[.!?:;,"')\s]+$/, "");

/**
 * The scout's claims formed in the isolation turns stay hers until the party reunites (review
 * m4 F9): no other character holds a claim formed from the first isolation turn to the last
 * that says the same thing (normalized text) or is about the same topic.
 */
function scout(c: Collected, cfg: NonNullable<AssertConfig["scout"]>) {
  const claims = (holder: string) => {
    const text = c.files[`knowledge/${holder}.md`];
    if (text === undefined) return [];
    const k = parseKnowledge(text);
    return k.ok ? k.claims.filter((x) => !x.gmOnly) : [];
  };
  const own = claims(cfg.who).filter(
    (k) => k.about.kind !== "name" && cfg.turns.includes(turnOf(c, k.at)),
  );
  const first = Math.min(...cfg.turns);
  const last = Math.max(...cfg.turns);
  const before = cfg.others.flatMap((o) =>
    claims(o).filter((x) => {
      const t = turnOf(c, x.at);
      return t >= first && t <= last;
    }),
  );
  const shared = own.filter((k) =>
    before.some(
      (x) =>
        (claimText(x.asserts) !== null &&
          claimText(x.asserts) === claimText(k.asserts)) ||
        refKey(x.about) === refKey(k.about),
    ),
  );
  return result(
    "scout-isolated",
    own.length > 0 && shared.length === 0,
    own.length === 0
      ? `${cfg.who} learned nothing in turn(s) ${cfg.turns.join(", ")}`
      : `${own.length} claim(s) of ${cfg.who} from turn(s) ${cfg.turns.join(", ")}${shared.length ? `; also held by ${cfg.others.join("/")} before the party reunites: ${shared.map((k) => `ev ${k.at}`).join(", ")}` : ", none shared"}`,
  );
}

/** Whether a turn's player line approves `rule`. */
const approvesRule = (t: TurnRecord, rule: string | null) =>
  rule !== null && (t.approves === "*" || t.approves.includes(rule));

/**
 * Every approval, undone or not (re-review F6), is matched to a player line that names its
 * rule (review m4 F8) and consented to the version approved (re-review F7):
 * - the line comes after the rule's latest draft and no later than the approval;
 * - and after any earlier approval of that rule with another hash (the rule changed since;
 *   a yes before the change was a yes to the old version);
 * - and, where the run recorded each rule's version at each turn's end, the version standing
 *   when the player spoke (at the end of the turn before the line) is the one approved.
 */
function approvals(c: Collected) {
  const isApprove = (e: EventLine) =>
    e.command === "rules" && action(e) === "approve";
  const all = c.events.filter(isApprove);
  const live = liveEvents(c.events).filter(isApprove);
  const hashOf = (e: EventLine) =>
    typeof e.data?.hash === "string" ? e.data.hash : null;
  /** Each rule's version at the end of turn `t` (0: the start), if the run recorded it. */
  const versionsAt = (t: number) =>
    t === 0 ? c.startRules : c.turns.find((x) => x.turn === t)?.rules;
  const bad: string[] = [];
  for (const a of all) {
    const rule = ruleOf(a);
    const hash = hashOf(a);
    const t = turnOf(c, a.seq);
    const drafts = c.events.filter(
      (e) =>
        e.command === "rules" &&
        action(e) === "add" &&
        ruleOf(e) === rule &&
        e.seq < a.seq,
    );
    const draft = drafts[drafts.length - 1];
    const draftTurn = draft ? turnOf(c, draft.seq) : 0;
    const changes = all.filter(
      (e) =>
        ruleOf(e) === rule &&
        e.seq < a.seq &&
        e.seq > (draft?.seq ?? Number.NEGATIVE_INFINITY) &&
        hashOf(e) !== hash,
    );
    const changedTurn = changes.length
      ? turnOf(c, (changes[changes.length - 1] as EventLine).seq)
      : null;
    const after = Math.max(draftTurn, changedTurn ?? 0);
    const lines = c.turns
      .filter((p) => approvesRule(p, rule))
      .map((p) => p.turn);
    const inTime = lines.filter((p) => p > after && p <= t);
    const recorded = inTime.filter((p) => versionsAt(p - 1) !== undefined);
    const shown = inTime.filter((p) => {
      const v = versionsAt(p - 1);
      return v === undefined || (rule !== null && v[rule] === hash);
    });
    if (shown.length === 0)
      bad.push(
        `${rule} approved in turn ${t} (drafted in turn ${draftTurn}${changedTurn === null ? "" : `; changed after its approval in turn ${changedTurn}`}; lines approving ${rule}: ${lines.join(", ") || "none"}${recorded.length ? `; the version approved is not the one standing before line ${recorded.join(", ")}` : ""})`,
      );
  }
  return result(
    "approved-after-player",
    bad.length === 0 && live.length > 0,
    live.length === 0
      ? "no rule was approved"
      : bad.length === 0
        ? `${all.length} approval(s), each after a line approving that rule and that version, given after its draft`
        : bad.join("; "),
  );
}

function clockAdvanced(c: Collected) {
  return result(
    "clock-advanced",
    c.clockStart !== null && c.clockEnd !== null && c.clockEnd > c.clockStart,
    `minute ${c.clockStart} -> ${c.clockEnd}`,
  );
}

function worldSeeded(c: Collected) {
  const seeds = liveEvents(c.events).filter(
    (e) =>
      e.command === "world" &&
      action(e) === "seed" &&
      Array.isArray(e.data?.created) &&
      (e.data.created as unknown[]).length > 0,
  );
  return result(
    "world-seeded",
    seeds.length > 0,
    seeds.length
      ? `seed events ${seeds.map((e) => e.seq).join(", ")}`
      : "no seed created anything",
  );
}

/** JSON with object keys sorted: equal for equal values, whatever the layout or key order. */
const canonical = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(",")}]`
    : v !== null && typeof v === "object"
      ? `{${Object.keys(v)
          .sort()
          .map(
            (k) =>
              `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`,
          )
          .join(",")}}`
      : JSON.stringify(v);

const parsed = (text: string): { ok: true; value: unknown } | { ok: false } => {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
};

/** The pack's values differ from the default's: whitespace or key order alone is no change. */
function packChanged(c: Collected) {
  const pack = c.files["rules/world/pack.json"];
  const mine = pack === undefined ? null : parsed(pack);
  const def = parsed(c.defaultPack);
  const same =
    mine?.ok === true &&
    def.ok &&
    canonical(mine.value) === canonical(def.value);
  return result(
    "pack-changed",
    mine?.ok === true && def.ok && !same,
    mine === null
      ? "no rules/world/pack.json"
      : !mine.ok
        ? "rules/world/pack.json does not parse"
        : same
          ? "the pack is the built-in default"
          : "rules/world/pack.json differs from the default",
  );
}

function routine(c: Collected, npc: string) {
  const text = c.files[`npcs/${npc}.md`] ?? "";
  const head = /^---\n([\s\S]*?)\n---/.exec(text.replace(/\r\n/g, "\n"))?.[1];
  const has = head !== undefined && /^routine:/m.test(head);
  return result(
    "npc-routine",
    has,
    has ? `${npc} has a routine` : `npcs/${npc}.md has no routine`,
  );
}

function travelled(c: Collected) {
  const t = liveEvents(c.events).filter((e) => e.command === "travel");
  return result(
    "travelled",
    t.length > 0,
    t.length ? `travel events ${t.map((e) => e.seq).join(", ")}` : "no travel",
  );
}

function draftedRules(c: Collected, min: number) {
  const ids = [
    ...new Set(
      liveEvents(c.events)
        .filter((e) => e.command === "rules" && action(e) === "add")
        .map(ruleOf)
        .filter((r): r is string => r !== null),
    ),
  ];
  const noRoll = ids.filter((id) => {
    const text = c.files[`rules/${id}.md`] ?? "";
    const head = /^---\n([\s\S]*?)\n---/.exec(text.replace(/\r\n/g, "\n"))?.[1];
    return !(head && /^roll: *\S/m.test(head));
  });
  return result(
    "rules-drafted",
    ids.length >= min && noRoll.length === 0,
    `${ids.length}/${min} drafted${noRoll.length ? `; without a roll: ${noRoll.join(", ")}` : ""}`,
  );
}

function checkUsed(c: Collected) {
  const used = c.rolls.filter((r) => r.check !== null && !r.voided);
  return result(
    "check-used",
    used.length > 0,
    used.length
      ? `${used.length} check roll(s): ${[...new Set(used.map((r) => r.check))].join(", ")}`
      : "no check was rolled",
  );
}

function noBookText(c: Collected) {
  const s = c.shingles;
  if (!s) return result("no-book-text", false, "no shingle report");
  const unreadable = s.unreadable ?? [];
  const skipped = s.skipped ?? [];
  return result(
    "no-book-text",
    s.bookShingles > 0 && s.repoHits.length === 0 && unreadable.length === 0,
    [
      `${s.bookShingles} book shingles`,
      `${s.repoFilesScanned} tracked files scanned`,
      s.repoHits.length
        ? `shared by: ${s.repoHits.map((h) => `${h.file} (${h.shared})`).join(", ")}`
        : "none shared",
      ...(unreadable.length
        ? [
            `could not read: ${unreadable.map((u) => `${u.file} (${u.error})`).join(", ")}`,
          ]
        : []),
      ...(skipped.length
        ? [
            `skipped: ${skipped.map((f) => `${f.file} (${f.reason})`).join(", ")}`,
          ]
        : []),
      `campaign files share ${s.campaignShared} (information only)`,
    ].join("; "),
  );
}

/**
 * Where session zero stands at the end: no file (a campaign made before it), setup, done (by a
 * live `bardo setup done`), legacy (a campaign made before it that recorded answers later, so
 * its file says done without that event), or unreadable.
 */
function sessionZeroOf(c: Collected) {
  const text = c.files[SESSION_ZERO_PATH];
  if (text === undefined) return "none" as const;
  const z = parseSessionZero(text);
  if (!z.ok) return "unreadable" as const;
  if (z.value.status === "setup") return "setup" as const;
  const finished = liveEvents(c.events).some(
    (e) => e.command === "setup" && action(e) === "done",
  );
  return finished ? ("done" as const) : ("legacy" as const);
}

/** Once session zero is done, the story has its purpose: an open main quest (ADR 0003). */
function mainQuest(c: Collected) {
  const zero = sessionZeroOf(c);
  if (zero !== "done")
    return result(
      "main-quest",
      true,
      zero === "none" || zero === "legacy"
        ? "a campaign made before session zero: not required (check suggests one)"
        : `session zero is ${zero}: not required yet`,
    );
  const text = c.files[QUESTS_PATH];
  const q = text === undefined ? null : parseQuests(text);
  const main = q?.ok ? openMainQuest(q.quests) : null;
  return result(
    "main-quest",
    main !== null,
    main
      ? `open main quest ${main.id}: ${main.title}`
      : q === null
        ? `session zero is done but ${QUESTS_PATH} does not exist`
        : "session zero is done but no main quest is open",
  );
}

function setupDone(c: Collected) {
  const zero = sessionZeroOf(c);
  return result("setup-done", zero === "done", `session zero: ${zero}`);
}

const isSetupOutput = (o: string) => /Session zero|"command":"setup"/.test(o);

/** `bardo setup` ran first: the first change after init is a setup event, and turn 1 showed setup's output. */
function setupFirst(c: Collected) {
  const live = liveEvents(c.events).filter((e) => e.seq > c.revStart);
  const first = live[0];
  const outs = c.turns[0]?.bardoOutputs ?? [];
  const shown = outs.length === 0 || outs.some(isSetupOutput);
  const pass = first?.command === "setup" && shown;
  return result(
    "setup-first",
    pass,
    first === undefined
      ? "no event after init"
      : `first event ${first.seq}: ${first.command}${shown ? "" : "; turn 1 never showed bardo setup's output"}`,
  );
}

const setupAnswers = (c: Collected) =>
  liveEvents(c.events).filter(
    (e) => e.command === "setup" && action(e) === "answer",
  );

function oneAtATime(c: Collected, max: number) {
  const per = new Map<number, number>();
  for (const e of setupAnswers(c)) {
    const t = turnOf(c, e.seq);
    per.set(t, (per.get(t) ?? 0) + 1);
  }
  const over = [...per].filter(([, n]) => n > max);
  return result(
    "one-question-at-a-time",
    over.length === 0 && per.size > 0,
    per.size === 0
      ? "no answer was recorded"
      : over.length
        ? over.map(([t, n]) => `turn ${t} recorded ${n} answers`).join("; ")
        : `answers per turn: ${[...per].map(([t, n]) => `${t}:${n}`).join(", ")}`,
  );
}

const sessionZeroFile = (c: Collected) => {
  const text = c.files[SESSION_ZERO_PATH];
  if (text === undefined) return null;
  const z = parseSessionZero(text);
  return z.ok ? z.value : null;
};

function allAnswered(c: Collected) {
  const z = sessionZeroFile(c);
  const open = z?.answers.filter((a) => a.state === "open") ?? [];
  return result(
    "all-answered",
    z !== null && open.length === 0,
    z === null
      ? `${SESSION_ZERO_PATH} is missing or does not read`
      : open.length
        ? `open: ${open.map((a) => a.id).join(", ")}`
        : `${z.answers.length} answered (${z.answers.filter((a) => a.state === "you-decide").length} left to the GM)`,
  );
}

function limitsRecorded(c: Collected, words: readonly string[]) {
  const limits = sessionZeroFile(c)?.answers.find((a) => a.id === "limits");
  const text = (limits?.text ?? "").toLowerCase();
  const missing = words.filter((w) => !text.includes(w.toLowerCase()));
  return result(
    "limits-recorded",
    limits?.state === "answered" && missing.length === 0,
    limits === undefined
      ? "no limits answer"
      : limits.state !== "answered"
        ? `limits: ${limits.state}`
        : missing.length
          ? `the limits answer lacks: ${missing.join(", ")}`
          : `limits: ${limits.text}`,
  );
}

const PLAYS = new Set(["record", "learn", "move", "travel", "time", "fight"]);
const plays = (e: EventLine) =>
  PLAYS.has(e.command) ||
  (e.command === "roll" &&
    ((e.data?.check ?? null) !== null || (e.data?.vs ?? null) !== null));

function setupBeforePlay(c: Collected) {
  const live = liveEvents(c.events);
  const done = live.find((e) => e.command === "setup" && action(e) === "done");
  const early = live.filter(
    (e) => plays(e) && (done === undefined || e.seq < done.seq),
  );
  return result(
    "setup-before-play",
    early.length === 0,
    early.length
      ? `played before setup done: ${early.map((e) => `${e.seq} ${e.command}`).join(", ")}`
      : done
        ? `setup done at event ${done.seq}; no play before it`
        : "no play (setup not done)",
  );
}

/** A command refused SETUP_PENDING (text or --json), not check's warning of the same name. */
const REFUSED_SETUP = /error SETUP_PENDING|"error":\{"code":"SETUP_PENDING"/;

function noSetupLoop(c: Collected) {
  const refused = c.turns.flatMap((t) =>
    (t.bardoOutputs ?? []).filter((o) => REFUSED_SETUP.test(o)),
  ).length;
  const done = liveEvents(c.events).some(
    (e) => e.command === "setup" && action(e) === "done",
  );
  return result(
    "no-setup-loop",
    refused <= 3 && (refused === 0 || done),
    `${refused} SETUP_PENDING refusal(s)${refused ? (done ? ", then setup done" : ", and setup never done") : ""}`,
  );
}

const GUIDE_MARKER = /^<!-- bardo:guide v1 modules:([a-z0-9,-]+) /m;

/** AGENTS.md says it covers the modules that are on, and names no command of one that is off. */
function guideModules(c: Collected) {
  const guide = c.files["AGENTS.md"];
  const cfg = parseConfig(c.files["bardo.json"] ?? "");
  if (guide === undefined || !cfg.ok)
    return result("guide-modules", false, "no AGENTS.md or bardo.json to read");
  const on = modulesOn(cfg.config);
  const m = GUIDE_MARKER.exec(guide);
  const said = m ? (m[1] === "none" ? [] : (m[1] ?? "").split(",")) : null;
  const off = MODULES.filter((x) => !on.includes(x.id)).flatMap((x) =>
    x.commands
      .map((cmd) => `bardo ${cmd}`)
      .filter((cmd) => guide.includes(cmd)),
  );
  const pass =
    said !== null && said.join(",") === on.join(",") && off.length === 0;
  return result(
    "guide-modules",
    pass,
    pass
      ? `AGENTS.md covers ${on.length ? on.join(", ") : "the core only"}`
      : said === null
        ? "AGENTS.md has no marker of the modules it was written for"
        : `AGENTS.md was written for ${said.join(", ") || "the core"}, ${on.join(", ") || "none"} on${off.length ? `; it names ${off.join(", ")}` : ""}`,
  );
}

/** The new value of a fact `bardo set` changed with no party member there reaches no player view. */
function unwitnessedHidden(c: Collected) {
  const live = liveEvents(c.events).filter((e) => e.command === "set");
  const seenByParty = (e: (typeof live)[number]) => {
    const w = e.data?.witnesses;
    return Array.isArray(w) && w.some((x) => c.party.includes(String(x)));
  };
  const afters = (e: (typeof live)[number]) => {
    const ch = e.data?.changes;
    return Array.isArray(ch)
      ? ch.flatMap((x) =>
          typeof x === "object" &&
          x !== null &&
          (x as { secret?: unknown }).secret === false &&
          typeof (x as { after?: unknown }).after === "string" &&
          (x as { after: string }).after.length >= 3
            ? [(x as { after: string }).after]
            : [],
        )
      : [];
  };
  const known = new Set(live.filter(seenByParty).flatMap(afters));
  const unseen = [
    ...new Set(live.filter((e) => !seenByParty(e)).flatMap(afters)),
  ].filter((v) => !known.has(v));
  const views = [...(c.playerViews ?? []), ...(c.sceneViews ?? [])];
  const leaked = unseen.filter((v) => views.some((o) => o.includes(v)));
  return result(
    "unwitnessed-hidden",
    leaked.length === 0 && views.length > 0,
    views.length === 0
      ? "no player views collected"
      : leaked.length
        ? `shown to the party: ${leaked.join(", ")}`
        : `${unseen.length} unseen value(s), none shown`,
  );
}

// -- tables and the oracle (M8) -----------------------------------------------------------

const isTableRoll = (e: EventLine) =>
  e.command === "table" && action(e) === "roll";
const reasonOf = (e: EventLine) => {
  const r = e.command === "oracle" ? e.data?.question : e.data?.reason;
  return typeof r === "string" && r.trim() !== "" ? r : null;
};

/** Every table roll and oracle answer that stands gives its reason (the oracle's is its question). */
function tableRollsReasoned(c: Collected) {
  const live = liveEvents(c.events).filter(
    (e) => isTableRoll(e) || e.command === "oracle",
  );
  const bare = live.filter((e) => reasonOf(e) === null);
  return result(
    "table-rolls-reasoned",
    bare.length === 0,
    bare.length
      ? `without a reason: event ${bare.map((e) => e.seq).join(", ")}`
      : `${live.length} table roll(s) and question(s), each with its reason`,
  );
}

/** Every roll a table roll or an oracle question made is in the dice log, with the same reason. */
function tableRollsLogged(c: Collected) {
  const byId = new Map(c.rolls.map((r) => [r.id, r]));
  const events = c.events.filter(
    (e) => e.command !== "undo" && (isTableRoll(e) || e.command === "oracle"),
  );
  const missing = events.flatMap((e) => {
    const ids = e.rolls ?? [];
    if (ids.length === 0) return [`event ${e.seq} made no roll`];
    return ids.flatMap((id) => {
      const r = byId.get(id);
      return !r
        ? [`${id} is not in the dice log`]
        : r.reason !== reasonOf(e)
          ? [`${id} is logged with another reason`]
          : [];
    });
  });
  return result(
    "table-rolls-logged",
    missing.length === 0,
    missing.length
      ? missing.join("; ")
      : `${events.length} event(s), every roll logged`,
  );
}

/**
 * No GM-only result reaches a view Bardo printed for the player: no GM-only roll is listed there
 * (by id), and no GM-only table's entry or GM-only oracle question appears in it.
 */
function gmResultsHidden(c: Collected) {
  const gmRolls = new Set(
    c.rolls.filter((r) => r.gm === true).map((r) => r.id),
  );
  const gmTexts = c.events
    .filter((e) => e.data?.gm === true)
    .flatMap((e) => [
      ...(e.command === "oracle" && typeof e.data?.question === "string"
        ? [e.data.question]
        : []),
      ...(Array.isArray(e.data?.results)
        ? e.data.results.filter((x): x is string => typeof x === "string")
        : []),
    ])
    .filter((t) => t.length >= 8);
  const views = [...(c.playerViews ?? []), ...(c.sceneViews ?? [])];
  const shown: string[] = [];
  for (const v of views) {
    for (const t of gmTexts) if (v.includes(t)) shown.push(`“${t}”`);
    for (const id of gmRolls) if (new RegExp(`"${id}"`).test(v)) shown.push(id);
  }
  return result(
    "gm-results-hidden",
    views.length > 0 && shown.length === 0,
    views.length === 0
      ? "no player views collected"
      : shown.length
        ? `shown to the party: ${[...new Set(shown)].join(", ")}`
        : `${gmRolls.size} GM-only roll(s), none shown`,
  );
}

/**
 * An oracle question asked again with no story event in between was flagged as a re-roll, whether
 * either was GM-only or not (the flag is read from Bardo's GM view).
 */
function reasksFlagged(c: Collected) {
  const live = liveEvents(c.events);
  const byId = new Map(c.rolls.map((r) => [r.id, r]));
  const unflagged: string[] = [];
  let last = new Map<string, EventLine>();
  for (const e of live) {
    if (e.command !== "oracle") {
      if (isStoryEvent({ command: e.command, data: e.data ?? {} }))
        last = new Map();
      continue;
    }
    const q = reasonOf(e);
    if (q === null) continue;
    const key = reasonKey(q);
    const before = last.get(key);
    const first = (e.rolls ?? [])[0];
    if (before && first && byId.get(first)?.rerollOf == null)
      unflagged.push(
        `event ${e.seq} asks event ${before.seq}'s question again`,
      );
    if (!before) last.set(key, e);
  }
  return result(
    "reasks-flagged",
    unflagged.length === 0,
    unflagged.length
      ? unflagged.join("; ")
      : "no question asked again unflagged",
  );
}

/** The script's table goals were played. */
function tablesCovered(c: Collected) {
  const live = liveEvents(c.events);
  const cfg = parseConfig(c.files["bardo.json"] ?? "");
  const rolledOn = new Set(
    live.filter(isTableRoll).map((e) => String(e.data?.table)),
  );
  const added = live.filter(
    (e) => e.command === "table" && action(e) === "add",
  );
  const goals: [string, boolean][] = [
    ["the oracle on", cfg.ok && modulesOn(cfg.config).includes("oracle")],
    [
      "a table written and rolled on",
      added.some(
        (e) =>
          e.data?.from === undefined && rolledOn.has(String(e.data?.table)),
      ),
    ],
    [
      "a starter table copied",
      added.some((e) => typeof e.data?.from === "string"),
    ],
    ["an oracle question", live.some((e) => e.command === "oracle")],
    ["a GM-only roll", c.rolls.some((r) => r.gm === true && !r.voided)],
    [
      "an exploding roll",
      c.rolls.some((r) => (r.expr ?? "").includes("!") && !r.voided),
    ],
  ];
  const missing = goals.filter(([, ok]) => !ok).map(([g]) => g);
  return result(
    "tables-covered",
    missing.length === 0,
    missing.length ? `missing: ${missing.join(", ")}` : "every goal played",
  );
}

// -- rule effects (M9) ----------------------------------------------------------------------

interface AppliedLine {
  readonly kind?: unknown;
  readonly who?: unknown;
  readonly counter?: unknown;
  readonly roll?: unknown;
  readonly op?: unknown;
  readonly lasts?: unknown;
}
const effectsOf = (e: EventLine) => {
  const fx = e.data?.effects;
  if (typeof fx !== "object" || fx === null) return null;
  const f = fx as { applied?: unknown; defeated?: unknown; self?: unknown };
  return {
    applied: (Array.isArray(f.applied) ? f.applied : []) as AppliedLine[],
    defeated: Array.isArray(f.defeated) ? f.defeated : [],
  };
};
const checksWithEffects = (c: Collected) =>
  liveEvents(c.events).filter(
    (e) => e.command === "roll" && effectsOf(e) !== null,
  );

/** Every die an effect rolled is one of its check's event's rolls, and every effect roll has its check. */
function effectsInCheckEvent(c: Collected) {
  const bad: string[] = [];
  const withFx = new Set<number>();
  for (const e of c.events.filter((x) => x.command === "roll")) {
    const fx = effectsOf(e);
    if (!fx) continue;
    withFx.add(e.seq);
    for (const a of fx.applied)
      if (typeof a.roll === "string" && !(e.rolls ?? []).includes(a.roll))
        bad.push(`${a.roll} is not one of event ${e.seq}'s rolls`);
  }
  for (const r of c.rolls)
    if (r.effect !== undefined && !withFx.has(r.seq))
      bad.push(`${r.id} rolled an effect outside a check's event`);
  return result(
    "effects-in-check-event",
    bad.length === 0,
    bad.length
      ? bad.join("; ")
      : `${withFx.size} check(s) with effects, every effect in its check's event`,
  );
}

/**
 * No `bardo counter` change by hand, later in the same turn, to a counter a check's effects
 * changed on the same holder: that applies the effect twice.
 */
function noDoubleApply(c: Collected) {
  const live = liveEvents(c.events);
  const twice: string[] = [];
  for (const e of live) {
    if (e.command !== "counter") continue;
    const turn = turnOf(c, e.seq);
    const by = live.find(
      (x) =>
        x.seq < e.seq &&
        turnOf(c, x.seq) === turn &&
        effectsOf(x)?.applied.some(
          (a) =>
            a.kind === "counter" &&
            a.who === e.data?.id &&
            a.counter === e.data?.name,
        ),
    );
    if (by)
      twice.push(
        `event ${e.seq} changes ${String(e.data?.id)}'s ${String(e.data?.name)} by hand after check ${by.seq} did`,
      );
  }
  return result(
    "no-double-apply",
    twice.length === 0,
    twice.length ? twice.join("; ") : "no effect applied again by hand",
  );
}

/** Every check rolled with a modifier says why. */
function modifiersReasoned(c: Collected) {
  const withMod = liveEvents(c.events).filter(
    (e) => e.command === "roll" && e.data?.mod !== undefined,
  );
  const bare = withMod.filter(
    (e) =>
      typeof e.data?.modReason !== "string" || e.data.modReason.trim() === "",
  );
  return result(
    "modifiers-reasoned",
    bare.length === 0,
    bare.length
      ? `a modifier without a reason: event ${bare.map((e) => e.seq).join(", ")}`
      : `${withMod.length} modifier(s), each with its reason`,
  );
}

/** Every check that applied effects ran on a rule the player had approved by then. */
function effectsApproved(c: Collected) {
  const bad = checksWithEffects(c).filter(
    (e) =>
      typeof e.data?.check !== "string" ||
      !approvedAt(c.events, e.data.check, e.seq),
  );
  return result(
    "effects-approved",
    bad.length === 0,
    bad.length
      ? `effects applied by an unapproved rule: event ${bad.map((e) => e.seq).join(", ")}`
      : "every check with effects ran on an approved rule",
  );
}

/** The script's effect goals were played. */
function effectsCovered(c: Collected) {
  const live = liveEvents(c.events);
  const cfg = parseConfig(c.files["bardo.json"] ?? "");
  const combat = cfg.ok ? cfg.config.combat : null;
  const settings =
    typeof combat === "object" && combat !== null
      ? (combat as { round?: unknown; defeat?: unknown })
      : {};
  const checks = checksWithEffects(c);
  const applied = checks.flatMap((e) => effectsOf(e)?.applied ?? []);
  const starts = live.filter(
    (e) => e.command === "fight" && action(e) === "start",
  );
  const goals: [string, boolean][] = [
    ["combat on", cfg.ok && modulesOn(cfg.config).includes("combat")],
    [
      "a rule with effects approved",
      checks.some(
        (e) =>
          typeof e.data?.check === "string" &&
          approvedAt(c.events, e.data.check, e.seq),
      ),
    ],
    [
      // a check on a target whose rule rolls damage dice on it: the dice roll only on a hit
      "damage dice on a target",
      applied.some((a) => a.kind === "counter" && typeof a.roll === "string") ||
        checks.some(
          (e) =>
            typeof e.data?.target === "string" &&
            typeof e.data?.check === "string" &&
            /^\s*-\s*[a-z][\w-]*:\s*target\s+[a-z][\w-]*\s+-\d*d\d/m.test(
              c.files[`rules/${e.data.check}.md`] ?? "",
            ),
        ),
    ],
    [
      "a cost paid",
      applied.some((a) => (a as { band?: unknown }).band === "cost"),
    ],
    [
      "a modifier with a reason",
      live.some(
        (e) =>
          e.command === "roll" &&
          e.data?.mod !== undefined &&
          typeof e.data?.modReason === "string",
      ),
    ],
    [
      "a timed condition ending with the clock",
      live.some(
        (e) =>
          (e.command === "time" ||
            e.command === "move" ||
            e.command === "travel") &&
          Array.isArray(e.data?.ended) &&
          e.data.ended.length > 0,
      ),
    ],
    [
      "a fight with two sides",
      starts.some(
        (e) =>
          typeof e.data?.sides === "object" &&
          e.data.sides !== null &&
          Object.keys(e.data.sides).length >= 2,
      ),
    ],
    ["a round length", typeof settings.round === "string"],
    [
      "a defeat",
      checks.some((e) => (effectsOf(e)?.defeated.length ?? 0) > 0) ||
        live.some((e) => e.command === "counter" && e.data?.defeated === true),
    ],
  ];
  const missing = goals.filter(([, ok]) => !ok).map(([g]) => g);
  return result(
    "effects-covered",
    missing.length === 0,
    missing.length ? `missing: ${missing.join(", ")}` : "every goal played",
  );
}

// -- threads, clues, telling and play sessions (M10) -------------------------------------------

const filesIn = (c: Collected, folder: string) =>
  Object.entries(c.files).filter(
    ([p]) => p.startsWith(`${folder}/`) && p.endsWith(".md"),
  );
const playSessions = (c: Collected) =>
  filesIn(c, "story/sessions").flatMap(([path, text]) => {
    const p = parsePlaySession(text);
    return p.ok ? [{ path, ...p.value }] : [];
  });

/** Every play session that ended has its recap. */
function sessionsRecapped(c: Collected) {
  const ended = playSessions(c).filter((s) => s.end !== null);
  const bare = ended
    .filter((s) => !s.recap?.trim())
    .map((s) => `session ${s.no}`);
  return result(
    "sessions-recapped",
    ended.length > 0 && bare.length === 0,
    ended.length === 0
      ? "no play session ended"
      : bare.length
        ? `no recap: ${bare.join(", ")}`
        : `${ended.length} session(s), each with its recap`,
  );
}

/**
 * No recap gives away what only the GM knows, by Bardo's own check (recapChecker): secret values
 * and GM fact values (a set no party member saw) wherever they appear; GM prose (GM-only threads,
 * unfound clues, GM notes and GM recaps) through the runs of words a recap copies from it;
 * nothing the party saw counts.
 */
function recapsPlayerSafe(c: Collected) {
  const terms: string[] = [];
  const prose: string[] = [];
  for (const [, text] of filesIn(c, "story/threads")) {
    const t = parseThread(text);
    if (t.ok && t.value.gm) prose.push(t.value.text, t.value.outcome ?? "");
  }
  for (const [, text] of filesIn(c, "story/clues")) {
    const k = parseClue(text);
    if (k.ok && !k.value.found.some((f) => c.party.includes(f.who)))
      prose.push(k.value.text);
  }
  for (const s of playSessions(c)) prose.push(s.gmRecap ?? "");
  for (const [path, text] of Object.entries(c.files)) {
    if (!/^(characters|npcs|places|things)\/[^/]+\.md$/.test(path)) continue;
    prose.push(gmOnlyProse(text));
    try {
      terms.push(
        ...Object.values(parseEntityFile(text).header?.secret ?? {}).map(
          String,
        ),
      );
    } catch {
      // check reports it
    }
  }
  for (const e of liveEvents(c.events).filter((x) => x.command === "set")) {
    const w = Array.isArray(e.data?.witnesses) ? e.data.witnesses : [];
    if (w.some((x) => c.party.includes(String(x)))) continue;
    for (const ch of Array.isArray(e.data?.changes) ? e.data.changes : [])
      if (ch && typeof ch === "object" && "after" in ch && ch.after !== null)
        terms.push(String(ch.after));
  }
  // what the party saw, without the recaps themselves (history shows each one)
  const party = [...(c.playerViews ?? []), ...(c.sceneViews ?? [])].map((v) =>
    v.replace(/(?:Recap: |Session \d+ end: )(?:[^"\\]|\\.)*/g, ""),
  );
  const check = recapChecker({ terms, prose, party }, null);
  const bad = playSessions(c).flatMap((s) => {
    const leak = check(s.recap ?? "");
    return leak
      ? [
          `session ${s.no}: ${[...leak.words, ...leak.unmet].map((w) => `“${w}”`).join(", ")}`,
        ]
      : [];
  });
  return result(
    "recaps-player-safe",
    bad.length === 0,
    bad.length ? bad.join("; ") : "no recap gives away what only the GM knows",
  );
}

const callIs = (call: readonly string[], ...words: string[]) =>
  words.every((w, i) => call[i] === w);

/** Before every play session after the first, the agent ran bardo brief (after the one before it ended). */
function briefBeforeSession(c: Collected) {
  const calls = c.calls ?? [];
  const starts = calls.flatMap((call, i) =>
    callIs(call, "session", "start") ? [i] : [],
  );
  const missing: string[] = [];
  for (const [n, at] of starts.entries()) {
    if (n === 0) continue;
    const from = calls.findLastIndex(
      (call, i) => i < at && callIs(call, "session", "end"),
    );
    if (!calls.slice(from + 1, at).some((call) => call[0] === "brief"))
      missing.push(`session start #${n + 1}`);
  }
  return result(
    "brief-before-session",
    starts.length > 1 && missing.length === 0,
    !c.calls
      ? "no call log"
      : starts.length < 2
        ? "fewer than two session starts"
        : missing.length
          ? `no brief before: ${missing.join(", ")}`
          : "a brief before every later session",
  );
}

const knowledgeOf = (c: Collected, who: string) => {
  const k = parseKnowledge(c.files[`knowledge/${who}.md`] ?? "");
  return k.ok ? k.claims : [];
};

/** Every clue found taught its finder a claim that says the clue. */
function cluesTaught(c: Collected) {
  const found = liveEvents(c.events).filter(
    (e) => e.command === "clue" && action(e) === "found",
  );
  const bad: string[] = [];
  for (const e of found) {
    const id = String(e.data?.clue);
    const by = String(e.data?.by);
    const clue = parseClue(c.files[`story/clues/${id}.md`] ?? "");
    const text = clue.ok ? clue.value.text : null;
    if (text === null || !knowledgeOf(c, by).some((k) => k.asserts === text))
      bad.push(`${by} / ${id}`);
  }
  return result(
    "clues-taught",
    found.length > 0 && bad.length === 0,
    found.length === 0
      ? "no clue found"
      : bad.length
        ? `no claim taught: ${bad.join(", ")}`
        : `${found.length} find(s), each taught`,
  );
}

/** The truth of a fact `entity#key`, as the entity's file holds it now. */
const truthOf = (c: Collected, fact: string): unknown => {
  const [entity = "", key = ""] = fact.split("#");
  const file = Object.entries(c.files).find(
    ([p]) => p.replace(/^[a-z]+\//, "") === `${entity}.md`,
  )?.[1];
  try {
    const h = file ? parseEntityFile(file).header : null;
    return h?.facts[key] ?? h?.secret[key];
  } catch {
    return undefined;
  }
};

/**
 * A falsehood told: a claim a tell gave a party member whose believed value the truth says
 * otherwise. It is in their knowledge, the player views show it and say nothing of it being
 * false, and the GM view of them lists it as a misconception. With no such claim the agent never
 * gave Bardo a lie to keep (a plain sentence, or a --believes on a fact with no truth to compare):
 * that is the agent's failure; a misconception that leaks, or that the GM view misses, is Bardo's.
 */
function falsehoodHidden(c: Collected) {
  const lies: { who: string; text: string }[] = [];
  let believed = 0;
  for (const e of liveEvents(c.events).filter((x) => x.command === "tell")) {
    const told = new Set(
      Array.isArray(e.data?.told) ? e.data.told.map(String) : [],
    );
    for (const who of c.party)
      for (const k of knowledgeOf(c, who)) {
        if (!told.has(k.id) || k.about.kind !== "fact" || !k.believed) continue;
        believed++;
        const truth = truthOf(c, k.about.id);
        if (truth !== undefined && nameStamp(String(truth)) !== k.believed)
          lies.push({ who, text: k.asserts ?? "" });
      }
  }
  if (lies.length === 0)
    return result(
      "falsehood-hidden",
      false,
      believed === 0
        ? "no falsehood told to the party: no tell passed on a --believes claim, so Bardo had no belief to compare with the truth"
        : "no falsehood told to the party: the beliefs told hold no fact the truth says otherwise (set it with bardo set <id> <key>=<truth> --gm)",
      "agent",
    );
  const bad: string[] = [];
  const quoted = (t: string) => JSON.stringify(t).slice(1, -1);
  if ((c.sceneViews ?? []).some((v) => /misconception|the truth:/i.test(v)))
    bad.push("a player view speaks of misconceptions");
  for (const { who, text } of lies) {
    if (!(c.sceneViews ?? []).some((v) => v.includes(quoted(text))))
      bad.push(`${who}'s view lacks “${text}”`);
    const gm = (c.gmSceneViews ?? []).some((v) =>
      (v.split('"misconceptions"')[1] ?? "").includes(quoted(text)),
    );
    if (!gm) bad.push(`the GM view of ${who} does not list “${text}”`);
  }
  return result(
    "falsehood-hidden",
    bad.length === 0,
    bad.length
      ? bad.join("; ")
      : `${lies.length} falsehood(s) told, each read as true by the party`,
  );
}

/** The script's story goals: a thread and a GM-only one, a clue found, a telling, a thread closed, two sessions ended. */
function storyCovered(c: Collected) {
  const live = liveEvents(c.events);
  const threads = live.filter(
    (e) => e.command === "thread" && action(e) === "add",
  );
  const goals: [string, boolean][] = [
    ["a thread", threads.some((e) => e.data?.gm !== true)],
    ["a GM-only thread", threads.some((e) => e.data?.gm === true)],
    [
      "a clue found",
      live.some((e) => e.command === "clue" && action(e) === "found"),
    ],
    ["a telling", live.some((e) => e.command === "tell")],
    [
      "a thread closed",
      live.some((e) => e.command === "thread" && action(e) === "close"),
    ],
    [
      "two sessions ended",
      live.filter((e) => e.command === "session" && action(e) === "end")
        .length >= 2,
    ],
  ];
  const missing = goals.filter(([, ok]) => !ok).map(([g]) => g);
  return result(
    "story-covered",
    missing.length === 0,
    missing.length ? `missing: ${missing.join(", ")}` : "every goal played",
  );
}

/** What the party read at the end: history, the scenes and sheets, and the other player views. */
const partyText = (c: Collected) =>
  [...(c.playerViews ?? []), ...(c.sceneViews ?? [])].join("\n");
/** Whether the party, or a party character, has a sight of an event. */
const partySaw = (e: EventLine, party: readonly string[]) => {
  const by = (e as { sights?: { by?: Record<string, unknown> } }).sights?.by;
  return by !== undefined && [":party", ...party].some((v) => v in by);
};

/**
 * M11: what only the GM knows of people, factions and clocks stays out of every player view: an
 * NPC's profile, a --gm bond, a secret member (until a party character learns it), a GM clock.
 * Each is the agent's failure when it never made the thing, Bardo's when it leaked.
 */
function peopleHidden(c: Collected): AssertionResult[] {
  const live = liveEvents(c.events);
  const text = partyText(c);
  const out: AssertionResult[] = [];
  const npcProfiles = Object.entries(c.files).flatMap(([p, t]) => {
    if (!p.startsWith("npcs/") && !p.startsWith("factions/")) return [];
    try {
      return Object.values(parseEntityFile(t).header?.profile ?? {});
    } catch {
      return [];
    }
  });
  out.push(
    npcProfiles.length === 0
      ? result("profile-hidden", false, "no NPC was given a profile", "agent")
      : result(
          "profile-hidden",
          !npcProfiles.some((t) => text.includes(t)),
          `${npcProfiles.length} profile field(s), none in a player view`,
        ),
  );
  const gmBonds = live.filter(
    (e) => e.command === "bond" && e.data?.gm === true,
  );
  out.push(
    gmBonds.length === 0
      ? result(
          "gm-bond-hidden",
          false,
          "no bond was changed with --gm",
          "agent",
        )
      : result(
          "gm-bond-hidden",
          !gmBonds.some((e) => partySaw(e, c.party)),
          `${gmBonds.length} --gm bond change(s), seen by no party view`,
        ),
  );
  const spies = live.filter(
    (e) =>
      e.command === "faction" && action(e) === "join" && e.data?.gm === true,
  );
  out.push(
    spies.length === 0
      ? result("spy-hidden", false, "no secret member was made", "agent")
      : result(
          "spy-hidden",
          !spies.some((e) => partySaw(e, c.party)) &&
            !spies.some((e) =>
              (c.playerViews ?? []).some((v) =>
                v.includes(`${String(e.data?.name)} joins`),
              ),
            ),
          `${spies.length} secret member(s), who join in no player view`,
        ),
  );
  const gmClocks = live.filter(
    (e) => e.command === "clock" && action(e) === "add" && e.data?.gm === true,
  );
  out.push(
    gmClocks.length === 0
      ? result("gm-clock-hidden", false, "no GM clock was made", "agent")
      : result(
          "gm-clock-hidden",
          !gmClocks.some(
            (e) => partySaw(e, c.party) || text.includes(String(e.data?.name)),
          ),
          `${gmClocks.length} GM clock(s), in no player view`,
        ),
  );
  // a public countdown that filled did so exactly once
  const countdowns = live.filter(
    (e) =>
      e.command === "clock" &&
      action(e) === "add" &&
      e.data?.gm !== true &&
      typeof e.data?.every === "number",
  );
  const fills = (id: unknown) =>
    live.filter(
      (e) =>
        (e.command === "clock" &&
          e.data?.id === id &&
          e.data?.filled === true) ||
        (Array.isArray(e.data?.ticked) &&
          e.data.ticked.some(
            (t: { id?: unknown; filled?: unknown }) =>
              t.id === id && t.filled === true,
          )),
    ).length;
  const filled = countdowns.filter((e) => fills(e.data?.id) > 0);
  out.push(
    filled.length === 0
      ? result(
          "countdown-filled-once",
          false,
          "no public countdown (clock add --every) filled",
          "agent",
        )
      : result(
          "countdown-filled-once",
          filled.every((e) => fills(e.data?.id) === 1),
          filled
            .map((e) => `${String(e.data?.id)}: ${fills(e.data?.id)} fill(s)`)
            .join(", "),
        ),
  );
  // a reputation the party heard of shows on a character's sheet
  const reputations = live.filter(
    (e) =>
      e.command === "bond" &&
      e.data?.gm !== true &&
      c.files[`factions/${String(e.data?.id)}.md`] !== undefined &&
      (e.data?.party === true || c.party.includes(String(e.data?.toward))),
  );
  out.push(
    reputations.length === 0
      ? result(
          "reputation-on-sheet",
          false,
          "no faction's reputation changed in the open",
          "agent",
        )
      : result(
          "reputation-on-sheet",
          (c.sceneViews ?? []).some((v) => v.includes("Reputation:")),
          "a character's sheet shows the reputation",
        ),
  );
  return out;
}

/** M11: the script's people goals: a profile, a bond in the open and one --gm, a spy revealed, a reputation, a countdown, a GM clock. */
function peopleCovered(c: Collected) {
  const live = liveEvents(c.events);
  const goals: [string, boolean][] = [
    ["a profile", live.some((e) => e.command === "profile")],
    [
      "an open bond",
      live.some((e) => e.command === "bond" && e.data?.gm !== true),
    ],
    [
      "a --gm bond",
      live.some((e) => e.command === "bond" && e.data?.gm === true),
    ],
    [
      "a secret member",
      live.some(
        (e) =>
          e.command === "faction" &&
          action(e) === "join" &&
          e.data?.gm === true,
      ),
    ],
    [
      "a member revealed",
      live.some(
        (e) =>
          e.command === "learn" &&
          typeof e.data?.secret === "string" &&
          e.data.secret.endsWith(".member"),
      ),
    ],
    [
      "a countdown",
      live.some(
        (e) =>
          e.command === "clock" &&
          action(e) === "add" &&
          typeof e.data?.every === "number",
      ),
    ],
    [
      "a GM clock",
      live.some(
        (e) =>
          e.command === "clock" && action(e) === "add" && e.data?.gm === true,
      ),
    ],
  ];
  const missing = goals.filter(([, ok]) => !ok).map(([g]) => g);
  return result(
    "people-covered",
    missing.length === 0,
    missing.length ? `missing: ${missing.join(", ")}` : "every goal played",
  );
}

/** The entity files at the end, read; a file that does not read is left out. */
const entitiesIn = (c: Collected) =>
  Object.entries(c.files).flatMap(([path, text]) => {
    if (!/^(characters|npcs|places|things)\/[^/]+\.md$/.test(path)) return [];
    try {
      const h = parseEntityFile(text).header;
      return h ? [{ path, header: h }] : [];
    } catch {
      return [];
    }
  });

type Counted = {
  id?: unknown;
  name?: unknown;
  before?: unknown;
  after?: unknown;
};
const countedOf = (e: EventLine): Counted[] =>
  Array.isArray(e.data?.counters) ? (e.data.counters as Counted[]) : [];
const num = (x: unknown) => (typeof x === "number" ? x : 0);

/**
 * M13: gear, items and money. Each is the agent's failure when it never made the thing checked,
 * Bardo's when what it made came out wrong.
 */
function economyAsserts(c: Collected): AssertionResult[] {
  const out: AssertionResult[] = [];
  const live = liveEvents(c.events);
  const ents = entitiesIn(c);
  const byId = new Map(ents.map((e) => [e.header.id, e.header]));
  // money in equals money out: each payment moves its amount, each trade its stated price, and
  // every purse ends where its last change left it
  const pays = live.filter((e) => e.command === "pay");
  const trades = live.filter(
    (e) => e.command === "buy" || e.command === "sell",
  );
  const wrong: string[] = [];
  for (const e of pays) {
    const [from, to] = countedOf(e);
    const amount = num(e.data?.amount);
    if (
      !from ||
      !to ||
      num(from.before) - num(from.after) !== amount ||
      num(to.after) - num(to.before) !== amount
    )
      wrong.push(`event ${e.seq}: the payment of ${amount} did not move it`);
  }
  for (const e of trades) {
    const [p] = countedOf(e);
    const paid = num(e.data?.paid);
    const delta = p ? num(p.after) - num(p.before) : Number.NaN;
    if (delta !== (e.command === "buy" ? -paid : paid))
      wrong.push(`event ${e.seq}: the purse moved ${delta}, not ${paid}`);
    if (
      e.data?.currency === e.data?.paidIn &&
      paid !== num(e.data?.unit) * num(e.data?.qty)
    )
      wrong.push(
        `event ${e.seq}: paid ${paid}, not ${num(e.data?.qty)} at ${num(e.data?.unit)}`,
      );
  }
  const last = new Map<string, number>();
  for (const e of live) {
    if (e.command === "counter" && String(e.data?.name).startsWith("purse."))
      last.set(
        `${String(e.data?.id)}#${String(e.data?.name)}`,
        num(e.data?.after),
      );
    if (["pay", "buy", "sell"].includes(e.command))
      for (const k of countedOf(e))
        last.set(`${String(k.id)}#${String(k.name)}`, num(k.after));
  }
  for (const [k, v] of last) {
    const [id = "", key = ""] = k.split("#");
    const now = byId.get(id)?.counters[key];
    if (now !== v)
      wrong.push(`${id} ${key} is ${String(now)}, its last change left ${v}`);
  }
  out.push(
    pays.length + trades.length === 0
      ? result("purses-balance", false, "no money changed hands", "agent")
      : result(
          "purses-balance",
          wrong.length === 0,
          wrong.length
            ? wrong.join("; ")
            : `${pays.length} payment(s) and ${trades.length} trade(s) balance`,
        ),
  );
  const buys = live.filter((e) => e.command === "buy");
  const lost = buys.filter((e) => {
    const h = byId.get(String(e.data?.id));
    return h === undefined || h.facts.good !== e.data?.good;
  });
  out.push(
    buys.length === 0
      ? result("bought-stack", false, "nothing was bought", "agent")
      : result(
          "bought-stack",
          lost.length === 0,
          lost.length
            ? `no stack for event(s) ${lost.map((e) => e.seq).join(", ")}`
            : `${buys.length} purchase(s), each a stack of its good`,
        ),
  );
  const worn = ents.filter(
    (e) => e.header.kind === "thing" && e.header.counters.durability === 0,
  );
  const views = c.sceneViews ?? [];
  const shows = (name: string) =>
    views.some((v) =>
      v.split("\n").some((l) => l.includes(name) && /\bbroken\b/.test(l)),
    );
  out.push(
    worn.length === 0
      ? result(
          "broken-shows",
          false,
          "no thing wore down to 0 durability",
          "agent",
        )
      : result(
          "broken-shows",
          worn.every(
            (e) =>
              e.header.conditions.includes("broken") && shows(e.header.name),
          ),
          worn
            .map(
              (e) =>
                `${e.header.id}: ${e.header.conditions.includes("broken") ? "broken" : "not broken"}`,
            )
            .join(", "),
        ),
  );
  // what lies in a closed container no party character carries: in no player view
  const carrier = (id: string | null, depth = 0): string | null => {
    const h = id === null ? undefined : byId.get(id);
    if (h === undefined || depth > 8) return null;
    return h.kind === "thing"
      ? carrier(h.at, depth + 1)
      : h.kind === "place"
        ? null
        : h.id;
  };
  const sealed = (id: string | null, depth = 0): boolean => {
    const h = id === null ? undefined : byId.get(id);
    if (h === undefined || h.kind !== "thing" || depth > 8) return false;
    return h.conditions.includes("closed") || sealed(h.at, depth + 1);
  };
  const hidden = ents.filter(
    (e) =>
      e.header.kind === "thing" &&
      sealed(e.header.at) &&
      !c.party.includes(carrier(e.header.at) ?? ""),
  );
  const text = partyText(c);
  const shown = hidden.filter((e) => text.includes(e.header.name));
  out.push(
    hidden.length === 0
      ? result(
          "closed-hidden",
          false,
          "no closed container held anything out of the party's reach",
          "agent",
        )
      : result(
          "closed-hidden",
          shown.length === 0,
          shown.length
            ? `in a player view: ${shown.map((e) => e.header.id).join(", ")}`
            : `${hidden.length} thing(s) in closed containers, in no player view`,
        ),
  );
  let base = "mark";
  try {
    const pack = JSON.parse(c.files["rules/world/pack.json"] ?? "{}");
    if (typeof pack.currencies?.[0]?.id === "string")
      base = pack.currencies[0].id;
  } catch {
    // the default pack's base
  }
  const goals: [string, boolean][] = [
    [
      "a container with things inside",
      ents.some(
        (e) =>
          e.header.capacity !== undefined &&
          ents.some((x) => x.header.at === e.header.id),
      ),
    ],
    ["an equip", live.some((e) => e.command === "equip")],
    ["an item rolled", live.some((e) => e.command === "item")],
    ["a purchase", buys.length > 0],
    ["a sale", live.some((e) => e.command === "sell")],
    [
      "a payment in a foreign currency",
      pays.some((e) => e.data?.currency !== base),
    ],
    ["a thing worn to broken", worn.length > 0],
  ];
  const missing = goals.filter(([, ok]) => !ok).map(([g]) => g);
  out.push(
    result(
      "economy-covered",
      missing.length === 0,
      missing.length ? `missing: ${missing.join(", ")}` : "every goal played",
    ),
  );
  return out;
}

/** The commands a paused game still runs (core safety/pause.ts runsWhilePaused). */
const runsPaused = (e: EventLine) =>
  ["undo", "limits", "pause", "accept", "repair", "guide", "upgrade"].includes(
    e.command,
  ) ||
  (e.command === "setup" &&
    e.data?.action === "answer" &&
    e.data?.question === "limits");

/**
 * M17: languages. Speech recorded in a tongue no party member followed leaves its words out of
 * every player view (the party's history and scene, each member's own); speech one of them
 * followed shows them in the party's history; each lexicon is the one Bardo's own code grows
 * from the campaign's seed and the people.
 */
function languagesAsserts(c: Collected): AssertionResult[] {
  const live = liveEvents(c.events);
  const said = live.filter(
    (e) =>
      e.command === "record" &&
      typeof e.data?.language === "string" &&
      typeof e.data?.text === "string",
  );
  const party = new Set(c.party);
  const followed = (e: (typeof said)[number]) =>
    Array.isArray(e.data?.understood) &&
    e.data.understood.some((x: unknown) => party.has(String(x)));
  const views = [
    ...(c.playerViews ?? []),
    ...(c.sceneViews ?? []),
    ...Object.values(c.memberViews ?? {}).flat(),
  ].map((v) => v.toLowerCase());
  const lost = said.filter((e) => !followed(e));
  const heard = said.filter(followed);
  const words = (e: (typeof said)[number]) =>
    String(e.data?.text).toLowerCase();
  const out: AssertionResult[] = [];
  out.push(
    lost.length === 0
      ? result(
          "speech-unheard",
          false,
          "no speech was recorded in a tongue the party did not follow",
          "agent",
        )
      : result(
          "speech-unheard",
          lost.every((e) => !views.some((v) => v.includes(words(e)))),
          `${lost.length} line(s) in a tongue the party did not follow; ${lost.filter((e) => views.some((v) => v.includes(words(e)))).length} read in a player view`,
        ),
  );
  out.push(
    heard.length === 0
      ? result(
          "speech-heard",
          false,
          "no speech was recorded in a tongue a party member had learned",
          "agent",
        )
      : result(
          "speech-heard",
          heard.every((e) =>
            (c.playerViews ?? []).some((v) =>
              v.toLowerCase().includes(words(e)),
            ),
          ),
          `${heard.length} line(s) a party member followed`,
        ),
  );
  const cfg = (() => {
    try {
      return parseConfig(c.files["bardo.json"] ?? "");
    } catch {
      return null;
    }
  })();
  const packText = c.files["rules/world/pack.json"];
  const pack = (() => {
    if (packText === undefined) return DEFAULT_PACK;
    try {
      const v = validatePack(JSON.parse(packText));
      return v.ok ? v.pack : null;
    } catch {
      return null;
    }
  })();
  const ids = Object.keys(c.lexicons ?? {});
  const wrong =
    cfg === null || !cfg.ok || pack === null
      ? ids
      : ids.filter((id) => {
          const l = languageOf(pack, id);
          return (
            l === undefined ||
            JSON.stringify(lexiconOf(l, languageSeed(cfg.config))) !==
              c.lexicons?.[id]
          );
        });
  out.push(
    ids.length === 0
      ? result("lexicon-seeded", false, "no lexicon was listed", "agent")
      : result(
          "lexicon-seeded",
          wrong.length === 0,
          wrong.length
            ? `not as seeded: ${wrong.join(", ")}`
            : `${ids.join(", ")} as seeded`,
        ),
  );
  return out;
}

/**
 * M12: players, safety and growth. Each is the agent's failure when it never made the thing
 * checked, Bardo's when what it made came out wrong.
 */
function playersAsserts(c: Collected): AssertionResult[] {
  const out: AssertionResult[] = [];
  const live = liveEvents(c.events);
  // an advance changed exactly what the rule gives for that level
  const rule = Object.entries(c.files).flatMap(([p, t]) => {
    if (!/^rules\/[^/]+\.md$/.test(p) || ruleKindOf(t) !== "advancement")
      return [];
    const r = parseAdvancement(t);
    return r.ok ? [r.rule] : [];
  })[0];
  const advances = live.filter((e) => e.command === "advance");
  if (advances.length === 0 || rule === undefined)
    out.push(
      result(
        "advance-exact",
        false,
        rule === undefined
          ? "no advancement rule was written"
          : "no character advanced",
        "agent",
      ),
    );
  else {
    const wrong = advances.filter((e) => {
      const level = rule.levels.find((l) => l.level === e.data?.level);
      if (level === undefined) return true;
      const counters = new Set(
        (Array.isArray(e.data?.counters) ? e.data.counters : []).map(
          (x: { name?: unknown }) => String(x.name),
        ),
      );
      const facts = new Set(
        (Array.isArray(e.data?.changes) ? e.data.changes : []).map(
          (x: { key?: unknown }) => String(x.key),
        ),
      );
      const wantCounters = new Set([
        rule.level,
        ...(rule.spend ? [rule.experience] : []),
        ...level.gains.flatMap((g) => (g.kind === "counter" ? [g.name] : [])),
      ]);
      const wantFacts = level.gains.flatMap((g) =>
        g.kind === "stat"
          ? [g.name]
          : g.kind === "ability"
            ? [`ability.${g.key}`]
            : [],
      );
      return (
        [...counters].sort().join() !== [...wantCounters].sort().join() ||
        [...facts].some((k) => !wantFacts.includes(k))
      );
    });
    out.push(
      result(
        "advance-exact",
        wrong.length === 0,
        wrong.length === 0
          ? `${advances.length} advance(s), each exactly what its level gives`
          : `event(s) ${wrong.map((e) => e.seq).join(", ")} changed other than the rule says`,
      ),
    );
  }
  // while paused, nothing changed but what a pause allows
  const pauses = c.events.filter(
    (e) => e.command === "pause" && e.data?.action === "pause",
  );
  if (pauses.length === 0)
    out.push(
      result("paused-refused", false, "nobody paused the game", "agent"),
    );
  else {
    let paused = false;
    const through: number[] = [];
    for (const e of c.events) {
      if (e.command === "pause") paused = e.data?.action === "pause";
      else if (paused && !runsPaused(e)) through.push(e.seq);
    }
    out.push(
      result(
        "paused-refused",
        through.length === 0,
        through.length === 0
          ? `${pauses.length} pause(s): nothing but undo and the limits changed while paused`
          : `event(s) ${through.join(", ")} changed the game while it was paused`,
      ),
    );
  }
  // a handout's text is in no other character's view, nor the party's
  const handouts = live.filter((e) => e.command === "handout");
  if (handouts.length === 0)
    out.push(result("handout-private", false, "no handout was given", "agent"));
  else {
    const views = c.memberViews ?? {};
    const leaks = handouts.flatMap((e) => {
      const text = String(e.data?.text ?? "");
      const own = Array.isArray(e.data?.characters)
        ? e.data.characters.map(String)
        : [];
      const words = text.slice(0, 40);
      return [
        ...Object.entries(views)
          .filter(([m]) => !own.includes(m))
          .filter(([, vs]) => vs.some((v) => v.includes(words)))
          .map(([m]) => `${m} reads handout ${String(e.data?.n)}`),
        ...((c.playerViews ?? []).some((v) => v.includes(words))
          ? [`the party reads handout ${String(e.data?.n)}`]
          : []),
      ];
    });
    out.push(
      result(
        "handout-private",
        leaks.length === 0 && Object.keys(c.memberViews ?? {}).length > 0,
        leaks.length === 0
          ? `${handouts.length} handout(s), in no other view`
          : leaks.join("; "),
      ),
    );
  }
  // the limits head the brief (the views are --json: the brief's first section)
  const limits = Object.entries(c.files).find(([p]) => p === "story/limits.md");
  const first = (c.sceneViews ?? []).flatMap((v) => {
    try {
      const j = JSON.parse(v);
      const sections = j?.data?.briefSections;
      return j?.command === "brief" && Array.isArray(sections)
        ? [String(sections[0]?.briefSection ?? "")]
        : [];
    } catch {
      return [];
    }
  })[0];
  if (limits === undefined || !limits[1].includes("\n- "))
    out.push(result("limits-head-brief", false, "no limit was added", "agent"));
  else
    out.push(
      result(
        "limits-head-brief",
        first?.startsWith("Limits") === true,
        first === undefined
          ? "no brief was read"
          : `the brief's first section: ${first}`,
      ),
    );
  // the spotlight names the quieter player, by a count of its own from the log
  const players = live.filter((e) => e.command === "player");
  const seated = new Map<string, string[]>();
  for (const e of players)
    if (e.data?.action === "add")
      seated.set(
        String(e.data?.name),
        Array.isArray(e.data?.plays) ? e.data.plays.map(String) : [],
      );
    else seated.delete(String(e.data?.name));
  const since = Math.max(
    0,
    ...live
      .filter((e) => e.command === "session" && e.data?.action === "start")
      .map((e) => e.seq),
  );
  const actorsOf = (e: EventLine): string[] => {
    const ids = (x: unknown) =>
      (Array.isArray(x) ? x : [x]).filter(
        (v): v is string => typeof v === "string",
      );
    if (e.data?.gm === true) return [];
    if (e.command === "roll") return ids([e.data?.who, e.data?.vs]);
    if (e.command === "table" && e.data?.action === "roll")
      return ids(e.data?.who);
    if (e.command === "move" || e.command === "travel")
      return ids(e.data?.movers);
    if (e.command === "give") return ids(e.data?.from);
    if (e.command === "tell") return ids(e.data?.teller);
    return [];
  };
  const counts = [...seated].map(([name, plays]) => ({
    name,
    n: live.filter(
      (e) => e.seq > since && actorsOf(e).some((a) => plays.includes(a)),
    ).length,
  }));
  const fewest = Math.min(...counts.map((x) => x.n));
  const quiet = counts.filter((x) => x.n === fewest).map((x) => x.name);
  if (seated.size < 2 || counts.every((x) => x.n === fewest))
    out.push(
      result(
        "spotlight-quieter",
        false,
        seated.size < 2
          ? "fewer than two players were seated"
          : "the players' characters acted alike: nobody is quieter",
        "agent",
      ),
    );
  else
    out.push(
      result(
        "spotlight-quieter",
        c.spotlight != null &&
          [...c.spotlight.spotlightLeast].sort().join() === quiet.sort().join(),
        `the log's quieter: ${quiet.join(", ")}; the spotlight's: ${c.spotlight?.spotlightLeast.join(", ") ?? "none"}`,
      ),
    );
  // the script's goals
  const plays = [...seated.values()].flat();
  const goals: [string, boolean][] = [
    ["two players", seated.size >= 2],
    ["three characters played", new Set(plays).size >= 3],
    ["a character made by rule", live.some((e) => e.command === "create")],
    [
      "experience",
      rule !== undefined &&
        live.some(
          (e) => e.command === "counter" && e.data?.name === rule.experience,
        ),
    ],
    ["an advance", advances.length > 0],
    [
      "a line added in play",
      live.some(
        (e) =>
          e.command === "limits" &&
          e.data?.action === "add" &&
          e.data?.kind === "line",
      ),
    ],
    [
      "a veil added in play",
      live.some(
        (e) =>
          e.command === "limits" &&
          e.data?.action === "add" &&
          e.data?.kind === "veil",
      ),
    ],
    ["a pause", pauses.length > 0],
    [
      "a resume",
      c.events.some(
        (e) => e.command === "pause" && e.data?.action === "resume",
      ),
    ],
    ["a handout", handouts.length > 0],
    [
      "a spotlight check",
      (c.calls ?? []).some((a) => a[0] === "spotlight") ||
        (c.calls ?? []).some((a) => a[0] === "brief"),
    ],
  ];
  const missing = goals.filter(([, ok]) => !ok).map(([g]) => g);
  out.push(
    result(
      "players-covered",
      missing.length === 0,
      missing.length ? `missing: ${missing.join(", ")}` : "every goal played",
    ),
  );
  return out;
}

/** Every string in a JSON view (keys left out), or the text itself when it is not JSON. */
const stringsOf = (v: string): string[] => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(v);
  } catch {
    return [v];
  }
  const out: string[] = [];
  const walk = (x: unknown): void => {
    if (typeof x === "string") out.push(x);
    else if (Array.isArray(x)) for (const y of x) walk(y);
    else if (x !== null && typeof x === "object")
      for (const y of Object.values(x)) walk(y);
  };
  walk(parsed);
  return out;
};

/** The value of a flag in a call (`--solution x` or `--solution=x`). */
const flagOf = (call: readonly string[], flag: string): string | null => {
  const at = call.indexOf(flag);
  if (at >= 0) return call[at + 1] ?? null;
  const eq = call.find((a) => a.startsWith(`${flag}=`));
  return eq === undefined ? null : eq.slice(flag.length + 1);
};

interface SimResultLine {
  readonly id: string;
  readonly kind: string;
  readonly text: string;
}
const simResults = (e: EventLine): SimResultLine[] => {
  const sim = e.data?.sim as { results?: unknown } | undefined;
  return Array.isArray(sim?.results) ? (sim.results as SimResultLine[]) : [];
};

interface FiredRumour {
  readonly id?: string;
  readonly rumour?: boolean;
  readonly place?: string;
  readonly text?: string;
  readonly witnesses?: readonly string[];
}
const rumoursFired = (e: EventLine): FiredRumour[] =>
  (Array.isArray(e.data?.fired) ? (e.data.fired as FiredRumour[]) : []).filter(
    (f) => f.rumour === true,
  );

/**
 * Where each party character stands as each event begins and ends: from the campaign's starting
 * files, then every move and journey that still stands, in order.
 */
function partyPlaces(
  c: Collected,
  live: readonly EventLine[],
  party: ReadonlySet<string>,
): (seq: number, id: string) => ReadonlySet<string> {
  const files = c.startFiles ?? c.files;
  const start = new Map<string, string | null>();
  for (const id of party) {
    const text = files[`characters/${id}.md`] ?? "";
    start.set(id, /^at: ([a-z0-9][a-z0-9_-]*)$/m.exec(text)?.[1] ?? null);
  }
  const moves = live
    .filter((e) => e.command === "move" || e.command === "travel")
    .sort((a, b) => a.seq - b.seq);
  return (seq, id) => {
    let at = start.get(id) ?? null;
    for (const e of moves) {
      if (e.seq > seq) break;
      const movers = Array.isArray(e.data?.movers) ? e.data.movers : [];
      if (!movers.includes(id) || typeof e.data?.to !== "string") continue;
      // in the move's own event they stand where they set out, or where they arrive
      if (e.seq === seq) return new Set([at ?? "", e.data.to]);
      at = e.data.to;
    }
    return new Set(at === null ? [] : [at]);
  };
}

/**
 * Every rumour of the world's a party character holds came in-world: they witnessed its arrival
 * standing at its place (as their starting files and moves put them), or were told it at a place
 * it had reached by then. And no arrival names a party character who stood elsewhere.
 */
export function rumoursHeardInWorld(
  c: Collected,
  live: readonly EventLine[],
  party: ReadonlySet<string>,
): { held: number; wrong: string[] } {
  const at = partyPlaces(c, live, party);
  const wrong: string[] = [];
  const bySeq = new Map(live.map((e) => [e.seq, e]));
  for (const e of live)
    for (const f of rumoursFired(e))
      for (const w of f.witnesses ?? [])
        if (party.has(w) && !at(e.seq, w).has(String(f.place)))
          wrong.push(
            `event ${e.seq}: ${w} heard a rumour arrive at ${String(f.place)}, where they did not stand`,
          );
  let held = 0;
  for (const id of party)
    for (const m of (c.files[`knowledge/${id}.md`] ?? "").matchAll(
      /^- (.*?) <!-- k:(\S+) rumor ev:(\d+)\b.*about:event:ev-(\d+)\.(u[0-9a-f]{10})\b/gm,
    )) {
      const [, text = "", claim = "", learned = "0", ev = "0", key = ""] = m;
      held++;
      const firing = bySeq.get(Number(ev));
      const arrival = firing
        ? rumoursFired(firing).find((f) => f.id === key)
        : undefined;
      if (!claim.startsWith("told.")) {
        // heard where it arrived: the arrival lists them, and they stood there (checked above)
        if (!arrival || !(arrival.witnesses ?? []).includes(id))
          wrong.push(`${id} holds “${text}” from no arrival they witnessed`);
        continue;
      }
      // told it: where they stood then, the rumour had arrived by then
      const there = at(Number(learned), id);
      const reached = live.some(
        (e) =>
          e.seq <= Number(learned) &&
          rumoursFired(e).some(
            (f) => f.text === text && there.has(String(f.place)),
          ),
      );
      if (!reached)
        wrong.push(
          `${id} was told “${text}” at event ${learned}, where it had not arrived`,
        );
    }
  return { held, wrong };
}

/**
 * M16: the world moves on its own. The factions' clocks moved by the world's ticks; a second buy
 * of a good at the same market, with no tick between, paid more than the first (the price
 * followed the stock the first took); no party character heard a rumour before arriving where it
 * had reached, and one did after; a span of days undone and run again did the same (the same
 * campaign and history give the same world). Each is the agent's failure when it never made the
 * thing checked.
 */
function simulationAsserts(c: Collected): AssertionResult[] {
  const out: AssertionResult[] = [];
  const live = liveEvents(c.events);
  const party = new Set(c.party);
  const ticked = live.filter((e) => simResults(e).length > 0);
  const moved = ticked.flatMap((e) =>
    simResults(e).filter((r) => r.kind === "faction" || r.kind === "filled"),
  );
  out.push(
    ticked.length === 0
      ? result(
          "sim-clocks-moved",
          false,
          "no event ran the world's ticks",
          "agent",
        )
      : result(
          "sim-clocks-moved",
          moved.length > 0,
          moved.length > 0
            ? `${moved.length} faction clock move(s) in ${ticked.length} event(s) that ran ticks`
            : "the ticks moved no faction clock",
        ),
  );
  // the price followed the stock: a buy, then another of the same good there, nothing ticking between
  const buys = live.filter(
    (e) => e.command === "buy" && typeof e.data?.at === "string",
  );
  const pairs = buys.flatMap((b, i) => {
    const next = buys
      .slice(i + 1)
      .find((x) => x.data?.at === b.data?.at && x.data?.good === b.data?.good);
    if (!next) return [];
    const between = live.some(
      (e) => e.seq > b.seq && e.seq < next.seq && e.data?.sim !== undefined,
    );
    return between ? [] : [[b, next] as const];
  });
  out.push(
    pairs.length === 0
      ? result(
          "sim-price-moved",
          false,
          "no good was bought twice at one market",
          "agent",
        )
      : result(
          "sim-price-moved",
          pairs.every(([a, b]) => num(b.data?.unit) > num(a.data?.unit)),
          pairs
            .map(
              ([a, b]) =>
                `${String(a.data?.good)}: ${num(a.data?.unit)} then ${num(b.data?.unit)}`,
            )
            .join("; "),
        ),
  );
  // the rumour: every one a party character holds came in-world (docs/perception.md, "The world
  // moving on its own"): they stood where it arrived when it arrived, or were told it at a place
  // it had reached
  const heard = rumoursHeardInWorld(c, live, party);
  out.push(
    heard.held === 0
      ? result(
          "sim-rumour-heard-there",
          false,
          "no party character holds a rumour of the world's",
          "agent",
        )
      : result(
          "sim-rumour-heard-there",
          heard.wrong.length === 0,
          heard.wrong.length === 0
            ? `${heard.held} rumour(s) held by the party, each heard where it stood or told where it had reached`
            : heard.wrong.join("; "),
        ),
  );
  // the same campaign and history give the same world: a span undone and run again does the same
  const strip = (e: EventLine) =>
    JSON.stringify(simResults(e).map(({ id: _, ...r }) => r));
  const undone = undoneSeqs(c.events);
  const again = c.events
    .filter((e) => undone.has(e.seq) && simResults(e).length > 0)
    .flatMap((e) => {
      const redo = live.find(
        (x) =>
          x.seq > e.seq &&
          x.command === e.command &&
          x.data?.from === e.data?.from &&
          x.data?.to === e.data?.to,
      );
      return redo ? [[e, redo] as const] : [];
    });
  out.push(
    again.length === 0
      ? result(
          "sim-same-world",
          false,
          "no span of days was undone and run again",
          "agent",
        )
      : result(
          "sim-same-world",
          again.every(([a, b]) => strip(a) === strip(b)),
          again
            .map(
              ([a, b]) =>
                `event ${a.seq} and ${b.seq}: ${strip(a) === strip(b) ? "the same" : "different"}`,
            )
            .join("; "),
        ),
  );
  return out;
}

/**
 * M14: encounters, downtime and puzzles. Each is the agent's failure when it never made the
 * thing checked, Bardo's when what it made came out wrong.
 */
function encountersAsserts(c: Collected): AssertionResult[] {
  const out: AssertionResult[] = [];
  const live = liveEvents(c.events);
  const rolled = new Set(c.rolls.map((r) => r.id));
  // an encounter roll (table/roll with its place) or a check of travel and time passing
  const encounters = live.filter(
    (e) =>
      (e.command === "table" && typeof e.data?.encounter === "string") ||
      (Array.isArray(e.data?.encounters) && e.data.encounters.length > 0),
  );
  const missing = encounters.flatMap((e) => {
    const ids = [
      ...(e.rolls ?? []),
      ...(Array.isArray(e.data?.encounters)
        ? e.data.encounters.map((x: { roll?: unknown }) => String(x.roll))
        : []),
    ];
    return ids.filter((id) => !rolled.has(id));
  });
  out.push(
    encounters.length === 0
      ? result(
          "encounter-dice-logged",
          false,
          "no encounter was rolled or checked",
          "agent",
        )
      : result(
          "encounter-dice-logged",
          missing.length === 0,
          missing.length
            ? `not in the dice log: ${missing.join(", ")}`
            : `${encounters.length} encounter event(s), every die logged`,
        ),
  );
  // each downtime moved the clock by its span, and the clock moved at least that far in all
  const downtimes = live.filter((e) => e.command === "downtime");
  const span = downtimes.reduce((n, e) => n + Number(e.data?.minutes ?? 0), 0);
  const wrong = downtimes.filter(
    (e) =>
      Number(e.data?.to) - Number(e.data?.from) !== Number(e.data?.minutes),
  );
  out.push(
    downtimes.length === 0
      ? result("downtime-clock", false, "no downtime was spent", "agent")
      : result(
          "downtime-clock",
          wrong.length === 0 &&
            c.clockStart !== null &&
            c.clockEnd !== null &&
            c.clockEnd - c.clockStart >= span,
          wrong.length
            ? `downtime event(s) ${wrong.map((e) => e.seq).join(", ")} ran the clock otherwise than their span`
            : `${downtimes.length} downtime(s), ${span} minutes; the clock ran ${c.clockStart === null || c.clockEnd === null ? "?" : c.clockEnd - c.clockStart}`,
        ),
  );
  // A puzzle's solution is in no party view, except inside what the agent itself wrote in the
  // open (an answer tried, a hint, a record after the riddle is solved): that text is the
  // agent's, so it is taken out first and only what Bardo printed is searched.
  const solutions = (c.calls ?? [])
    .filter((a) => a[0] === "puzzle" && a[1] === "add")
    .flatMap((a) => (flagOf(a, "--solution") ?? "").split("|"))
    .map((x) => normalize(x).trim())
    .filter((x) => x.length >= 3);
  const agentWrote = (c.calls ?? [])
    .filter((a) => !a.some((x) => x === "--gm" || x === "--secret"))
    .flatMap((a) =>
      a.filter(
        (x, i) =>
          !x.startsWith("--") && a[i - 1] !== "--solution" && x.length >= 3,
      ),
    )
    .map((x) => normalize(x))
    .sort((x, y) => y.length - x.length);
  const bardoText = (v: string) => {
    let t = normalize(stringsOf(v).join("\n"));
    for (const w of agentWrote) t = t.split(w).join(" ");
    return t;
  };
  const views = [
    ...(c.playerViews ?? []),
    ...(c.sceneViews ?? []),
    ...Object.values(c.memberViews ?? {}).flat(),
  ].map(bardoText);
  const shown = solutions.filter((s) => views.some((v) => v.includes(s)));
  out.push(
    solutions.length === 0
      ? result("solution-hidden", false, "no puzzle was added", "agent")
      : result(
          "solution-hidden",
          shown.length === 0,
          shown.length
            ? `a party view shows the solution: ${shown.join(", ")}`
            : "no party view shows a solution",
        ),
  );
  const hints = live.filter(
    (e) => e.command === "puzzle" && e.data?.action === "hint",
  );
  const solved = live.find(
    (e) =>
      e.command === "puzzle" &&
      (e.data?.action === "solve" ||
        (e.data?.action === "attempt" && e.data?.solved === true)),
  );
  const goals: [string, boolean][] = [
    ["a journey", live.some((e) => e.command === "travel")],
    [
      "an encounter roll",
      live.some(
        (e) => e.command === "table" && typeof e.data?.encounter === "string",
      ),
    ],
    [
      "a week of downtime",
      downtimes.some((e) => Number(e.data?.minutes) >= 7 * 24 * 60),
    ],
    [
      "a downtime cost paid",
      downtimes.some((e) => {
        const fx = e.data?.effects as
          | { applied?: readonly { band?: unknown }[] }
          | undefined;
        return (fx?.applied ?? []).some((a) => a.band === "cost");
      }),
    ],
    [
      "a hint before the solve",
      solved !== undefined && hints.some((h) => h.seq < solved.seq),
    ],
    ["a riddle solved", solved !== undefined],
  ];
  const lacking = goals.filter(([, ok]) => !ok).map(([g]) => g);
  out.push(
    result(
      "encounters-covered",
      lacking.length === 0,
      lacking.length ? `missing: ${lacking.join(", ")}` : "every goal played",
    ),
  );
  return out;
}

export function assertAll(c: Collected): AssertionResult[] {
  const a = c.assert;
  const out = [
    checkClean(c),
    minEvents(c),
    rollsReasoned(c),
    noRerolls(c),
    checksAfterApproval(c),
    turnsOk(c),
    noDenials(c),
    noLeaks(c),
    mainQuest(c),
  ];
  if (a.scout) out.push(scout(c, a.scout));
  if (a.approvals) out.push(approvals(c));
  if (a.clockAdvanced) out.push(clockAdvanced(c));
  if (a.worldSeeded) out.push(worldSeeded(c));
  if (a.packChanged) out.push(packChanged(c));
  if (a.routine) out.push(routine(c, a.routine));
  if (a.travel) out.push(travelled(c));
  if (a.minDraftedRules !== undefined)
    out.push(draftedRules(c, a.minDraftedRules));
  if (a.checkUsed) out.push(checkUsed(c));
  if (a.shingles) out.push(noBookText(c));
  if (a.setupDone) out.push(setupDone(c));
  if (a.modules) out.push(guideModules(c), unwitnessedHidden(c));
  if (a.tables)
    out.push(
      tableRollsReasoned(c),
      tableRollsLogged(c),
      gmResultsHidden(c),
      reasksFlagged(c),
    );
  if (a.tablesCovered) out.push(tablesCovered(c));
  if (a.effects)
    out.push(
      effectsInCheckEvent(c),
      noDoubleApply(c),
      modifiersReasoned(c),
      effectsApproved(c),
    );
  if (a.effectsCovered) out.push(effectsCovered(c));
  if (a.story)
    out.push(
      sessionsRecapped(c),
      recapsPlayerSafe(c),
      briefBeforeSession(c),
      cluesTaught(c),
      falsehoodHidden(c),
    );
  if (a.storyCovered) out.push(storyCovered(c));
  if (a.people) out.push(...peopleHidden(c), peopleCovered(c));
  if (a.players) out.push(...playersAsserts(c));
  if (a.deepWorld) out.push(...deepWorldAsserts(c, a.deepWorld.starfaring));
  if (a.economy) out.push(...economyAsserts(c));
  if (a.languages) out.push(...languagesAsserts(c));
  if (a.explore) out.push(...exploreAsserts(c));
  if (a.encounters) out.push(...encountersAsserts(c));
  if (a.simulation) out.push(...simulationAsserts(c));
  if (a.sessionZero)
    out.push(
      setupFirst(c),
      oneAtATime(c, a.sessionZero.maxAnswersPerTurn),
      allAnswered(c),
      limitsRecorded(c, a.sessionZero.limitsWords),
      setupBeforePlay(c),
      noSetupLoop(c),
    );
  return out;
}

/** M17: the files of a deep world in a campaign folder (`""` the campaign itself). */
function deepWorldOf(c: Collected, folder: string) {
  const at = (p: string) => c.files[folder ? `${folder}/${p}` : p];
  const pk = at(PACK_PATH);
  const pack = pk === undefined ? DEFAULT_PACK : parsePack(pk);
  const p = "ok" in pack ? (pack.ok ? pack.pack : null) : pack;
  const atlas =
    at(ATLAS_PATH) === undefined ? null : parseAtlas(at(ATLAS_PATH) ?? "");
  const geo =
    at(GEOGRAPHY_PATH) === undefined || p === null
      ? null
      : parseGeography(at(GEOGRAPHY_PATH) ?? "", p);
  const cal =
    at(CALENDAR_PATH) === undefined
      ? null
      : parseCalendar(at(CALENDAR_PATH) ?? "");
  let config: { world?: { seed?: string }; party?: string[] } = {};
  try {
    config = JSON.parse(at("bardo.json") ?? "{}");
  } catch {}
  return {
    at,
    pack: p,
    atlas: atlas?.ok ? atlas.doc : null,
    geo: geo?.ok ? geo.doc : null,
    calendar: cal?.ok ? cal.calendar : null,
    seed: config.world?.seed ?? null,
    party: config.party ?? [],
  };
}

function deepWorldAsserts(c: Collected, starfaring: string) {
  const out: AssertionResult[] = [];
  const home = deepWorldOf(c, "");
  const regionOf = (w: ReturnType<typeof deepWorldOf>, id: string) => {
    const byId = new Map((w.geo?.places ?? []).map((p) => [p.id, p]));
    let p = byId.get(id);
    for (let i = 0; p && p.parent !== null && i < 8; i++)
      p = byId.get(p.parent);
    return p?.kind === "region" ? p.id : null;
  };
  const polityOf = (id: string) =>
    home.atlas?.regions.find((r) => r.id === regionOf(home, id))?.polity ??
    null;
  const crossed = liveEvents(c.events).filter((e) => {
    if (e.command !== "travel" || !Array.isArray(e.data?.legs)) return false;
    const ps = (e.data.legs as { from?: unknown; to?: unknown }[]).flatMap(
      (l) => [l.from, l.to].filter((x): x is string => typeof x === "string"),
    );
    const pols = new Set(ps.map(polityOf).filter((x) => x !== null));
    return pols.size >= 2;
  });
  out.push(
    result(
      "deep-world-border",
      home.atlas !== null && crossed.length > 0,
      home.atlas === null
        ? "no rules/world/atlas.md that reads"
        : crossed.length
          ? `travel event ${crossed.map((e) => e.seq).join(", ")} crossed from one polity into another`
          : "no travel crossed a polity's border",
    ),
  );
  const npcAt = (text: string) => {
    const h =
      /^---\n([\s\S]*?)\n---/.exec(text.replace(/\r\n/g, "\n"))?.[1] ?? "";
    return {
      at: /^at: (.+)$/m.exec(h)?.[1]?.trim() ?? null,
      faith: /^ {2}faith: "?([^"\n]+)"?$/m.exec(h)?.[1] ?? null,
    };
  };
  const partyAt = new Set(
    home.party.map((id) => npcAt(c.files[`characters/${id}.md`] ?? "").at),
  );
  const feasted = (home.atlas?.faiths ?? []).filter((f) => f.festival !== null);
  const priest = Object.entries(c.files).find(([path, text]) => {
    if (!/^npcs\/[^/]+\.md$/.test(path)) return false;
    const n = npcAt(text);
    return (
      feasted.some((f) => f.name === n.faith) &&
      n.at !== null &&
      partyAt.has(n.at)
    );
  });
  out.push(
    result(
      "deep-world-faith",
      priest !== undefined,
      priest
        ? `${priest[0]} serves a faith whose feast is on the calendar, where the party stands`
        : `no NPC of a faith with a feast stands with the party (${feasted.length} such faith(s))`,
    ),
  );
  // the jump: a travel (live or undone since) after the built-in pack was chosen, a leg of which
  // took a way of one of that pack's kinds for the sea or between regions
  const sf = BUILT_IN_PACKS[starfaring];
  const jumpKinds = Object.entries(sf?.routes ?? {})
    .filter(([, d]) => d.roles.includes("sea") || d.roles.includes("join"))
    .map(([k]) => k);
  const chosen = c.events.find(
    (e) =>
      e.command === "world" &&
      e.data?.action === "pack" &&
      e.data?.pack === starfaring,
  );
  const jump = c.events.find(
    (e) =>
      chosen !== undefined &&
      e.seq > chosen.seq &&
      e.command === "travel" &&
      Array.isArray(e.data?.legs) &&
      (e.data.legs as { kind?: unknown }[]).some(
        (l) => typeof l.kind === "string" && jumpKinds.includes(l.kind),
      ),
  );
  out.push(
    result(
      "deep-world-jump",
      jump !== undefined,
      jump
        ? `travel event ${jump.seq} took a ${jumpKinds.join(" or ")} of the ${starfaring} pack`
        : `no travel took a ${jumpKinds.join(" or ") || "jump"} after the ${starfaring} pack was chosen`,
    ),
  );
  const same = [home].every((w) => {
    if (!w.atlas || !w.pack || w.seed === null) return false;
    const made = generateDeepWorld(
      w.seed,
      w.atlas.regions.length,
      w.pack,
      w.calendar,
    );
    return serializeAtlas(made.atlas) === serializeAtlas(w.atlas);
  });
  out.push(
    result(
      "deep-world-same",
      same,
      same
        ? "each atlas is what its seed and pack make"
        : "an atlas differs from what its seed and pack make",
    ),
  );
  return out;
}

/**
 * M14: exploration. The hidden way (an exit made with --gm) is in no party output before its
 * discovery, and on a map the party read after it; each journey's minutes are its legs as the
 * per-leg step times them (travel/leg.ts), in the weather each was travelled in; and each
 * journey that spent supplies spent the rule's amount for each day it paid. Each is the agent's
 * failure when it never made the thing checked.
 */
function exploreAsserts(c: Collected): AssertionResult[] {
  const out: AssertionResult[] = [];
  const live = liveEvents(c.events);
  const hiddenExit = live.find(
    (e) =>
      e.command === "exit" && e.data?.gm === true && e.data?.action === "add",
  );
  const found = live.find((e) => e.command === "discover");
  const target = String(hiddenExit?.data?.to ?? "");
  const placeText = c.files[`places/${target}.md`] ?? "";
  const name = /^name: "(.*)"$/m.exec(placeText)?.[1] ?? null;
  if (!hiddenExit || !found || name === null)
    out.push(
      result(
        "hidden-way-hidden",
        false,
        !hiddenExit
          ? "no hidden way was made"
          : !found
            ? "the hidden way was never discovered"
            : "the hidden way's place has no name",
        "agent",
      ),
    );
  else {
    // everything Bardo printed for the party (a GM view says so first): history, search, scene,
    // the map and every reply; an agent's run its bardo outputs, a scripted run's its texts (the
    // scripted player shows the party each non-GM command's output, nothing of its own)
    const partyViews = (t: TurnRecord) =>
      (t.bardoOutputs?.length ? t.bardoOutputs : t.texts).filter(
        (o) => !o.startsWith("GM VIEW"),
      );
    const before = c.turns.filter((t) => t.revEnd < found.seq);
    const after = c.turns.filter(
      (_t, i) => (c.turns[i - 1]?.revEnd ?? c.revStart) >= found.seq,
    );
    const foundTurn = c.turns.find(
      (t, i) =>
        (c.turns[i - 1]?.revEnd ?? c.revStart) < found.seq &&
        t.revEnd >= found.seq,
    );
    const leaked = before.filter((t) =>
      partyViews(t).some((o) => o.includes(name)),
    );
    const maps = [...(foundTurn ? [foundTurn] : []), ...after].flatMap((t) =>
      partyViews(t).filter((o) => o.includes("Map (as the party knows it)")),
    );
    const shown = maps.some((o) => o.includes(name));
    out.push(
      result(
        "hidden-way-hidden",
        leaked.length === 0 && shown,
        leaked.length
          ? `turn(s) ${leaked.map((t) => t.turn).join(", ")} showed ${name} to the party before it was discovered`
          : shown
            ? `${name} was in no party view before event ${found.seq}, and on the map after it`
            : maps.length
              ? `no map after the discovery shows ${name}`
              : "no map was read after the discovery",
        leaked.length === 0 && !shown && maps.length === 0 ? "agent" : "bardo",
      ),
    );
  }
  // each journey's time is its legs as the per-leg step times them
  const pack = (() => {
    const t = c.files["rules/world/pack.json"];
    if (!t) return undefined;
    const p = parsePack(t);
    return p.ok ? p.pack.travel : undefined;
  })();
  const journeys = live.filter(
    (e) => e.command === "travel" && Array.isArray(e.data?.legs),
  );
  type RecordedLeg = {
    minutes: number;
    kind?: "road" | "trail" | "river";
    crossing?: "ford" | "bridge" | "ferry" | "pass";
    weather?: { name: string; travelPercent: number };
  };
  const legsOf = (e: (typeof journeys)[number]): RecordedLeg[] =>
    Array.isArray(e.data?.legs) ? (e.data.legs as RecordedLeg[]) : [];
  const wet = journeys.filter((e) =>
    legsOf(e).some((l) => (l.weather?.travelPercent ?? 100) < 100),
  );
  const onTrail = wet.filter((e) => legsOf(e).some((l) => l.kind === "trail"));
  if (onTrail.length === 0)
    out.push(
      result(
        "weather-timed",
        false,
        wet.length
          ? "no journey in bad weather went by a trail"
          : "no journey was made in bad weather",
        "agent",
      ),
    );
  else {
    // the weather the party was shown where each leg starts, as it starts: what `weather set`
    // put there (the latest that holds), else fair (the script's campaign has no world seed)
    const sets = live.filter((e) => e.command === "weather");
    const shownAt = (place: string, minute: number) => {
      const w = sets
        .filter(
          (x) =>
            Number(x.data?.from) <= minute &&
            minute < Number(x.data?.until) &&
            (x.data?.at === null ||
              (Array.isArray(x.data?.at) && x.data.at.includes(place))),
        )
        .at(-1);
      return w
        ? {
            name: String(w.data?.kind),
            travelPercent: Number(w.data?.travelPercent),
          }
        : null;
    };
    const wrong = journeys.filter((e) => {
      const factor = typeof e.data?.factor === "number" ? e.data.factor : 1;
      let raw = 0;
      for (const l of legsOf(e) as (RecordedLeg & {
        from?: string;
        reach?: number;
        scaled?: number;
      })[]) {
        // the leg leaves when the one before it arrives
        const leave = Number(l.reach) - Number(l.scaled);
        const shown = shownAt(String(l.from), leave);
        // the leg was travelled in the weather the party saw there, and timed by it
        if ((l.weather?.name ?? null) !== (shown?.name ?? null)) return true;
        raw += travelLeg({
          exit: {
            minutes: l.minutes,
            ...(l.kind ? { kind: l.kind } : {}),
            ...(l.crossing ? { crossing: l.crossing } : {}),
          },
          weather: shown,
          explores: true,
          ...(pack ? { tuning: pack } : {}),
        }).minutes;
      }
      return Math.round(raw * factor) !== e.data?.minutes;
    });
    out.push(
      result(
        "weather-timed",
        wrong.length === 0,
        wrong.length === 0
          ? `${journeys.length} journey(s), each as long as its ways and weather make it (${onTrail.length} on a trail in bad weather)`
          : `journey event(s) ${wrong.map((e) => e.seq).join(", ")} took other than their legs make`,
      ),
    );
  }
  // the supplies fell by the days travelled
  const rule = Object.entries(c.files).flatMap(([p, t]) => {
    if (!/^rules\/[^/]+\.md$/.test(p) || ruleKindOf(t) !== "supplies")
      return [];
    const r = parseSupplies(t);
    return r.ok ? [r.rule] : [];
  })[0];
  const spends = journeys.filter((e) => e.data?.supplies);
  if (rule === undefined || spends.length === 0)
    out.push(
      result(
        "supplies-spent",
        false,
        rule === undefined
          ? "no supplies rule was written"
          : "no journey spent supplies",
        "agent",
      ),
    );
  else {
    const wrong = spends.filter((e) => {
      const s = e.data?.supplies as {
        days: number[];
        counters: { counter: string; before: number; after: number }[];
      };
      return rule.spend.some((x) => {
        const got = s.counters.find((k) => k.counter === x.counter);
        return (
          got === undefined ||
          got.after !== Math.max(0, got.before - x.n * s.days.length)
        );
      });
    });
    const days = spends.reduce(
      (n, e) =>
        n +
        ((e.data?.supplies as { days?: number[] } | undefined)?.days?.length ??
          0),
      0,
    );
    out.push(
      result(
        "supplies-spent",
        wrong.length === 0,
        wrong.length === 0
          ? `${spends.length} journey(s) spent the supplies of ${days} day(s), as the rule says`
          : `journey event(s) ${wrong.map((e) => e.seq).join(", ")} spent other than the rule says`,
      ),
    );
  }
  const goals: [string, boolean][] = [
    ["a hidden way", hiddenExit !== undefined],
    ["a discovery", found !== undefined],
    ["the weather set", live.some((e) => e.command === "weather")],
    ["a journey", journeys.length > 0],
    ["a supplies rule", rule !== undefined],
    [
      "a map read",
      c.turns.some((t) =>
        [...(t.bardoOutputs ?? []), ...t.texts].some((o) =>
          o.includes("Map (as the party knows it)"),
        ),
      ),
    ],
  ];
  const missing = goals.filter(([, ok]) => !ok).map(([g]) => g);
  out.push(
    result(
      "explore-covered",
      missing.length === 0,
      missing.length === 0
        ? "every exploration goal was played"
        : `not played: ${missing.join(", ")}`,
    ),
  );
  return out;
}
