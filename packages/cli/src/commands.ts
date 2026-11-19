// The `bardo` command tree. Each handler is thin: load what the command needs, decide in
// @bardo/core, commit through the store, print.
import { randomBytes, randomInt } from "node:crypto";
import {
  CALENDAR_PATH,
  type CheckInput,
  checkCampaign,
  clockView,
  DEFAULT_MINUTES_PER_STAGE,
  DEFAULT_PACK,
  dateFacts,
  decideAccept,
  decideAdd,
  decideCancel,
  decideCondition,
  decideCounter,
  decideFightEnd,
  decideFightJoin,
  decideFightLeave,
  decideFightStart,
  decideFightTurn,
  decideLearn,
  decideMove,
  decidePackUse,
  decideRecord,
  decideRoll,
  decideRoutine,
  decideRulesAdd,
  decideRulesApprove,
  decideSchedule,
  decideTimeAdvance,
  decideTravel,
  decideUndo,
  decideWorldSeed,
  defaultConfig,
  defaultEngine,
  type EconomyProfile,
  ENTITY_FOLDERS,
  ENTITY_KINDS,
  type Entity,
  ERROR_CODES,
  eventFor,
  type Fired,
  fightStatus,
  GEOGRAPHY_PATH,
  type GeographyDoc,
  gmReport,
  HIDDEN,
  HISTORY_PATH,
  type Hidden,
  type HistoryEvent,
  historyView,
  isRefusal,
  type Knowledge,
  knowledgePath,
  type Lens,
  MARKETS_PATH,
  MAX_CAMPAIGN_NAME,
  makeLens,
  offscreenAt,
  PACK_PATH,
  type Plan,
  parseCalendar,
  parseEngine,
  parseEntityFile,
  parseGeography,
  parseHistory,
  parseMarkets,
  parsePack,
  parseRuleFile,
  plan,
  type Rng,
  type RollDraft,
  type RuleLookup,
  recordedApprovals,
  redactKeys,
  refuse,
  rerollOf,
  rulePath,
  ruleShow,
  rulesList,
  type SceneView,
  sceneView,
  scheduleView,
  serializeConfig,
  sessionPath,
  sha256Hex,
  standingAt,
  TRACKED_FOLDERS,
  undoTarget,
  type ViewSpec,
  validLine,
  viewRefusal,
  visitedPlaces,
  voidedRolls,
  type Warning,
  type WorldData,
  type WorldLine,
  worldLine,
} from "@bardo/core";
import { Effect, FileSystem, Option, Path } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import {
  emission,
  lensWorld,
  type Outcome,
  partyLens,
  protect,
  resetEmission,
} from "./boundary.ts";
import { BardoError, bardoError, fromRefusal } from "./errors.ts";
import { emitFailure, emitSuccess, type Success } from "./output.ts";
import {
  locateCampaign,
  openStore,
  type Store,
  type StoreOptions,
} from "./store.ts";
import { agentsGuide, claudeGuide, readme } from "./templates/guide.ts";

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

const cryptoRng: Rng = { int: (n) => randomInt(n) };

