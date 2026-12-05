import { randomInt } from "node:crypto";
import {
  believedCounter,
  CALENDAR_PATH,
  type Claim,
  clockLine,
  clockView,
  type DiceLine,
  defaultEngine,
  type EventLine,
  type Fired,
  heldHistory,
  isModuleOn,
  isValidId,
  knewBefore,
  type Lens,
  moduleOffRefusal,
  PARTY_VIEWER,
  type Plan,
  parseEngine,
  parseRuleFile,
  type Rng,
  type RollDraft,
  type RollLine,
  type RuleLookup,
  readCalendar,
  readLine,
  rerollOf,
  rulePath,
  seenEventReply,
  seenFired,
  seenRerollOf,
  seenTicks,
  seesEvent,
  setupGate,
  sightLogOf,
  storedSight,
  tickedOf,
  type ViewSpec,
  type Warning,
} from "@bardo/core";
import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { emission, type Outcome, type Printed, protect } from "../boundary.ts";
import { BardoError, bardoError, fromRefusal, messageOf } from "../errors.ts";
import { viewLens } from "../lens.ts";
import { emitFailure, emitSuccess, erased, type Success } from "../output.ts";
import { readSeams } from "../seams.ts";
import {
  locateCampaign,
  openStore,
  type Store,
  type StoreOptions,
} from "../store.ts";

const json = Flag.Boolean("json").pipe(
  Flag.withDescription(
    "Print one JSON object: {ok, command, revision, data, warnings} or {ok:false, error}",
  ),
  Flag.withDefault(false),
);
const campaign = Flag.String("campaign").pipe(
  Flag.withDescription(
    "The campaign folder (default: the nearest folder holding bardo.json; or BARDO_CAMPAIGN)",
  ),
  Flag.optional,
);

export const bardo = Command.make("bardo").pipe(
  Command.withSharedFlags({ json, campaign }),
  Command.withDescription(
    "Bardo: rules, fair dice, memory and secrets for an AI Game Master, kept in plain files.",
  ),
);

export const cryptoRng: Rng = { int: (n) => randomInt(n) };

export const storeOptions = (): StoreOptions => {
  const seams = readSeams(process.env);
  const fault = seams.fault;
  return {
    warn: (w: Warning) => emission.notice(w),
    onCommit: (c) => emission.committed(c),
    ...(fault !== undefined
      ? {
          fault: (step: string) =>
            Effect.sync(() => {
              if (step === fault) process.exit(86);
            }),
        }
      : {}),
    ...(seams.lockWaitMs !== undefined ? { lockWaitMs: seams.lockWaitMs } : {}),
    ...(seams.settleMs !== undefined ? { settleMs: seams.settleMs } : {}),
  };
};

export const explicitCampaign = (flag: Option.Option<string>) =>
  Option.isSome(flag)
    ? flag.value
    : process.env.BARDO_CAMPAIGN
      ? process.env.BARDO_CAMPAIGN
      : null;

const openCampaign = Effect.gen(function* () {
  const root = yield* bardo;
  const dir = yield* locateCampaign(
    Option.getOrNull(root.campaign),
    process.env.BARDO_CAMPAIGN || null,
    process.cwd(),
  );
  const store = yield* openStore(dir, storeOptions());
  emission.opened(store);
  return store;
});

/** Opens the campaign without finishing a command that stopped half way (so `check` can report it). */
export const openUnrecovered = openCampaign;

/** Opens the campaign, first finishing a command that stopped half way. */
export const open = openCampaign.pipe(Effect.tap((store) => store.recover));

const asError = (d: unknown) =>
  d instanceof BardoError
    ? d
    : bardoError("INTERNAL", `Unexpected error: ${String(messageOf(d))}`);

