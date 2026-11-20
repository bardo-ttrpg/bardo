// What every command shares: the root command and its flags, opening the campaign, and the one
// place a command's outcome is printed (run, guarded), after the output boundary.
import { randomInt } from "node:crypto";
import {
  CALENDAR_PATH,
  type Lens,
  type Plan,
  parseRuleFile,
  type Rng,
  type RuleLookup,
  readCalendar,
  rulePath,
  type ViewSpec,
  type Warning,
} from "@bardo/core";
import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { emission, type Outcome, protect, resetEmission } from "../boundary.ts";
import { BardoError, bardoError } from "../errors.ts";
import { viewLens } from "../lens.ts";
import { emitFailure, emitSuccess, type Success } from "../output.ts";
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

// Test seams (see the repository's AGENTS.md). They change nothing unless BARDO_TESTING=1 is
// set as well, so a stray variable cannot make a real campaign crash or skip the lock wait.
// The store tells the output boundary about notices (a lock taken over) and about a commit.
export const storeOptions = (): StoreOptions => {
  const warn = (w: Warning) => {
    emission.notices.push(w);
  };
  const onCommit = (c: { seq: number; command: string }) => {
    emission.committed = c;
  };
  if (process.env.BARDO_TESTING !== "1") return { warn, onCommit };
  const fault = process.env.BARDO_TEST_FAULT;
  const wait = Number(process.env.BARDO_LOCK_WAIT_MS);
  return {
    warn,
    onCommit,
    ...(fault
      ? {
          fault: (step: string) =>
            Effect.sync(() => {
              if (step === fault) process.exit(86);
            }),
        }
      : {}),
    ...(Number.isFinite(wait) && wait > 0 ? { lockWaitMs: wait } : {}),
  };
};

export const explicitCampaign = (flag: Option.Option<string>) =>
  Option.isSome(flag)
    ? flag.value
    : process.env.BARDO_CAMPAIGN
      ? process.env.BARDO_CAMPAIGN
      : null;

/** Opens the campaign the global flags point at, replaying any journal a crash left. */
export const openWith = (recover: boolean) =>
  Effect.gen(function* () {
    const root = yield* bardo;
    const dir = yield* locateCampaign(
      explicitCampaign(root.campaign),
      process.cwd(),
    );
    const store = yield* openStore(dir, storeOptions());
    // Known to the output boundary before recovery, which can fail naming stored paths.
    emission.store = store;
    if (recover) yield* store.recover;
    return store;
  });
export const open = openWith(true);

const asError = (d: unknown) =>
  d instanceof BardoError
    ? d
    : bardoError(
        "INTERNAL",
        `Unexpected error: ${String((d as Error)?.message ?? d)}`,
      );

/**
 * Runs a handler body and prints its outcome; every failure becomes a stable error code. This
 * is the only place that prints a command's outcome, and everything it prints passes the
 * output boundary first (boundary.ts): `gm` marks a --gm view, `tolerant` is for check.
 */
export const run = <R>(
  body: Effect.Effect<Success, BardoError, R>,
  opts: { readonly gm?: boolean; readonly tolerant?: boolean } = {},
) =>
  Effect.gen(function* () {
    const root = yield* bardo;
    resetEmission(opts);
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
      // The boundary itself failed: nothing but a code.
      Effect.catchDefect(() =>
        Effect.succeed<Outcome>({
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

/** rules/<id>.md as read for a check (null when there is none). */
export const lookupRule = (store: Store, id: string) =>
  Effect.gen(function* () {
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(id)) return null;
    const text = yield* store.read(rulePath(id));
    return text === null
      ? null
      : ({ text, parse: parseRuleFile(text) } satisfies RuleLookup);
  });

/** The campaign calendar, or null (with a warning when the file is there but does not read). */
export const calendarOf = (store: Store) =>
  store.read(CALENDAR_PATH).pipe(Effect.map(readCalendar));

// ---- views -----------------------------------------------------------------------------
// Commands that print world content take --as <character> or --gm; without either they show
// the party view (see @bardo/core views/lens.ts).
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
    // --gm --as <id> is anyone's viewpoint, GM information (review r3 F6); a plain --as takes
    // a party character only, which viewLens (lens.ts) checks once the campaign is loaded.
    return (as !== null
      ? { kind: "character", id: as, ...(input.gm ? { gm: true } : {}) }
      : input.gm
        ? { kind: "gm" }
        : { kind: "party" }) satisfies ViewSpec as ViewSpec;
  });
/** GM output starts with a line that says so. */
export const gmMark = (view: string, text: string) =>
  view === "gm" ? `GM VIEW (spoilers)\n${text}` : text;

/**
 * What a command shows: its data, with what it knows to be secret already hidden (secret stats
 * and counters, GM-only parts), and how to print that data. The text is rendered from this data,
 * before the output boundary redacts both the same way (boundary.ts), so no rendering decision
 * reads a redacted value (review m2 r2 R6, R7).
 */
export interface Shown<D> {
  readonly command: string;
  readonly revision: number;
  readonly data: D;
  readonly warnings?: readonly Warning[];
  readonly text: (data: D) => string;
}
/** The open campaign and the lens of the view a guarded command shows. */
interface Viewed {
  readonly store: Store;
  readonly lens: Lens;
}

/** Opens the campaign once and builds the view's lens once (see `guarded`). */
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
/** Any one Shown, for a command whose branches show different data. */
export const anyShown = <D>(s: Shown<D>) => s as unknown as Shown<unknown>;

/**
 * Runs a command that shows one view: the party's, or with `gm` the GM's, marked. The body gets
 * the campaign only together with a lens that was built, so when the party view cannot be built
 * the command stops before it changes anything (it fails closed). What it prints passes the
 * output boundary in run().
 */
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
      return {
        command: out.command,
        revision: out.revision,
        data: out.data,
        warnings: out.warnings ?? [],
        text: "",
        // Rendered by the output boundary, from the data as the view may see it.
        render: (d) => gmMark(gm ? "gm" : "party", render(out.text, d as D)),
      } satisfies Success;
    }),
    { gm },
  );

/** A command's text, rendered from its data (with the test seam BARDO_TEST_FAULT=render). */
export const render = <D>(text: (data: D) => string, data: D) => {
  if (
    process.env.BARDO_TESTING === "1" &&
    process.env.BARDO_TEST_FAULT === "render"
  )
    throw new Error("test fault: render");
  return text(data);
};
