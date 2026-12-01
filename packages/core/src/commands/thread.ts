import { isRefusal, madeIdTaken, type Refusal, refuse } from "../errors.ts";
import { claimId } from "../knowledge/claimsFromEvents.ts";
import { type Claim, eventId } from "../knowledge/knowledge.ts";
import type { EngineState } from "../state.ts";
import type { Quest } from "../story/quests.ts";
import {
  type ClueTarget,
  clueId,
  cluePath,
  MAX_FINDERS,
  MAX_STORY_CLUES,
  MAX_STORY_TEXT,
  MAX_THREAD_ABOUT,
  MAX_THREADS,
  parseTarget,
  type StoryClue,
  serializeClue,
  serializeThread,
  type Thread,
  targetText,
  threadId,
  threadPath,
  validStoryText,
} from "../story/threads.ts";
import { type CalendarDef, minutesPerDay } from "../time/calendar.ts";
import { type Lens, redactStrings, type Shown } from "../views/lens.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";
import {
  engineOf,
  type FileWrite,
  type Noop,
  type Plan,
  plan,
} from "./plan.ts";
import { questVisible, type Touch } from "./quest.ts";
import { knowledgeWrite } from "./record.ts";

const textRefusal = (what: string) =>
  refuse(
    "BAD_TEXT",
    `${what} must be one line of up to ${MAX_STORY_TEXT} characters, without control characters or HTML comment markers, not starting with #.`,
  );

const isPerson = (e: Entity | undefined) =>
  e !== undefined && (e.header.kind === "character" || e.header.kind === "npc");

const unknownThread = (id: string) =>
  refuse(
    "UNKNOWN_THREAD",
    `No thread has the id “${id}”.`,
    "bardo thread lists the open threads.",
  );
const unknownClue = (id: string) =>
  refuse(
    "UNKNOWN_CLUE",
    `No clue has the id “${id}”.`,
    "bardo clue --gm lists the clues.",
  );

/** What a thread or clue command answers. A GM-only one's text is never in it. */
export interface StoryChangeOutput {
  readonly action: string;
  readonly threadId?: string;
  readonly clueId?: string;
  readonly threadStatus?: Thread["status"];
  /** The thread's or the clue's text, the outcome for a close: absent when only the GM may see it. */
  readonly storyText?: string;
  /** Whether only the GM may see it; absent for clue found, which reads alike either way. */
  readonly gmOnly?: boolean;
  /** For clue found: who found it, and whether a party member did (else the text is the GM's). */
  readonly clueFinder?: string;
  readonly partyFound?: boolean;
  readonly claim?: string;
  readonly event: string | null;
}

export interface ThreadAddInput {
  readonly text: string;
  readonly about: readonly string[];
  readonly quest: string | null;
  readonly gm: boolean;
}

export function decideThreadAdd(
  input: ThreadAddInput,
  world: {
    readonly threads: readonly Thread[];
    readonly quests: readonly Quest[];
    readonly entities: ReadonlyMap<string, Entity>;
  },
  ctx: CommitContext,
): Plan<StoryChangeOutput> | Refusal {
  if (!validStoryText(input.text)) return textRefusal("A thread");
  const about = [...new Set(input.about)];
  if (about.length > MAX_THREAD_ABOUT)
    return refuse(
      "TOO_LARGE",
      `A thread is about at most ${MAX_THREAD_ABOUT} entities.`,
    );
  for (const id of about)
    if (!world.entities.has(id))
      return refuse("UNKNOWN_ENTITY", `Nothing has the id “${id}”.`);
  if (input.quest !== null && !world.quests.some((q) => q.id === input.quest))
    return refuse(
      "UNKNOWN_QUEST",
      `No quest has the id “${input.quest}”.`,
      "bardo quest list shows the quests.",
    );
  if (world.threads.length >= MAX_THREADS)
    return refuse(
      "TOO_LARGE",
      `A campaign keeps at most ${MAX_THREADS} threads.`,
    );
  const tid = threadId(ctx.seq);
  if (world.threads.some((x) => x.id === tid)) return madeIdTaken(tid);
  const t: Thread = {
    id: tid,
    text: input.text,
    status: "open",
    gm: input.gm,
    about,
    quest: input.quest,
    outcome: null,
    made: ctx.seq,
    moved: ctx.seq,
    movedAt: engineOf(ctx).clock,
  };
  return plan({
    command: "thread",
    summary: `${t.gm ? "[GM] " : ""}New thread ${t.id}: ${t.text}`,
    data: { action: "add", thread: t.id, gm: t.gm },
    changes: [{ path: threadPath(t.id), content: serializeThread(t) }],
    output: {
      action: "add",
      threadId: t.id,
      threadStatus: t.status,
      gmOnly: t.gm,
      ...(t.gm ? {} : { storyText: t.text }),
      event: eventId(ctx.seq),
    },
  });
}