// Test seams (see the repository's AGENTS.md). They change nothing unless BARDO_TESTING=1 is
// set as well, so a stray variable cannot make a real campaign crash or skip the lock wait.
// The store tells the output boundary about notices (a lock taken over) and about a commit.
const storeOptions = (): StoreOptions => {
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

const explicitCampaign = (flag: Option.Option<string>) =>
  Option.isSome(flag)
    ? flag.value
    : process.env.BARDO_CAMPAIGN
      ? process.env.BARDO_CAMPAIGN
      : null;

/** Opens the campaign the global flags point at, replaying any journal a crash left. */
const openWith = (recover: boolean) =>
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
const open = openWith(true);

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
const run = <R>(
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

const committed = (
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

const opt = <A>(o: Option.Option<A>) => (Option.isSome(o) ? o.value : null);

// ---- init ------------------------------------------------------------------------------
const FOLDERS = [
  "characters",
  "npcs",
  "places",
  "things",
  "rules",
  "rules/world",
  "knowledge",
  "sessions",
  ".bardo",
];

const init = Command.make(
  "init",
  {
    dir: Argument.String("dir").pipe(
      Argument.withDescription("Folder for the new campaign (default: here)"),
      Argument.optional,
    ),
    name: Flag.String("name").pipe(
      Flag.withDescription("Campaign name (default: the folder name)"),
      Flag.optional,
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const root = yield* bardo;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = path.resolve(
          process.cwd(),
          opt(input.dir) ?? explicitCampaign(root.campaign) ?? ".",
        );
        if (
          yield* fs
            .exists(path.join(dir, "bardo.json"))
            .pipe(Effect.orElseSucceed(() => false))
        )
          return yield* bardoError(
            "CAMPAIGN_EXISTS",
            `${dir} already holds bardo.json.`,
          );
        // The name must fit bardo.json (one line, at most 200 characters). A folder name that
        // does not fit is not an error: the campaign is just called "Campaign".
        const given = opt(input.name);
        if (given !== null && !validLine(given.trim(), MAX_CAMPAIGN_NAME))
          return yield* bardoError(
            "BAD_TEXT",
            `The campaign name must be one line of up to ${MAX_CAMPAIGN_NAME} characters.`,
          );
        const derived = path.basename(dir).trim();
        const name =
          given?.trim() ||
          (validLine(derived, MAX_CAMPAIGN_NAME) ? derived : "Campaign");
        for (const f of FOLDERS)
          yield* fs
            .makeDirectory(path.join(dir, ...f.split("/")), { recursive: true })
            .pipe(Effect.mapError((e) => bardoError("INTERNAL", String(e))));
        const store = yield* openStore(dir, storeOptions());
        emission.store = store;
        const warnings: { code: string; message: string; path?: string }[] = [];
        for (const [file, text] of [
          ["README.md", readme(name)],
          ["AGENTS.md", agentsGuide(name)],
          ["CLAUDE.md", claudeGuide],
        ] as const) {
          if ((yield* store.readRaw(file)) !== null)
            warnings.push({
              code: "KEPT_EXISTING",
              message: `${file} already exists and was kept.`,
              path: file,
            });
          else yield* store.writeAtomic(file, text);
        }
        const config = defaultConfig(name);
        const r = yield* store.commit(
          () =>
            ({
              command: "init",
              summary: `Created campaign ${name}`,
              data: { name },
              changes: [
                { path: "bardo.json", content: serializeConfig(config) },
              ],
              adopt: [],
              rolls: [],
              voids: [],
              undoes: null,
              undoable: false,
              output: {
                dir,
                name,
                files: ["bardo.json", "README.md", "AGENTS.md", "CLAUDE.md"],
                folders: FOLDERS,
              },
              warnings,
            }) satisfies Plan,
        );
        return committed(
          r,
          `Created campaign “${name}” in ${dir}.\nNext: bardo add place "<name>", then bardo add character "<name>" --at <place>.`,
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "Create a campaign folder: bardo.json, AGENTS.md, CLAUDE.md and the folders",
  ),
);

// ---- add -------------------------------------------------------------------------------
const many = (name: string, description: string) =>
  Flag.String(name).pipe(Flag.withDescription(description), Flag.atLeast(0));

const add = Command.make(
  "add",
  {
    kind: Argument.Literals("kind", ENTITY_KINDS).pipe(
      Argument.withDescription("character, npc, place or thing"),
    ),
    name: Argument.String("name").pipe(
      Argument.withDescription("Its name, in quotes"),
    ),
    id: Flag.String("id").pipe(
      Flag.withDescription("Its id (default: made from the name)"),
      Flag.optional,
    ),
    at: Flag.String("at").pipe(
      Flag.withDescription(
        "Where it is: a place id, or for a thing who carries it",
      ),
      Flag.optional,
    ),
    shownAs: Flag.String("shown-as").pipe(
      Flag.withDescription("What characters see until they learn the name"),
      Flag.optional,
    ),
    exit: many(
      "exit",
      "A place's exit: place-id or place-id:minutes (repeatable)",
    ),
    fact: many("fact", "A fact: key=value (repeatable)"),
    counter: many("counter", "A counter: key=whole-number (repeatable)"),
    secret: many("secret", "A GM-only fact: key=value (repeatable)"),
    text: Flag.String("text").pipe(
      Flag.withDescription("Description players may see"),
      Flag.optional,
    ),
    gmText: Flag.String("gm-text").pipe(
      Flag.withDescription("Prose under ## GM only"),
      Flag.optional,
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        const config = yield* store.config;
        const { map, paths } = yield* store.entities;
        const r = yield* store.commit((ctx) =>
          decideAdd(
            {
              kind: input.kind,
              name: input.name,
              id: opt(input.id) ?? undefined,
              at: opt(input.at) ?? undefined,
              shownAs: opt(input.shownAs) ?? undefined,
              exits: input.exit,
              facts: input.fact,
              counters: input.counter,
              secrets: input.secret,
              text: opt(input.text) ?? undefined,
              gmText: opt(input.gmText) ?? undefined,
            },
            { config, entities: map, paths },
            ctx,
          ),
        );
        const o = r.plan.output as {
          kind: string;
          id: string;
          path: string;
          at: string | null;
          shownAs?: string;
          secrets: number;
          gmText: boolean;
        };
        const kept = [
          ...(o.secrets ? [`${o.secrets} secret(s)`] : []),
          ...(o.gmText ? ["GM-only text"] : []),
        ];
        return committed(
          r,
          `Added ${o.kind} ${o.id} (${o.path})${o.at ? ` at ${o.at}` : ""}${o.shownAs ? `, shown as “${o.shownAs}”` : ""}.${kept.length ? ` Stored ${kept.join(" and ")} for the GM.` : ""}`,
        );
      }),
    ),
).pipe(Command.withDescription("Add a character, NPC, place or thing"));

// ---- views -----------------------------------------------------------------------------
// Commands that print world content take --as <character> or --gm; without either they show
// the party view (see @bardo/core views/lens.ts).
const asFlag = Flag.String("as").pipe(
  Flag.withDescription(
    "Show only what this party character knows (with --gm: any character or NPC)",
  ),
  Flag.optional,
);
const gmFlag = Flag.Boolean("gm").pipe(
  Flag.withDescription(
    "GM view: everything, secrets included (never show it to the player)",
  ),
  Flag.withDefault(false),
);
const viewSpec = (input: { as: Option.Option<string>; gm: boolean }) =>
  Effect.sync(() => {
    const as = opt(input.as);
    // --gm --as <id> is anyone's viewpoint, GM information (review r3 F6); a plain --as takes
    // a party character only, which viewRefusal checks once the campaign is loaded.
    return (as !== null
      ? { kind: "character", id: as, ...(input.gm ? { gm: true } : {}) }
      : input.gm
        ? { kind: "gm" }
        : { kind: "party" }) satisfies ViewSpec as ViewSpec;
  });
/** GM output starts with a line that says so. */
const gmMark = (view: string, text: string) =>
  view === "gm" ? `GM VIEW (spoilers)\n${text}` : text;

// ---- player views of stored content ----------------------------------------------------------
/**
 * What a command shows: its data, with what it knows to be secret already hidden (secret stats
 * and counters, GM-only parts), and how to print that data. The text is rendered from this data,
 * before the output boundary redacts both the same way (boundary.ts), so no rendering decision
 * reads a redacted value (review m2 r2 R6, R7).
 */
interface Shown<D> {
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

/** The GM lens, for --gm views: it names everything. */
const gmLens = (store: Store) =>
  Effect.gen(function* () {
    const config = yield* store.config;
    const { map } = yield* store.entities;
    return makeLens({ kind: "gm" }, { config, entities: map, claims: [] });
  });

/** Opens the campaign once and builds the view's lens once (see `guarded`). */
const viewOf = (
  gm: boolean,
  held: { store: Store | null; lens: Lens | null },
) =>
  Effect.gen(function* () {
    const store = held.store ?? (yield* open);
    held.store = store;
    const lens = held.lens ?? (yield* gm ? gmLens(store) : partyLens(store));
    held.lens = lens;
    return { store, lens } satisfies Viewed;
  });
type View = ReturnType<typeof viewOf>;
/** Any one Shown, for a command whose branches show different data. */
const anyShown = <D>(s: Shown<D>) => s as unknown as Shown<unknown>;

/**
 * Runs a command that shows one view: the party's, or with `gm` the GM's, marked. The body gets
 * the campaign only together with a lens that was built, so when the party view cannot be built
 * the command stops before it changes anything (it fails closed). What it prints passes the
 * output boundary in run().
 */
const guarded = <D, R>(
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
const render = <D>(text: (data: D) => string, data: D) => {
  if (
    process.env.BARDO_TESTING === "1" &&
    process.env.BARDO_TEST_FAULT === "render"
  )
    throw new Error("test fault: render");
  return text(data);
};

/** The fact or counter keys of an entity that are also under its secret: (secret stats). */
const secretStats = (e: Entity | null | undefined) =>
  e
    ? Object.keys(e.header.secret).filter(
        (k) => typeof (e.header.facts[k] ?? e.header.counters[k]) === "number",
      )
    : [];

// ---- scene -----------------------------------------------------------------------------
const facts = (o: Record<string, unknown>) =>
  Object.entries(o)
    .map(
      ([k, v]) =>
        `${k}=${typeof v === "string" ? JSON.stringify(v) : String(v)}`,
    )
    .join(", ");

type SceneShown = SceneView & { readonly world?: readonly WorldLineShown[] };
function sceneText(v: SceneShown): string {
  const ref = (r: { id?: string; name: string }) =>
    r.id && r.id !== r.name ? `${r.name} [${r.id}]` : r.name;
  const out: string[] = [];
  if (v.viewer !== null && v.sheet) {
    out.push(
      `Viewing as ${v.sheet.name} [${v.sheet.id}] (${v.view === "gm" ? "what they know; GM information" : "player-safe"}).`,
    );
    const f = facts({ ...v.sheet.facts, ...v.sheet.counters });
    if (f) out.push(`Sheet: ${f}`);
    if (v.sheet.carrying.length)
      out.push(`Carrying: ${v.sheet.carrying.map(ref).join(", ")}`);
  } else
    out.push(
      `${v.view === "gm" ? "GM view" : "Party view (player-safe)"}. Party: ${v.party.map((p) => `${p.name} [${p.id}]${p.at ? ` at ${p.at}` : " (nowhere)"}`).join(", ") || "none"}`,
    );
  if (!v.scenes.length)
    out.push("", "No scene: nobody in the party stands at a place yet.");
  for (const s of v.scenes) {
    out.push("");
    if (!s.place) {
      out.push("Nowhere: this character is not at a place.");
      continue;
    }
    out.push(`== ${ref(s.place)} ==`);
    if (s.place.text) out.push(s.place.text);
    if (s.place.gmText)
      out.push(`GM only: ${s.place.gmText.replace(/\s*\n\s*/g, " ")}`);
    if (s.place.secret) out.push(`Secret: ${facts(s.place.secret)}`);
    if (s.exits.length)
      out.push(
        `Exits: ${s.exits.map((x) => `${ref(x)}${x.minutes !== null ? ` (${x.minutes} min)` : ""}`).join(", ")}`,
      );
    for (const p of s.present) {
      out.push(
        `Here: ${ref(p)} (${p.kind})${p.text ? ` — ${p.text.replace(/\n+/g, " ")}` : ""}`,
      );
      if (p.gmText)
        out.push(`  GM only: ${p.gmText.replace(/\s*\n\s*/g, " ")}`);
      if (p.secret) out.push(`  Secret: ${facts(p.secret)}`);
    }
    if (s.things.length) out.push(`Things: ${s.things.map(ref).join(", ")}`);
  }
  if (v.world?.length) out.push("", ...v.world.map(worldLineText));
  if (v.knowledge) {
    out.push("", v.knowledge.length ? "Knows:" : "Knows nothing yet.");
    for (const k of v.knowledge)
      out.push(`- ${k.text}${k.distrusted ? " (doubted)" : ""} [${k.id}]`);
  }
  return gmMark(v.view, out.join("\n"));
}

const scene = Command.make("scene", { as: asFlag, gm: gmFlag }, (input) =>
  run(
    Effect.gen(function* () {
      const spec = yield* viewSpec(input);
      const store = yield* open;
      const { config, map, claims, retired } = yield* lensWorld(store, spec);
      const st = yield* store.state;
      const clock = (parseEngine(st) ?? defaultEngine).clock;
      const w = yield* worldOf(store, { history: false, view: true });
      // NPCs stand where their routines put them now (world/whereabouts.ts).
      const standing = standingAt(map, w.world.calendar, clock);
      const v = sceneView(
        { config, entities: standing, viewerClaims: claims, retired },
        spec,
      );
      if (isRefusal(v)) return yield* fromRefusal(v);
      const lens = makeLens(spec, { config, entities: map, claims, retired });
      const world = worldLinesAt(
        w,
        standing,
        placesOf(
          spec.kind === "character" ? [spec.id] : config.party,
          standing,
        ),
        clock,
        lens,
      );
      return {
        command: "scene",
        revision: st.revision,
        data: world.length ? { ...v, world } : v,
        warnings: w.warnings,
        text: "",
        render: (d) => sceneText(d as SceneShown),
      } satisfies Success;
    }),
    { gm: input.gm },
  ),
).pipe(
  Command.withDescription(
    "Show where the party is, as the party knows it; --as <character> for one character, --gm for everything",
  ),
);

// ---- roll ------------------------------------------------------------------------------
/** rules/<id>.md as read for a check (null when there is none). */
const lookupRule = (store: Store, id: string) =>
  Effect.gen(function* () {
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(id)) return null;
    const text = yield* store.read(rulePath(id));
    return text === null
      ? null
      : ({ text, parse: parseRuleFile(text) } satisfies RuleLookup);
  });

type Term = RollDraft["terms"][number];
/** A roll as a view shows it: a secret stat's value and the total it gives away may be hidden. */
type ShownTerm =
  | Exclude<Term, { kind: "stat" }>
  | (Omit<Extract<Term, { kind: "stat" }>, "value"> & {
      value: number | Hidden;
    });
type ShownRoll = Omit<RollDraft, "terms" | "total"> & {
  readonly terms: readonly ShownTerm[];
  readonly total: number | Hidden;
};
const termText = (t: ShownTerm) => {
  const sign = t.sign < 0 ? "-" : "+";
  if (t.kind === "dice")
    return `${sign}${t.notation}[${t.dice.join(",")}]${t.pool === undefined ? "" : `=${t.value}`}`;
  if (t.kind === "stat") return `${sign}${t.name}(${t.value})`;
  return `${sign}${t.value}`;
};
const rollLine = (d: ShownRoll, who: string) =>
  `${d.id}: ${who} rolls ${d.terms.map(termText).join(" ").replace(/^\+/, "")} = ${d.total}${d.band ? ` (${d.band})` : ""}`;

/**
 * A roll as the party may see it: a stat that is also under the roller's secret: shows as
 * [hidden], and so does the total, which would give it away (review m2 F5).
 */
const rollFor = (lens: Lens, d: RollDraft): ShownRoll => {
  const hidden = (t: Term) =>
    t.kind === "stat" &&
    lens.kind !== "gm" &&
    (d.secretStat === true || (d.who !== null && lens.hides(d.who, t.name)));
  if (!d.terms.some(hidden)) return d;
  return {
    ...d,
    terms: d.terms.map(
      (t): ShownTerm =>
        t.kind === "stat" && hidden(t) ? { ...t, value: HIDDEN } : t,
    ),
    total: HIDDEN,
  };
};

const roll = Command.make(
  "roll",
  {
    expr: Argument.String("dice").pipe(
      Argument.withDescription(
        "Dice to roll: 2d6+1, d20+STR, 4d6kh3, 6d10>=8 (leave out with --check)",
      ),
      Argument.optional,
    ),
    who: Flag.String("who").pipe(
      Flag.withDescription("Who rolls (needed for named stats like +STR)"),
      Flag.optional,
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why this roll happens"),
      Flag.optional,
    ),
    check: Flag.String("check").pipe(
      Flag.withDescription(
        "Roll an approved check from rules/<id>.md and report its band",
      ),
      Flag.optional,
    ),
    vs: Flag.String("vs").pipe(
      Flag.withDescription(
        "An opposed check: this character or NPC rolls it too; the higher total wins",
      ),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const who = opt(input.who);
        const check = opt(input.check);
        const vs = opt(input.vs);
        // A usage error, whatever the folder: checked before the campaign is opened.
        if (opt(input.expr) === null && check === null)
          return yield* bardoError(
            "USAGE",
            "Give the dice to roll (bardo roll 2d6+1), or an approved check (bardo roll --check <rule>).",
          );
        const { store, lens } = yield* view;
        const person = (id: string | null) =>
          Effect.gen(function* () {
            const e = id === null ? null : yield* store.entity(id);
            if (e && e.header.kind !== "character" && e.header.kind !== "npc")
              return yield* bardoError(
                "NOT_A_CHARACTER",
                `“${id}” is not a character or NPC.`,
              );
            return e;
          });
        const roller = yield* person(who);
        const opponent = yield* person(vs);
        const before = yield* store.logs;
        const r = yield* store.commit((ctx) =>
          Effect.gen(function* () {
            // The rule and the approvals recorded for it are read under the lock: an undo of
            // the approval that committed while this roll waited revokes it (review m2 F2).
            const rule =
              check === null ? null : yield* lookupRule(store, check);
            const { events } = yield* store.logs;
            return decideRoll(
              {
                expr: opt(input.expr),
                who,
                reason: opt(input.reason),
                check,
                vs,
              },
              {
                roller,
                opponent,
                rule: () => rule,
                recorded: recordedApprovals(events.lines),
              },
              ctx,
              cryptoRng,
            );
          }),
        );
        const warnings: Warning[] = [];
        for (const draft of r.plan.rolls) {
          const of = rerollOf(before.dice.lines, before.events.lines, {
            ...draft,
            seq: r.seq,
          });
          if (of)
            warnings.push({
              code: "REROLL",
              message: `${draft.id} repeats ${of} with nothing happening in between. Narrate the first result.`,
            });
        }
        const o = r.plan.output as Record<string, unknown>;
        const opposed = "attacker" in o;
        const data = opposed
          ? {
              ...o,
              attacker: rollFor(lens, o.attacker as RollDraft),
              defender: rollFor(lens, o.defender as RollDraft),
            }
          : rollFor(lens, o as unknown as RollDraft);
        // The reason and the rollers: this echoes only what the agent typed on this command
        // line, which the player already sees in the command itself, so it is not a leak; no
        // stored hidden material is added (review r3: F2 scope).
        const why = (d: ShownRoll) => (d.reason ? ` (${d.reason})` : "");
        return {
          command: r.plan.command,
          revision: r.seq,
          data: data as Record<string, unknown>,
          warnings: [...r.plan.warnings, ...warnings],
          text: (d) => {
            if (opposed) {
              const a = d.attacker as ShownRoll;
              const b = d.defender as ShownRoll;
              const winner = String(d.winner);
              return `${d.check}: ${rollLine(a, String(d.who))}; ${rollLine(b, String(d.vs))}. ${winner === "stalemate" ? "Stalemate" : `${winner === "attacker" ? d.who : d.vs} wins`}${why(a)}`;
            }
            const s = d as unknown as ShownRoll;
            return `${s.check ? `${s.check}: ` : ""}${rollLine(s, s.who ?? "GM")}${why(s)}`;
          },
        } satisfies Shown<Record<string, unknown>>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Roll dice fairly and log the roll with its reason, or an approved check with --check",
  ),
);

// ---- rules -----------------------------------------------------------------------------
const recordedNow = (store: Store) =>
  Effect.map(store.logs, (l) => recordedApprovals(l.events.lines));

const ruleId = Argument.String("id").pipe(
  Argument.withDescription("The check's id (rules/<id>.md)"),
);

const rulesListBody = guarded(false, (view) =>
  Effect.gen(function* () {
    const { store } = yield* view;
    const files: { path: string; text: string }[] = [];
    for (const name of yield* store.listMarkdown("rules")) {
      const text = yield* store.read(`rules/${name}`);
      if (text !== null) files.push({ path: `rules/${name}`, text });
    }
    const l = rulesList(files, yield* recordedNow(store));
    const st = yield* store.state;
    return {
      command: "rules",
      revision: st.revision,
      data: { rules: l.rules, unreadable: l.unreadable },
      warnings: l.warnings,
      text: (d) =>
        d.rules
          .map(
            (r) =>
              `${r.id}  ${r.changed ? "CHANGED since approval" : r.status}  ${r.roll}${r.bands.length ? `  [${r.bands.join(", ")}]` : ""}`,
          )
          .join("\n") || "No rules yet. Draft one with bardo rules add.",
    } satisfies Shown<{
      rules: typeof l.rules;
      unreadable: typeof l.unreadable;
    }>;
  }),
);

const rulesAdd = Command.make(
  "add",
  {
    id: ruleId,
    roll: Flag.String("roll").pipe(
      Flag.withDescription("The check's dice: 2d6+WITS, d20+STR, 6d10>=8"),
    ),
    band: many(
      "band",
      'An outcome band, highest first: "10+:success", "7-9:partial", "-6:miss" (repeatable)',
    ),
    tie: Flag.String("tie").pipe(
      Flag.withDescription(
        "Who wins a tie in an opposed check (--vs): attacker, defender or stalemate",
      ),
      Flag.optional,
    ),
    text: Flag.String("text").pipe(
      Flag.withDescription("The rule in your own words, for the player"),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store } = yield* view;
        const exists = /^[a-z][a-z0-9_-]{0,63}$/.test(input.id)
          ? (yield* store.read(rulePath(input.id))) !== null
          : false;
        const r = yield* store.commit((ctx) =>
          decideRulesAdd(
            {
              id: input.id,
              roll: input.roll,
              bands: input.band,
              tie: opt(input.tie),
              text: opt(input.text),
            },
            { exists },
            ctx,
          ),
        );
        return {
          command: r.plan.command,
          revision: r.seq,
          data: r.plan.output as { roll: string; bands: string[] },
          warnings: r.plan.warnings,
          text: (o) =>
            `Drafted the check ${input.id}: roll ${o.roll}${o.bands.length ? `; ${o.bands.join(", ")}` : ""}. Show the player this exact rule and ask "use this rule?"; run bardo rules approve ${input.id} only after a yes.`,
        } satisfies Shown<{ roll: string; bands: string[] }>;
      }),
    ),
).pipe(Command.withDescription("Draft a named check (status: draft)"));

const rulesApprove = Command.make("approve", { id: ruleId }, (input) =>
  guarded(false, (view) =>
    Effect.gen(function* () {
      const { store } = yield* view;
      type Out = { roll: string; bands: string[] };
      const probe = decideRulesApprove(
        input.id,
        {
          lookup: yield* lookupRule(store, input.id),
          recorded: yield* recordedNow(store),
        },
        { seq: 0, ts: "", today: "", minute: 0 },
      );
      if (isRefusal(probe)) return yield* fromRefusal(probe);
      if ("noop" in probe) {
        const st = yield* store.state;
        return {
          command: "rules",
          revision: st.revision,
          data: probe.output as Out,
          text: () => `${input.id} is already approved as it stands.`,
        } satisfies Shown<Out>;
      }
      const r = yield* store.commit((ctx) =>
        Effect.gen(function* () {
          // The rule and its recorded approvals are read again under the lock (review m2 F2).
          const d = decideRulesApprove(
            input.id,
            {
              lookup: yield* lookupRule(store, input.id),
              recorded: yield* recordedNow(store),
            },
            ctx,
          );
          return "noop" in d
            ? refuse(
                "STALE",
                "The check was approved while this command waited.",
                "Run bardo rules list.",
              )
            : d;
        }),
      );
      return {
        command: r.plan.command,
        revision: r.seq,
        data: r.plan.output as Out,
        warnings: r.plan.warnings,
        text: (o) =>
          `Approved the check ${input.id}: roll ${o.roll}${o.bands.length ? `; ${o.bands.join(", ")}` : ""}.`,
      } satisfies Shown<Out>;
    }),
  ),
).pipe(
  Command.withDescription(
    "Approve a check, only after the player said yes to the exact rule shown",
  ),
);

const rulesListCommand = Command.make("list", {}, () => rulesListBody).pipe(
  Command.withDescription(
    "List the checks: id, status, roll, and whether one changed since approval",
  ),
);

const rulesShow = Command.make("show", { id: ruleId, gm: gmFlag }, (input) =>
  guarded(input.gm, (view) =>
    Effect.gen(function* () {
      const { store } = yield* view;
      const shown = ruleShow(
        input.id,
        yield* lookupRule(store, input.id),
        yield* recordedNow(store),
        input.gm,
      );
      if (isRefusal(shown)) return yield* fromRefusal(shown);
      const st = yield* store.state;
      const data = { view: input.gm ? "gm" : "party", ...shown };
      return {
        command: "rules",
        revision: st.revision,
        data,
        text: (d) =>
          [
            `${d.id} (${d.changed ? "CHANGED since approval: approve again after the player says yes" : d.status}): roll ${d.roll}`,
            ...(d.bands.length ? [`Bands: ${d.bands.join(", ")}`] : []),
            ...(d.tie ? [`Tie (opposed): ${d.tie} wins`] : []),
            ...(d.text ? ["", d.text] : []),
            ...(d.gmText ? ["", `GM only: ${d.gmText}`] : []),
          ].join("\n"),
      } satisfies Shown<typeof data>;
    }),
  ),
).pipe(
  Command.withDescription(
    "Show one check as the player may see it; --gm adds its GM-only part",
  ),
);

const rules = Command.make("rules", {}, () => rulesListBody).pipe(
  Command.withDescription(
    "Named checks: add a draft, approve it after the player says yes, list, show",
  ),
  Command.withSubcommands([
    rulesAdd,
    rulesApprove,
    rulesListCommand,
    rulesShow,
  ]),
);

// ---- record ----------------------------------------------------------------------------
const splitList = (items: readonly string[]) =>
  items
    .flatMap((s) => s.split(","))
    .map((s) => s.trim())
    .filter(Boolean);

const record = Command.make(
  "record",
  {
    text: Argument.String("text").pipe(
      Argument.withDescription("What happened, in one sentence"),
    ),
    who: many(
      "who",
      "Exactly who witnessed it (comma-separated or repeated); overrides the place",
    ),
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription("GM-only: nobody witnesses it unless --who says so"),
      Flag.withDefault(false),
    ),
    at: Flag.String("at").pipe(
      Flag.withDescription("Where it happened (default: the party's place)"),
      Flag.optional,
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const who = input.who.length ? splitList(input.who) : null;
        const at = opt(input.at);
        const { calendar } = yield* calendarOf(store);
        // Who witnesses it depends on the clock read under the lock (routines move NPCs), so
        // the knowledge files are loaded as the decision asks for them.
        const r = yield* store.commit((ctx) =>
          Effect.gen(function* () {
            const session = yield* store.read(sessionPath(ctx.today));
            return yield* withKnowledge(store, (knowledge) =>
              decideRecord(
                { text: input.text, who, gm: input.gm, at },
                { config, entities: map, knowledge, session, calendar },
                ctx,
              ),
            );
          }),
        );
        const o = r.plan.output as {
          event: string;
          witnesses: string[];
          place: string | null;
          gm: boolean;
        };
        // The player may read this: the place and witnesses are named as the party knows
        // them, with ids only for names the party has learned (review r3 F5).
        const lens = yield* partyLens(store);
        const where = o.place === null ? null : lens.display(o.place);
        const witnesses = o.witnesses.map((id) => lens.display(id));
        return {
          ...committed(
            r,
            `Recorded ${o.event}${o.gm ? " (GM only)" : ""}${where ? ` at ${where.name}` : ""}. Witnesses: ${witnesses.map((w) => w.name).join(", ") || "none"}.`,
          ),
          data: { ...(r.plan.output as object), place: where, witnesses },
        };
      }),
    ),
).pipe(
  Command.withDescription("Record what happened; everyone present learns it"),
);

// ---- learn -----------------------------------------------------------------------------
const learn = Command.make(
  "learn",
  {
    who: Argument.String("who").pipe(
      Argument.withDescription("The character or NPC who learns"),
    ),
    fact: Argument.String("fact").pipe(
      Argument.withDescription("What they learn, in one sentence"),
      Argument.optional,
    ),
    from: Flag.String("from").pipe(
      Flag.withDescription("Who told them"),
      Flag.optional,
    ),
    name: Flag.String("name").pipe(
      Flag.withDescription("They learn this entity's real name"),
      Flag.optional,
    ),
    forget: Flag.String("forget").pipe(
      Flag.withDescription("Forget the claim with this id"),
      Flag.optional,
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        const entities = new Map<string, Entity>();
        for (const id of [input.who, opt(input.from), opt(input.name)]) {
          if (id === null || entities.has(id)) continue;
          const e = yield* store.entity(id);
          if (e) entities.set(id, e);
        }
        const k = entities.has(input.who)
          ? yield* store.knowledge(input.who)
          : { path: "", holder: input.who, text: null, claims: [] };
        const li = {
          who: input.who,
          fact: opt(input.fact),
          from: opt(input.from),
          name: opt(input.name),
          forget: opt(input.forget),
        };
        // A fact the holder already has changes nothing: answer without taking the lock.
        const probe = decideLearn(
          li,
          { entities, knowledge: k },
          { seq: 0, ts: "", today: "", minute: 0 },
        );
        if ("noop" in probe) {
          const st = yield* store.state;
          return {
            command: "learn",
            revision: st.revision,
            data: probe.output,
            warnings: probe.warnings,
            text: "Nothing new: they already know this.",
          } satisfies Success;
        }
        const r = yield* store.commit((ctx) => {
          const d = decideLearn(li, { entities, knowledge: k }, ctx);
          return "noop" in d
            ? refuse("INTERNAL", "learn changed under the lock")
            : d;
        });
        const o = r.plan.output as {
          who: string;
          claim?: string;
          forgot?: string;
          text?: string;
          mode?: string;
        };
        // The holder and fact: this echoes only what the agent typed on this command line, which
        // the player already sees in the command itself, so it is not a leak; no stored hidden
        // material is added (review r3: F2 scope).
        return committed(
          r,
          o.forgot
            ? `${o.who} forgot ${o.forgot}.`
            : `${o.who} learned (${o.mode}) [${o.claim}]: ${o.text}`,
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "One character learns (or forgets) one thing, privately",
  ),
);

// ---- time ------------------------------------------------------------------------------
/** The campaign calendar, or null (with a warning when the file is there but does not read). */
const calendarOf = (store: Store) =>
  Effect.gen(function* () {
    const text = yield* store.read(CALENDAR_PATH);
    if (text === null) return { calendar: null, warnings: [] as Warning[] };
    const c = parseCalendar(text);
    return c.ok
      ? { calendar: c.calendar, warnings: [] as Warning[] }
      : {
          calendar: null,
          warnings: [
            {
              code: "BAD_CALENDAR",
              message: `${CALENDAR_PATH} does not read (${c.issues.join(", ")}), so time shows as Day N, HH:MM. Run bardo check.`,
              path: CALENDAR_PATH,
            },
          ] as Warning[],
        };
  });

// ---- the world (M3) --------------------------------------------------------------------
/**
 * The campaign's world data: its seed (bardo.json), pack, calendar and world files. A world
 * file that is there but does not read leaves the world out of views (`broken`), with a
 * warning: views never guess, and world seed refuses to write over it.
 */
const worldOf = (
  store: Store,
  // history: false skips history.md (the world line needs none); view: true reads without
  // recording hashes for the STALE check (a view commits nothing).
  opts: { readonly history?: boolean; readonly view?: boolean } = {},
) =>
  Effect.gen(function* () {
    const get = opts.view ? store.readRaw : store.read;
    const config = yield* store.config;
    const { calendar, warnings: calWarnings } = yield* calendarOf(store);
    const warnings: Warning[] = [...calWarnings];
    let broken = false;
    const unreadable = (path: string, what: string) => {
      broken = true;
      warnings.push({
        code: "BAD_WORLD_FILE",
        message: `${path} does not read (${what}), so the world is left out. Run bardo check.`,
        path,
      });
    };
    const packText = yield* get(PACK_PATH);
    let pack = DEFAULT_PACK;
    if (packText !== null) {
      const p = parsePack(packText);
      if (p.ok) pack = p.pack;
      else unreadable(PACK_PATH, "its schema does not hold");
    }
    const load = <D>(
      path: string,
      text: string | null,
      parse: (
        t: string,
      ) => { ok: true; doc: D } | { ok: false; issues: readonly string[] },
    ): D | null => {
      if (text === null) return null;
      const r = parse(text);
      if (r.ok) return r.doc;
      unreadable(path, r.issues.join(", "));
      return null;
    };
    const geography = load<GeographyDoc>(
      GEOGRAPHY_PATH,
      yield* get(GEOGRAPHY_PATH),
      parseGeography,
    );
    const goods = pack.goods.map((g) => g.name);
    const markets = load<readonly EconomyProfile[]>(
      MARKETS_PATH,
      yield* get(MARKETS_PATH),
      (t) => parseMarkets(t, goods),
    );
    // The world line needs no history: only the reports and world seed read it.
    const history =
      opts.history === false
        ? null
        : load<readonly HistoryEvent[]>(
            HISTORY_PATH,
            yield* get(HISTORY_PATH),
            parseHistory,
          );
    const calendarExists = (yield* get(CALENDAR_PATH)) !== null;
    const world: WorldData = {
      seed: config.world?.seed ?? null,
      pack,
      calendar,
      geography,
      markets,
      history,
      minutesPerStage:
        config.world?.minutesPerStage ?? DEFAULT_MINUTES_PER_STAGE,
    };
    return {
      world,
      broken,
      warnings,
      packExists: packText !== null,
      calendarExists,
    };
  });

/** A place's world line as a view names things. */
const worldLineFor = (lens: Lens, l: WorldLine) => ({
  place: lens.display(l.place),
  weather: l.weather,
  festival: l.festival,
  prices: l.prices,
  present: l.present.map((id) => lens.display(id)),
});
type WorldLineShown = ReturnType<typeof worldLineFor>;
const worldLineText = (l: WorldLineShown) =>
  `World at ${l.place.name}: ${[
    ...(l.weather
      ? [`${l.weather.text} (travel ${l.weather.travelPercent}%)`]
      : []),
    ...(l.festival ? [`${l.festival} today`] : []),
    ...(l.prices?.length
      ? [`prices ${l.prices.map((p) => `${p.good} ${p.price}`).join(", ")}`]
      : []),
    ...(l.present.length
      ? [`here by routine: ${l.present.map((p) => p.name).join(", ")}`]
      : []),
  ].join("; ")}.`;

/** The distinct places the party (or one character) stands at. */
const placesOf = (
  ids: readonly string[],
  standing: ReadonlyMap<string, Entity>,
) => [
  ...new Set(
    ids.flatMap((id) => {
      const at = standing.get(id)?.header.at;
      return at && standing.get(at)?.header.kind === "place" ? [at] : [];
    }),
  ),
];

/** The world lines of the given places, or none when the campaign has no world data. */
const worldLinesAt = (
  w: { world: WorldData; broken: boolean },
  standing: ReadonlyMap<string, Entity>,
  places: readonly string[],
  minute: number,
  lens: Lens,
) =>
  w.broken || w.world.seed === null
    ? []
    : places.flatMap((p) => {
        const l = worldLine(w.world, standing, p, minute);
        return l ? [worldLineFor(lens, l)] : [];
      });

/**
 * Runs a decision that reads knowledge files (who witnesses what depends on the state read
 * under the lock): once with the files loaded so far, then again with every file it asked
 * for. Only for decisions without randomness, which give the same answer when run again.
 */
const withKnowledge = <T>(
  store: Store,
  decide: (knowledge: (holder: string) => Knowledge) => T,
) =>
  Effect.gen(function* () {
    const loaded = new Map<string, Knowledge>();
    for (let round = 0; round < 4; round++) {
      const missing = new Set<string>();
      const knowledge = (holder: string): Knowledge => {
        const k = loaded.get(holder);
        if (k) return k;
        missing.add(holder);
        return {
          path: knowledgePath(holder),
          holder,
          text: null,
          claims: [],
        };
      };
      const r = decide(knowledge);
      if (missing.size === 0) return r;
      for (const h of missing) loaded.set(h, yield* store.knowledge(h));
    }
    return yield* bardoError(
      "INTERNAL",
      "Knowledge kept changing while deciding.",
    );
  });

/** What fired, as the party may see it: GM-only ones left out, names as the party knows them. */
const firedForParty = (lens: Lens, fired: readonly Fired[]) => {
  const shown = fired
    .filter((f) => !f.gm)
    .map((f) => ({
      id: f.id,
      text: f.text,
      place: f.place === null ? null : lens.display(f.place),
      witnesses: f.witnesses.map((w) => lens.display(w)),
    }));
  return { fired: shown, gmFired: fired.length - shown.length };
};
type FiredShown = ReturnType<typeof firedForParty>;
const firedLines = (f: FiredShown) => [
  ...f.fired.map(
    (x) =>
      `Fired ${x.id}${x.place ? ` at ${x.place.name}` : ""}: ${x.text} Witnesses: ${x.witnesses.map((w) => w.name).join(", ") || "none"}.`,
  ),
  ...(f.gmFired
    ? [
        `${f.gmFired} GM-only consequence(s) also fired; bardo history --gm shows them (never to the player).`,
      ]
    : []),
];

const timeShow = guarded(false, (view) =>
  Effect.gen(function* () {
    const { store, lens } = yield* view;
    const config = yield* store.config;
    const { map } = yield* store.entities;
    const w = yield* worldOf(store, { history: false, view: true });
    const { calendar } = w.world;
    const { warnings } = w;
    const st = yield* store.state;
    const engine = parseEngine(st) ?? defaultEngine;
    const now = clockView(engine.clock, calendar);
    const standing = standingAt(map, calendar, engine.clock);
    const world = worldLinesAt(
      w,
      standing,
      placesOf(config.party, standing),
      engine.clock,
      lens,
    );
    const data = {
      clock: now,
      calendar: calendar !== null,
      ...(world.length ? { world } : {}),
    };
    return {
      command: "time",
      revision: st.revision,
      data,
      warnings,
      text: (d) =>
        [`It is ${d.clock.text}.`, ...(d.world ?? []).map(worldLineText)].join(
          "\n",
        ),
    } satisfies Shown<typeof data>;
  }),
);

const timeAdvance = Command.make(
  "advance",
  {
    duration: Argument.String("duration").pipe(
      Argument.withDescription("How long: 30m, 2h, 3d, 1d4h"),
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("What fills the time"),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar, warnings } = yield* calendarOf(store);
        const r = yield* store.commit((ctx) =>
          Effect.gen(function* () {
            const session = yield* store.read(sessionPath(ctx.today));
            return yield* withKnowledge(store, (knowledge) =>
              decideTimeAdvance(
                { duration: input.duration, reason: opt(input.reason) },
                { config, entities: map, calendar, knowledge, session },
                ctx,
              ),
            );
          }),
        );
        const o = r.plan.output as {
          to: { text: string };
          duration: string;
          fired: Fired[];
        };
        const data = { ...o, ...firedForParty(lens, o.fired) };
        return {
          command: r.plan.command,
          revision: r.seq,
          data,
          warnings: [...r.plan.warnings, ...warnings],
          text: (d) =>
            [
              `Time passes (${d.duration}). It is now ${d.to.text}.`,
              ...firedLines(d),
            ].join("\n"),
        } satisfies Shown<typeof data>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Let time pass; consequences scheduled on the way fire",
  ),
);

const timeSchedule = Command.make(
  "schedule",
  {
    text: Argument.String("text").pipe(
      Argument.withDescription("What the world will do, in one sentence"),
      Argument.optional,
    ),
    in: Flag.String("in").pipe(
      Flag.withDescription("When, from now: 30m, 2h, 3d, 1d4h"),
      Flag.optional,
    ),
    at: Flag.String("at").pipe(
      Flag.withDescription(
        "Where it happens: whoever is there then witnesses it (default: where the party is)",
      ),
      Flag.optional,
    ),
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription(
        "GM-only: nobody witnesses it; with --list, show GM-only ones too",
      ),
      Flag.withDefault(false),
    ),
    list: Flag.Boolean("list").pipe(
      Flag.withDescription("List the pending consequences"),
      Flag.withDefault(false),
    ),
    cancel: Flag.String("cancel").pipe(
      Flag.withDescription("Cancel the pending consequence with this id"),
      Flag.optional,
    ),
  },
  (input) =>
    // --gm is the GM view only for --list; a --gm schedule is reported in the party view.
    guarded(input.list && input.gm, (view) =>
      Effect.gen(function* () {
        const text = opt(input.text);
        const cancel = opt(input.cancel);
        const when = opt(input.in);
        if (input.list && (text !== null || cancel !== null || when !== null))
          return yield* bardoError(
            "USAGE",
            "--list takes no text, --in or --cancel.",
          );
        if (cancel !== null && (text !== null || when !== null))
          return yield* bardoError("USAGE", "--cancel takes only the id.");
        if (!input.list && cancel === null && (text === null || when === null))
          return yield* bardoError(
            "USAGE",
            'Schedule with bardo time schedule "<text>" --in <duration>, or use --list or --cancel <id>.',
          );
        const { store, lens } = yield* view;
        const { calendar, warnings } = yield* calendarOf(store);
        if (input.list) {
          const st = yield* store.state;
          const engine = parseEngine(st) ?? defaultEngine;
          const data = {
            view: input.gm ? "gm" : "party",
            pending: scheduleView(engine, calendar, input.gm).map((c) => ({
              ...c,
              at: c.at === null ? null : lens.display(c.at),
            })),
          };
          return anyShown({
            command: "time",
            revision: st.revision,
            data,
            warnings,
            text: (d) =>
              d.pending
                .map(
                  (c) =>
                    `${c.id} in ${c.in} (${c.due.text})${c.at ? ` at ${c.at.name}` : ""}${c.gm ? " [GM only]" : ""}: ${c.text}`,
                )
                .join("\n") || "Nothing is scheduled.",
          } satisfies Shown<typeof data>);
        }
        if (cancel !== null) {
          const r = yield* store.commit((ctx) => decideCancel(cancel, ctx));
          return anyShown({
            command: r.plan.command,
            revision: r.seq,
            data: r.plan.output as Record<string, unknown>,
            warnings: [...r.plan.warnings, ...warnings],
            text: () => `Cancelled ${cancel}.`,
          } satisfies Shown<Record<string, unknown>>);
        }
        const { map } = yield* store.entities;
        const r = yield* store.commit((ctx) =>
          decideSchedule(
            {
              text: text as string,
              in: when as string,
              at: opt(input.at),
              gm: input.gm,
            },
            { entities: map, calendar },
            ctx,
          ),
        );
        const o = r.plan.output as {
          id: string;
          due: { text: string };
          in: string;
          at: string | null;
          gm: boolean;
        };
        const data = { ...o, at: o.at === null ? null : lens.display(o.at) };
        return anyShown({
          command: r.plan.command,
          revision: r.seq,
          data,
          warnings: [...r.plan.warnings, ...warnings],
          text: (d) =>
            `Scheduled ${d.id}${d.gm ? " (GM only)" : ""} in ${d.in} (${d.due.text})${d.at ? ` at ${d.at.name}` : ""}.`,
        } satisfies Shown<typeof data>);
      }),
    ),
).pipe(
  Command.withDescription(
    "Schedule what the world will do; --list shows what is pending, --cancel <id> removes one",
  ),
);

const time = Command.make("time", {}, () => timeShow).pipe(
  Command.withDescription(
    "Show the time; advance it; schedule consequences the world will act on",
  ),
  Command.withSubcommands([timeAdvance, timeSchedule]),
);

// ---- move and travel ---------------------------------------------------------------------
const moversArg = Argument.String("ids").pipe(
  Argument.withDescription("Who moves: character or NPC ids"),
  Argument.atLeast(1),
);
const toFlag = Flag.String("to").pipe(
  Flag.withDescription("The place they go to (an id)"),
);

/** What a move or travel shows: names as the party knows them, GM-only consequences left out. */
const movedFor = (
  lens: Lens,
  o: {
    movers: string[];
    to: string;
    clock: { text: string };
    fired: Fired[];
    legs?: {
      from: string;
      to: string;
      scaled: number;
      arrive: { text: string };
    }[];
  },
) => ({
  movers: o.movers.map((m) => lens.display(m)),
  to: lens.display(o.to),
  clock: o.clock,
  ...(o.legs
    ? {
        legs: o.legs.map((l) => ({
          from: lens.display(l.from),
          to: lens.display(l.to),
          minutes: l.scaled,
          arrive: l.arrive,
        })),
      }
    : {}),
  ...firedForParty(lens, o.fired),
});

const move = Command.make(
  "move",
  {
    ids: moversArg,
    to: toFlag,
    force: Flag.Boolean("force").pipe(
      Flag.withDescription(
        "Skip the exit check (a teleport, story fiat); needs --reason; takes no time",
      ),
      Flag.withDefault(false),
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why (required with --force)"),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar, warnings } = yield* calendarOf(store);
        const r = yield* store.commit((ctx) =>
          Effect.gen(function* () {
            const session = yield* store.read(sessionPath(ctx.today));
            return yield* withKnowledge(store, (knowledge) =>
              decideMove(
                {
                  ids: splitList(input.ids),
                  to: input.to,
                  force: input.force,
                  reason: opt(input.reason),
                },
                {
                  config,
                  entities: map,
                  calendar,
                  knowledge,
                  session,
                  display: (id) => lens.display(id),
                },
                ctx,
              ),
            );
          }),
        );
        const o = r.plan.output as Parameters<typeof movedFor>[1] & {
          minutes: number;
          forced: boolean;
          reason: string | null;
        };
        const data = {
          ...movedFor(lens, o),
          minutes: o.minutes,
          forced: o.forced,
          reason: o.reason,
        };
        return {
          command: r.plan.command,
          revision: r.seq,
          data,
          warnings: [...r.plan.warnings, ...warnings],
          text: (d) =>
            [
              `${d.movers.map((m) => m.name).join(", ")} moved to ${d.to.name}${d.minutes ? ` (${d.minutes} min)` : ""}${d.forced ? ` [forced: ${d.reason}]` : ""}. It is now ${d.clock.text}.`,
              ...firedLines(d),
            ].join("\n"),
        } satisfies Shown<typeof data>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Move characters or NPCs along an exit to a place; the clock runs for the leg",
  ),
);

const travel = Command.make(
  "travel",
  {
    ids: moversArg,
    to: toFlag,
    by: Flag.String("by").pipe(
      Flag.withDescription(
        'A travel mode from bardo.json ("travel": {"modes": {"horse": 0.5}}) that multiplies the minutes',
      ),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar, warnings } = yield* calendarOf(store);
        const r = yield* store.commit((ctx) =>
          Effect.gen(function* () {
            const session = yield* store.read(sessionPath(ctx.today));
            return yield* withKnowledge(store, (knowledge) =>
              decideTravel(
                { ids: splitList(input.ids), to: input.to, by: opt(input.by) },
                {
                  config,
                  entities: map,
                  calendar,
                  knowledge,
                  session,
                  display: (id) => lens.display(id),
                },
                ctx,
              ),
            );
          }),
        );
        const o = r.plan.output as Parameters<typeof movedFor>[1] & {
          minutes: number;
          by: string | null;
          factor: number;
        };
        const data = {
          ...movedFor(lens, o),
          minutes: o.minutes,
          by: o.by,
          factor: o.factor,
        };
        return {
          command: r.plan.command,
          revision: r.seq,
          data,
          warnings: [...r.plan.warnings, ...warnings],
          text: (d) => {
            const legs = d.legs ?? [];
            return [
              `${d.movers.map((m) => m.name).join(", ")} travelled to ${d.to.name}${d.by ? ` by ${d.by}` : ""}: ${legs.length} leg(s), ${d.minutes} min. It is now ${d.clock.text}.`,
              ...legs.map(
                (l, n) =>
                  `  leg ${n + 1}: ${l.from.name} to ${l.to.name}, ${l.minutes} min (arrive ${l.arrive.text})`,
              ),
              ...firedLines(d),
            ].join("\n");
          },
        } satisfies Shown<typeof data>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Travel by the shortest route of exits; the clock runs for every leg",
  ),
);

// ---- fight -------------------------------------------------------------------------------
type FightOut = ReturnType<typeof fightStatus> & {
  action: string;
  id?: string;
  rolls?: RollDraft[];
  tallyText?: string;
  note?: string | null;
  tally?: { checks: number; bands: Record<string, number>; plain: number };
};
/**
 * A fight as the party may see it: combatants named as the party knows them, and the
 * initiative of anyone with a secret stat hidden (it may have been rolled with it).
 */
const fightFor = (
  lens: Lens,
  entities: ReadonlyMap<string, Entity>,
  o: FightOut,
) => {
  // Hidden when the fight recorded that the roll used a secret stat (the provenance written at
  // fight start, review m2 r3 F1), or when the combatant has a secret stat now.
  const recorded = new Set(
    o.order.filter((c) => c.secretInit).map((c) => c.id),
  );
  const secretInit = (id: string) =>
    lens.kind !== "gm" &&
    (recorded.has(id) || secretStats(entities.get(id)).length > 0);
  return {
    action: o.action,
    round: o.round,
    turns: o.turns,
    current: o.current === null ? null : lens.display(o.current),
    order: o.order.map(({ secretInit: _s, ...c }) => ({
      ...c,
      ...lens.display(c.id),
      id: lens.display(c.id).id,
      init: c.init !== null && secretInit(c.id) ? HIDDEN : c.init,
    })),
    ...(o.id === undefined ? {} : { who: lens.display(o.id) }),
    ...(o.rolls
      ? {
          rolls: o.rolls.map((r) => ({
            id: r.id,
            who: lens.display(r.who as string),
            expr: r.expr,
            total:
              lens.kind !== "gm" &&
              (r.secretStat === true || secretInit(r.who as string))
                ? HIDDEN
                : r.total,
          })),
        }
      : {}),
    ...(o.tallyText === undefined ? {} : { tallyText: o.tallyText }),
    ...(o.note === undefined ? {} : { note: o.note }),
    // Band labels come from the campaign's rules: the tally's keys are redacted explicitly.
    ...(o.tally === undefined
      ? {}
      : { tally: { ...o.tally, bands: redactKeys(lens, o.tally.bands) } }),
  };
};
type FightShown = ReturnType<typeof fightFor>;
const fightLines = (v: FightShown) => [
  `Round ${v.round}${v.current ? `: ${v.current.name}'s turn` : ": whoever had the turn has left; bardo fight turn passes it on"}.`,
  `Order: ${v.order
    .map(
      (c) =>
        `${c.name}${c.init === null ? "" : ` (${c.init})`}${c.in ? "" : ` [out${c.reason ? `: ${c.reason}` : ""}]`}`,
    )
    .join(", ")}`,
];
/** A committed fight command's output; `head` comes first, then the round and the order. */
const fightCommitted = (
  store: Store,
  lens: Lens,
  r: { plan: Plan; seq: number },
  head: (v: FightShown) => string[],
  status = true,
) =>
  Effect.gen(function* () {
    const { map } = yield* store.entities;
    const data = fightFor(lens, map, r.plan.output as FightOut);
    return {
      command: r.plan.command,
      revision: r.seq,
      data,
      warnings: r.plan.warnings,
      text: (v) => [...head(v), ...(status ? fightLines(v) : [])].join("\n"),
    } satisfies Shown<FightShown>;
  });

const fightStart = Command.make(
  "start",
  {
    ids: Argument.String("ids").pipe(
      Argument.withDescription("The combatants: character and NPC ids"),
      Argument.atLeast(1),
    ),
    order: Flag.String("order").pipe(
      Flag.withDescription("The turn order, as a,b,c"),
      Flag.optional,
    ),
    initiative: Flag.String("initiative").pipe(
      Flag.withDescription(
        "Each combatant rolls this (d20+AGI), logged with the reason initiative; high to low",
      ),
      Flag.optional,
    ),
    force: Flag.Boolean("force").pipe(
      Flag.withDescription(
        "Start it although a combatant is not here (story fiat); needs --reason",
      ),
      Flag.withDefault(false),
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why (required with --force)"),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const order = opt(input.order);
        const r = yield* store.commit((ctx) =>
          decideFightStart(
            {
              ids: splitList(input.ids),
              order: order === null ? null : splitList([order]),
              initiative: opt(input.initiative),
              force: input.force,
              reason: opt(input.reason),
            },
            {
              config,
              entities: map,
              calendar,
              display: (id) => lens.display(id),
            },
            ctx,
            cryptoRng,
          ),
        );
        return yield* fightCommitted(store, lens, r, (v) => [
          `The fight begins.${v.rolls ? ` Initiative: ${v.rolls.map((x) => `${x.who.name} ${x.total}`).join(", ")}.` : ""}`,
        ]);
      }),
    ),
).pipe(
  Command.withDescription(
    "Start tracking a fight: turn order given, or rolled with --initiative",
  ),
);

const fightTurn = Command.make(
  "turn",
  {
    note: Flag.String("note").pipe(
      Flag.withDescription("What happened on the turn that ends"),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const r = yield* store.commit((ctx) =>
          decideFightTurn(
            { note: opt(input.note) },
            { config, entities: map },
            ctx,
          ),
        );
        return yield* fightCommitted(store, lens, r, () => []);
      }),
    ),
).pipe(
  Command.withDescription(
    "Pass the turn to the next combatant still in the fight",
  ),
);

const fightJoin = Command.make(
  "join",
  {
    id: Argument.String("id").pipe(Argument.withDescription("Who joins")),
    after: Flag.String("after").pipe(
      Flag.withDescription(
        "Their place in the order: right after this combatant",
      ),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const r = yield* store.commit((ctx) =>
          decideFightJoin(
            { id: input.id, after: opt(input.after) },
            { config, entities: map },
            ctx,
          ),
        );
        return yield* fightCommitted(store, lens, r, (v) => [
          `${v.who?.name ?? "Someone"} joins the fight.`,
        ]);
      }),
    ),
).pipe(
  Command.withDescription("Bring a combatant into the fight (an arrival)"),
);

const fightLeave = Command.make(
  "leave",
  {
    id: Argument.String("id").pipe(Argument.withDescription("Who leaves")),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why: defeated, fled, surrendered"),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const r = yield* store.commit((ctx) =>
          decideFightLeave(
            { id: input.id, reason: opt(input.reason) },
            { config, entities: map },
            ctx,
          ),
        );
        return yield* fightCommitted(store, lens, r, (v) => [
          `${v.who?.name ?? "Someone"} leaves the fight.`,
        ]);
      }),
    ),
).pipe(
  Command.withDescription("Take a combatant out of the fight (defeated, fled)"),
);

