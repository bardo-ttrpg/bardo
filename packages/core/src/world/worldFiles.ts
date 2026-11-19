// The world's own files, under rules/world/: readable Markdown, strict, capped and never
// auto-repaired (a file that does not parse is reported by check and left as it is). Ported
// from the old geographyFile, historyFile and economyFile, with two changes: one file each for
// the whole world (not one per region), and records name places by their campaign ids, so a
// settlement in geography.md, history.md and markets.md is the place in places/<id>.md.
//
//   rules/world/geography.md   regions, subregions, settlements and sites, and their routes
//   rules/world/history.md     the settlements' history
//   rules/world/markets.md     what each settlement makes and lacks
//
// Derived things (weather, festivals, prices, offscreen events) are never stored.
import { isValidId } from "../campaign/path.ts";
import { hasControl, utf8Length } from "../text.ts";
import type { EconomyProfile } from "./economy.ts";
import {
  CROSSINGS,
  type Crossing,
  LINK_MODES,
  type LinkMode,
  PLACE_KINDS,
  type PlaceKind,
} from "./geography.ts";
import { EVENT_KINDS, type EventKind, type HistoryEvent } from "./history.ts";

export const GEOGRAPHY_PATH = "rules/world/geography.md";
export const HISTORY_PATH = "rules/world/history.md";
export const MARKETS_PATH = "rules/world/markets.md";
export const WORLD_FILE_VERSION = 1;
// One world holds at most 2,000 entities, and a region about a dozen places, so these caps are
// far above any campaign; they bound what a hand edit can make Bardo read.
export const MAX_WORLD_FILE_BYTES = 1024 * 1024;
export const MAX_WORLD_PLACES = 4000;
export const MAX_WORLD_ROUTES = 8000;
export const MAX_HISTORY_EVENTS = 12000;
export const MAX_MARKETS = 4000;
const MAX_NAME = 80;

/** A place of the world map: a region, a subregion, a settlement or a site. */
export interface WorldPlace {
  readonly id: string;
  readonly kind: PlaceKind;
  readonly parent: string | null;
  readonly terrain: string;
  readonly name: string;
}
/** A route between two places (a < b); `border` marks neighbouring regions, not a way. */
export interface WorldRoute {
  readonly a: string;
  readonly b: string;
  readonly mode: LinkMode;
  readonly crossing: Crossing;
  readonly stages: number;
}
export interface GeographyDoc {
  readonly places: readonly WorldPlace[];
  readonly routes: readonly WorldRoute[];
}

export type WorldFileIssue =
  | "TOO_LARGE"
  | "BAD_HEADER"
  | "UNSUPPORTED_VERSION"
  | "UNKNOWN_LINE"
  | "BAD_PLACE"
  | "BAD_NAME"
  | "BAD_ROUTE"
  | "BAD_EVENT"
  | "BAD_PROFILE"
  | "DUPLICATE_ID"
  | "DUPLICATE_SETTLEMENT"
  | "TOO_MANY_RECORDS";

export type WorldParse<D> =
  | { readonly ok: true; readonly doc: D }
  | { readonly ok: false; readonly issues: readonly WorldFileIssue[] };

const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
const cleanName = (n: string) =>
  n.length > 0 &&
  n.length <= MAX_NAME &&
  n === n.normalize("NFC") &&
  !hasControl(n) &&
  !/[|]|<!--|-->/.test(n) &&
  n === n.trim();
const TERRAIN = /^[a-z][a-z0-9-]{0,23}$/;
const fields = (line: string) =>
  line
    .slice(2)
    .split("|")
    .map((s) => s.trim());
const routeKey = (r: Pick<WorldRoute, "a" | "b" | "mode">) =>
  `${r.a}|${r.b}|${r.mode === "border" ? "b" : "r"}`;

export { routeKey as worldRouteKey };

const sectionOf = (l: string) => l.slice(0, l.indexOf("\u0000"));

// ---- geography ----------------------------------------------------------------------------
export function serializeGeography(doc: GeographyDoc): string {
  return [
    "# World geography",
    `<!-- bardo:geography v${WORLD_FILE_VERSION} -->`,
    "",
    "## Places",
    ...[...doc.places]
      .sort((x, y) => cmp(x.id, y.id))
      .map(
        (p) =>
          `- ${p.id} | ${p.kind} | ${p.parent ?? "-"} | ${p.terrain} | ${p.name}`,
      ),
    "",
    "## Routes",
    ...[...doc.routes]
      .sort((x, y) => cmp(routeKey(x), routeKey(y)))
      .map(
        (r) => `- ${r.a} | ${r.b} | ${r.mode} | ${r.crossing} | ${r.stages}`,
      ),
    "",
  ].join("\n");
}

