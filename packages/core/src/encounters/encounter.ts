import type { Plan, RollDraft } from "../commands/plan.ts";
import { engineOf } from "../commands/plan.ts";
import { believedFacts, type Seen } from "../commands/set.ts";
import { rollIdFor } from "../commands/stats.ts";
import {
  decideTableRoll,
  type PickView,
  pickView,
  readTables,
  type TableFiles,
  type TableRollOutput,
} from "../commands/table.ts";
import { parseExpr, rollExpr } from "../dice/expr.ts";
import { isRefusal, type Refusal, refuse } from "../errors.ts";
import type { Claim } from "../knowledge/knowledge.ts";
import type { Rng } from "../rng.ts";
import { rollTable, tableRollIssue } from "../tables/roll.ts";
import type { Table } from "../tables/table.ts";
import {
  type CalendarDef,
  minutesPerDay,
  seasonAt,
  toDate,
} from "../time/calendar.ts";
import { type ClockView, clockView } from "../time/clock.ts";
import type { SetWeather } from "../travel/skies.ts";
import type { Lens } from "../views/lens.ts";
import { placeOf } from "../world/perception.ts";
import { regionOfPlace, type WorldData, weatherAt } from "../world/view.ts";
import type { CommitContext, Entity } from "../world.ts";
import {
  conditionCount,
  conditionsFit,
  ENCOUNTER_CONDITIONS,
  type EncounterConditions,
  type EncounterSituation,
  timeOfDay,
} from "./conditions.ts";

/** The chance at a check when no table, region or pack sets one. */
export const DEFAULT_ENCOUNTER_CHANCE = 15;
/** Hours between the checks as time passes, when the pack sets none. */
export const DEFAULT_ENCOUNTER_HOURS = 4;
/** The most checks one event makes: a long journey or a long rest still checks a few times. */
export const MAX_ENCOUNTER_CHECKS = 12;
/** The most checks `time advance` makes at one place, spread over the time passed. */
export const MAX_TIME_CHECKS = 6;

/** What an encounter check reads besides the dice: the tables, the world, the people and the clock. */
export interface EncounterWorld {
  readonly files: TableFiles;
  readonly world: WorldData | null;
  readonly entities: ReadonlyMap<string, Entity>;
  readonly calendar: CalendarDef | null;
  /** The weather the GM set (travel/skies.ts), which weatherAt reads before the world's own. */
  readonly weather?: readonly SetWeather[];
}

/** Where and when a place is, as the conditions read it: the world map first, else the place's own open facts. */
export function situationAt(
  place: string,
  minute: number,
  w: EncounterWorld,
): EncounterSituation {
  const geo = w.world?.geography?.places.find((p) => p.id === place);
  const facts = w.entities.get(place)?.header.facts ?? {};
  const fact = (k: string) => {
    const v = facts[k];
    return typeof v === "string" && v.trim() !== ""
      ? v.trim().toLowerCase()
      : null;
  };
  const date = w.calendar ? toDate(w.calendar, minute) : null;
  const season = w.calendar && date ? seasonAt(w.calendar, date) : null;
  const world = w.world && w.world.seed !== null ? w.world : null;
  return {
    terrain: geo?.terrain.toLowerCase() ?? fact("terrain"),
    place: geo?.type ?? geo?.kind ?? null,
    ...(geo?.type !== undefined ? { level: geo.kind } : {}),
    region: (world && regionOfPlace(world, place)) ?? fact("region"),
    time: timeOfDay(minute, minutesPerDay(w.calendar)),
    season: season?.toLowerCase() ?? null,
    weather: world
      ? (weatherAt(world, w.weather, place, minute)?.name.toLowerCase() ?? null)
      : null,
  };
}

/**
 * The places as a view believes their open facts (commands/set.ts believedFacts): what a public
 * encounter roll reads, so a terrain or region set with --gm decides no player-visible roll and is
 * in no refusal a player view reads. The GM's roll reads the truth.
 */
export function placesAsBelieved(
  entities: ReadonlyMap<string, Entity>,
  viewers: readonly string[],
  history: ReadonlyMap<string, readonly Seen[]>,
  claims: readonly Claim[],
): ReadonlyMap<string, Entity> {
  return new Map(
    [...entities].map(([id, e]) =>
      e.header.kind === "place"
        ? [
            id,
            {
              ...e,
              header: {
                ...e.header,
                facts: believedFacts(e, viewers, history, claims),
              },
            },
          ]
        : [id, e],
    ),
  );
}