const fightEnd = Command.make(
  "end",
  {
    note: Flag.String("note").pipe(
      Flag.withDescription("How it ended"),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const r = yield* store.commit((ctx) =>
          Effect.gen(function* () {
            const { dice } = yield* store.logs;
            const voided = voidedRolls(dice.lines);
            const rolls = dice.lines.flatMap((d) =>
              d.type === "roll"
                ? [
                    {
                      seq: d.seq,
                      check: d.check,
                      band: d.band ?? null,
                      voided: voided.has(d.id),
                    },
                  ]
                : [],
            );
            return decideFightEnd(
              { note: opt(input.note), rolls },
              { config, entities: map },
              ctx,
            );
          }),
        );
        // Once the fight is over, only the end and the tally (playtest finding 11).
        return yield* fightCommitted(
          store,
          lens,
          r,
          (v) => [
            `The fight ends after ${v.round} round(s), ${v.turns} turn(s): ${v.tallyText}.`,
          ],
          false,
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "End the fight and report a tally of the checks rolled in it",
  ),
);

const fight = Command.make("fight", {}, () =>
  guarded(false, (view) =>
    Effect.gen(function* () {
      const { store, lens } = yield* view;
      const st = yield* store.state;
      const engine = parseEngine(st) ?? defaultEngine;
      if (!engine.fight)
        return yield* bardoError(
          "NO_FIGHT",
          undefined,
          "Start one with bardo fight start <ids...>.",
        );
      const { map } = yield* store.entities;
      const data = fightFor(lens, map, {
        action: "status",
        ...fightStatus(engine.fight),
      });
      return {
        command: "fight",
        revision: st.revision,
        data,
        text: (v) => fightLines(v).join("\n"),
      } satisfies Shown<FightShown>;
    }),
  ),
).pipe(
  Command.withDescription(
    "Track a fight: start, turn, join, leave, end; alone it shows the fight",
  ),
  Command.withSubcommands([
    fightStart,
    fightTurn,
    fightJoin,
    fightLeave,
    fightEnd,
  ]),
);

// ---- counter and condition ---------------------------------------------------------------
const entityArg = Argument.String("id").pipe(
  Argument.withDescription("The character, NPC, place or thing"),
);

const counter = Command.make(
  "counter",
  {
    id: entityArg,
    name: Argument.String("name").pipe(
      Argument.withDescription("The counter: hp, stress, ammo, torches"),
    ),
    change: Argument.String("change").pipe(
      Argument.withDescription("+n, -n or =n"),
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why it changes (the rule or the event)"),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const entity = yield* store.entity(input.id);
        const r = yield* store.commit((ctx) =>
          decideCounter(
            {
              id: input.id,
              name: input.name,
              change: input.change,
              reason: opt(input.reason),
            },
            { entity },
            ctx,
          ),
        );
        const o = r.plan.output as {
          id: string;
          counter: string;
          before: number | null;
          after: number;
          delta: number;
          atOrBelowZero: boolean;
          secret: boolean;
        };
        const who = lens.display(o.id);
        // A counter that is also under secret: shows no value at all (review m2 F5). Whether
        // it reached 0 is unknown to the party, null: never the string [hidden], which would
        // read as a yes (review m2 r2 R7).
        const values: {
          before?: Hidden;
          after?: Hidden;
          delta?: Hidden;
          atOrBelowZero?: null;
        } = o.secret
          ? {
              before: HIDDEN,
              after: HIDDEN,
              delta: HIDDEN,
              atOrBelowZero: null,
            }
          : {};
        const data = { ...o, ...values, id: who.id, name: who.name };
        return {
          command: r.plan.command,
          revision: r.seq,
          data,
          warnings: r.plan.warnings,
          text: (d) =>
            `${d.name}: ${d.counter} ${d.before ?? "unset"} -> ${d.after}${d.secret ? ` (a secret counter: its value is not shown; bardo scene --gm --as ${input.id} shows it, never to the player)` : d.atOrBelowZero === true ? " (0 or below: apply what the rules say)" : ""}.`,
        } satisfies Shown<typeof data>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Change a counter (hp, stress, ammo): +n, -n or =n; reports when it reaches 0 or below",
  ),
);

const condition = Command.make(
  "condition",
  {
    id: entityArg,
    op: Argument.Literals("op", ["add", "remove"] as const).pipe(
      Argument.withDescription("add or remove"),
    ),
    name: Argument.String("name").pipe(
      Argument.withDescription("The condition: prone, frightened, on-fire"),
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const entity = yield* store.entity(input.id);
        const li = { id: input.id, op: input.op, name: input.name };
        const probe = decideCondition(
          li,
          { entity },
          { seq: 0, ts: "", today: "", minute: 0 },
        );
        if (isRefusal(probe)) return yield* fromRefusal(probe);
        const who = lens.display(input.id);
        type Out = {
          condition: string;
          conditions: string[];
          id?: string;
          name: string;
        };
        if ("noop" in probe) {
          const st = yield* store.state;
          return {
            command: "condition",
            revision: st.revision,
            data: {
              ...(probe.output as Out),
              id: who.id,
              name: who.name,
            } as Out,
            text: (d) =>
              `Nothing changed: ${d.name} ${input.op === "add" ? "already has" : "does not have"} ${d.condition}.`,
          } satisfies Shown<Out>;
        }
        const r = yield* store.commit((ctx) => {
          const d = decideCondition(li, { entity }, ctx);
          return "noop" in d
            ? refuse("INTERNAL", "condition changed under the lock")
            : d;
        });
        return {
          command: r.plan.command,
          revision: r.seq,
          data: {
            ...(r.plan.output as Out),
            id: who.id,
            name: who.name,
          } as Out,
          warnings: r.plan.warnings,
          text: (d) =>
            `${d.name} ${input.op === "add" ? "is now" : "is no longer"} ${d.condition}. Conditions: ${d.conditions.join(", ") || "none"}.`,
        } satisfies Shown<Out>;
      }),
    ),
).pipe(
  Command.withDescription("Add or remove a condition (prone, frightened)"),
);

// ---- check -----------------------------------------------------------------------------
const loadCheckInput = (store: Store) =>
  Effect.gen(function* () {
    const configText = yield* store.read("bardo.json");
    const files: CheckInput["files"][number][] = [];
    for (const folder of TRACKED_FOLDERS)
      for (const name of yield* store.listMarkdown(folder)) {
        const rel = `${folder}/${name}`;
        const text = yield* store.read(rel);
        if (text !== null)
          files.push({ path: rel, text, hash: sha256Hex(text) });
      }
    if (configText !== null)
      files.push({
        path: "bardo.json",
        text: configText,
        hash: sha256Hex(configText),
      });
    const { events, dice } = yield* store.logs;
    const packText = yield* store.read(PACK_PATH);
    return { configText, files, events, dice, packText } satisfies CheckInput;
  });

const reportLines = (
  report: Pick<
    ReturnType<typeof checkCampaign>,
    "errors" | "warnings" | "counts"
  >,
) => [
  `check: ${report.errors.length} error(s), ${report.warnings.length} warning(s). ${Object.entries(
    report.counts,
  )
    .map(([k, v]) => `${k} ${v}`)
    .join(", ")}`,
  ...report.errors.map(
    (e) => `error ${e.code}: ${e.message}${e.path ? ` (${e.path})` : ""}`,
  ),
  ...report.warnings.map(
    (w) => `warning ${w.code}: ${w.message}${w.path ? ` (${w.path})` : ""}`,
  ),
];

/**
 * check --fix: repairs a torn last log line, records a repair event, removes takeover guards
 * whose takers are gone, then checks.
 */
const fixLogs = Effect.gen(function* () {
  const store = yield* open;
  const damage = yield* store.logDamage;
  let repaired: { path: string; line: number; archive: string }[] = [];
  let revision = (yield* store.state).revision;
  if (damage.length) {
    const r = yield* store.commit(
      () =>
        plan({
          command: "repair",
          summary: `Repaired the torn last line of ${repaired.map((d) => d.path).join(" and ")}`,
          data: { repaired },
          undoable: false,
          output: null,
        }),
      (token) =>
        store.repairLogs(token).pipe(
          Effect.tap((done) =>
            Effect.sync(() => {
              repaired = done;
            }),
          ),
          Effect.asVoid,
        ),
    );
    revision = r.seq;
  }
  const cleared = yield* store.clearGuards;
  const report = checkCampaign(yield* loadCheckInput(store));
  type Fixed = Pick<typeof report, "errors" | "warnings" | "counts"> & {
    repaired: typeof repaired;
    cleared: typeof cleared;
  };
  const lines = (d: Fixed) => [
    ...(d.repaired.length
      ? d.repaired.map(
          (x) =>
            `Repaired line ${x.line} of ${x.path}; the damaged bytes are in ${x.archive}.`,
        )
      : ["Nothing to repair."]),
    ...(d.cleared.length
      ? [
          `Removed ${d.cleared.length} leftover lock guard(s) whose command is gone.`,
        ]
      : []),
    ...reportLines(d),
  ];
  return {
    command: "check",
    revision,
    data: {
      errors: report.errors,
      warnings: report.warnings,
      counts: report.counts,
      repaired,
      cleared,
    },
    warnings: [],
    text: "",
    render: (d) => lines(d as Fixed).join("\n"),
    // Like a plain check: errors that remain exit 2 (review r5 P2).
    ...(report.errors.length > 0 ? { exitCode: 2 } : {}),
  } satisfies Success;
});

const check = Command.make(
  "check",
  {
    accept: Flag.Boolean("accept").pipe(
      Flag.withDescription("Adopt hand edits once there are no errors"),
      Flag.withDefault(false),
    ),
    fix: Flag.Boolean("fix").pipe(
      Flag.withDescription(
        "Repair a torn last line of the event or dice log (the bytes are kept in .bardo/damaged/)",
      ),
      Flag.withDefault(false),
    ),
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription(
        "GM repair view: real file paths and names (never show it to the player)",
      ),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        // check --gm is the GM's repair view: real paths and names, marked like any --gm
        // output (review m2 r3 F6).
        const gmView = (s: Success): Success => {
          if (!input.gm) return s;
          const { render } = s;
          return {
            ...s,
            data: { ...(s.data as object), view: "gm" },
            text: gmMark("gm", s.text),
            ...(render ? { render: (d) => gmMark("gm", render(d)) } : {}),
          };
        };
        if (input.fix && input.accept)
          return yield* bardoError(
            "USAGE",
            "Run check --fix and check --accept one at a time.",
          );
        if (input.fix) return gmView(yield* fixLogs);
        // A plain check changes nothing, so it does not replay a journal a crash left: it
        // reports it with everything else. --accept changes the campaign, so it replays first.
        const store = yield* openWith(input.accept);
        const pending = input.accept ? null : yield* store.journalIssue;
        const found = checkCampaign(yield* loadCheckInput(store));
        const report = pending
          ? { ...found, errors: [pending, ...found.errors] }
          : found;
        const lines = reportLines(report);
        const data = {
          errors: report.errors,
          warnings: report.warnings,
          counts: report.counts,
        };
        if (pending) {
          const shown = gmView({
            command: "check",
            revision: 0,
            data,
            warnings: [],
            text: lines.join("\n"),
          });
          return yield* new BardoError({
            code: "PENDING_RECOVERY",
            message: ERROR_CODES.PENDING_RECOVERY[1],
            hint: pending.message,
            report: { command: "check", data: shown.data, text: shown.text },
          });
        }
        if (!input.accept) {
          const st = yield* store.state;
          return gmView({
            command: "check",
            revision: st.revision,
            data,
            warnings: [],
            text: "",
            render: (d) => reportLines(d as typeof data).join("\n"),
            // Errors exit 2 (warnings alone exit 0), so agents can rely on the exit code.
            ...(report.errors.length > 0 ? { exitCode: 2 } : {}),
          } satisfies Success);
        }
        const r = yield* store.commit((ctx) => decideAccept(report, ctx));
        return gmView({
          command: "check",
          revision: r.seq,
          data: { ...data, accepted: report.handEdits.map((h) => h.path) },
          warnings: [],
          text: "",
          render: (d) =>
            `${reportLines(d as typeof data).join("\n")}\nAccepted ${(d as { accepted: string[] }).accepted.length} hand-edited file(s).`,
        } satisfies Success);
      }),
      { tolerant: true, gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "Check the campaign; --accept adopts hand edits; --gm shows real paths for repairs",
  ),
);

// ---- history ---------------------------------------------------------------------------
const history = Command.make(
  "history",
  {
    limit: Flag.Int("limit").pipe(
      Flag.withAlias("n"),
      Flag.withDescription("How many entries (default 20)"),
      Flag.withDefault(20),
    ),
    rolls: Flag.Boolean("rolls").pipe(
      Flag.withDescription("List rolls instead of events"),
      Flag.withDefault(false),
    ),
    as: asFlag,
    gm: gmFlag,
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const spec = yield* viewSpec(input);
        const store = yield* open;
        const { events, dice } = yield* store.logs;
        const st = yield* store.state;
        const limit = Math.max(1, Math.min(input.limit, 1000));
        // The GM view needs no entities; a player view cannot be redacted without them.
        const lens =
          spec.kind === "gm"
            ? makeLens(spec, {
                config: yield* store.config,
                entities: new Map(),
                claims: [],
              })
            : yield* Effect.flatMap(lensWorld(store, spec), (w) => {
                const refused = viewRefusal(spec, {
                  config: w.config,
                  entities: w.map,
                });
                if (refused) return fromRefusal(refused);
                return Effect.succeed(
                  makeLens(spec, {
                    config: w.config,
                    entities: w.map,
                    claims: w.claims,
                    retired: w.retired,
                  }),
                );
              });
        const { data: v, warnings: flagged } = historyView(
          events.lines,
          dice.lines,
          { limit, rolls: input.rolls, lens },
        );
        type HistoryData = typeof v;
        const bodyOf = (v: HistoryData) =>
          "rolls" in v
            ? v.rolls
                .map(
                  (r) =>
                    `${r.id} ${r.who ?? "GM"} ${r.expr} = ${r.total}${r.reason ? ` (${r.reason})` : " (no reason)"}${r.voided ? " [voided]" : ""}${r.rerollOf ? ` [re-roll of ${r.rerollOf}]` : ""}`,
                )
                .join("\n") || "No rolls yet."
            : v.events
                .map(
                  (e) =>
                    `${e.seq} ${e.command}: ${e.summary}${e.undone ? " [undone]" : ""}${e.rerollOf ? ` [REROLL of ${e.rerollOf}]` : ""}`,
                )
                .join("\n") || "No events yet.";
        // A line that does not parse is reported, never silently left out.
        const badLines = (
          bad: readonly number[],
          path: string,
          what: string,
        ) =>
          bad.length
            ? [
                {
                  code: "BAD_LOG",
                  message: `Line(s) ${bad.join(", ")} of the ${what} log do not parse and are not shown. Run bardo check (check --fix repairs a torn last line).`,
                  path,
                },
              ]
            : [];
        const warnings = [
          ...flagged,
          ...badLines(events.bad, ".bardo/events.jsonl", "event"),
          ...badLines(dice.bad, ".bardo/dice.jsonl", "dice"),
        ];
        return {
          command: "history",
          revision: st.revision,
          data: v,
          warnings,
          text: "",
          render: (d) => gmMark(v.view, bodyOf(d as HistoryData)),
        } satisfies Success;
      }),
      { gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "Show what happened, newest last, as the party knows it; --as <character>, --gm; --rolls lists the dice log",
  ),
);