// Strict on fields, tolerant of blank lines, spacing, CRLF and record order (hand edits).
export function parseGeography(text: string): WorldParse<GeographyDoc> {
  const issues = new Set<WorldFileIssue>();
  if (utf8Length(text) > MAX_WORLD_FILE_BYTES)
    return { ok: false, issues: ["TOO_LARGE"] };
  const places: WorldPlace[] = [];
  const routes: WorldRoute[] = [];
  const ids = new Set<string>();
  const keys = new Set<string>();
  for (const l of readAll(text, "geography", issues)) {
    const section = sectionOf(l);
    const line = l.slice(l.indexOf("\u0000") + 1);
    const f = fields(line);
    if (section === "Places") {
      if (f.length !== 5) {
        issues.add("BAD_PLACE");
        continue;
      }
      const [id, kind, parent, terrain, name] = f as [
        string,
        string,
        string,
        string,
        string,
      ];
      if (
        !isValidId(id) ||
        !PLACE_KINDS.includes(kind as PlaceKind) ||
        !TERRAIN.test(terrain) ||
        !(parent === "-" || isValidId(parent)) ||
        (kind === "region") !== (parent === "-")
      ) {
        issues.add("BAD_PLACE");
        continue;
      }
      if (!cleanName(name)) issues.add("BAD_NAME");
      if (ids.has(id)) issues.add("DUPLICATE_ID");
      ids.add(id);
      places.push({
        id,
        kind: kind as PlaceKind,
        parent: parent === "-" ? null : parent,
        terrain,
        name,
      });
    } else if (section === "Routes") {
      const [a, b, mode, crossing, stages] = f as [
        string,
        string,
        string,
        string,
        string,
      ];
      const n = Number(stages);
      if (
        f.length !== 5 ||
        !isValidId(a) ||
        !isValidId(b) ||
        a >= b ||
        !LINK_MODES.includes(mode as LinkMode) ||
        !CROSSINGS.includes(crossing as Crossing) ||
        !/^\d{1,4}$/.test(stages) ||
        n < 1
      ) {
        issues.add("BAD_ROUTE");
        continue;
      }
      const r: WorldRoute = {
        a,
        b,
        mode: mode as LinkMode,
        crossing: crossing as Crossing,
        stages: n,
      };
      if (keys.has(routeKey(r))) issues.add("DUPLICATE_ID");
      keys.add(routeKey(r));
      routes.push(r);
    } else issues.add("UNKNOWN_LINE");
  }
  if (places.length > MAX_WORLD_PLACES || routes.length > MAX_WORLD_ROUTES)
    issues.add("TOO_MANY_RECORDS");
  if (issues.size) return { ok: false, issues: [...issues].sort() };
  return { ok: true, doc: { places, routes } };
}

/** Every list line of a world file, tagged with its section; header issues go to `issues`. */
function readAll(
  text: string,
  kind: string,
  issues: Set<WorldFileIssue>,
): string[] {
  let version: number | null = null;
  let current: string | null = null;
  const out: string[] = [];
  const header = new RegExp(`^<!-- bardo:${kind} v(\\d+) -->$`);
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    const marker = line.startsWith("<!--") ? header.exec(line) : null;
    if (marker) version = Number(marker[1]);
    else if (line.startsWith("# "))
      continue; // the title is cosmetic
    else if (line.startsWith("## ")) current = line.slice(3).trim();
    else if (line.startsWith("- ") && current !== null)
      out.push(`${current}\u0000${line}`);
    else issues.add("UNKNOWN_LINE");
  }
  if (version === null) issues.add("BAD_HEADER");
  else if (version !== WORLD_FILE_VERSION) issues.add("UNSUPPORTED_VERSION");
  return out;
}

// ---- history ------------------------------------------------------------------------------
const HISTORY_ID = /^[a-z]+_[0-9a-f]{20}$/;
const byYear = (a: HistoryEvent, b: HistoryEvent) =>
  a.year - b.year || cmp(a.id, b.id);

export function serializeHistory(events: readonly HistoryEvent[]): string {
  return [
    "# World history",
    `<!-- bardo:history v${WORLD_FILE_VERSION} -->`,
    "",
    "## Events",
    ...[...events]
      .sort(byYear)
      .map(
        (e) =>
          `- ${e.id} | ${e.kind} | ${e.year} | ${e.settlementId} | ${e.otherId ?? "-"} | ${[...e.causes].sort().join(",") || "-"}`,
      ),
    "",
  ].join("\n");
}

