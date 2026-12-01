import type { CalendarDef } from "../time/calendar.ts";
import type { Entity } from "../world.ts";
import { type AtlasDoc, chokepoints, realmWords } from "./atlas.ts";
import type { HistoryEvent } from "./history.ts";
import type { WorldPack } from "./pack.ts";
import { historyRole } from "./structure.ts";
import type { GeographyDoc } from "./worldFiles.ts";

/** A dated event's date as the calendar names it ("14 Thaw, year 412"), else its year. */
export function historyDate(e: HistoryEvent, c: CalendarDef | null): string {
  const month = e.month === undefined ? undefined : c?.months[e.month]?.name;
  return month === undefined || e.day === undefined
    ? `year ${e.year}`
    : `${e.day} ${month}, year ${e.year}`;
}

/** The era a year falls in: the calendar's eras when it names them, else the pack's. */
export function eraIn(
  year: number,
  c: CalendarDef | null,
  pack: WorldPack,
): string {
  const eras = c?.eras ?? pack.eras;
  for (const e of eras) if (e.until === null || year < e.until) return e.name;
  return eras.at(-1)?.name ?? "";
}

/** What a history line says happened, by its kind's role, naming whom it was with. */
export function historyText(
  e: HistoryEvent,
  pack: WorldPack,
  nameOf: (id: string) => string,
): string {
  const where = nameOf(e.settlementId);
  const other = e.otherId === null ? "" : nameOf(e.otherId);
  switch (historyRole(pack, e.kind)) {
    case "war":
      return `${e.kind}: war with ${other}, fought at ${where}`;
    case "faith":
      return `${e.kind}: ${other} founded at ${where}`;
    case "migration":
      return `${e.kind}: ${other} came to ${where}`;
    default:
      return `${where} ${e.kind}${other ? ` (with ${other})` : ""}`;
  }
}

const NPC_RULES = "rules";

/**
 * A deep world's realm, for the GM's report: lands, seas, polities with their regions, seat,
 * ruler and relations, faiths, peoples and the chokepoints of the region graph.
 */
export function realmReport(
  atlas: AtlasDoc,
  geography: GeographyDoc | null,
  pack: WorldPack,
  calendar: CalendarDef | null,
  entities: ReadonlyMap<string, Entity>,
  nameOf: (id: string) => string,
) {
  const words = realmWords(pack);
  const byPolity = (id: string) =>
    atlas.regions.filter((r) => r.polity === id).map((r) => nameOf(r.id));
  const peopleName = (id: string) => pack.peoples?.[id]?.name ?? id;
  const npcs = [...entities.values()].filter((e) => e.header.kind === "npc");
  const regionOf = new Map<string, string>();
  const places = geography?.places ?? [];
  const parent = new Map(places.map((p) => [p.id, p.parent]));
  for (const p of places) {
    let c: string = p.id;
    for (let i = 0; i < 8; i++) {
      const up = parent.get(c);
      if (up === null || up === undefined) break;
      c = up;
    }
    regionOf.set(p.id, c);
  }
  const links: [string, string, "land" | "sea"][] = [];
  const seaKinds = new Set(
    Object.entries(pack.routes ?? { sea: { roles: ["sea"] } })
      .filter(([, d]) => d.roles.includes("sea"))
      .map(([k]) => k),
  );
  for (const r of geography?.routes ?? []) {
    const a = regionOf.get(r.a);
    const b = regionOf.get(r.b);
    if (a && b && a !== b)
      links.push([a, b, seaKinds.has(r.mode) ? "sea" : "land"]);
  }
  const by = (a: string, b: string) =>
    links.find(([x, y]) => (x === a && y === b) || (x === b && y === a))?.[2] ??
    "land";
  const monthName = (m: number) =>
    calendar?.months[m]?.name ?? `month ${m + 1}`;
  return {
    words,
    lands: atlas.lands.map((l) => ({
      id: l.id,
      name: l.name,
      kind: l.kind === "island" ? words.island : words.continent,
      regions: atlas.regions
        .filter((r) => r.land === l.id)
        .map((r) => nameOf(r.id)),
    })),
    seas: atlas.seas.map((s) => ({
      id: s.id,
      name: s.name,
      between: [s.a, s.b].map(
        (x) => atlas.lands.find((l) => l.id === x)?.name ?? x,
      ),
    })),
    polities: atlas.polities.map((p) => ({
      id: p.id,
      name: p.name,
      seat: { id: p.seat, name: nameOf(p.seat) },
      ruler: {
        name: p.ruler,
        title: p.title,
        npc:
          npcs.find((e) => e.header.facts[NPC_RULES] === p.name)?.header.id ??
          null,
      },
      faith: atlas.faiths.find((f) => f.id === p.faith)?.name ?? null,
      regions: byPolity(p.id),
      // the atlas's relation is where it starts; a bond the GM set since (a fact of the polity's
      // faction) is what holds now (review m17 fixes-1 P3-2)
      relations: atlas.polities
        .filter((o) => o.id !== p.id)
        .flatMap((o) => {
          const fact = entities.get(p.id)?.header.facts[`relationship.${o.id}`];
          const seeded = atlas.relations.find(
            (r) =>
              (r.a === p.id && r.b === o.id) || (r.a === o.id && r.b === p.id),
          )?.attitude;
          const attitude = typeof fact === "string" ? fact : seeded;
          return attitude === undefined ? [] : [{ with: o.name, attitude }];
        }),
    })),
    faiths: atlas.faiths.map((f) => ({
      id: f.id,
      name: f.name,
      god: f.god,
      tenets: f.tenets,
      holy: f.holy.map(nameOf),
      festival: f.festival
        ? {
            name: f.festival.name,
            date: `${f.festival.day} ${monthName(f.festival.month)}`,
            days: f.festival.days,
          }
        : null,
    })),
    peoples: atlas.peoples.map((p) => ({
      id: p.id,
      name: peopleName(p.id),
      homeland: nameOf(p.homeland),
      spread: p.spread.map(nameOf),
      tongue: p.tongue,
    })),
    chokepoints: chokepoints(
      atlas.regions.map((r) => r.id),
      links.map(([a, b]) => [a, b] as const),
    ).map(([a, b]) => ({ a: nameOf(a), b: nameOf(b), by: by(a, b) })),
    regions: atlas.regions.map((r) => ({
      id: r.id,
      name: nameOf(r.id),
      land: atlas.lands.find((l) => l.id === r.land)?.name ?? r.land,
      polity: atlas.polities.find((p) => p.id === r.polity)?.name ?? r.polity,
      people: r.people === null ? null : peopleName(r.people),
      band: r.band,
      height: r.height,
    })),
  };
}
export type RealmReport = ReturnType<typeof realmReport>;