// ---- undo ------------------------------------------------------------------------------
/**
 * A file undo restored, as the party may see it: an entity file by the entity's display name,
 * a knowledge file by its holder's, with the path only when it gives nothing away; any other
 * file (bardo.json, a session log) by its path. Without a lens nothing is named.
 */
function restoredFile(
  path: string,
  lens: Lens | null,
  entities: ReadonlyMap<string, Entity>,
  prior: string | null,
): { name: string; id?: string; path?: string } {
  if (lens === null) return { name: "a file" };
  if (path.startsWith("knowledge/")) {
    const s = lens.display(path.slice("knowledge/".length, -".md".length));
    const name = `knowledge of ${s.name}`;
    return s.id === undefined ? { name } : { name, id: s.id, path };
  }
  const folder = path.split("/")[0] ?? "";
  if (!ENTITY_FOLDERS.includes(folder)) return { name: path, path };
  const now = [...entities.values()].find((e) => e.path === path)?.header;
  let header = now;
  if (!header && prior !== null)
    try {
      header = parseEntityFile(prior).header ?? undefined;
    } catch {
      header = undefined;
    }
  if (!header) return { name: "an entity file" };
  const s = lens.display(header.id, header);
  return s.id === undefined ? { name: s.name } : { ...s, path };
}

