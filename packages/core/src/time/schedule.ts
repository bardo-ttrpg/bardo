import type { CampaignConfig } from "../campaign/config.ts";
import { type Ticked, tickClocks } from "../commands/clock.ts";
import type { FileWrite } from "../commands/plan.ts";
import { knowledgeWrite } from "../commands/record.ts";
import { appendSessionLine, sessionPath } from "../commands/session.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import { claimId } from "../knowledge/claimsFromEvents.ts";
import { type Claim, eventId, type Ref } from "../knowledge/knowledge.ts";
import { MAX_RECORD_WITNESSES } from "../knowledge/witnesses.ts";
import type { Consequence, EngineState } from "../state.ts";
import type { ProgressClock } from "../story/clocks.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";

/**
 * The public schedule and the GM's are kept apart: each has its own ids (c1, c2 and g1, g2), its
 * own cap of fires per advance and its own pending limit, so the public one behaves exactly as if
 * no GM-only consequence existed (review m10-fixes-2 P1-1, P2-1, P3-1). A campaign made before
 * keeps its ids: a GM-only consequence it numbered c<N> stays GM-only by its gm mark.
 */
export const MAX_PENDING = 20;
export const MAX_FIRED_PER_ADVANCE = 3;

const num = (id: string) => Number(id.slice(1));
/** Time order: when it is due, then the order it was scheduled in. */
export const byDue = (a: Consequence, b: Consequence) =>
  a.due - b.due ||
  a.made - b.made ||
  (a.id[0] === b.id[0] ? num(a.id) - num(b.id) : a.id < b.id ? -1 : 1);

/** How many due consequences each schedule left for the next advance. */
export interface Deferred {
  readonly open: number;
  readonly gm: number;
}

/**
 * What fires when the clock reaches `to`: every pending consequence due by then (overdue ones
 * first), in time order, at most MAX_FIRED_PER_ADVANCE of the public ones and as many of the
 * GM-only ones. The rest stay pending.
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
  const items: Item[] = [
    ...pending
      .filter((c) => c.due <= to)
      .map((c) => ({ due: c.due, made: c.made, c })),
    ...clocks
      .filter(
        (k) =>
          k.every !== undefined &&
          k.next !== undefined &&
          k.next <= to &&
          k.value < k.segments,
      )
      .map((k) => ({ due: k.next ?? 0, made: k.made, k })),
  ].sort((a, b) =>
    "c" in a && "c" in b
      ? byDue(a.c, b.c)
      : a.due - b.due ||
        a.made - b.made ||
        ("c" in a ? -1 : "c" in b ? 1 : a.k.id < b.k.id ? -1 : 1),
  );
  const gmOf = (i: Item) => ("c" in i ? i.c.gm : i.k.gm === true);
  const open = items.filter((i) => !gmOf(i));
  const gm = items.filter(gmOf);
  const picked = [
    ...open.slice(0, MAX_FIRED_PER_ADVANCE),
    ...gm.slice(0, MAX_FIRED_PER_ADVANCE),
  ];
  const fire = picked.flatMap((i) => ("c" in i ? [i.c] : [])).sort(byDue);
  const fired = new Set(fire.map((c) => c.id));
  return {
    fire,
    keep: pending.filter((c) => !fired.has(c.id)),
    deferred: {
      open: Math.max(0, open.length - MAX_FIRED_PER_ADVANCE),
      gm: Math.max(0, gm.length - MAX_FIRED_PER_ADVANCE),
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
    const about: Ref = { kind: "event", id: `${ev}.${c.id}` };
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
      `- ${c.text} <!-- ${ev} ${c.id} -->`,
      c.gm,
    );
    fired.push({
      id: c.id,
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