export const run = <R>(
  body: Effect.Effect<Success, BardoError, R>,
  opts: { readonly gm?: boolean; readonly tolerant?: boolean } = {},
) =>
  Effect.gen(function* () {
    const root = yield* bardo;
    emission.begin(opts);
    const outcome: Outcome = yield* body.pipe(
      Effect.map((success): Outcome => ({ ok: true, success })),
      Effect.catchTag("BardoError", (error) =>
        Effect.succeed<Outcome>({ ok: false, error }),
      ),
      Effect.catchDefect((d) =>
        Effect.succeed<Outcome>({ ok: false, error: asError(d) }),
      ),
    );
    const shown = yield* protect(outcome).pipe(
      Effect.catchDefect(() =>
        Effect.succeed<Printed>({
          ok: false,
          error: bardoError("INTERNAL", undefined, null),
        }),
      ),
    );
    if (shown.ok) emitSuccess(shown.success, root.json);
    else emitFailure(shown.error, root.json);
  });

export const committed = (
  r: { plan: Plan; seq: number },
  text: string,
  extra: readonly Success["warnings"][number][] = [],
): Success => ({
  command: r.plan.command,
  revision: r.seq,
  data: r.plan.output,
  warnings: [...r.plan.warnings, ...extra],
  text,
});

export const opt = <A>(o: Option.Option<A>) =>
  Option.isSome(o) ? o.value : null;

export const many = (name: string, description: string) =>
  Flag.String(name).pipe(Flag.withDescription(description), Flag.atLeast(0));

export const splitList = (items: readonly string[]) =>
  items
    .flatMap((s) => s.split(","))
    .map((s) => s.trim())
    .filter(Boolean);

export const lookupRule = (store: Store, id: string) =>
  Effect.gen(function* () {
    if (!isValidId(id)) return null;
    const text = yield* store.read(rulePath(id));
    return text === null
      ? null
      : ({ text, parse: parseRuleFile(text) } satisfies RuleLookup);
  });

/** The campaign's calendar: its file when the calendar module is on, else Day N, HH:MM. */
export const calendarOf = (store: Store) =>
  Effect.gen(function* () {
    const config = yield* store.config;
    return readCalendar(
      isModuleOn(config, "calendar") ? yield* store.read(CALENDAR_PATH) : null,
    );
  });

/** Refuses (MODULE_OFF) a command of a module that is off in this campaign. */
export const requireModule = (store: Store, id: string) =>
  Effect.gen(function* () {
    if (!isModuleOn(yield* store.config, id))
      return yield* fromRefusal(moduleOffRefusal(id));
  });

export const asFlag = Flag.String("as").pipe(
  Flag.withDescription(
    "Show only what this party character knows (with --gm: any character or NPC)",
  ),
  Flag.optional,
);
export const gmFlag = Flag.Boolean("gm").pipe(
  Flag.withDescription(
    "GM view: everything, secrets included (never show it to the player)",
  ),
  Flag.withDefault(false),
);
/**
 * --gm-reply on a command that changes something and whose reply is otherwise the party's view of
 * what it did: the GM's full reply. It changes nothing anyone sees: the change is as public as it
 * is without it. On a command that changes something, --gm means only "the change is the GM's
 * secret; nobody sees it" (test/gm-flags.test.ts lists each command's flags).
 */
export const gmReplyFlag = Flag.Boolean("gm-reply").pipe(
  Flag.withDescription(
    "GM view of the reply: all it did, also what no party member saw; it changes nothing anyone sees (never show it to the player)",
  ),
  Flag.withDefault(false),
);
export const viewSpec = (input: { as: Option.Option<string>; gm: boolean }) =>
  Effect.sync(() => {
    const as = opt(input.as);
    const spec: ViewSpec =
      as !== null
        ? { kind: "character", id: as, ...(input.gm ? { gm: true } : {}) }
        : input.gm
          ? { kind: "gm" }
          : { kind: "party" };
    return spec;
  });
export const gmMark = (view: string, text: string) =>
  view === "gm" ? `GM VIEW (spoilers)\n${text}` : text;

