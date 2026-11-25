import { type Refusal, refuse } from "../errors.ts";
import { eventId } from "../knowledge/knowledge.ts";
import {
  type DiceLine,
  type EventLine,
  forcedRollSeqs,
  type RollLine,
  undoneSeqs,
  voidedRolls,
} from "../log/events.ts";
import { eventSpecOf } from "../log/registry.ts";
import { playerDraft } from "../playerView/draft.ts";
import { seesEvent } from "../playerView/undo.ts";
import {
  legacyPerceiver,
  sightLog,
  sightLogOf,
  viewerOfLens,
} from "../sight/perceive.ts";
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
import {
  aboutOf,
  type EventContext,
  type ShownEvent,
  shownEvent,
} from "./history.ts";
import { lineNames, wentOn } from "./named.ts";
import { engineOf, type Plan, plan } from "./plan.ts";
import type { RecapLeak } from "./recap.ts";

export interface SessionOutput {
  readonly action: "start" | "end";
  readonly sessionNo: number;
  readonly sessionTitle: string | null;
  readonly event: string;
  readonly sessionRecap?: string;
  readonly gmRecapKept?: boolean;
}

/** The refusal of a player-facing text that gives away what only the GM knows (recapChecker). */
export const leakRefusal = (what: string, leak: RecapLeak) => {
  const quoted = (ws: readonly string[]) => ws.map((w) => `“${w}”`);
  const gm = [
    ...quoted(leak.words),
    ...(leak.hidden
      ? [
          "a secret or a name the party has not learned (bardo scene --gm shows them)",
        ]
      : []),
  ];
  const says = [
    ...(gm.length
      ? [`it gives away what only the GM knows: ${gm.join(", ")}`]
      : []),
    ...(leak.unmet.length
      ? [
          `it names someone or somewhere the party has not met: ${quoted(leak.unmet).join(", ")}`,
        ]
      : []),
  ];
  return refuse(
    "RECAP_LEAK",
    `${what} is player-facing, and ${says.join("; and ")}. This refusal is yours alone: never show it to the player.`,
    [
      ...(gm.length
        ? [
            "Rewrite those parts in words the party has seen (bardo session draft holds only what they saw), or keep them for --gm-recap.",
          ]
        : []),
      ...(leak.unmet.length
        ? [
            'For a name the party has not met: leave it out, or, if they heard of it in play, record that first (bardo record "<who told them of it>") and try again.',
          ]
        : []),
      "The check is a safety net, not a guarantee: read the recap as the player would.",
    ].join(" "),
  );
};

/**
 * A play session's start or end as the log keeps it, and party history prints it: made only of
 * reserved words besides its title or recap, so a secret value that is a plain word (begins,
 * recap) stays hidden, and no [hidden] lands in the line (review m10-fixes P3-1).
 */
export const sessionSummary = (
  edge: "start" | "end",
  no: number,
  text: string | null,
) => `Session ${no} ${edge}${text ? `: ${text}` : ""}`;