/** Closes a thread with its outcome, or opens a closed one again. */
export function decideThreadStatus(
  input: {
    readonly id: string;
    readonly close: boolean;
    readonly outcome: string | null;
  },
  threads: readonly Thread[],
  ctx: CommitContext,
): Plan<StoryChangeOutput> | Refusal {
  const found = threads.find((t) => t.id === input.id);
  if (!found) return unknownThread(input.id);
  if (input.close) {
    if (found.status === "closed")
      return refuse(
        "THREAD_CLOSED",
        `Thread ${found.id} is closed already.`,
        `bardo thread reopen ${found.id} opens it again.`,
      );
    if (input.outcome === null)
      return refuse(
        "USAGE",
        'Say how it ended: bardo thread close <id> --outcome "<what came of it>".',
      );
    if (!validStoryText(input.outcome)) return textRefusal("The outcome");
  } else if (found.status === "open")
    return refuse("THREAD_OPEN", `Thread ${found.id} is open already.`);
  const t: Thread = {
    ...found,
    status: input.close ? "closed" : "open",
    outcome: input.close ? input.outcome : null,
    moved: ctx.seq,
    movedAt: engineOf(ctx).clock,
  };
  const action = input.close ? "close" : "reopen";
  return plan({
    command: "thread",
    summary: `${t.gm ? "[GM] " : ""}Thread ${t.id} ${input.close ? `closed: ${t.outcome}` : `reopened: ${t.text}`}`,
    data: { action, thread: t.id, gm: t.gm },
    changes: [{ path: threadPath(t.id), content: serializeThread(t) }],
    output: {
      action,
      threadId: t.id,
      threadStatus: t.status,
      gmOnly: t.gm,
      ...(t.gm
        ? {}
        : { storyText: input.close ? (t.outcome ?? t.text) : t.text }),
      event: eventId(ctx.seq),
    },
  });
}

export interface ClueAddInput {
  readonly text: string;
  readonly points: string | null;
  readonly at: string | null;
  readonly gm: boolean;
}

/** Whether a target names something that exists. */
function targetRefusal(
  t: ClueTarget,
  world: {
    readonly threads: readonly Thread[];
    readonly quests: readonly Quest[];
    readonly entities: ReadonlyMap<string, Entity>;
  },
): Refusal | null {
  if (t.kind === "thread")
    return world.threads.some((x) => x.id === t.id)
      ? null
      : unknownThread(t.id);
  if (t.kind === "quest")
    return world.quests.some((q) => q.id === t.id)
      ? null
      : refuse("UNKNOWN_QUEST", `No quest has the id “${t.id}”.`);
  const e = world.entities.get(t.id);
  if (!e) return refuse("UNKNOWN_ENTITY", `Nothing has the id “${t.id}”.`);
  if (
    t.kind === "fact" &&
    !Object.hasOwn(e.header.facts, t.key) &&
    !Object.hasOwn(e.header.secret, t.key)
  )
    return refuse(
      "UNKNOWN_SECRET",
      `“${t.id}” has no fact “${t.key}”.`,
      `Set it first (bardo set ${t.id} ${t.key}=<value>), or point to ${t.id} itself.`,
    );
  return null;
}