export interface Shown<D> {
  readonly command: string;
  readonly revision: number;
  readonly data: D;
  readonly warnings?: readonly Warning[];
  readonly text: (data: D) => string;
}
interface Viewed {
  readonly store: Store;
  readonly lens: Lens;
}

const viewOf = (
  gm: boolean,
  held: { store: Store | null; lens: Lens | null },
) =>
  Effect.gen(function* () {
    const store = held.store ?? (yield* open);
    held.store = store;
    const lens =
      held.lens ??
      (yield* viewLens(
        store,
        gm ? { kind: "gm" } : { kind: "party" },
        "fail-closed",
      )).lens;
    held.lens = lens;
    return { store, lens } satisfies Viewed;
  });
export type View = ReturnType<typeof viewOf>;
/** A `Shown` whose data type the caller no longer tracks, for a body whose branches show different data. */
export const anyShown = <D>(s: Shown<D>): Shown<unknown> => {
  const { data, render: text } = erased(s.data, s.text);
  return {
    command: s.command,
    revision: s.revision,
    ...(s.warnings === undefined ? {} : { warnings: s.warnings }),
    data,
    text,
  };
};

export const guarded = <D, R>(
  gm: boolean,
  body: (view: View) => Effect.Effect<Shown<D>, BardoError, R>,
) =>
  run(
    Effect.gen(function* () {
      const held: { store: Store | null; lens: Lens | null } = {
        store: null,
        lens: null,
      };
      const out = yield* body(viewOf(gm, held));
      const { data, render: show } = erased(out.data, (d) =>
        gmMark(gm ? "gm" : "party", render(out.text, d)),
      );
      return {
        command: out.command,
        revision: out.revision,
        data,
        warnings: out.warnings ?? [],
        render: show,
      } satisfies Success;
    }),
    { gm },
  );

export const render = <D>(text: (data: D) => string, data: D) => {
  if (readSeams(process.env).fault === "render")
    throw new Error("test fault: render");
  return text(data);
};

/**
 * Refuses a command that plays while session zero is not finished, before it decides anything,
 * so the player hears SETUP_PENDING rather than another error. The commit gate in the store
 * refuses it again, for any command that does not ask here.
 */
export const waitsForSetup = (
  store: Store,
  command: string,
  data: Readonly<Record<string, unknown>> = {},
) =>
  Effect.gen(function* () {
    const waiting = setupGate(command, yield* store.setupWorld, data);
    if (waiting) return yield* fromRefusal(waiting);
  });

/**
 * What the view believed of counters and conditions just before event `seq` (views/held.ts):
 * whether it knew a holder had a condition, and the value the party believed a party
 * character's counter held.
 */
export const beliefsBefore = (store: Store, lens: Lens, seq: number) =>
  Effect.gen(function* () {
    const { events } = yield* store.logs;
    const held = heldHistory(events.lines);
    return {
      held,
      knew: knewBefore(held, lens.viewers, seq),
      counterBefore: (holder: string, counter: string, truth: number | null) =>
        believedCounter(held, holder, counter, truth, seq),
    };
  });

/** The party's sight of event `seq`, as stored with it; null when it saw nothing of it. */
export const partySightOf = (store: Store, seq: number) =>
  Effect.gen(function* () {
    const { events } = yield* store.logs;
    const config = yield* store.config;
    const e = events.lines.find((x) => x.seq === seq);
    return e === undefined
      ? null
      : (storedSight(e, PARTY_VIEWER, config.party) ?? null);
  });

/**
 * What fired in event `seq` that its reply may show `lens` (core seenFired): the GM's view all of
 * it; a player view only what the party's sight of the event shows, with the witnesses it names.
 */
export const seenFiredIn = (store: Store, lens: Lens, seq: number) =>
  Effect.gen(function* () {
    const sight = lens.kind === "gm" ? null : yield* partySightOf(store, seq);
    return (fired: readonly Fired[]): readonly Fired[] =>
      lens.kind === "gm" ? fired : seenFired(sight, fired);
  });

