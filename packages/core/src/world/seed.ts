import { type CampaignConfig, serializeConfig } from "../campaign/config.ts";
import { type FileWrite, type Plan, plan } from "../commands/plan.ts";
import {
  type EntityHeader,
  MAX_ENTITIES,
  serializeEntityFile,
} from "../entity/entityFile.ts";
import { type Refusal, refuse } from "../errors.ts";
import { isMember } from "../guards.ts";
import { type CalendarDef, minutesPerDay } from "../time/calendar.ts";
import { CALENDAR_PATH, serializeCalendar } from "../time/calendarFile.ts";
import type { Entity } from "../world.ts";
import { ATLAS_PATH, type AtlasDoc, serializeAtlas } from "./atlas.ts";
import { generateCalendar } from "./calendarGen.ts";
import { campaignIdOf, generateDeepWorld, routeOf } from "./deepWorld.ts";
import { rngFrom, subSeed, type WorldDna } from "./dna.ts";
import { type EconomyProfile, settlementEconomy } from "./economy.ts";
import {
  type Canon,
  EMPTY_CANON,
  expandRegion,
  type Place,
  wayFor,
  withProposal,
} from "./geography.ts";
import { type HistoryEvent, regionHistory } from "./history.ts";
import { joinPlaces, joinRegions } from "./joinRegions.ts";
import { PACK_PATH, serializePack, type WorldPack } from "./pack.ts";
import { DEFAULT_MINUTES_PER_STAGE } from "./reader.ts";
import { generateRoutine, ROLES, type Role } from "./routineGen.ts";
import { routineText } from "./routineText.ts";
import {
  GEOGRAPHY_PATH,
  type GeographyDoc,
  HISTORY_PATH,
  MARKETS_PATH,
  serializeGeography,
  serializeHistory,
  serializeMarkets,
  type WorldPlace,
  type WorldRoute,
  worldRouteKey,
} from "./worldFiles.ts";

export const WORLD_GENERATORS = {
  place: 2,
  route: 1,
  economy: 1,
  history: 1,
  culture: 1,
} as const;
export const MAX_SEED_FILES = 200;
export const MAX_REGIONS = 400;

export const worldDna = (seed: string): WorldDna => ({
  seed,
  generators: { ...WORLD_GENERATORS },
  constraints: {},
});

/** What one seed and pack generate for regions 0..n-1, with campaign ids. */
export interface GeneratedWorld {
  readonly places: readonly WorldPlace[];
  readonly routes: readonly WorldRoute[];
  readonly history: readonly HistoryEvent[];
  readonly markets: readonly EconomyProfile[];
  readonly regions: readonly {
    readonly id: string;
    readonly first: string | null;
  }[];
}

const campaignId = (p: Place, taken: Set<string>) =>
  campaignIdOf(p.name, p.id, taken, p.kind);

export function generateWorld(
  seed: string,
  regions: number,
  pack: WorldPack,
): GeneratedWorld {
  const dna = worldDna(seed);
  const taken = new Set<string>();
  const ids = new Map<string, string>();
  const id = (internal: string) => ids.get(internal) ?? internal;
  const places: WorldPlace[] = [];
  const routes: WorldRoute[] = [];
  const history: HistoryEvent[] = [];
  const markets: EconomyProfile[] = [];
  const out: { id: string; first: string | null }[] = [];
  let canon: Canon = EMPTY_CANON;
  let previous: string | null = null;
  for (let o = 0; o < regions; o++) {
    const p = expandRegion(dna, EMPTY_CANON, o, pack);
    for (const x of p.places) ids.set(x.id, campaignId(x, taken));
    for (const x of p.places)
      places.push({
        id: id(x.id),
        kind: x.kind,
        ...(x.type === undefined ? {} : { type: x.type }),
        parent: x.parent === null ? null : id(x.parent),
        terrain: x.terrain,
        name: x.name,
      });
    for (const l of p.links) routes.push(routeOf(l, id));
    const regionCanon: Canon = {
      places: Object.fromEntries(p.places.map((x) => [x.id, x])),
      links: {},
      noLink: [],
    };
    for (const e of regionHistory(dna, regionCanon))
      history.push({
        ...e,
        settlementId: id(e.settlementId),
        otherId: e.otherId === null ? null : id(e.otherId),
      });
    for (const x of p.places)
      if (x.kind === "settlement") {
        const m = settlementEconomy(dna, regionCanon, x.id, pack);
        if (m) markets.push({ ...m.record, settlementId: id(x.id) });
      }
    canon = withProposal(canon, p);
    const region = p.places.find((x) => x.kind === "region");
    if (!region) continue;
    if (previous !== null) {
      const j = joinRegions(canon, previous, region.id, wayFor(pack, "join"));
      if (j.ok) {
        routes.push(routeOf(j.link, id));
        canon = { ...canon, links: { ...canon.links, [j.link.id]: j.link } };
      }
    }
    const first =
      p.places
        .filter((x) => x.kind === "settlement")
        .map((x) => x.id)
        .sort()[0] ?? null;
    out.push({ id: id(region.id), first: first === null ? null : id(first) });
    previous = region.id;
  }
  return { places, routes, history, markets, regions: out };
}

