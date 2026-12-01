import type { CampaignConfig } from "../campaign/config.ts";
import { type Ticked, tickClocks } from "../commands/clock.ts";
import type { FileWrite } from "../commands/plan.ts";
import { knowledgeWrite } from "../commands/record.ts";
import { appendSessionLine, sessionPath } from "../commands/session.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import { claimId } from "../knowledge/claimsFromEvents.ts";
import { type Claim, eventId, type Ref } from "../knowledge/knowledge.ts";
import { MAX_RECORD_WITNESSES } from "../knowledge/witnesses.ts";
import { firedKey } from "../playerView/reply.ts";
import { type Consequence, type EngineState, MAX_PENDING } from "../state.ts";
import type { ProgressClock } from "../story/clocks.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";

/**
 * The public schedule and the GM's are kept apart: each has its own ids (c1, c2 and g1, g2), its
 * own cap of fires per advance and its own pending limit, so the public one behaves exactly as if
 * no GM-only consequence existed (review m10-fixes-2 P1-1, P2-1, P3-1). A campaign made before
 * keeps its ids: a GM-only consequence it numbered c<N> stays GM-only by its gm mark.
 */
export { MAX_PENDING };
/** How many come due and fire in one advance, in each schedule; the rest fire on the next. */
export const MAX_FIRED_PER_ADVANCE = 100;
/** Above this many fired in one event, a reply lists the first ones and counts the rest. */
export const FIRED_SHOWN = 10;

const num = (id: string) => Number(id.slice(1));
/** Time order: when it is due, then the order it was scheduled in. */
export const byDue = (a: Consequence, b: Consequence) =>
  a.due - b.due ||
  a.made - b.made ||
  (a.id[0] === b.id[0] ? num(a.id) - num(b.id) : a.id < b.id ? -1 : 1) ||
  (a.n ?? 0) - (b.n ?? 0);

/**
 * The occurrences of `c` due by `to`, at most `limit` of them in time order, and how many there
 * are in all. A one-off has one; a recurring one one every `every` minutes from its due, up to
 * its `until` and its `left`.
 */
export function occurrencesBy(
  c: Consequence,
  to: number,
  limit: number,
): { readonly list: Consequence[]; readonly total: number } {
  if (c.every === undefined)
    return c.due <= to ? { list: [c], total: 1 } : { list: [], total: 0 };
  const last = Math.min(to, c.until ?? Number.POSITIVE_INFINITY);
  if (c.due > last) return { list: [], total: 0 };
  const total = Math.min(
    Math.floor((last - c.due) / c.every) + 1,
    c.left ?? Number.POSITIVE_INFINITY,
  );
  const list: Consequence[] = [];
  for (let k = 0; k < Math.min(total, limit); k++)
    list.push({
      ...c,
      due: c.due + k * c.every,
      n: (c.n ?? 1) + k,
      ...(c.left === undefined ? {} : { left: c.left - k }),
    });
  return { list, total };
}

/** What stays pending of `c` once `fired` of its occurrences fired: nothing when none is left. */
export function afterFiring(c: Consequence, fired: number): Consequence | null {
  if (fired === 0) return c;
  if (c.every === undefined) return null;
  const due = c.due + fired * c.every;
  const left = c.left === undefined ? undefined : c.left - fired;
  if (
    (left !== undefined && left < 1) ||
    (c.until !== undefined && due > c.until)
  )
    return null;
  return {
    ...c,
    due,
    n: (c.n ?? 1) + fired,
    ...(left === undefined ? {} : { left }),
  };
}

/** How many due consequences each schedule left for the next advance. */
export interface Deferred {
  readonly open: number;
  readonly gm: number;
}

/**
 * What fires when the clock reaches `to`: every occurrence of a pending consequence due by then
 * (overdue ones first), in time order, at most MAX_FIRED_PER_ADVANCE of the public ones and as
 * many of the GM-only ones. The rest stay pending.
 */