/**
 * A reply that shows the party only what it saw of the event the command made (seenReply): the
 * line it read, or that it saw nothing; and the clock, which everyone lives through.
 */
export interface UnseenReply {
  readonly seen: false;
  readonly line: string | null;
  readonly clock: { readonly text: string };
}
export const unseenText = (d: UnseenReply, gm = "--gm-reply shows it") =>
  d.line ??
  `No party member saw it, so the party's view shows nothing of it (${gm}, never to the player). It is now ${d.clock.text}.`;
export const isUnseen = (d: object): d is UnseenReply =>
  "seen" in d && d.seen === false;

/** Of `ids`, those a full reply names (partyReply's `names`; null: every one, the GM's view). */
export const namedIn = (
  ids: readonly string[],
  names: ReadonlySet<string> | null,
) => (names === null ? [...ids] : ids.filter((id) => names.has(id)));

/**
 * The warnings an unseen reply keeps: advice that reads the same whatever the truth holds
 * (learn --believes's tip, review m10-fixes P2-2). Any other warning of what the command did would
 * tell the party of it.
 */
const ADVICE = new Set(["BELIEF_TIP"]);
export const adviceOnly = (warnings: readonly Warning[]) =>
  warnings.filter((w) => ADVICE.has(w.code));

/** The clock now, as a reply shows it. */
export const clockNow = (store: Store) =>
  Effect.gen(function* () {
    const st = yield* store.state;
    const { calendar } = yield* calendarOf(store);
    return clockView((parseEngine(st) ?? defaultEngine).clock, calendar);
  });

/**
 * What the reply of the event `seq` made, under `command`, may show `lens` (playerView/reply.ts
 * seenEventReply, from the party's stored sight of it): the GM's view shows it in full; a player
 * view in full only when it read the event's own line, naming only those that line names
 * (`names`), and otherwise the unseen reply: the line it read in its place, or nothing, and the
 * clock.
 */
export const partyReply = (
  store: Store,
  lens: Lens,
  seq: number,
  command: string,
) =>
  Effect.gen(function* () {
    if (lens.kind === "gm")
      return { full: true as const, names: null, unseen: null };
    const seen = seenEventReply(yield* partySightOf(store, seq), command, lens);
    if (seen.full)
      return { full: true as const, names: seen.names, unseen: null };
    return {
      full: false as const,
      names: null,
      unseen: {
        seen: false,
        line: seen.line,
        clock: yield* clockNow(store),
      } satisfies UnseenReply,
    };
  });

/**
 * The party's sight log and how its view reads what it holds (readLine): what a player view of
 * the whole log reads (check's re-rolls). An empty log without a party lens or a log.
 */
export const partySeen = (store: Store) =>
  Effect.gen(function* () {
    const party = yield* viewLens(store, { kind: "party" }, "optional");
    const log = yield* partySightLog(store);
    return {
      log,
      read: (t: string) => (party === null ? t : readLine(t, party.lens)),
    };
  });

/** The sight log of the player view `lens` (sightLogOf), its characters' `claims` read for old events; empty without a log. */
export const sightLogFor = (
  store: Store,
  lens: Lens,
  claims: readonly Claim[],
) =>
  Effect.gen(function* () {
    const logs = yield* Effect.result(store.logs);
    if (logs._tag === "Failure") return [];
    return sightLogOf(lens, {
      events: logs.success.events.lines,
      dice: logs.success.dice.lines,
      claims,
    });
  });

/** The party's sight log (sightLogOf); empty without a party lens or a log. */
export const partySightLog = (store: Store) =>
  Effect.gen(function* () {
    const party = yield* viewLens(store, { kind: "party" }, "optional");
    const logs = yield* Effect.result(store.logs);
    if (party === null || logs._tag === "Failure") return [];
    return sightLogOf(party.lens, {
      events: logs.success.events.lines,
      dice: logs.success.dice.lines,
      claims: party.claims as readonly Claim[],
    });
  });

