import { randomInt } from "node:crypto";
import {
  believedCounter,
  CALENDAR_PATH,
  type Claim,
  type EventLine,
  eventContext,
  heldHistory,
  isModuleOn,
  isValidId,
  knewBefore,
  type Lens,
  moduleOffRefusal,
  type Plan,
  type PlayerRerollView,
  parseRuleFile,
  type Rng,
  type RuleLookup,
  readCalendar,
  rerollView,
  rulePath,
  setupGate,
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
    explicitCampaign(root.campaign),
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

/**
 * Whether the party's view shows each event (rerollView): what a player view judges "something
 * happened" by. Without a party lens it shows none, so nothing hidden can part or count.
 */
export const partyShows = (store: Store) =>
  Effect.gen(function* () {
    const party = yield* viewLens(store, { kind: "party" }, "optional");
    const logs = yield* Effect.result(store.logs);
    if (party === null || logs._tag === "Failure")
      return (_: EventLine) => false;
    const view = rerollView(
      party.lens,
      eventContext(logs.success.events.lines, party.claims as readonly Claim[]),
    );
    return view.gm ? (_: EventLine) => true : view.shows;
  });

/**
 * How the party's view reads the log for re-rolls (rerollView): the events it shows, and a roll's
 * reason, label and counters as it reads them. Without a party lens it shows none.
 */
export const partyRerollView = (store: Store) =>
  Effect.gen(function* () {
    const party = yield* viewLens(store, { kind: "party" }, "optional");
    const logs = yield* Effect.result(store.logs);
    const none: PlayerRerollView = { gm: false, shows: () => false };
    if (party === null || logs._tag === "Failure") return none;
    const view = rerollView(
      party.lens,
      eventContext(logs.success.events.lines, party.claims as readonly Claim[]),
    );
    return view.gm ? none : view;
  });