export function dueBy(
  pending: readonly Consequence[],
  to: number,
  clocks: readonly ProgressClock[] = [],
): {
  fire: Consequence[];
  keep: Consequence[];
  deferred: Deferred;
  /** The progress clocks whose --every spans tick now (one item each, in the caps). */
  tick: ReadonlySet<string>;
} {
  // a clock with --every whose span ended is one more item due, in the schedule of its kind: a
  // GM clock's in the GM's, a public one's in the public one's
  type Item =
    | { readonly due: number; readonly made: number; readonly c: Consequence }
    | {
        readonly due: number;
        readonly made: number;
        readonly k: ProgressClock;
      };
  const totals = { open: 0, gm: 0 };
  const items: Item[] = [];
  for (const c of pending) {
    const o = occurrencesBy(c, to, MAX_FIRED_PER_ADVANCE);
    totals[c.gm ? "gm" : "open"] += o.total;
    for (const x of o.list) items.push({ due: x.due, made: x.made, c: x });
  }
  for (const k of clocks)
    if (
      k.every !== undefined &&
      k.next !== undefined &&
      k.next <= to &&
      k.value < k.segments
    ) {
      totals[k.gm === true ? "gm" : "open"] += 1;
      items.push({ due: k.next ?? 0, made: k.made, k });
    }
  items.sort((a, b) =>
    "c" in a && "c" in b
      ? byDue(a.c, b.c)
      : a.due - b.due ||
        a.made - b.made ||
        ("c" in a ? -1 : "c" in b ? 1 : a.k.id < b.k.id ? -1 : 1),
  );
  const gmOf = (i: Item) => ("c" in i ? i.c.gm : i.k.gm === true);
  const open = items.filter((i) => !gmOf(i)).slice(0, MAX_FIRED_PER_ADVANCE);
  const gm = items.filter(gmOf).slice(0, MAX_FIRED_PER_ADVANCE);
  const picked = [...open, ...gm];
  const fire = picked.flatMap((i) => ("c" in i ? [i.c] : [])).sort(byDue);
  const count = new Map<string, number>();
  for (const c of fire) count.set(c.id, (count.get(c.id) ?? 0) + 1);
  return {
    fire,
    keep: pending.flatMap((c) => {
      const left = afterFiring(c, count.get(c.id) ?? 0);
      return left ? [left] : [];
    }),
    deferred: {
      open: Math.max(0, totals.open - open.length),
      gm: Math.max(0, totals.gm - gm.length),
    },
    tick: new Set(picked.flatMap((i) => ("k" in i ? [i.k.id] : []))),
  };
}

/** Where each character and NPC is at a clock minute while time passes (moves in progress). */
export type Whereabouts = (minute: number) => (id: string) => string | null;

/** Nobody moves: everyone stays at their file's at:. */
export const staying =
  (entities: ReadonlyMap<string, Entity>): Whereabouts =>
  () =>
  (id) =>
    entities.get(id)?.header.at ?? null;

export interface Fired {
  readonly id: string;
  /** Which occurrence of a recurring consequence this was, from 1; absent on a one-off. */
  readonly n?: number;
  readonly text: string;
  readonly gm: boolean;
  readonly due: number;
  readonly firedAt: number;
  readonly place: string | null;
  readonly witnesses: readonly string[];
}

const isPerson = (e: Entity) =>
  e.header.kind === "character" || e.header.kind === "npc";

/**
 * The witnesses of a consequence firing at `minute`: nobody for a GM-only one; else everyone
 * at its place then (its --at, or the party's place when the party stands together). Without
 * either, the party members themselves: news of it reaches them wherever they are.
 */
export function witnessesAt(
  c: Consequence,
  minute: number,
  world: {
    readonly config: CampaignConfig;
    readonly entities: ReadonlyMap<string, Entity>;
    readonly where: Whereabouts;
  },
): { place: string | null; witnesses: string[] } {
  const at = world.where(minute);
  const party = world.config.party.filter((id) => world.entities.has(id));
  const places = new Set(party.map(at).filter((p): p is string => p !== null));
  const place =
    c.at ??
    (places.size === 1 && party.every((id) => at(id) !== null)
      ? ([...places][0] ?? null)
      : null);
  if (c.gm) return { place, witnesses: [] };
  const witnesses =
    place === null
      ? [...party].sort()
      : [...world.entities.values()]
          .filter((e) => isPerson(e) && at(e.header.id) === place)
          .map((e) => e.header.id)
          .sort();
  return { place, witnesses: witnesses.slice(0, MAX_RECORD_WITNESSES) };
}

/**
 * Fires consequences as part of the event `ctx.seq`: every witness learns each one as an
 * observed claim (as with record), and each goes into today's session file (a GM-only one
 * under ## GM only). Returns the files to write and what fired.
 */