export function decideClueAdd(
  input: ClueAddInput,
  world: {
    readonly clues: readonly StoryClue[];
    readonly threads: readonly Thread[];
    readonly quests: readonly Quest[];
    readonly entities: ReadonlyMap<string, Entity>;
  },
  ctx: CommitContext,
): Plan<StoryChangeOutput> | Refusal {
  if (!validStoryText(input.text)) return textRefusal("A clue");
  let points: ClueTarget | null = null;
  if (input.points !== null) {
    points = parseTarget(input.points);
    if (points === null)
      return refuse(
        "USAGE",
        "--points-to takes a thread (th<n>), a quest (q<n>), an entity id or a fact (<entity>#<key>).",
      );
    const r = targetRefusal(points, world);
    if (r) return r;
  }
  if (input.at !== null) {
    const e = world.entities.get(input.at);
    if (!e)
      return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.at}”.`);
    if (e.header.kind === "character")
      return refuse(
        "BAD_LOCATION",
        "A clue lies at a place, on a thing or with an NPC, not with a player character.",
      );
  }
  if (world.clues.length >= MAX_STORY_CLUES)
    return refuse(
      "TOO_LARGE",
      `A campaign keeps at most ${MAX_STORY_CLUES} clues.`,
    );
  const cid = clueId(ctx.seq);
  if (world.clues.some((x) => x.id === cid)) return madeIdTaken(cid);
  const c: StoryClue = {
    id: cid,
    text: input.text,
    gm: input.gm,
    points,
    at: input.at,
    made: ctx.seq,
    found: [],
  };
  return plan({
    command: "clue",
    summary: `${c.gm ? "[GM] " : ""}New clue ${c.id}: ${c.text}${points ? ` (points to ${targetText(points)})` : ""}${c.at ? ` at ${c.at}` : ""}`,
    data: { action: "add", clue: c.id, gm: c.gm },
    changes: [{ path: cluePath(c.id), content: serializeClue(c) }],
    output: {
      action: "add",
      clueId: c.id,
      gmOnly: c.gm,
      ...(c.gm ? {} : { storyText: c.text }),
      event: eventId(ctx.seq),
    },
  });
}

export function decideClueFound(
  input: {
    readonly id: string;
    readonly by: string;
    readonly reason: string | null;
  },
  world: {
    readonly clues: readonly StoryClue[];
    readonly threads: readonly Thread[];
    readonly entities: ReadonlyMap<string, Entity>;
    readonly knowledge: Knowledge;
    readonly party: readonly string[];
  },
  ctx: CommitContext,
): Plan<StoryChangeOutput> | Noop<StoryChangeOutput> | Refusal {
  const c = world.clues.find((x) => x.id === input.id);
  if (!c) return unknownClue(input.id);
  const by = world.entities.get(input.by);
  if (!by)
    return refuse(
      "UNKNOWN_ENTITY",
      `No character or NPC has the id “${input.by}”.`,
    );
  if (!isPerson(by))
    return refuse(
      "NOT_A_CHARACTER",
      `“${input.by}” is not a character or NPC.`,
    );
  if (input.reason !== null && !validStoryText(input.reason))
    return textRefusal("The reason");
  const party = world.party.includes(input.by);
  const ev = eventId(ctx.seq);
  // no gmOnly: what it answers reads alike whether its link is the GM's or not
  const shown = (o: Omit<StoryChangeOutput, "gmOnly">): StoryChangeOutput => ({
    ...o,
    clueFinder: input.by,
    partyFound: party,
    ...(party ? { storyText: c.text } : {}),
  });
  if (c.found.some((f) => f.who === input.by))
    return {
      noop: true,
      output: shown({ action: "found", clueId: c.id, event: null }),
      warnings: [
        {
          code: "ALREADY_FOUND",
          message: `${input.by} found clue ${c.id} already: nothing changed.`,
        },
      ],
    };
  if (c.found.length >= MAX_FINDERS)
    return refuse(
      "TOO_LARGE",
      `At most ${MAX_FINDERS} characters find one clue.`,
    );
  const about = { kind: "event" as const, id: ev };
  const claim: Claim = {
    id: claimId(ev, input.by, about),
    holder: input.by,
    about,
    mode: "observed",
    aware: true,
    state: "active",
    asserts: c.text,
    source: { kind: "event", ref: ev },
    sourceRevision: ctx.seq,
    at: ctx.seq,
    time: ctx.minute,
    secret: false,
  };
  const k = knowledgeWrite(world.knowledge, [claim]);
  if (isRefusal(k)) return k;
  const changes: FileWrite[] = [
    {
      path: cluePath(c.id),
      content: serializeClue({
        ...c,
        found: [...c.found, { who: input.by, at: ctx.seq }],
      }),
    },
    k,
  ];
  // Finding a clue the party may link moves the thread it points to; never a GM-only link or thread.
  const thread =
    !c.gm && c.points?.kind === "thread"
      ? world.threads.find((t) => t.id === c.points?.id && !t.gm)
      : undefined;
  if (thread && thread.status === "open")
    changes.push({
      path: threadPath(thread.id),
      content: serializeThread({
        ...thread,
        moved: ctx.seq,
        movedAt: engineOf(ctx).clock,
      }),
    });
  return plan({
    command: "clue",
    summary: `${by.header.name} found clue ${c.id}: ${c.text}${input.reason ? ` (${input.reason})` : ""}`,
    data: {
      action: "found",
      clue: c.id,
      by: input.by,
      ...(thread ? { thread: thread.id } : {}),
    },
    changes,
    output: shown({
      action: "found",
      clueId: c.id,
      claim: claim.id,
      event: ev,
    }),
  });
}

/** A target as a view names it; null when the view may not know what the clue points to. */
export interface TargetView {
  readonly kind: ClueTarget["kind"];
  readonly id?: string;
  readonly name: string;
}

export interface ThreadView {
  readonly threadId: string;
  readonly threadText: string;
  readonly threadStatus: Thread["status"];
  readonly gmOnly: boolean;
  readonly threadAbout: readonly Shown[];
  readonly threadQuest: {
    readonly questId: string;
    readonly name: string;
  } | null;
  readonly threadOutcome: string | null;
  /** The clues that point to it: for the GM all, for a player view those it found. */
  readonly threadClues: readonly string[];
}

export interface ClueView {
  readonly clueId: string;
  readonly clueText: string;
  /** The GM view's alone: a player view never learns whether a clue's link is the GM's. */
  readonly gmOnly?: boolean;
  readonly pointsTo: TargetView | null;
  /** Where it lies: the GM's alone. */
  readonly clueAt: Shown | null;
  readonly foundBy: readonly Shown[];
}

export interface StoryWorld {
  readonly threads: readonly Thread[];
  readonly clues: readonly StoryClue[];
  readonly quests: readonly Quest[];
  /** The view's viewers' claims (the GM's: every holder's, or none). */
  readonly claims: readonly Claim[];
}

/** Whether a player view found a clue: one of its viewers did. The GM sees every clue. */
const foundIn = (c: StoryClue, lens: Lens) =>
  lens.kind === "gm" || c.found.some((f) => lens.viewers.includes(f.who));

/**
 * What a clue points to, as `lens` may know it: the GM always; a player view only for a clue
 * whose link is not the GM's, and a target it knows (a thread that is not GM-only, a quest it
 * sees, an entity whose name it knows, a fact one of its viewers holds a claim about).
 */
function targetView(
  c: StoryClue,
  lens: Lens,
  world: StoryWorld,
): TargetView | null {
  const t = c.points;
  if (t === null) return null;
  const gm = lens.kind === "gm";
  if (!gm && c.gm) return null;
  if (t.kind === "thread") {
    const th = world.threads.find((x) => x.id === t.id);
    if (!th || (!gm && th.gm))
      return gm ? { kind: t.kind, id: t.id, name: t.id } : null;
    return { kind: t.kind, id: th.id, name: th.text };
  }
  if (t.kind === "quest") {
    const q = world.quests.find((x) => x.id === t.id);
    if (!q || !questVisible(q, lens, world.claims))
      return gm ? { kind: t.kind, id: t.id, name: t.id } : null;
    return { kind: t.kind, id: q.id, name: q.title };
  }
  if (!gm && !lens.knows(t.id)) return null;
  const who = lens.display(t.id);
  if (t.kind === "entity") return { kind: t.kind, ...who };
  const fact = `${t.id}#${t.key}`;
  const known =
    gm ||
    world.claims.some(
      (k) =>
        lens.viewers.includes(k.holder) &&
        k.about.kind === "fact" &&
        k.about.id === fact &&
        k.aware &&
        k.state !== "forgotten" &&
        !k.gmOnly,
    );
  return known
    ? {
        kind: t.kind,
        ...(who.id ? { id: fact } : {}),
        name: `${who.name}: ${t.key}`,
      }
    : null;
}