/** The encounter tables that read, could be rolled, and (unless `gm`) are not GM-only. */
const encounterTables = (files: TableFiles, gm: boolean): Table[] => {
  const tables = readTables(files);
  return [...tables.values()]
    .filter(
      (t): t is Table & { encounter: EncounterConditions } =>
        t.encounter !== undefined &&
        (gm || !t.gm) &&
        tableRollIssue(t.id, 1, (id) => tables.get(id) ?? null) === null,
    )
    .filter((t) => gm || !reachesGm(t, tables))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
};

const reachesGm = (t: Table, tables: ReadonlyMap<string, Table>) => {
  const seen = new Set<string>();
  const walk = (x: Table): boolean =>
    x.entries.some((e) =>
      e.pieces.some((p) => {
        if (p.kind !== "table" || seen.has(p.id)) return false;
        seen.add(p.id);
        const n = tables.get(p.id);
        return n !== undefined && (n.gm || walk(n));
      }),
    );
  return walk(t);
};

/** The table that fits a situation: of those that fit, the one that gives the most conditions, then the first by id. */
export function pickEncounterTable(
  files: TableFiles,
  s: EncounterSituation,
  gm: boolean,
): Table | null {
  let best: Table | null = null;
  for (const t of encounterTables(files, gm)) {
    const c = t.encounter;
    if (!c || !conditionsFit(c, s)) continue;
    if (!best?.encounter || conditionCount(c) > conditionCount(best.encounter))
      best = t;
  }
  return best;
}

/** The chance at a check: the table's own, else its region's in the pack, else the pack's, else the default. */
export function chanceFor(
  t: Table,
  s: EncounterSituation,
  world: WorldData | null,
): number {
  const own = t.encounter?.chance ?? null;
  if (own !== null) return own;
  const enc = world?.seed != null ? world.pack.encounters : undefined;
  const region =
    s.region !== null && enc?.regions && Object.hasOwn(enc.regions, s.region)
      ? enc.regions[s.region]
      : undefined;
  return region ?? enc?.chance ?? DEFAULT_ENCOUNTER_CHANCE;
}

/** The minutes between checks as time passes: the pack's hours, else the default. */
export const checkEvery = (w: EncounterWorld) =>
  ((w.world?.seed != null ? w.world.pack.encounters?.hours : undefined) ??
    DEFAULT_ENCOUNTER_HOURS) *
  (minutesPerDay(w.calendar) / 24);

/** One check to make: at a place, at a minute; off screen when no party character is there. */
export interface EncounterCheck {
  readonly place: string;
  readonly minute: number;
  readonly offscreen: boolean;
}

/** A check as made: the table that fit, its chance, the die, and on a hit the entry it gave. */
export interface EncounterResult {
  readonly place: string;
  readonly minute: number;
  readonly offscreen: boolean;
  readonly table: string;
  readonly chance: number;
  readonly roll: string;
  readonly total: number;
  readonly hit: boolean;
  readonly entry: string | null;
  readonly picks: readonly PickView[];
}

const D100 = (() => {
  const p = parseExpr("1d100");
  if (!p.ok) throw new Error("1d100");
  return p.expr;
})();

/**
 * Makes the checks, in order, as GM-only rolls of the event `seq` numbered from `first`: where
 * no table fits, or its chance is 0, no die is rolled. A hit rolls the table once. Nothing here
 * makes an entity: what the entry says is the GM's to narrate, or to drop.
 */
export function makeChecks(
  checks: readonly EncounterCheck[],
  w: EncounterWorld,
  seq: number,
  first: number,
  rng: Rng,
): {
  readonly rolls: readonly RollDraft[];
  readonly results: readonly EncounterResult[];
} {
  const rolls: RollDraft[] = [];
  const results: EncounterResult[] = [];
  const tables = readTables(w.files);
  for (const c of checks.slice(0, MAX_ENCOUNTER_CHECKS)) {
    const s = situationAt(c.place, c.minute, w);
    const t = pickEncounterTable(w.files, s, true);
    if (!t) continue;
    const chance = chanceFor(t, s, w.world);
    if (chance === 0) continue;
    const r = rollExpr(rng, D100, {});
    const check: RollDraft = {
      id: rollIdFor(seq, first + rolls.length),
      expr: "1d100",
      who: null,
      // where and when it was made: the same check made again is a re-roll, one elsewhere is not
      reason: `encounter check at ${c.place}, minute ${c.minute} (${chance}%)`,
      check: null,
      terms: r.terms,
      total: r.total,
      gm: true,
      table: t.id,
    };
    rolls.push(check);
    const hit = r.total <= chance;
    let picks: readonly PickView[] = [];
    if (hit) {
      const at = first + rolls.length;
      const rolled = rollTable(rng, t.id, 1, {
        lookup: (id) => tables.get(id) ?? null,
        who: null,
        reason: "encounter",
        gm: true,
        rollId: (n) => rollIdFor(seq, at + n),
      });
      if (rolled.ok) {
        rolls.push(...rolled.rolls);
        picks = rolled.picks.map(pickView);
      }
    }
    results.push({
      place: c.place,
      minute: c.minute,
      offscreen: c.offscreen,
      table: t.id,
      chance,
      roll: check.id,
      total: r.total,
      hit,
      entry: picks[0]?.pickText ?? null,
      picks,
    });
  }
  return { rolls, results };
}