export interface SeedState {
  readonly config: CampaignConfig;
  readonly entities: ReadonlyMap<string, Entity>;
  readonly paths: ReadonlySet<string>;
  readonly pack: WorldPack;
  readonly packExists: boolean;
  readonly calendar: CalendarDef | null;
  readonly calendarExists: boolean;
  readonly geography: GeographyDoc | null;
  readonly history: readonly HistoryEvent[] | null;
  readonly markets: readonly EconomyProfile[] | null;
  /** The progress clocks' ids: a place never takes one (review m11 P2-4). */
  readonly clocks?: readonly string[];
  /** rules/world/atlas.md, a deep world's (null when absent). */
  readonly atlas?: AtlasDoc | null;
  /** Whether the factions module is on: a deep world's polities are then factions. */
  readonly factions?: boolean;
}

export interface SeedInput {
  readonly seed: string | null;
  readonly fresh: string;
  readonly regions: number | null;
  readonly joins: readonly string[];
  readonly routines: boolean;
}

/** What world seed tells the player: counts only (bardo world --gm lists what was made). */
export interface SeedOutput {
  readonly action: "seed";
  readonly regions: number;
  readonly places: number;
  readonly files: number;
  readonly joined: number;
  /** The kind of way a --join made (the pack's join kind; road for an older world). */
  readonly way: string;
  readonly routines: number;
  readonly skipped: number;
}

const travelled = (r: WorldRoute) =>
  r.mode !== "border" && r.crossing !== "blocked";
const isLeaf = (p: WorldPlace) =>
  p.kind === "settlement" || p.kind === "landmark";
const placePath = (id: string) => `places/${id}.md`;