export function parseHistory(
  text: string,
): WorldParse<readonly HistoryEvent[]> {
  if (utf8Length(text) > MAX_WORLD_FILE_BYTES)
    return { ok: false, issues: ["TOO_LARGE"] };
  const issues = new Set<WorldFileIssue>();
  const events: HistoryEvent[] = [];
  for (const l of readAll(text, "history", issues)) {
    if (sectionOf(l) !== "Events") {
      issues.add("UNKNOWN_LINE");
      continue;
    }
    const f = fields(l.slice(l.indexOf("\u0000") + 1));
    const causes = f[5] === "-" ? [] : (f[5] ?? "").split(",");
    if (
      f.length !== 6 ||
      !HISTORY_ID.test(f[0] as string) ||
      !EVENT_KINDS.includes(f[1] as EventKind) ||
      !/^\d{1,5}$/.test(f[2] as string) ||
      !isValidId(f[3] as string) ||
      !(f[4] === "-" || isValidId(f[4] as string)) ||
      causes.some((c) => !HISTORY_ID.test(c)) ||
      new Set(causes).size !== causes.length
    ) {
      issues.add("BAD_EVENT");
      continue;
    }
    events.push({
      id: f[0] as string,
      kind: f[1] as EventKind,
      year: Number(f[2]),
      settlementId: f[3] as string,
      otherId: f[4] === "-" ? null : (f[4] as string),
      causes,
    });
  }
  if (new Set(events.map((e) => e.id)).size !== events.length)
    issues.add("DUPLICATE_ID");
  if (events.length > MAX_HISTORY_EVENTS) issues.add("TOO_MANY_RECORDS");
  if (issues.size) return { ok: false, issues: [...issues].sort() };
  return { ok: true, doc: events.sort(byYear) };
}

// ---- markets ------------------------------------------------------------------------------
export function serializeMarkets(profiles: readonly EconomyProfile[]): string {
  return [
    "# World markets",
    `<!-- bardo:markets v${WORLD_FILE_VERSION} -->`,
    "",
    "## Settlements",
    ...[...profiles]
      .sort((a, b) => cmp(a.settlementId, b.settlementId))
      .map(
        (p) =>
          `- ${p.settlementId} | ${p.size} | ${[...p.produces].sort().join(",")} | ${[...p.needs].sort().join(",") || "-"}`,
      ),
    "",
  ].join("\n");
}

const goods = (s: string, known: readonly string[] | null): string[] | null => {
  if (s === "-") return [];
  const parts = s.split(",").map((x) => x.trim());
  if (parts.some((g) => !cleanName(g) || /,/.test(g))) return null;
  if (known && parts.some((g) => !known.includes(g))) return null;
  if (new Set(parts).size !== parts.length) return null;
  return parts;
};

/** Parses markets.md; with `known`, every good must be one of those (the pack's goods). */
export function parseMarkets(
  text: string,
  known: readonly string[] | null = null,
): WorldParse<readonly EconomyProfile[]> {
  if (utf8Length(text) > MAX_WORLD_FILE_BYTES)
    return { ok: false, issues: ["TOO_LARGE"] };
  const issues = new Set<WorldFileIssue>();
  const profiles: EconomyProfile[] = [];
  const seen = new Set<string>();
  for (const l of readAll(text, "markets", issues)) {
    if (sectionOf(l) !== "Settlements") {
      issues.add("UNKNOWN_LINE");
      continue;
    }
    const f = fields(l.slice(l.indexOf("\u0000") + 1));
    const produces = f.length === 4 ? goods(f[2] as string, known) : null;
    const needs = f.length === 4 ? goods(f[3] as string, known) : null;
    if (
      f.length !== 4 ||
      !isValidId(f[0] as string) ||
      !/^[1-5]$/.test(f[1] as string) ||
      !produces ||
      !needs ||
      produces.length < 1 ||
      produces.length > 3 ||
      needs.length > 2 ||
      needs.some((g) => produces.includes(g))
    ) {
      issues.add("BAD_PROFILE");
      continue;
    }
    if (seen.has(f[0] as string)) issues.add("DUPLICATE_SETTLEMENT");
    seen.add(f[0] as string);
    profiles.push({
      settlementId: f[0] as string,
      size: Number(f[1]),
      produces: [...produces].sort(),
      needs: [...needs].sort(),
    });
  }
  if (profiles.length > MAX_MARKETS) issues.add("TOO_MANY_RECORDS");
  if (issues.size) return { ok: false, issues: [...issues].sort() };
  return {
    ok: true,
    doc: profiles.sort((a, b) => cmp(a.settlementId, b.settlementId)),
  };
}