export function fireConsequences(
  fire: readonly Consequence[],
  start: number,
  world: {
    readonly config: CampaignConfig;
    readonly entities: ReadonlyMap<string, Entity>;
    readonly where: Whereabouts;
    readonly knowledge: (holder: string) => Knowledge;
    readonly session: string | null;
  },
  ctx: CommitContext,
): { changes: FileWrite[]; fired: Fired[] } | Refusal {
  const ev = eventId(ctx.seq);
  const added = new Map<string, Claim[]>();
  const fired: Fired[] = [];
  /** Today's session file with the fired lines added; null while nothing has fired. */
  let session: string | null = null;
  for (const c of fire) {
    const firedAt = Math.max(c.due, start);
    const { place, witnesses } = witnessesAt(c, firedAt, world);
    const about: Ref = { kind: "event", id: `${ev}.${firedKey(c)}` };
    for (const holder of witnesses) {
      const claim: Claim = {
        id: claimId(ev, holder, about),
        holder,
        about,
        mode: "observed",
        aware: true,
        state: "active",
        asserts: c.text,
        source: { kind: "event", ref: ev },
        sourceRevision: ctx.seq,
        at: ctx.seq,
        time: firedAt,
        secret: false,
      };
      added.set(holder, [...(added.get(holder) ?? []), claim]);
    }
    session = appendSessionLine(
      session ?? world.session,
      ctx.today,
      `- ${c.text} <!-- ${ev} ${firedKey(c)} -->`,
      c.gm,
    );
    fired.push({
      id: c.id,
      ...(c.n === undefined ? {} : { n: c.n }),
      text: c.text,
      gm: c.gm,
      due: c.due,
      firedAt,
      place,
      witnesses,
    });
  }
  const changes: FileWrite[] = [];
  for (const [holder, claims] of [...added].sort(([a], [b]) =>
    a < b ? -1 : 1,
  )) {
    const w = knowledgeWrite(world.knowledge(holder), claims);
    if (isRefusal(w)) return w;
    changes.push(w);
  }
  if (session !== null)
    changes.push({ path: sessionPath(ctx.today), content: session });
  return { changes, fired };
}

const LATER = `at most ${MAX_FIRED_PER_ADVANCE} fire per advance, so the rest fire first on the next one.`;
/** What a deferral counts: consequences, and the clocks that tick as time passes (review m11 P3-4). */
const ITEMS = "consequence(s) or clock tick(s)";

/**
 * The deferral warnings: a player view hears only of the public consequences and clock ticks left
 * for later, the GM view of both schedules'.
 */
export const deferredWarnings = (d: Deferred): Warning[] => [
  ...(d.open
    ? [
        {
          code: "CONSEQUENCES_DEFERRED",
          message: `${d.open} more scheduled ${ITEMS} came due; ${LATER}`,
          view: "player" as const,
        },
      ]
    : []),
  ...(d.open || d.gm
    ? [
        {
          code: "CONSEQUENCES_DEFERRED",
          message: [
            d.open ? `${d.open} more scheduled ${ITEMS}` : "",
            d.gm ? `${d.gm} more GM-only ${ITEMS}` : "",
          ]
            .filter(Boolean)
            .join(" and ")
            .concat(
              ` came due; at most ${MAX_FIRED_PER_ADVANCE} public and ${MAX_FIRED_PER_ADVANCE} GM-only ones fire per advance, so the rest fire first on the next one.`,
            ),
          view: "gm" as const,
        },
      ]
    : []),
];

/** Refuses a schedule that would pass its schedule's cap; each counts only its own. */
export const pendingRefusal = (
  pending: readonly Consequence[],
  gm: boolean,
) => {
  const own = pending.filter((c) => c.gm === gm).length;
  const what = gm ? "GM-only consequences" : "consequences";
  return own >= MAX_PENDING
    ? refuse(
        "TOO_MANY_PENDING",
        `${own} ${what} are already pending (at most ${MAX_PENDING}${gm ? " GM-only" : ""}).`,
        `Cancel one with bardo time schedule --cancel <id>${gm ? " (bardo time schedule --list --gm lists them)" : ""}.`,
      )
    : null;
};

/**
 * Lets the clock run from the engine's time to `to`: fires what comes due on the way (as of
 * `where`, which knows who is where at each minute) and returns the files it writes, what
 * fired, and the schedule left.
 */
export function passTime(
  engine: EngineState,
  to: number,
  world: {
    readonly config: CampaignConfig;
    readonly entities: ReadonlyMap<string, Entity>;
    readonly where: Whereabouts;
    readonly knowledge: (holder: string) => Knowledge;
    readonly session: string | null;
  },
  ctx: CommitContext,
):
  | {
      changes: FileWrite[];
      fired: Fired[];
      schedule: EngineState["schedule"];
      warnings: Warning[];
      /** The progress clocks that ticked, and the clocks after (absent when there are none). */
      ticked: Ticked[];
      clocks?: readonly ProgressClock[];
    }
  | Refusal {
  const { fire, keep, deferred, tick } = dueBy(
    engine.schedule.pending,
    to,
    engine.clocks ?? [],
  );
  const r = fireConsequences(fire, engine.clock, world, ctx);
  if (isRefusal(r)) return r;
  const clocks = tickClocks(
    engine.clocks ?? [],
    tick,
    to,
    world.config.party,
    ctx,
  );
  return {
    ...r,
    schedule: { ...engine.schedule, pending: keep },
    warnings: deferredWarnings(deferred),
    ticked: clocks.ticked,
    ...(engine.clocks?.length ? { clocks: clocks.clocks } : {}),
  };
}
