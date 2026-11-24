import { type Refusal, refuse } from "../errors.ts";
import { eventId } from "../knowledge/knowledge.ts";
import {
  type DiceLine,
  type EventLine,
  type RollLine,
  undoneSeqs,
  voidedRolls,
} from "../log/events.ts";
import { eventSpecOf } from "../log/registry.ts";
import { skeleton } from "../skeleton.ts";
import {
  MAX_PLAY_SESSIONS,
  type PlaySession,
  playSessionPath,
  runningSession,
  serializePlaySession,
  validRecap,
} from "../story/sessions.ts";
import { validStoryText } from "../story/threads.ts";
import { HIDDEN, type Lens, redactStrings, type Shown } from "../views/lens.ts";
import type { CommitContext, Entity } from "../world.ts";
import { type EventContext, eventFor } from "./history.ts";
import { engineOf, type Plan, plan } from "./plan.ts";

export interface SessionOutput {
  readonly action: "start" | "end";
  readonly sessionNo: number;
  readonly sessionTitle: string | null;
  readonly event: string;
  readonly sessionRecap?: string;
  readonly gmRecapKept?: boolean;
}

export function decideSessionStart(
  input: { readonly title: string | null },
  sessions: readonly PlaySession[],
  ctx: CommitContext,
): Plan<SessionOutput> | Refusal {
  const open = runningSession(sessions);
  if (open)
    return refuse(
      "SESSION_ACTIVE",
      `Session ${open.no} is running already.`,
      'End it first: bardo session draft, then bardo session end --recap "…".',
    );
  if (input.title !== null && !validStoryText(input.title))
    return refuse(
      "BAD_TEXT",
      "A session's title must be one line of up to 300 characters.",
    );
  if (sessions.length >= MAX_PLAY_SESSIONS)
    return refuse(
      "TOO_LARGE",
      `A campaign keeps at most ${MAX_PLAY_SESSIONS} sessions.`,
    );
  const no = Math.max(0, ...sessions.map((s) => s.no)) + 1;
  const s: PlaySession = {
    no,
    title: input.title,
    start: ctx.seq,
    startAt: engineOf(ctx).clock,
    end: null,
    endAt: null,
    recap: null,
    gmRecap: null,
  };
  return plan({
    command: "session",
    summary: `Session ${no} begins${input.title ? `: ${input.title}` : ""}`,
    data: { action: "start", session: no },
    changes: [{ path: playSessionPath(no), content: serializePlaySession(s) }],
    output: {
      action: "start",
      sessionNo: no,
      sessionTitle: input.title,
      event: eventId(ctx.seq),
    },
  });
}

const WORD = /\p{L}[\p{L}\p{N}]*/gu;
/**
 * Common English words of five letters or more: a recap may use them whatever the GM's notes
 * say, since they tell nothing (a GM note's "night" is no secret). Shorter words never count.
 */
const COMMON = new Set(
  `about above after again against along already although always among another anyone anything
  around asked away back became because become before began behind being below beside better
  between beyond bring brought built called came cannot carry caught cause certain change clear
  close come coming could dark days death didnt doing done door doors down during early earth
  either enough even evening ever every everyone everything eyes face fact fall family father
  feel felt field find first floor followed food found friend front full gave give given going
  gone great green ground group grown half hands happened hard head heard heart heavy held help
  here high himself home hope hours house however human hundred inside instead itself just keep
  kept kind knew know known large last later least leave left less light like little live long
  looked looking made make making many matter maybe means might mind moment money more morning
  most mother much must myself name near need never night nothing noticed number often only open
  order other others outside over own part people perhaps person place placed plain point power
  quite rather ready really reason rest rested right road room round said same saying seemed seen
  sense seven several shall short should shown side since small something sometimes soon sound
  speak stand started still stood story strange strong such sudden suddenly sure taken taking
  tell than that their them themselves then there these they thing things think those though
  thought three through time together told took toward town tried turned under until upon used
  very voice wait walked wall want wanted watch water week well went were what whatever when
  where whether which while white whole whom whose wide will within without woman women words
  work world would years young yourself quiet quietly slept sleep asleep tired journey arrived
  across ahead alone answer anyway bright broke broken cold dawn dusk empty fire friends gather
  gathered later looked meant nearby party reached returned search searched searching silent
  spent stayed taken talked thanks travel travelled waited walking wanted watched weather`
    .split(/\s+/)
    .filter((w) => w.length >= 5),
);
/**
 * Latin letters' look-alikes from other scripts (Cyrillic, Greek) that the leak check reads as
 * the letter they look like, besides those skeleton folds. Only ever used to widen what counts.
 */