export function decideSessionStart(
  input: { readonly title: string | null },
  sessions: readonly PlaySession[],
  ctx: CommitContext,
  /** What the title gives away (recapChecker); none when absent. */
  leaks: (text: string) => RecapLeak | null = () => null,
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
  const leak = input.title === null ? null : leaks(input.title);
  if (leak) return leakRefusal("The title", leak);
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
    summary: sessionSummary("start", no, input.title),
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

export function decideSessionEnd(
  input: { readonly recap: string | null; readonly gmRecap: string | null },
  world: {
    readonly sessions: readonly PlaySession[];
    /** What the recap gives away that only the GM knows (recapChecker). */
    readonly leaks: (text: string) => RecapLeak | null;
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
  const leak = world.leaks(input.recap);
  if (leak) return leakRefusal("The recap", leak);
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
    summary: sessionSummary("end", s.no, oneLine),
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
    /** Made with --force: its reason is the GM's, so a player view reads [forced]. */
    readonly forced?: true;
    readonly label?: string;
    /** Whom it is about, as its line names them (history.ts rollShows). */
    readonly target?: string;
  }[];
  readonly draftVisited: readonly Shown[];
  readonly draftMet: readonly Shown[];
  readonly storyChanges: readonly string[];
  readonly cluesFound: readonly string[];
  /** The GM view's alone: what happened that no party member saw. */
  readonly unseenEvents?: readonly DraftEvent[];
}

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
  if (lens.kind !== "gm")
    return redactStrings(
      lens,
      playerDraft(
        sightLog(
          input.events,
          viewerOfLens(lens),
          lens.party,
          legacyPerceiver(lens, () => context, {
            events: input.events,
            dice: input.dice,
            entities: input.entities,
          }),
        ),
        lens,
        { since: input.since, sessionNo: input.sessionNo, view: lens.view },
      ),
    );
  const undone = undoneSeqs(input.events);
  const voided = voidedRolls(input.dice);
  const inRange = input.events.filter(
    (e) => e.seq > input.since && e.undoes === null && !undone.has(e.seq),
  );
  const seen: { e: EventLine; line: ShownEvent }[] = [];
  const unseen: DraftEvent[] = [];
  // which events the party saw, from its sight log (ADR 0007)
  const partySees = seesEvent(
    sightLogOf(partyLens, { events: input.events, dice: input.dice }),
  );
  for (const e of inRange) {
    const mine: ShownEvent | null =
      lens.kind === "gm"
        ? {
            command: e.command,
            summary: e.summary,
            standIn: false,
            names: [],
            unnamed: [],
          }
        : shownEvent(lens, e, context);
    if (lens.kind === "gm" && !partySees(e.seq))
      unseen.push({ seq: e.seq, command: e.command, summary: e.summary });
    else if (mine !== null) seen.push({ e, line: mine });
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
  // the places a viewer went to; a move one of them only watched took none of them anywhere
  const visited = unique(
    seen.flatMap(({ e, line }) =>
      !line.standIn &&
      eventSpecOf(e)?.visits &&
      (lens.kind === "gm" || wentOn(e, lens.viewers))
        ? placesOf(e)
        : [],
    ),
  ).filter((id) => input.entities.get(id)?.header.kind === "place");
  const met = unique(
    seen.flatMap(({ e, line }) => lineNames(e, line, lens.viewers)),
  ).filter((id) => input.entities.get(id)?.header.kind === "npc");
  const rolls = input.dice.filter(
    (d): d is RollLine =>
      d.type === "roll" &&
      d.seq > input.since &&
      !voided.has(d.id) &&
      (lens.kind === "gm" ||
        (d.gm !== true && d.who !== null && lens.viewers.includes(d.who))),
  );
  const forced = forcedRollSeqs(input.events);
  const draft: SessionDraft = {
    view: lens.view,
    sessionNo: input.sessionNo,
    sinceEvent: input.since,
    draftEvents: seen.map(({ e, line }) => ({
      seq: e.seq,
      command: line.command,
      summary: line.summary,
    })),
    draftRolls: rolls.map((r) => ({
      id: r.id,
      who: r.who,
      expr: r.expr,
      ...aboutOf(lens, r, context),
      total: lens.kind !== "gm" && r.secretStat === true ? HIDDEN : r.total,
      band: r.band ?? null,
      ...(lens.kind !== "gm" && forced.has(r.seq)
        ? { reason: null, forced: true }
        : { reason: r.reason }),
      ...(r.label === undefined ? {} : { label: r.label }),
    })),
    draftVisited: visited.map((id) => lens.display(id)),
    draftMet: met.map((id) => lens.display(id)),
    storyChanges: seen
      .filter(
        ({ line }) => line.command === "quest" || line.command === "thread",
      )
      .map(({ line }) => line.summary),
    cluesFound: seen
      .filter(({ line }) => line.command === "clue")
      .map(({ line }) => line.summary),
    ...(lens.kind === "gm" ? { unseenEvents: unseen } : {}),
  };
  return redactStrings(lens, draft);
}