/** One clue as `lens` sees it; null when the view has not found it. */
export function clueView(
  c: StoryClue,
  lens: Lens,
  world: StoryWorld,
): ClueView | null {
  if (!foundIn(c, lens)) return null;
  const gm = lens.kind === "gm";
  const view: ClueView = {
    clueId: c.id,
    clueText: c.text,
    // whether its link is the GM's is the GM's to know
    ...(gm ? { gmOnly: c.gm } : {}),
    pointsTo: targetView(c, lens, world),
    clueAt: gm && c.at ? lens.display(c.at) : null,
    foundBy: c.found
      .filter((f) => gm || lens.viewers.includes(f.who))
      .map((f) => lens.display(f.who)),
  };
  return redactStrings(lens, view);
}

export const clueList = (lens: Lens, world: StoryWorld): ClueView[] =>
  [...world.clues]
    .sort((a, b) => a.made - b.made)
    .flatMap((c) => {
      const v = clueView(c, lens, world);
      return v ? [v] : [];
    });

/** One thread as `lens` sees it; null for a GM-only thread in a player view. */
export function threadView(
  t: Thread,
  lens: Lens,
  world: StoryWorld,
): ThreadView | null {
  const gm = lens.kind === "gm";
  if (!gm && t.gm) return null;
  const q =
    t.quest === null ? undefined : world.quests.find((x) => x.id === t.quest);
  const quest =
    q && questVisible(q, lens, world.claims)
      ? { questId: q.id, name: q.title }
      : gm && t.quest !== null
        ? { questId: t.quest, name: t.quest }
        : null;
  const clues = world.clues
    .filter((c) => c.points?.kind === "thread" && c.points.id === t.id)
    .flatMap((c) => {
      if (gm)
        return [
          `${c.id}: ${c.text}${c.found.length ? ` (found by ${c.found.map((f) => f.who).join(", ")})` : " (not found)"}`,
        ];
      return !c.gm && foundIn(c, lens) ? [c.text] : [];
    });
  const view: ThreadView = {
    threadId: t.id,
    threadText: t.text,
    threadStatus: t.status,
    gmOnly: t.gm,
    threadAbout: t.about.map((id) => lens.display(id)),
    threadQuest: quest,
    threadOutcome: t.outcome,
    threadClues: clues,
  };
  return redactStrings(lens, view);
}

