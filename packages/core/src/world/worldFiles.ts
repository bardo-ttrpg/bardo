import { isValidId } from "../campaign/path.ts";
import { groupAt, hasLength, isMember } from "../guards.ts";
import { hasControl, utf8Length } from "../text.ts";
import { type EconomyProfile, MARKET_SIZES } from "./economy.ts";
import {
  CROSSINGS,
  type Crossing,
  type LinkMode,
  type PlaceKind,
} from "./geography.ts";
import type { HistoryEvent } from "./history.ts";
import type { WorldPack } from "./pack.ts";
import { DEFAULT_PACK } from "./packs.ts";
import { historyRole, isRouteKind, placeRole } from "./structure.ts";

export const GEOGRAPHY_PATH = "rules/world/geography.md";
export const HISTORY_PATH = "rules/world/history.md";
export const MARKETS_PATH = "rules/world/markets.md";
export const WORLD_FILE_VERSION = 1;
export const MAX_WORLD_FILE_BYTES = 1024 * 1024;
export const MAX_WORLD_PLACES = 4000;
export const MAX_WORLD_ROUTES = 8000;
export const MAX_HISTORY_EVENTS = 12000;
export const MAX_MARKETS = 4000;
const MAX_NAME = 80;

/** A place of the world map: a region, a subregion, a settlement or a site. */
export interface WorldPlace {
  readonly id: string;
  /** Its level of the map; `type` is the pack's word for its kind when that is another word. */
  readonly kind: PlaceKind;
  readonly type?: string;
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
const KIND = TERRAIN;
const fields = (line: string) =>
  line
    .slice(2)
    .split("|")
    .map((s) => s.trim());
const routeKey = (r: Pick<WorldRoute, "a" | "b" | "mode">) =>
  `${r.a}|${r.b}|${r.mode === "border" ? "b" : "r"}`;

export { routeKey as worldRouteKey };

const sectionOf = (l: string) => l.slice(0, l.indexOf("\u0000"));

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
          `- ${p.id} | ${p.type ?? p.kind} | ${p.parent ?? "-"} | ${p.terrain} | ${p.name}`,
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

/**
 * Reads geography.md; place and route kinds are the pack's (or the words every older world
 * used). With `pack` null (a file checked without its pack) any kind word reads: a place with
 * no parent as a region, another as its word's level when it names one, else as a site.
 */
export function parseGeography(
  text: string,
  pack: WorldPack | null = DEFAULT_PACK,
): WorldParse<GeographyDoc> {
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
      if (!hasLength(f, 5)) {
        issues.add("BAD_PLACE");
        continue;
      }
      const [id, word, parent, terrain, name] = f;
      const kind = !KIND.test(word)
        ? null
        : pack !== null
          ? placeRole(pack, word)
          : parent === "-"
            ? "region"
            : (placeRole(DEFAULT_PACK, word) ?? "landmark");
      if (
        !isValidId(id) ||
        kind === null ||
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
        kind,
        ...(word === kind ? {} : { type: word }),
        parent: parent === "-" ? null : parent,
        terrain,
        name,
      });
    } else if (section === "Routes") {
      if (!hasLength(f, 5)) {
        issues.add("BAD_ROUTE");
        continue;
      }
      const [a, b, mode, crossing, stages] = f;
      const n = Number(stages);
      if (
        !isValidId(a) ||
        !isValidId(b) ||
        a >= b ||
        !KIND.test(mode) ||
        !(pack === null || isRouteKind(pack, mode)) ||
        !isMember(CROSSINGS, crossing) ||
        !/^\d{1,4}$/.test(stages) ||
        n < 1
      ) {
        issues.add("BAD_ROUTE");
        continue;
      }
      const r: WorldRoute = { a, b, mode, crossing, stages: n };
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
    if (marker) version = Number(groupAt(marker, 1));
    else if (line.startsWith("# ")) continue;
    else if (line.startsWith("## ")) current = line.slice(3).trim();
    else if (line.startsWith("- ") && current !== null)
      out.push(`${current}\u0000${line}`);
    else issues.add("UNKNOWN_LINE");
  }
  if (version === null) issues.add("BAD_HEADER");
  else if (version !== WORLD_FILE_VERSION) issues.add("UNSUPPORTED_VERSION");
  return out;
}

const HISTORY_ID = /^[a-z]+_[0-9a-f]{20}$/;
const byYear = (a: HistoryEvent, b: HistoryEvent) =>
  a.year - b.year ||
  (a.month ?? -1) - (b.month ?? -1) ||
  (a.day ?? 0) - (b.day ?? 0) ||
  cmp(a.id, b.id);
/** A history line's date: the year, or year-month-day (the month counted from 1) on a dated event. */
const dateText = (e: HistoryEvent) =>
  e.month === undefined || e.day === undefined
    ? String(e.year)
    : `${e.year}-${e.month + 1}-${e.day}`;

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
          `- ${e.id} | ${e.kind} | ${dateText(e)} | ${e.settlementId} | ${e.otherId ?? "-"} | ${[...e.causes].sort().join(",") || "-"}`,
      ),
    "",
  ].join("\n");
}

/** Reads history.md; its kinds are the pack's (the four of every older world read as themselves). */
export function parseHistory(
  text: string,
  pack: WorldPack | null = DEFAULT_PACK,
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
    if (!hasLength(f, 6)) {
      issues.add("BAD_EVENT");
      continue;
    }
    const [id, kind, date, settlementId, otherId, causeField] = f;
    const causes = causeField === "-" ? [] : causeField.split(",");
    const d = /^(\d{1,5})(?:-(\d{1,2})-(\d{1,3}))?$/.exec(date);
    if (
      !HISTORY_ID.test(id) ||
      !KIND.test(kind) ||
      (pack !== null && historyRole(pack, kind) === null) ||
      !d ||
      (d[2] !== undefined && (Number(d[2]) < 1 || Number(d[3]) < 1)) ||
      !isValidId(settlementId) ||
      !(otherId === "-" || isValidId(otherId)) ||
      causes.some((c) => !HISTORY_ID.test(c)) ||
      new Set(causes).size !== causes.length
    ) {
      issues.add("BAD_EVENT");
      continue;
    }
    events.push({
      id,
      kind,
      year: Number(d[1]),
      ...(d[2] === undefined
        ? {}
        : { month: Number(d[2]) - 1, day: Number(d[3]) }),
      settlementId,
      otherId: otherId === "-" ? null : otherId,
      causes,
    });
  }
  if (new Set(events.map((e) => e.id)).size !== events.length)
    issues.add("DUPLICATE_ID");
  if (events.length > MAX_HISTORY_EVENTS) issues.add("TOO_MANY_RECORDS");
  if (issues.size) return { ok: false, issues: [...issues].sort() };
  return { ok: true, doc: events.sort(byYear) };
}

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
    if (!hasLength(f, 4)) {
      issues.add("BAD_PROFILE");
      continue;
    }
    const [settlementId, sizeField, producesField, needsField] = f;
    const size = MARKET_SIZES.find((s) => String(s) === sizeField);
    const produces = goods(producesField, known);
    const needs = goods(needsField, known);
    if (
      !isValidId(settlementId) ||
      size === undefined ||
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
    if (seen.has(settlementId)) issues.add("DUPLICATE_SETTLEMENT");
    seen.add(settlementId);
    profiles.push({
      settlementId,
      size,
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