const undo = Command.make("undo", {}, () =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      // Everything is read under the lock: undo must see the latest log.
      // The files as they were before the undo, to name an entity the undo removes.
      const prior = new Map<string, string | null>();
      const r = yield* store.commit((ctx) =>
        Effect.gen(function* () {
          const { events } = yield* store.logs;
          const target = undoTarget(events.lines);
          const blob = target ? yield* store.undoBlob(target.seq) : null;
          const hashes = new Map<string, string | null>();
          for (const f of blob?.files ?? []) {
            const text = yield* store.read(f.path);
            prior.set(f.path, text);
            hashes.set(f.path, text === null ? null : sha256Hex(text));
          }
          return decideUndo(
            {
              events: events.lines,
              blob: () => blob,
              currentHash: (p) => hashes.get(p) ?? null,
            },
            ctx,
          );
        }),
      );
      const o = r.plan.output as {
        undid: number;
        command: string;
        summary: string;
        files: string[];
        voided: string[];
      };
      // The player may read this output: the undone event's summary is shown only as the
      // party view would show it (hidden when that view does not show the event at all).
      // The restored files are named the same way: a path holds an id, and an id can give a
      // hidden name away (review r3 F5).
      const { events } = yield* store.logs;
      const bySeq = new Map(events.lines.map((e) => [e.seq, e]));
      const target = bySeq.get(o.undid);
      const view = yield* Effect.result(lensWorld(store, { kind: "party" }));
      const w = view._tag === "Success" ? view.success : null;
      const lens = w
        ? makeLens(
            { kind: "party" },
            {
              config: w.config,
              entities: w.map,
              claims: w.claims,
              retired: w.retired,
            },
          )
        : null;
      const shown = lens && target ? eventFor(lens, target, bySeq) : null;
      const restored = o.files.map((path) =>
        restoredFile(path, lens, w?.map ?? new Map(), prior.get(path) ?? null),
      );
      const data = {
        ...o,
        files: restored,
        summary: shown,
        hidden: shown === null,
      };
      return {
        ...committed(r, ""),
        data,
        render: (v) => {
          const d = v as typeof data;
          return `Undid event ${d.undid} (${d.command}${d.summary === null ? ", hidden from the party" : `: ${d.summary}`}).${d.files.length ? ` Restored: ${d.files.map((f) => f.name).join(", ")}.` : ""}${d.voided.length ? ` Voided: ${d.voided.join(", ")}.` : ""}`;
        },
      };
    }),
  ),
).pipe(
  Command.withDescription(
    "Undo the latest event: its files, the clock, the fight and the schedule (its rolls stay in the log, voided)",
  ),
);