/**
 * What a command's reply warns of roll `id` it made, as the party reads its sight log with it
 * (playerView/rerolls.ts seenRerollOf): the roll it repeats, and `unreasoned` when the party keys
 * them without a reason it does not read while the GM gave one (`reasons`: the GM's own reasons
 * for the two rolls, the new one's as typed). Null: no repeat the party reads.
 */
const partyRerollOf = (
  store: Store,
  id: string,
  reasons: (of: string) => readonly (string | null)[],
) =>
  Effect.gen(function* () {
    const party = yield* viewLens(store, { kind: "party" }, "optional");
    const logs = yield* Effect.result(store.logs);
    if (party === null || logs._tag === "Failure") return null;
    const log = sightLogOf(party.lens, {
      events: logs.success.events.lines,
      dice: logs.success.dice.lines,
      claims: party.claims as readonly Claim[],
    });
    const of = seenRerollOf(log, id, (t) => readLine(t, party.lens));
    if (of === null) return null;
    const unreasoned = of.blind && reasons(of.of).some((r) => r !== null);
    return {
      of: of.of,
      reverted: of.reverted,
      ...(unreasoned ? { unreasoned: true as const } : {}),
    };
  });

/** The GM's reason for roll `id` in the dice log (null: none, or no such roll). */
const reasonOf = (dice: readonly DiceLine[], id: string) =>
  dice.find((d): d is RollLine => d.type === "roll" && d.id === id)?.reason ??
  null;

/**
 * The roll that `draft`, committed at `seq`, repeats, as its reply reads it (ADR 0007): a GM-only
 * roll as the GM's own output reads it, else as the party reads its sight log with this roll in
 * it. `before`: the logs as they were before the commit.
 */
export const replyRerollOf = (
  store: Store,
  before: {
    readonly dice: { readonly lines: readonly DiceLine[] };
    readonly events: { readonly lines: readonly EventLine[] };
  },
  draft: RollDraft,
  seq: number,
) =>
  Effect.gen(function* () {
    if (draft.gm === true)
      return rerollOf(before.dice.lines, before.events.lines, {
        ...draft,
        seq,
      });
    return yield* partyRerollOf(store, draft.id, (earlier) => [
      draft.reason,
      reasonOf(before.dice.lines, earlier),
    ]);
  });

/** Whether the party's view saw an event, from its sight log (playerView/undo.ts seesEvent). */
export const partyShows = (store: Store) =>
  Effect.gen(function* () {
    const sees = seesEvent(yield* partySightLog(store));
    return (e: EventLine) => sees(e.seq);
  });

/**
 * The lines of the progress clocks event `seq` ticked that its reply may show `lens`: the GM's
 * view every one, as it ticked; a player view those its party's sight of the event has news of,
 * from the value it believed (playerView/clockView.ts seenTicks).
 */
export const tickLinesIn = (store: Store, lens: Lens, seq: number) =>
  Effect.gen(function* () {
    const { events } = yield* store.logs;
    const e = events.lines.find((x) => x.seq === seq);
    if (e === undefined) return [] as string[];
    const ticked = tickedOf(e.data);
    if (lens.kind === "gm")
      return ticked.map(
        (t) =>
          `Clock ${clockLine(t.name, t.before, t.after, t.segments) ?? t.name}${t.gm ? " [GM only]" : ""}`,
      );
    const byId = new Map(ticked.map((t) => [t.id, t]));
    return seenTicks(yield* partySightLog(store), seq).flatMap((t) => {
      const k = byId.get(t.id);
      const line =
        k === undefined || k.gm
          ? null
          : clockLine(lens.redact(k.name), t.before, t.after, k.segments);
      return line === null ? [] : [`Clock ${line}`];
    });
  });

/** A reply's view with the lines of the clocks its event ticked (tickLinesIn). */
export type Ticks<V> = V & { readonly clockTicks?: readonly string[] };
export const withTicks = <V extends object>(
  v: V,
  lines: readonly string[],
): Ticks<V> => (lines.length ? { ...v, clockTicks: lines } : v);