/** A travel plan's checks: one at the end of each leg, where it arrives; off screen when no party character travels. */
export function legChecks(
  data: Readonly<Record<string, unknown>>,
  party: readonly string[],
): EncounterCheck[] {
  const movers = Array.isArray(data.movers) ? data.movers : [];
  const offscreen = !movers.some(
    (m) => typeof m === "string" && party.includes(m),
  );
  const legs = Array.isArray(data.legs) ? data.legs : [];
  return legs.flatMap((l) =>
    l &&
    typeof l === "object" &&
    typeof l.to === "string" &&
    typeof l.reach === "number"
      ? [{ place: l.to, minute: l.reach, offscreen }]
      : [],
  );
}

/**
 * Time passing from `from` to `to`: a check at each place a party character stands, at every
 * mark of `every` minutes on the clock in between (so short advances still meet the marks), at
 * most MAX_TIME_CHECKS spread over the span.
 */
export function timeChecks(
  from: number,
  to: number,
  every: number,
  w: EncounterWorld,
  party: readonly string[],
): EncounterCheck[] {
  if (every <= 0 || to <= from) return [];
  // the marks are worked out, not listed, so a long jump's checks spread over all of it
  const first = Math.floor(from / every) * every + every;
  const count = first > to ? 0 : Math.floor((to - first) / every) + 1;
  const kept = Array.from(
    { length: Math.min(count, MAX_TIME_CHECKS) },
    (_, i) =>
      first +
      every *
        (count <= MAX_TIME_CHECKS
          ? i
          : Math.round((i * (count - 1)) / (MAX_TIME_CHECKS - 1))),
  );
  const places = [
    ...new Set(
      party.flatMap((id) => {
        const e = w.entities.get(id);
        const at = e ? placeOf(e, w.entities) : null;
        return at ? [at] : [];
      }),
    ),
  ];
  return kept.flatMap((minute) =>
    places.map((place) => ({ place, minute, offscreen: false })),
  );
}

/** What a time-passing event's output gains: the checks it made, for the GM's reply alone. */
export type WithEncounters<O> = O & {
  readonly encounters?: readonly EncounterResult[];
};

/**
 * `p` with its encounter checks made: the dice join its rolls, GM-only, and the results its data
 * and output, which only the GM's reply shows (encounterView). A refusal is as it was.
 * The checks run from the plan as decided (its legs, its span), so the plan itself is unchanged.
 */
export function withEncounters<O>(
  p: Plan<O> | Refusal,
  checksOf: (p: Plan<O>) => readonly EncounterCheck[],
  w: EncounterWorld,
  ctx: CommitContext,
  rng: Rng,
): Plan<WithEncounters<O>> | Refusal {
  if (isRefusal(p)) return p;
  // numbered after the event's own rolls, never after the world's (their own id space)
  const made = makeChecks(
    checksOf(p),
    w,
    ctx.seq,
    p.rolls.filter((r) => r.seeded !== true).length,
    rng,
  );
  if (made.results.length === 0) return p as Plan<WithEncounters<O>>;
  return {
    ...p,
    data: {
      ...p.data,
      encounters: made.results.map(({ picks: _, ...r }) => r),
    },
    rolls: [...p.rolls, ...made.rolls],
    output: { ...p.output, encounters: made.results },
  };
}