// ---- world --------------------------------------------------------------------------------
/** What bardo world shows: the party's view, or with --gm the full report, marked. */
const worldShow = (gm: boolean) =>
  guarded(gm, (view) =>
    Effect.gen(function* () {
      const { store, lens } = yield* view;
      const config = yield* store.config;
      const { map } = yield* store.entities;
      const w = yield* worldOf(store, { history: gm, view: true });
      const st = yield* store.state;
      const clock = (parseEngine(st) ?? defaultEngine).clock;
      const calendar = w.world.calendar;
      const date = {
        clock: clockView(clock, calendar),
        ...dateFacts(w.world, clock),
      };
      const viewName = gm ? "gm" : "party";
      if (w.world.seed === null || w.broken) {
        const data = { view: viewName, world: false, date };
        return anyShown({
          command: "world",
          revision: st.revision,
          data,
          warnings: w.warnings,
          text: (d) =>
            `It is ${d.date.clock.text}. This campaign has no generated world${w.broken ? " that reads" : ""} (bardo world seed makes one, only when the player wants it).`,
        } satisfies Shown<typeof data>);
      }
      const standing = standingAt(map, calendar, clock);
      const here = placesOf(config.party, standing);
      const places = worldLinesAt(w, standing, here, clock, lens);
      // Offscreen news reaches the party only from places it has been (a move or travel a
      // member witnessed) or stands at now.
      const visited = visitedPlaces(
        (yield* store.logs).events.lines,
        config.party,
      );
      for (const p of here) visited.add(p);
      // The sign text says what happened; the event's kind stays in the GM's report.
      const news = offscreenAt(w.world, clock, visited).map((e) => ({
        place: lens.display(e.place),
        text: e.text,
        good: e.good,
        window: e.window,
      }));
      if (!gm) {
        const data = { view: "party", world: true, date, places, events: news };
        return anyShown({
          command: "world",
          revision: st.revision,
          data,
          warnings: w.warnings,
          text: (d) =>
            [
              `It is ${d.date.clock.text}.${d.date.moon ? ` The moon: ${d.date.moon}.` : ""}${d.date.nextFestival ? ` Next festival: ${d.date.nextFestival.name}, in ${d.date.nextFestival.daysUntil} day(s).` : ""}`,
              ...d.places.map(worldLineText),
              ...(d.events.length
                ? [
                    "Recent news from places the party has been:",
                    ...d.events.map((e) => `- ${e.place.name}: ${e.text}`),
                  ]
                : []),
            ].join("\n"),
        } satisfies Shown<typeof data>);
      }
      const report = gmReport(w.world, map, here, clock);
      const nameOf = (id: string | null) =>
        id === null
          ? null
          : (map.get(id)?.header.name ??
            w.world.geography?.places.find((p) => p.id === id)?.name ??
            id);
      const data = {
        view: "gm",
        world: true,
        date,
        places,
        ...report,
        npcs: report.npcs.map((n) => ({
          ...n,
          name: nameOf(n.id),
        })),
      };
      return anyShown({
        command: "world",
        revision: st.revision,
        data,
        warnings: w.warnings,
        text: (d) =>
          [
            `It is ${d.date.clock.text}.${d.date.season ? ` Season: ${d.date.season}.` : ""}${d.date.moon ? ` Moon: ${d.date.moon}.` : ""}${d.date.festival ? ` Festival: ${d.date.festival}.` : ""}${d.date.nextFestival ? ` Next festival: ${d.date.nextFestival.name} in ${d.date.nextFestival.daysUntil} day(s).` : ""}`,
            ...d.places.map(worldLineText),
            "",
            "Regions:",
            ...d.regions.flatMap((r) => [
              `- ${r.name} [${r.id}] (${r.terrain})`,
              ...r.places.map(
                (p) =>
                  `  - ${p.name} [${p.id}]: ${p.kind}, ${p.terrain}${p.subregion ? `, in ${p.subregion}` : ""}`,
              ),
            ]),
            "Routes:",
            ...d.routes.map(
              (r) =>
                `- ${nameOf(r.a)} - ${nameOf(r.b)}: ${r.mode}, ${r.crossing}, ${r.minutes} min`,
            ),
            "History:",
            ...d.history.flatMap((e) => [
              `- ${e.era}:`,
              ...e.events.map(
                (x) =>
                  `  - year ${x.year}: ${nameOf(x.settlement)} ${x.kind}${x.other ? ` (with ${nameOf(x.other)})` : ""}`,
              ),
            ]),
            "Markets:",
            ...d.markets.map(
              (m) =>
                `- ${nameOf(m.settlement)} (size ${m.size}): makes ${m.produces.join(", ")}; needs ${m.needs.join(", ") || "nothing"}; prices ${m.prices.map((p) => `${p.good} ${p.price}`).join(", ")}`,
            ),
            "Forecast here:",
            ...d.forecast.map(
              (f) => `- day ${f.day}: ${f.weather?.text ?? "unknown"}`,
            ),
            "Offscreen events:",
            ...d.events.map((e) => `- ${nameOf(e.place)}: ${e.text}`),
            "NPCs:",
            ...d.npcs.map(
              (n) =>
                `- ${n.name} [${n.id}]: ${n.now === null ? "nowhere" : nameOf(n.now)}${n.routine ? (n.pinned ? " (pinned; routine paused)" : " (by routine)") : ""}`,
            ),
          ].join("\n"),
      } satisfies Shown<typeof data>);
    }),
  );