const LOOKALIKE: Readonly<Record<string, string>> = {
  а: "a",
  в: "b",
  е: "e",
  ё: "e",
  к: "k",
  м: "m",
  н: "h",
  о: "o",
  р: "p",
  с: "c",
  т: "t",
  у: "y",
  х: "x",
  і: "i",
  ї: "i",
  ј: "j",
  ѕ: "s",
  ԁ: "d",
  ӏ: "l",
  ɡ: "g",
  ο: "o",
  α: "a",
  ε: "e",
  ι: "i",
  κ: "k",
  ν: "v",
  ρ: "p",
  τ: "t",
  υ: "u",
  χ: "x",
};
const foldScripts = (text: string) => {
  let out = "";
  for (const ch of text) {
    const low = ch.toLowerCase();
    const f = LOOKALIKE[low];
    out += f === undefined ? ch : ch === low ? f : f.toUpperCase();
  }
  return out;
};
/** `text` as a reader who cannot tell look-alike letters apart reads it. */
export const readAs = (text: string) => foldScripts(skeleton(text));
/** The words of `text` the leak check weighs: five letters or more, not common words. */
export const leakWords = (text: string): string[] =>
  [...readAs(text).toLowerCase().matchAll(WORD)]
    .map((m) => m[0])
    .filter((w) => w.length >= 5 && !COMMON.has(w));

/**
 * The words only the GM knows: those of the GM-only texts that no text the party may see holds.
 * A recap holding one of them gives away what the party never saw.
 */
export function gmOnlyWords(
  gm: readonly string[],
  party: readonly string[],
): ReadonlySet<string> {
  const seen = new Set(party.flatMap(leakWords));
  return new Set(gm.flatMap(leakWords).filter((w) => !seen.has(w)));
}

/**
 * Whether a player-facing text gives away what only the GM knows: a word only the GM's texts
 * hold, or a name or secret the party view hides (also when written with look-alike letters).
 */
export function recapLeaks(
  text: string,
  lens: Lens,
  gmWords: ReadonlySet<string>,
): boolean {
  if (leakWords(text).some((w) => gmWords.has(w))) return true;
  const folded = readAs(text);
  return [text, folded].some(
    (t) => lens.redact(t).includes(HIDDEN) && !t.includes(HIDDEN),
  );
}

export function decideSessionEnd(
  input: { readonly recap: string | null; readonly gmRecap: string | null },
  world: {
    readonly sessions: readonly PlaySession[];
    /** Whether the recap gives away what only the GM knows (recapLeaks). */
    readonly leaks: (text: string) => boolean;
  },
  ctx: CommitContext,
): Plan<SessionOutput> | Refusal {
  const open = runningSession(world.sessions);
  if (!open) return refuse("NO_SESSION");
  if (input.recap === null)
    return refuse(
      "RECAP_REQUIRED",
      undefined,
      'Run bardo session draft, summarise it in your own words for the player, then bardo session end --recap "…".',
    );
  for (const [what, r] of [
    ["The recap", input.recap],
    ["The GM recap", input.gmRecap],
  ] as const)
    if (r !== null && !validRecap(r))
      return refuse(
        "BAD_TEXT",
        `${what} must be prose of up to 4,000 characters, without heading lines (#) or HTML comment markers.`,
      );
  if (world.leaks(input.recap))
    return refuse(
      "RECAP_LEAK",
      undefined,
      "Write the recap from bardo session draft (without --gm), which holds only what the party saw; keep the rest for --gm-recap.",
    );
  const s: PlaySession = {
    ...open,
    end: ctx.seq,
    endAt: engineOf(ctx).clock,
    recap: input.recap.trim(),
    gmRecap: input.gmRecap?.trim() ?? null,
  };
  const oneLine = s.recap?.replace(/\s+/g, " ") ?? "";
  return plan({
    command: "session",
    summary: `Session ${s.no} ends. Recap: ${oneLine}`,
    data: { action: "end", session: s.no, gmRecap: s.gmRecap !== null },
    changes: [
      { path: playSessionPath(s.no), content: serializePlaySession(s) },
    ],
    output: {
      action: "end",
      sessionNo: s.no,
      sessionTitle: s.title,
      event: eventId(ctx.seq),
      sessionRecap: s.recap ?? "",
      gmRecapKept: s.gmRecap !== null,
    },
  });
}

/** One event of a draft: its number, its command and the summary the view sees. */
export interface DraftEvent {
  readonly seq: number;
  readonly command: string;
  readonly summary: string;
}