/** The checks as the GM's reply shows them; nothing in any other view. */
export const encounterView = (
  encounters: readonly EncounterResult[] | undefined,
  lens: Lens,
  calendar: CalendarDef | null,
) =>
  lens.kind === "gm" && encounters?.length
    ? {
        encounters: encounters.map((e) => ({
          place: lens.display(e.place),
          at: clockView(e.minute, calendar),
          offscreen: e.offscreen,
          table: e.table,
          chance: e.chance,
          roll: e.roll,
          total: e.total,
          hit: e.hit,
          entry: e.entry,
        })),
      }
    : {};
export type EncounterView = NonNullable<
  ReturnType<typeof encounterView>["encounters"]
>;

/** What a time-passing output is without its encounter checks: what every view but the GM's reads. */
export const withoutEncounters = <O extends object>(
  o: WithEncounters<O>,
): O => {
  const { encounters: _, ...rest } = o;
  return rest as O;
};

export interface EncounterRollInput {
  readonly at: string | null;
  readonly reason: string | null;
  readonly gm: boolean;
}

export interface EncounterRollOutput extends TableRollOutput {
  readonly encounterAt: string;
  readonly clock: ClockView;
}

/**
 * `bardo encounter roll`: the encounter table that fits the place now, rolled as `table roll` is
 * (one event, table/roll, its dice logged). Without --gm only the tables a player view may show
 * are weighed, so which table fits never depends on a GM-only one.
 */
export function decideEncounterRoll(
  input: EncounterRollInput,
  w: EncounterWorld & { readonly party: readonly string[] },
  ctx: CommitContext,
  rng: Rng,
): Plan<EncounterRollOutput> | Refusal {
  const minute = engineOf(ctx).clock;
  let at = input.at;
  if (at === null) {
    const places = new Set(
      w.party.flatMap((id) => {
        const e = w.entities.get(id);
        const p = e ? placeOf(e, w.entities) : null;
        return p ? [p] : [];
      }),
    );
    if (places.size !== 1)
      return refuse(
        "USAGE",
        places.size === 0
          ? "The party stands at no place: give the place with --at <place>."
          : "The party stands at more than one place: give the place with --at <place>.",
      );
    at = [...places][0] ?? "";
  }
  const place = w.entities.get(at);
  if (place?.header.kind !== "place")
    return refuse("UNKNOWN_ENTITY", `No place has the id “${at}”.`);
  const s = situationAt(at, minute, w);
  const t = pickEncounterTable(w.files, s, input.gm);
  if (!t)
    return refuse(
      "NO_ENCOUNTER_TABLE",
      `No encounter table${input.gm ? "" : " a player view may show"} fits there now (${situationText(s)}).`,
      input.gm
        ? "Add one with bardo encounter add, or copy a starter (bardo encounter add <id> --from starter:encounter-road)."
        : "Add one with bardo encounter add, or roll with --gm to weigh the GM-only ones too.",
    );
  const clock = clockView(minute, w.calendar);
  const rolled = decideTableRoll(
    {
      id: t.id,
      count: 1,
      who: null,
      reason: input.reason ?? `encounter, ${clock.text}`,
      gm: input.gm,
    },
    { files: w.files },
    ctx,
    rng,
  );
  if (isRefusal(rolled)) return rolled;
  return {
    ...rolled,
    data: { ...rolled.data, encounter: at },
    output: { ...rolled.output, encounterAt: at, clock },
    // the reason is Bardo's own when none was given, so no ROLL_WITHOUT_REASON
    warnings: rolled.warnings.filter(
      (x) => input.reason !== null || x.code !== "ROLL_WITHOUT_REASON",
    ),
  };
}

/** A situation in words, for a refusal: the conditions it could be matched on. */
export const situationText = (s: EncounterSituation) =>
  ENCOUNTER_CONDITIONS.flatMap((k) =>
    s[k] === null ? [] : [`${k} ${s[k]}`],
  ).join(", ");

/** An encounter table as a list shows it: its conditions and chance. */
export const encounterSummary = (t: Table) => ({
  tableId: t.id,
  tableName: t.name,
  gm: t.gm,
  conditions: Object.fromEntries(
    ENCOUNTER_CONDITIONS.flatMap((k) => {
      const v = t.encounter?.[k];
      return v ? [[k, v]] : [];
    }),
  ),
  chance: t.encounter?.chance ?? null,
});

/** The encounter tables a view may list: GM-only ones for the GM alone. */
export const encounterList = (files: TableFiles, gm: boolean) =>
  [...readTables(files).values()]
    .filter((t) => t.encounter !== undefined && (gm || !t.gm))
    .map(encounterSummary);