const worldSeed = Command.make(
  "seed",
  {
    regions: Flag.Int("regions").pipe(
      Flag.withDescription(
        "How many regions the world has (default: the ones there are, else 1)",
      ),
      Flag.optional,
    ),
    seed: Flag.String("seed").pipe(
      Flag.withDescription(
        "The world seed, as hex (default: the one in bardo.json, else a random one)",
      ),
      Flag.optional,
    ),
    join: many(
      "join",
      "A hand-made place to link by road to a generated settlement (repeatable)",
    ),
    routines: Flag.Boolean("routines").pipe(
      Flag.withDescription(
        "Also give every NPC without a routine a generated one",
      ),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store } = yield* view;
        const config = yield* store.config;
        const { map, paths } = yield* store.entities;
        const w = yield* worldOf(store);
        if (w.broken)
          return yield* bardoError(
            "BAD_FILE",
            "A world file does not read, and world seed never writes over one.",
            "Run bardo check and fix it first.",
          );
        const fresh = randomBytes(16).toString("hex");
        const decide = () =>
          decideWorldSeed(
            {
              seed: opt(input.seed),
              fresh,
              regions: opt(input.regions),
              joins: splitList(input.join),
              routines: input.routines,
            },
            {
              config,
              entities: map,
              paths,
              pack: w.world.pack,
              packExists: w.packExists,
              calendar: w.world.calendar,
              calendarExists: w.calendarExists,
              geography: w.world.geography,
              history: w.world.history,
              markets: w.world.markets,
            },
          );
        const first = decide();
        if (isRefusal(first)) return yield* fromRefusal(first);
        type Out = {
          action: string;
          regions: number;
          places: number;
          files: number;
          joined: number;
          routines: number;
          skipped: number;
        };
        const text = (d: Out) =>
          d.files === 0
            ? "Nothing to fill: the world already holds everything this seed makes."
            : `World seeded: ${d.regions} region(s), ${d.places} new place(s)${d.joined ? `, ${d.joined} road(s) to your places` : ""}${d.routines ? `, ${d.routines} routine(s)` : ""}${d.skipped ? ` (${d.skipped} NPC(s) skipped: no place with exits)` : ""}; ${d.files} file(s) written. bardo world --gm lists it (never show that to the player).`;
        if (first.changes.length === 0) {
          const st = yield* store.state;
          return {
            command: "world",
            revision: st.revision,
            data: first.output as Out,
            text,
          } satisfies Shown<Out>;
        }
        const r = yield* store.commit(() => decide());
        return {
          command: r.plan.command,
          revision: r.seq,
          data: r.plan.output as Out,
          warnings: r.plan.warnings,
          text,
        } satisfies Shown<Out>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Fill the world's blanks from its seed: places, routes, history, markets (only when the player wants a generated world)",
  ),
);

