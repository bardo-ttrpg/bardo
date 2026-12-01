import {
  entityId,
  materialize,
  rngFrom,
  subSeed,
  type WorldDna,
} from "./dna.ts";
import type { Canon } from "./geography.ts";
import type { WorldPack } from "./pack.ts";
import { DEFAULT_PACK } from "./packs.ts";
import { historyRole } from "./structure.ts";

/**
 * One event of the world's history. `kind` is the pack's word (its role in `historyRole`);
 * `settlementId` is where it happened and `otherId` whom it was with: a settlement for a
 * conflict, a polity for a war, a faith for a faith's founding, a people for a migration.
 * A dated event (a deep world's) also has its month (from 0) and day (from 1).
 */
export interface HistoryEvent {
  readonly id: string;
  readonly kind: string;
  readonly year: number;
  readonly month?: number;
  readonly day?: number;
  readonly settlementId: string;
  readonly otherId: string | null;
  readonly causes: readonly string[];
}

export const MAX_YEAR = 1000;
export const eraOf = (year: number, pack: WorldPack): string => {
  for (const e of pack.eras)
    if (e.until === null || year < e.until) return e.name;
  return pack.eras.at(-1)?.name ?? "";
};

const DISASTER_YEARS = 6;

export const foundingId = (dna: WorldDna, settlementId: string) =>
  entityId(dna, "history", [settlementId, "founded"]);
export function foundingYear(dna: WorldDna, settlementId: string): number {
  const rng = rngFrom(subSeed(dna, "history", [settlementId, "founding"]));
  return 1 + rng.int(400);
}

function generateFor(dna: WorldDna, canon: Canon, settlementId: string) {
  const rng = rngFrom(subSeed(dna, "history", [settlementId, "events"]));
  const year0 = foundingYear(dna, settlementId);
  const events: HistoryEvent[] = [
    {
      id: foundingId(dna, settlementId),
      kind: "founded",
      year: year0,
      settlementId,
      otherId: null,
      causes: [],
    },
  ];
  let last = year0;
  for (let i = 0, n = rng.int(3); i < n; i++) {
    const year = last + 20 + rng.int(200);
    if (year + DISASTER_YEARS > MAX_YEAR) break;
    const disaster: HistoryEvent = {
      id: entityId(dna, "history", [settlementId, "disaster", String(i)]),
      kind: "disaster",
      year,
      settlementId,
      otherId: null,
      causes: [foundingId(dna, settlementId)],
    };
    const rebuilt: HistoryEvent = {
      id: entityId(dna, "history", [settlementId, "rebuilt", String(i)]),
      kind: "rebuilt",
      year: year + 1 + rng.int(DISASTER_YEARS),
      settlementId,
      otherId: null,
      causes: [disaster.id],
    };
    events.push(disaster, rebuilt);
    last = rebuilt.year;
  }
  const others = Object.values(canon.places)
    .filter(
      (p) =>
        p.kind === "settlement" &&
        p.id < settlementId &&
        p.parent !== null &&
        p.parent === canon.places[settlementId]?.parent,
    )
    .map((p) => p.id)
    .sort();
  if (others.length > 0 && rng.next() < 0.5) {
    const other = rng.pick(others);
    const earliest = Math.max(year0, foundingYear(dna, other)) + 10;
    const year = earliest + rng.int(150);
    if (year <= MAX_YEAR)
      events.push({
        id: entityId(dna, "history", [settlementId, "conflict", other]),
        kind: "conflict",
        year,
        settlementId,
        otherId: other,
        causes: [foundingId(dna, settlementId), foundingId(dna, other)].sort(),
      });
  }
  return events;
}

export function settlementHistory(
  dna: WorldDna,
  canon: Canon,
  settlementId: string,
  committed: Readonly<Record<string, readonly HistoryEvent[]>> = {},
) {
  const place = Object.hasOwn(canon.places, settlementId)
    ? canon.places[settlementId]
    : undefined;
  if (place?.kind !== "settlement") return null;
  return materialize(dna, committed, "history", [settlementId], () =>
    generateFor(dna, canon, settlementId),
  );
}

export type HistoryIssue =
  | { code: "DUPLICATE_ID"; id: string }
  | { code: "UNKNOWN_SETTLEMENT"; id: string }
  | { code: "BAD_YEAR"; id: string }
  | { code: "MISSING_CAUSE"; id: string; cause: string }
  | { code: "CAUSE_NOT_EARLIER"; id: string; cause: string }
  | { code: "CYCLE"; id: string }
  | { code: "NO_FOUNDING"; id: string }
  | { code: "BEFORE_FOUNDING"; id: string }
  | { code: "CAUSELESS"; id: string }
  | { code: "BAD_CONFLICT"; id: string };

