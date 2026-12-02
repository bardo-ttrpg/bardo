import { isRecord } from "../guards.ts";

/** What one result changed, so `bardo overrule` can take it back. */
export type SimChange =
  | { readonly kind: "clock"; readonly clock: string; readonly by: number }
  | {
      readonly kind: "moved";
      readonly who: string;
      readonly from: string;
      readonly to: string;
    }
  | {
      readonly kind: "stock";
      readonly market: string;
      readonly good: string;
      readonly by: number;
    }
  | { readonly kind: "rate"; readonly currency: string; readonly by: number }
  | { readonly kind: "rumour"; readonly rumour: string };

export type TickKind =
  | "faction"
  | "setback"
  | "filled"
  | "npc"
  | "moved"
  | "arrived"
  | "shortage"
  | "glut"
  | "caravan"
  | "rate"
  | "rumour"
  | "encounter";

/**
 * One thing the world did in a tick: the GM's alone (ADR 0006). The party perceives one only
 * through perceive as usual: a rumour arriving where one of them stands, or what they find where
 * they go. `id` is `w<event>-<n>`, which `bardo overrule` takes.
 */
export interface TickResult {
  readonly id: string;
  /** The day (0-based) of the tick it happened in; a summed tick's last day. */
  readonly day: number;
  readonly kind: TickKind;
  readonly text: string;
  /** Written into the world's chronicle (rules/world/chronicle.md). */
  readonly notable?: true;
  readonly changes: readonly SimChange[];
}

/** The most results one event lists; past it, only how many more. */
export const MAX_RESULTS = 400;
/** The GM's reply lists this many in its digest; bardo world log --gm lists the rest. */
export const DIGEST_SHOWN = 8;
export const RESULT_ID = /^w[1-9]\d{0,8}-[1-9]\d{0,3}$/;

const str = (x: unknown): x is string => typeof x === "string";
const int = (x: unknown): x is number =>
  typeof x === "number" && Number.isSafeInteger(x);

function parseChange(x: unknown): SimChange | null {
  if (!isRecord(x)) return null;
  switch (x.kind) {
    case "clock":
      return str(x.clock) && int(x.by)
        ? { kind: "clock", clock: x.clock, by: x.by }
        : null;
    case "moved":
      return str(x.who) && str(x.from) && str(x.to)
        ? { kind: "moved", who: x.who, from: x.from, to: x.to }
        : null;
    case "stock":
      return str(x.market) && str(x.good) && int(x.by)
        ? { kind: "stock", market: x.market, good: x.good, by: x.by }
        : null;
    case "rate":
      return str(x.currency) && int(x.by)
        ? { kind: "rate", currency: x.currency, by: x.by }
        : null;
    case "rumour":
      return str(x.rumour) ? { kind: "rumour", rumour: x.rumour } : null;
    default:
      return null;
  }
}

/** The results an event's data recorded (`data.sim.results`); none when it ran no tick. */
export function simResultsOf(data: unknown): TickResult[] {
  const sim = isRecord(data) ? data.sim : undefined;
  const list = isRecord(sim) ? sim.results : undefined;
  if (!Array.isArray(list)) return [];
  return list.flatMap((r) => {
    if (
      !isRecord(r) ||
      !str(r.id) ||
      !RESULT_ID.test(r.id) ||
      !int(r.day) ||
      !str(r.kind) ||
      !str(r.text) ||
      !Array.isArray(r.changes)
    )
      return [];
    const changes = r.changes.map(parseChange);
    if (changes.some((c) => c === null)) return [];
    return [
      {
        id: r.id,
        day: r.day,
        kind: r.kind as TickKind,
        text: r.text,
        ...(r.notable === true ? { notable: true as const } : {}),
        changes: changes as SimChange[],
      },
    ];
  });
}