const worldPackUse = Command.make(
  "use",
  {
    name: Argument.String("name").pipe(
      Argument.withDescription("A built-in pack: default or neutral"),
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store } = yield* view;
        const world = {
          packText: yield* store.read(PACK_PATH),
          marketsText: yield* store.read(MARKETS_PATH),
          geographyText: yield* store.read(GEOGRAPHY_PATH),
        };
        const r = yield* store.commit(() => decidePackUse(input.name, world));
        type Out = {
          pack: string;
          path: string;
          kept: { goods: string[]; terrains: string[] };
        };
        return {
          command: r.plan.command,
          revision: r.seq,
          data: r.plan.output as Out,
          text: (d) => {
            const kept = [...d.kept.goods, ...d.kept.terrains];
            return `The world pack is now ${d.pack} (${d.path})${kept.length ? `; it keeps ${kept.join(", ")}, which the seeded world already uses (its files keep their words)` : ""}. Adapt its words to the campaign's genre before seeding more.`;
          },
        } satisfies Shown<Out>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Copy a built-in world pack (default or neutral) into rules/world/pack.json",
  ),
);
const worldPack = Command.make("pack", {}, () =>
  run(Effect.fail(bardoError("USAGE", "Use bardo world pack use <name>."))),
).pipe(
  Command.withDescription("The world's vocabulary: rules/world/pack.json"),
  Command.withSubcommands([worldPackUse]),
);

const worldRoutine = Command.make(
  "routine",
  {
    npc: Argument.String("npc").pipe(Argument.withDescription("The NPC's id")),
    home: Flag.String("home").pipe(
      Flag.withDescription(
        "Where the NPC is when no slot applies (when this is no place: its at:)",
      ),
      Flag.optional,
    ),
    slot: many(
      "slot",
      'A part of the day: "08:00-18:00 <place> [Weekday, Weekday]" (repeatable)',
    ),
    resume: Flag.Boolean("resume").pipe(
      Flag.withDescription(
        "Clear pinned: the NPC keeps to its routine again (bardo move pins it)",
      ),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const r = yield* store.commit(() =>
          decideRoutine(
            {
              npc: input.npc,
              home: opt(input.home),
              slots: input.slot,
              resume: input.resume,
            },
            { entities: map, calendar },
          ),
        );
        const o = r.plan.output as {
          action: string;
          npc: string;
          home?: string;
          slots?: string[];
          pinned: boolean;
        };
        const data = {
          action: o.action,
          npc: lens.display(o.npc),
          ...(o.home ? { home: lens.display(o.home) } : {}),
          ...(o.slots ? { slots: o.slots } : {}),
          pinned: o.pinned,
        };
        return {
          command: r.plan.command,
          revision: r.seq,
          data,
          text: (d) =>
            d.action === "resume"
              ? `${d.npc.name} keeps to their routine again.`
              : `Routine set for ${d.npc.name}: home ${d.home?.name}${d.slots?.length ? `; ${d.slots.join("; ")}` : ""}.${d.pinned ? " They are pinned where they are until bardo world routine --resume." : ""}`,
        } satisfies Shown<typeof data>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Give an NPC a daily routine (--home, --slot), or --resume it after a move pinned them. In a slot the NPC is at the slot's place; outside every slot it is at its home (else its at:); pinned (set by bardo move) keeps it at its at:",
  ),
);

const world = Command.make("world", { gm: gmFlag }, (input) =>
  worldShow(input.gm),
).pipe(
  Command.withDescription(
    "The world here and now: weather, festival, prices, news; --gm the full report",
  ),
  Command.withSubcommands([worldSeed, worldPack, worldRoutine]),
);

export const command = bardo.pipe(
  Command.withSubcommands([
    init,
    add,
    scene,
    roll,
    rules,
    time,
    move,
    travel,
    fight,
    counter,
    condition,
    record,
    learn,
    check,
    history,
    undo,
    world,
  ]),
);