export function decideWorldSeed(
  input: SeedInput,
  world: SeedState,
): Plan<SeedOutput> | Refusal {
  const conflicts: string[] = [];
  const writes = new Map<string, string>();
  const have = world.config.world?.seed;
  if (input.seed !== null && have !== undefined && input.seed !== have)
    return refuse(
      "WORLD_CONFLICT",
      "bardo.json already holds a different world seed; world seed never replaces it.",
    );
  const seed = have ?? input.seed ?? input.fresh;
  if (!/^[0-9a-f]{8,64}$/.test(seed))
    return refuse("USAGE", "--seed takes 8 to 64 lowercase hex digits.");
  const existingRegions =
    world.geography?.places.filter((p) => p.kind === "region").length ?? 0;
  const n = input.regions ?? Math.max(1, existingRegions);
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_REGIONS)
    return refuse("USAGE", `--regions takes 1 to ${MAX_REGIONS}.`);
  const perStage =
    world.config.world?.minutesPerStage ?? DEFAULT_MINUTES_PER_STAGE;
  // a new seed makes a deep world (version 2); a seeded world keeps the version it was made with
  const version: 1 | 2 =
    have === undefined || world.config.world?.version === 2 ? 2 : 1;
  let calendar = world.calendar;
  if (!world.calendarExists) {
    const c = generateCalendar(seed, 24, world.pack, version);
    if (!c.ok) return refuse("BAD_FILE", "The pack cannot make a calendar.");
    calendar = c.calendar;
    writes.set(CALENDAR_PATH, serializeCalendar(c.calendar));
  }
  const deep =
    version === 2 ? generateDeepWorld(seed, n, world.pack, calendar) : null;
  const gen = deep ?? generateWorld(seed, n, world.pack);
  const savedIds = new Set((world.geography?.places ?? []).map((p) => p.id));
  const piece = (id: string) => id.slice(id.lastIndexOf("-") + 1);
  const savedPieces = new Set([...savedIds].map(piece));
  const remade = gen.places.some(
    (p) => !savedIds.has(p.id) && savedPieces.has(piece(p.id)),
  );
  if (remade)
    return refuse(
      "PACK_IN_USE",
      `This world was seeded with other words than ${PACK_PATH} holds now, so growing it would make its regions again under other names. Nothing was changed.`,
      "Grow it with the pack it was made with (put that pack back), or bardo undo the seed and seed again with this pack. Set the pack before bardo world seed.",
    );

  const saved = new Map((world.geography?.places ?? []).map((p) => [p.id, p]));
  const places = [...(world.geography?.places ?? [])];
  for (const p of gen.places) {
    const s = saved.get(p.id);
    if (!s) places.push(p);
    else if (s.kind !== p.kind || s.parent !== p.parent)
      conflicts.push(`${GEOGRAPHY_PATH}: ${p.id} is recorded differently`);
  }
  const placeOf = new Map(places.map((p) => [p.id, p]));
  const routeKeys = new Set((world.geography?.routes ?? []).map(worldRouteKey));
  const routes = [...(world.geography?.routes ?? [])];
  const added: WorldRoute[] = [];
  const addRoute = (r: WorldRoute) => {
    const k = worldRouteKey(r);
    if (routeKeys.has(k)) return;
    routeKeys.add(k);
    routes.push(r);
    added.push(r);
  };
  for (const r of gen.routes) addRoute(r);

  const satisfied = (to: string) =>
    (world.geography?.routes ?? []).some(
      (r) =>
        (r.a === to && r.b !== to && saved.has(r.b)) ||
        (r.b === to && r.a !== to && saved.has(r.a)),
    );
  const newRegion = gen.regions.find(
    (r) => !saved.has(r.id) && r.first !== null,
  );
  const anchor = (newRegion ?? gen.regions[0])?.first ?? null;
  for (const to of input.joins) {
    const e = world.entities.get(to);
    if (!e) return refuse("UNKNOWN_ENTITY", `No place has the id “${to}”.`);
    if (e.header.kind !== "place")
      return refuse("NOT_A_PLACE", `“${to}” is not a place.`);
    if (satisfied(to)) continue;
    if (anchor === null)
      return refuse("WORLD_CONFLICT", "No generated settlement to join it to.");
    if (anchor === to) continue;
    const link = joinPlaces(
      { links: {} },
      anchor,
      to,
      version === 2 ? wayFor(world.pack, "join") : "road",
    );
    addRoute({
      a: link.a,
      b: link.b,
      mode: link.mode,
      crossing: link.crossing,
      stages: link.stages,
    });
  }

  const factionPaths = new Map<string, string>();
  const headers = new Map<string, { header: EntityHeader; body: string }>();
  const exitsFor = (id: string, rs: readonly WorldRoute[]) =>
    rs
      .filter((r) => travelled(r) && (r.a === id || r.b === id))
      .map((r) => ({
        to: r.a === id ? r.b : r.a,
        minutes: r.stages * perStage,
        ...(version === 2 ? { kind: r.mode } : {}),
      }));
  const isPlaceId = (id: string) => {
    if (world.entities.get(id)?.header.kind === "place") return true;
    const generated = placeOf.get(id);
    return generated !== undefined && isLeaf(generated);
  };
  for (const p of places.filter(isLeaf)) {
    const path = placePath(p.id);
    const e = world.entities.get(p.id);
    if (e) {
      if (e.header.kind !== "place" || e.path !== path)
        conflicts.push(`${p.id} is already used by ${e.path}`);
      else if (!saved.has(p.id))
        conflicts.push(`${path} already exists and is not part of this world`);
      continue;
    }
    if (world.paths.has(path)) {
      conflicts.push(`${path} already exists`);
      continue;
    }
    if (world.clocks?.includes(p.id)) {
      conflicts.push(`${p.id} is a clock's id`);
      continue;
    }
    const exits = exitsFor(p.id, routes)
      .filter((x) => isPlaceId(x.to))
      .sort((a, b) => (a.to < b.to ? -1 : 1));
    headers.set(p.id, {
      header: {
        kind: "place",
        id: p.id,
        name: p.name,
        at: null,
        exits,
        facts: {},
        counters: {},
        conditions: [],
        managed: {},
        secret: {},
        extra: [],
      },
      body: "",
    });
  }
  const mayGrow = (id: string) => saved.has(id) || input.joins.includes(id);
  for (const r of added.filter(travelled))
    for (const [from, to] of [
      [r.a, r.b],
      [r.b, r.a],
    ] as const) {
      const e = world.entities.get(from);
      if (e?.header.kind !== "place" || !isPlaceId(to) || !mayGrow(from))
        continue;
      const cur = headers.get(from) ?? { header: e.header, body: e.body };
      if (cur.header.exits.some((x) => x.to === to)) continue;
      headers.set(from, {
        header: {
          ...cur.header,
          exits: [
            ...cur.header.exits,
            {
              to,
              minutes: r.stages * perStage,
              ...(version === 2 ? { kind: r.mode } : {}),
            },
          ],
        },
        body: cur.body,
      });
    }

  const routines: string[] = [];
  const skipped: string[] = [];
  if (input.routines) {
    const dna: WorldDna = { seed, generators: { routine: 1 }, constraints: {} };
    const npcs = [...world.entities.values()]
      .filter((e) => e.header.kind === "npc" && e.header.routine === undefined)
      .sort((a, b) => (a.header.id < b.header.id ? -1 : 1));
    for (const npc of npcs) {
      const home = npc.header.at;
      const homePlace = home === null ? undefined : world.entities.get(home);
      const exits = (
        headers.get(home ?? "")?.header ?? homePlace?.header
      )?.exits
        .map((x) => x.to)
        .filter((x) => world.entities.get(x)?.header.kind === "place")
        .sort();
      if (homePlace?.header.kind !== "place" || !exits?.length) {
        skipped.push(npc.header.id);
        continue;
      }
      const rng = rngFrom(subSeed(dna, "routine", [npc.header.id, "work"]));
      const work = rng.pick(exits);
      const given = npc.header.facts.role;
      const role: Role = isMember(ROLES, given) ? given : rng.pick(ROLES);
      const r = generateRoutine(
        seed,
        npc.header.id,
        role,
        home as string,
        work,
        {
          minutesPerDay: minutesPerDay(calendar),
          weekdays: calendar?.weekdays.length ?? 7,
        },
      );
      if (!r.ok) {
        skipped.push(npc.header.id);
        continue;
      }
      headers.set(npc.header.id, {
        header: { ...npc.header, routine: routineText(r.routine, calendar) },
        body: npc.body,
      });
      routines.push(npc.header.id);
    }
  }

  if (conflicts.length)
    return refuse(
      "WORLD_CONFLICT",
      `world seed would contradict what is there: ${conflicts.slice(0, 8).join("; ")}${conflicts.length > 8 ? `; and ${conflicts.length - 8} more` : ""}.`,
      "Nothing was changed. Rename or move what is in the way, or seed with another --regions count.",
    );

  const geoChanged =
    places.length !== (world.geography?.places.length ?? -1) ||
    routes.length !== (world.geography?.routes.length ?? -1);
  if (geoChanged || world.geography === null)
    writes.set(GEOGRAPHY_PATH, serializeGeography({ places, routes }));
  const told = new Set((world.history ?? []).map((e) => e.settlementId));
  const toldIds = new Set((world.history ?? []).map((e) => e.id));
  const newEvents = gen.history.filter((e) =>
    deep ? !toldIds.has(e.id) : !told.has(e.settlementId),
  );
  if (newEvents.length || world.history === null)
    writes.set(
      HISTORY_PATH,
      serializeHistory([...(world.history ?? []), ...newEvents]),
    );
  const priced = new Set((world.markets ?? []).map((m) => m.settlementId));
  const newMarkets = gen.markets.filter((m) => !priced.has(m.settlementId));
  if (newMarkets.length || world.markets === null)
    writes.set(
      MARKETS_PATH,
      serializeMarkets([...(world.markets ?? []), ...newMarkets]),
    );
  if (!world.packExists) writes.set(PACK_PATH, serializePack(world.pack));
  if (have === undefined)
    writes.set(
      "bardo.json",
      serializeConfig({
        ...world.config,
        world: { ...(world.config.world ?? {}), seed, version },
      }),
    );
  if (deep) {
    const atlas = mergeAtlas(world.atlas ?? null, deep.atlas);
    const text = serializeAtlas(atlas);
    if (
      world.atlas === null ||
      world.atlas === undefined ||
      text !== serializeAtlas(world.atlas)
    )
      writes.set(ATLAS_PATH, text);
    if (world.factions)
      for (const p of atlas.polities) {
        const path = `factions/${p.id}.md`;
        const e = world.entities.get(p.id);
        if (e) {
          if (e.header.kind !== "faction" || e.path !== path)
            conflicts.push(`${p.id} is already used by ${e.path}`);
          continue;
        }
        if (world.paths.has(path)) {
          conflicts.push(`${path} already exists`);
          continue;
        }
        if (placeOf.has(p.id) || world.clocks?.includes(p.id)) {
          conflicts.push(`${p.id} is taken`);
          continue;
        }
        // relations stay in the atlas, the GM's: a fact written here would read, in a view that
        // knows this polity, as its bond from the start, with no sight of it (review m17 P1-1)
        headers.set(p.id, {
          header: {
            kind: "faction",
            id: p.id,
            name: p.name,
            at: null,
            exits: [],
            facts: {},
            counters: {},
            conditions: [],
            managed: {},
            secret: {},
            extra: [],
          },
          body: "",
        });
        factionPaths.set(p.id, path);
      }
  }
  for (const [id, h] of headers) {
    const e = world.entities.get(id);
    writes.set(
      e?.path ?? factionPaths.get(id) ?? placePath(id),
      serializeEntityFile(h.header, h.body),
    );
  }

  const created = [...headers.keys()].filter((id) => !world.entities.has(id));
  if (world.entities.size + created.length > MAX_ENTITIES)
    return refuse(
      "TOO_MANY_ENTITIES",
      `The world would hold ${world.entities.size + created.length} entities (at most ${MAX_ENTITIES}).`,
    );
  if (writes.size > MAX_SEED_FILES)
    return refuse(
      "TOO_MANY_FILES",
      `This seed would write ${writes.size} files (at most ${MAX_SEED_FILES}).`,
      "Seed fewer regions at a time with --regions, then run world seed again.",
    );
  const changes: FileWrite[] = [...writes]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([path, content]) => ({ path, content }));
  const regions = places.filter((p) => p.kind === "region").length;
  const joined = added.filter(
    (r) => travelled(r) && (!placeOf.has(r.a) || !placeOf.has(r.b)),
  ).length;
  return plan({
    command: "world",
    summary: `World seeded: ${regions} region(s), ${created.filter((id) => placeOf.has(id)).length} new place(s)${joined ? `, ${joined} join(s)` : ""}${routines.length ? `, ${routines.length} routine(s)` : ""}`,
    data: {
      action: "seed",
      regions,
      created,
      joins: input.joins,
      routines,
    },
    changes,
    output: {
      action: "seed",
      regions,
      places: created.filter((id) => placeOf.has(id)).length,
      files: changes.length,
      joined,
      way: version === 2 ? wayFor(world.pack, "join") : "road",
      routines: routines.length,
      skipped: skipped.length,
    },
  });
}

/** The saved atlas with what a seed adds: records it lacks, and peoples' new regions. */
export function mergeAtlas(saved: AtlasDoc | null, made: AtlasDoc): AtlasDoc {
  if (saved === null) return made;
  const add = <T>(
    have: readonly T[],
    more: readonly T[],
    key: (x: T) => string,
  ) => {
    const keys = new Set(have.map(key));
    return [...have, ...more.filter((x) => !keys.has(key(x)))];
  };
  const byId = (x: { id: string }) => x.id;
  const peoples = add(saved.peoples, made.peoples, byId).map((p) => {
    const m = made.peoples.find((x) => x.id === p.id);
    const spread = [
      ...p.spread,
      ...(m?.spread ?? []).filter(
        (r) => !p.spread.includes(r) && r !== p.homeland,
      ),
    ];
    return { ...p, spread };
  });
  return {
    lands: add(saved.lands, made.lands, byId),
    seas: add(saved.seas, made.seas, byId),
    regions: add(saved.regions, made.regions, byId),
    polities: add(saved.polities, made.polities, byId),
    relations: add(saved.relations, made.relations, (r) => `${r.a}|${r.b}`),
    faiths: add(saved.faiths, made.faiths, byId),
    peoples,
  };
}