export interface SessionDraft {
  readonly view: Lens["view"];
  readonly sessionNo: number | null;
  /** Events after this one are in the draft (the session's start, or the last session's end). */
  readonly sinceEvent: number;
  readonly draftEvents: readonly DraftEvent[];
  readonly draftRolls: readonly {
    readonly id: string;
    readonly who: string | null;
    readonly expr: string;
    readonly total: number | string;
    readonly band: string | null;
    readonly reason: string | null;
  }[];
  readonly draftVisited: readonly Shown[];
  readonly draftMet: readonly Shown[];
  readonly storyChanges: readonly string[];
  readonly cluesFound: readonly string[];
  /** The GM view's alone: what happened that no party member saw. */
  readonly unseenEvents?: readonly DraftEvent[];
}

const PEOPLE_KEYS = [
  "who",
  "target",
  "vs",
  "id",
  "teller",
  "listener",
  "holder",
  "by",
  "witnesses",
] as const;

/**
 * What happened since `since` as `lens` saw it, for the agent to write a recap from: the events,
 * the rolls and their outcomes, the places visited, the people met, quest and thread changes and
 * clues found. Built from what the view sees alone (eventFor), so a player view never depends on
 * what the party did not see; the GM view adds the events no party member saw.
 */
export function sessionDraft(
  input: {
    readonly events: readonly EventLine[];
    readonly dice: readonly DiceLine[];
    readonly since: number;
    readonly sessionNo: number | null;
    readonly entities: ReadonlyMap<string, Entity>;
  },
  lens: Lens,
  context: EventContext,
  partyLens: Lens,
): SessionDraft {
  const undone = undoneSeqs(input.events);
  const voided = voidedRolls(input.dice);
  const inRange = input.events.filter(
    (e) => e.seq > input.since && e.undoes === null && !undone.has(e.seq),
  );
  const seen: { e: EventLine; summary: string }[] = [];
  const unseen: DraftEvent[] = [];
  for (const e of inRange) {
    const party = eventFor(partyLens, e, context);
    const mine = lens.kind === "gm" ? e.summary : eventFor(lens, e, context);
    if (lens.kind === "gm" && party === null)
      unseen.push({ seq: e.seq, command: e.command, summary: e.summary });
    else if (mine !== null) seen.push({ e, summary: mine });
  }
  const ids = (x: unknown): string[] =>
    typeof x === "string"
      ? [x]
      : Array.isArray(x)
        ? x.filter((v) => typeof v === "string")
        : [];
  const placesOf = (e: EventLine) => [
    ...ids(e.data.to),
    ...(Array.isArray(e.data.legs)
      ? e.data.legs.flatMap((l) =>
          typeof l === "object" && l !== null && "to" in l ? ids(l.to) : [],
        )
      : []),
  ];
  const unique = (list: readonly string[]) => [...new Set(list)];
  const visited = unique(
    seen.flatMap(({ e }) => (eventSpecOf(e)?.visits ? placesOf(e) : [])),
  ).filter((id) => input.entities.get(id)?.header.kind === "place");
  const met = unique(
    seen.flatMap(({ e }) => PEOPLE_KEYS.flatMap((k) => ids(e.data[k]))),
  ).filter((id) => input.entities.get(id)?.header.kind === "npc");
  const rolls = input.dice.filter(
    (d): d is RollLine =>
      d.type === "roll" &&
      d.seq > input.since &&
      !voided.has(d.id) &&
      (lens.kind === "gm" ||
        (d.gm !== true && d.who !== null && lens.viewers.includes(d.who))),
  );
  const draft: SessionDraft = {
    view: lens.view,
    sessionNo: input.sessionNo,
    sinceEvent: input.since,
    draftEvents: seen.map(({ e, summary }) => ({
      seq: e.seq,
      command: e.command,
      summary,
    })),
    draftRolls: rolls.map((r) => ({
      id: r.id,
      who: r.who,
      expr: r.expr,
      total: lens.kind !== "gm" && r.secretStat === true ? HIDDEN : r.total,
      band: r.band ?? null,
      reason: r.reason,
    })),
    draftVisited: visited.map((id) => lens.display(id)),
    draftMet: met.map((id) => lens.display(id)),
    storyChanges: seen
      .filter(({ e }) => e.command === "quest" || e.command === "thread")
      .map(({ summary }) => summary),
    cluesFound: seen
      .filter(({ e }) => e.command === "clue")
      .map(({ summary }) => summary),
    ...(lens.kind === "gm" ? { unseenEvents: unseen } : {}),
  };
  return redactStrings(lens, draft);
}