/** The threads `lens` may see, open ones first, oldest first. */
export function threadList(
  lens: Lens,
  world: StoryWorld,
  opts: { readonly all?: boolean } = {},
): ThreadView[] {
  return [...world.threads]
    .filter((t) => opts.all || t.status === "open")
    .sort(
      (a, b) =>
        (a.status === "open" ? 0 : 1) - (b.status === "open" ? 0 : 1) ||
        a.made - b.made,
    )
    .flatMap((t) => {
      const v = threadView(t, lens, world);
      return v ? [v] : [];
    });
}

/** Events or in-game days without a touch after which check calls an open thread stalled. */
export const THREAD_STALL_EVENTS = 60;
export const THREAD_STALL_DAYS = 14;

export interface StoryIssue {
  readonly code: string;
  readonly message: string;
  readonly path: string;
  /** A GM-only thread's or clue's: shown in the GM view of check alone. */
  readonly secret: boolean;
}

/**
 * What check warns about threads and clues: a reference to something that does not exist, and an
 * open thread untouched for THREAD_STALL_EVENTS events (those the view shows, seenSince) or
 * THREAD_STALL_DAYS in-game days, counted from the latest event the view shows that touched it
 * (lastTouches). Adding, closing or reopening a thread touches it, and so does finding a clue that
 * points to it.
 */