type Settlements = Pick<Canon, "places"> | ReadonlySet<string>;
const isSettlement = (s: Settlements, id: string) =>
  "places" in s
    ? Object.hasOwn(s.places, id) && s.places[id]?.kind === "settlement"
    : s.has(id);

/**
 * `realm` holds the ids a war, a faith's founding or a migration may be with (the atlas's
 * polities, faiths and peoples); without it such an event's other is checked by role alone.
 */
export function validateHistory(
  canon: Settlements,
  events: readonly HistoryEvent[],
  pack: WorldPack = DEFAULT_PACK,
  realm: ReadonlySet<string> | null = null,
): HistoryIssue[] {
  const role = (e: HistoryEvent) => historyRole(pack, e.kind);
  const issues: HistoryIssue[] = [];
  const byId = new Map<string, HistoryEvent>();
  for (const e of events) {
    if (byId.has(e.id)) issues.push({ code: "DUPLICATE_ID", id: e.id });
    byId.set(e.id, e);
  }
  const founded = new Map<string, number>();
  for (const e of events)
    if (role(e) === "founded" && !founded.has(e.settlementId))
      founded.set(e.settlementId, e.year);
  for (const e of events) {
    if (!isSettlement(canon, e.settlementId))
      issues.push({ code: "UNKNOWN_SETTLEMENT", id: e.id });
    if (!Number.isInteger(e.year) || e.year < 1 || e.year > MAX_YEAR)
      issues.push({ code: "BAD_YEAR", id: e.id });
    if (role(e) === "founded") {
      if (e.causes.length > 0) issues.push({ code: "CAUSELESS", id: e.id });
    } else {
      if (e.causes.length === 0) issues.push({ code: "CAUSELESS", id: e.id });
      const f = founded.get(e.settlementId);
      if (f === undefined) issues.push({ code: "NO_FOUNDING", id: e.id });
      else if (e.year <= f) issues.push({ code: "BEFORE_FOUNDING", id: e.id });
    }
    for (const c of e.causes) {
      const cause = byId.get(c);
      if (!cause) issues.push({ code: "MISSING_CAUSE", id: e.id, cause: c });
      else if (cause.year >= e.year)
        issues.push({ code: "CAUSE_NOT_EARLIER", id: e.id, cause: c });
    }
    const r = role(e);
    if (r === "war" || r === "faith" || r === "migration") {
      if (
        e.otherId === null ||
        isSettlement(canon, e.otherId) ||
        (realm !== null && !realm.has(e.otherId))
      )
        issues.push({ code: "BAD_CONFLICT", id: e.id });
    } else if (r === "conflict") {
      const other = e.otherId;
      const f = other ? founded.get(other) : undefined;
      if (
        !other ||
        !isSettlement(canon, other) ||
        other === e.settlementId ||
        f === undefined ||
        e.year <= f
      )
        issues.push({ code: "BAD_CONFLICT", id: e.id });
    } else if (e.otherId !== null)
      issues.push({ code: "BAD_CONFLICT", id: e.id });
  }
  const state = new Map<string, 1 | 2>();
  const visit = (id: string): boolean => {
    if (state.get(id) === 2) return false;
    if (state.get(id) === 1) return true;
    state.set(id, 1);
    for (const c of byId.get(id)?.causes ?? [])
      if (byId.has(c) && visit(c)) return true;
    state.set(id, 2);
    return false;
  };
  for (const e of [...events].sort((a, b) => (a.id < b.id ? -1 : 1)))
    if (visit(e.id)) issues.push({ code: "CYCLE", id: e.id });
  const key = (i: HistoryIssue) =>
    `${i.code}|${i.id}|${"cause" in i ? i.cause : ""}`;
  return issues.sort((a, b) =>
    key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0,
  );
}

export function regionHistory(
  dna: WorldDna,
  canon: Canon,
  committed: Readonly<Record<string, readonly HistoryEvent[]>> = {},
): HistoryEvent[] {
  const out: HistoryEvent[] = [];
  for (const p of Object.values(canon.places).sort((a, b) =>
    a.id < b.id ? -1 : 1,
  ))
    if (p.kind === "settlement")
      out.push(
        ...(settlementHistory(dna, canon, p.id, committed)?.record ?? []),
      );
  return out.sort((a, b) => a.year - b.year || (a.id < b.id ? -1 : 1));
}