export function storyIssues(world: {
  readonly threads: readonly Thread[];
  readonly clues: readonly StoryClue[];
  readonly quests: readonly Quest[];
  readonly entities: ReadonlyMap<string, Entity>;
  readonly eventsSince: (seq: number) => number;
  /** The latest event the view shows that touched a thread (lastTouches); the file's start when absent or null. */
  readonly touched?: (id: string) => Touch | null;
  readonly engine: EngineState;
  readonly calendar: CalendarDef | null;
}): StoryIssue[] {
  const out: StoryIssue[] = [];
  const day = minutesPerDay(world.calendar);
  const has = (id: string) => world.entities.has(id);
  for (const t of world.threads) {
    const issue = (code: string, message: string) =>
      out.push({ code, message, path: threadPath(t.id), secret: t.gm });
    for (const id of t.about)
      if (!has(id))
        issue(
          "UNKNOWN_REFERENCE",
          `Thread ${t.id} is about ${id}, which does not exist.`,
        );
    if (t.quest !== null && !world.quests.some((q) => q.id === t.quest))
      issue(
        "UNKNOWN_REFERENCE",
        `Thread ${t.id}'s quest ${t.quest} does not exist.`,
      );
    if (t.status !== "open") continue;
    const start = world.touched?.(t.id) ?? { seq: t.moved, at: t.movedAt };
    const events = world.eventsSince(start.seq);
    const days = Math.floor((world.engine.clock - start.at) / day);
    if (events >= THREAD_STALL_EVENTS || days >= THREAD_STALL_DAYS)
      issue(
        "THREAD_STALLED",
        `Thread ${t.id} has not moved for ${events} events and ${days} in-game day(s): bring it back into the story, or close it with its outcome (bardo thread close ${t.id} --outcome "…").`,
      );
  }
  for (const c of world.clues) {
    const issue = (message: string) =>
      out.push({
        code: "UNKNOWN_REFERENCE",
        message,
        path: cluePath(c.id),
        secret: true,
      });
    const p = c.points;
    if (p !== null) {
      const missing =
        p.kind === "thread"
          ? !world.threads.some((t) => t.id === p.id)
          : p.kind === "quest"
            ? !world.quests.some((q) => q.id === p.id)
            : !has(p.id);
      if (missing)
        issue(`Clue ${c.id} points to ${targetText(p)}, which does not exist.`);
    }
    if (c.at !== null && !has(c.at))
      issue(`Clue ${c.id} lies at ${c.at}, which does not exist.`);
    for (const f of c.found)
      if (!has(f.who))
        issue(`Clue ${c.id} was found by ${f.who}, who does not exist.`);
  }
  return out;
}
