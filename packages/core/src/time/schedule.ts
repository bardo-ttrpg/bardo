import type { CampaignConfig } from "../campaign/config.ts";
import { type Ticked, tickClocks } from "../commands/clock.ts";
import type { FileWrite, RollDraft } from "../commands/plan.ts";
import { knowledgeWrite } from "../commands/record.ts";
import { appendSessionLines, sessionPath } from "../commands/session.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import { claimId } from "../knowledge/claimsFromEvents.ts";
import {
  type Claim,
  eventId,
  MAX_CLAIMS_PER_HOLDER,
  perceivedClaimOrder,
  type Ref,
} from "../knowledge/knowledge.ts";
import { MAX_RECORD_WITNESSES } from "../knowledge/witnesses.ts";
import { firedKey } from "../playerView/reply.ts";
import {
  runTicks,
  type SimRun,
  type SimWorld,
  whereWithMoves,
} from "../sim/tick.ts";
import {
  type Consequence,
  type EngineState,
  MAX_CLOCK_MINUTES,
  MAX_PENDING,
} from "../state.ts";
import type { ProgressClock } from "../story/clocks.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";

/**
 * The public schedule and the GM's are kept apart: each has its own ids (c1, c2 and g1, g2), its
 * own cap of fires per advance and its own pending limit, so the public one behaves exactly as if
 * no GM-only consequence existed (review m10-fixes-2 P1-1, P2-1, P3-1). A campaign made before
 * keeps its ids: a GM-only consequence it numbered c<N> stays GM-only by its gm mark.
 */
export { MAX_PENDING };
/**
 * How many times each schedule's recurring consequences fire one by one in one advance; the rest
 * of each one's times in that advance are summed into one firing at the last of them.
 */
export const MAX_FIRED_PER_ADVANCE = 100;
/** Above this many fired in one event, a reply lists the first ones and counts the rest. */
export const FIRED_SHOWN = 10;

const num = (id: string) => Number(id.slice(1));
/** Time order: when it is due, then the order it was scheduled in. */
export const byDue = (a: Consequence, b: Consequence) =>
  a.due - b.due ||
  a.made - b.made ||
  (a.id[0] === b.id[0] ? num(a.id) - num(b.id) : a.id < b.id ? -1 : 1);

/**
 * One time a consequence fires: a one-off, one time of a recurring one (`recurs`), or the rest of
 * a recurring one's times in this advance summed (`summedtimes` of them, from `due` to `last`).
 */
export type Firing = Consequence & {
  readonly recurs?: true;
  readonly summedtimes?: number;
  readonly last?: number;
  /**
   * A rumour of the world's reaching its place (module simulation, sim/rumours.ts): its witnesses
   * hear it as a rumour, and its session line is the GM's.
   */
  readonly rumour?: true;
};
/** The minute a firing happens at: a sum's last time, else its own. */
const minuteOf = (f: Firing) => f.last ?? f.due;

/** How many times a recurring consequence comes due by `to`, from its due, up to `until` and `left`. */
const timesBy = (c: Consequence, to: number) => {
  if (c.every === undefined) return c.due <= to ? 1 : 0;
  const last = Math.min(to, c.until ?? Number.POSITIVE_INFINITY);
  if (c.due > last) return 0;
  return Math.min(
    Math.floor((last - c.due) / c.every) + 1,
    c.left ?? Number.POSITIVE_INFINITY,
  );
};

/** What stays pending of `c` once `fired` of its times fired: nothing when none is left. */
export function afterFiring(c: Consequence, fired: number): Consequence | null {
  if (fired === 0) return c;
  if (c.every === undefined) return null;
  const due = c.due + fired * c.every;
  const left = c.left === undefined ? undefined : c.left - fired;
  // it ends with its count, its --until, or the clock's own end
  if (
    (left !== undefined && left < 1) ||
    (c.until !== undefined && due > c.until) ||
    due > MAX_CLOCK_MINUTES
  )
    return null;
  return { ...c, due, ...(left === undefined ? {} : { left }) };
}

/**
 * What fires when the clock reaches `to`, in time order: every one-off due by then (overdue
 * ones first) and every clock tick; each recurring consequence's times, one by one up to
 * MAX_FIRED_PER_ADVANCE in each schedule (the public one, the GM's) in time order, and the rest of
 * each one's times summed into one firing at the last of them. Nothing due waits for a later
 * advance (review m15 P2-2).
 */
export function dueBy(
  pending: readonly Consequence[],
  to: number,
  clocks: readonly ProgressClock[] = [],
): {
  fire: Firing[];
  keep: Consequence[];
  /** The progress clocks whose --every spans tick now. */
  tick: ReadonlySet<string>;
} {
  const fire: Firing[] = [];
  const fired = new Map<string, number>();
  for (const gm of [false, true]) {
    const own = pending.filter((c) => c.gm === gm);
    for (const c of own)
      if (c.every === undefined && c.due <= to) {
        fire.push(c);
        fired.set(c.id, 1);
      }
    // the recurring ones' times, earliest first, one by one while the schedule's budget lasts
    const times: { c: Consequence; due: number }[] = [];
    for (const c of own) {
      if (c.every === undefined) continue;
      const n = Math.min(timesBy(c, to), MAX_FIRED_PER_ADVANCE);
      for (let k = 0; k < n; k++) times.push({ c, due: c.due + k * c.every });
    }
    times.sort((a, b) => a.due - b.due || byDue(a.c, b.c));
    const one = new Map<string, number>();
    for (const t of times.slice(0, MAX_FIRED_PER_ADVANCE)) {
      one.set(t.c.id, (one.get(t.c.id) ?? 0) + 1);
      fire.push({ ...t.c, due: t.due, recurs: true });
    }
    for (const c of own) {
      if (c.every === undefined) continue;
      const total = timesBy(c, to);
      const singly = one.get(c.id) ?? 0;
      if (total > singly) {
        const first = c.due + singly * c.every;
        fire.push({
          ...c,
          due: first,
          recurs: true,
          summedtimes: total - singly,
          last: c.due + (total - 1) * c.every,
        });
      }
      if (total) fired.set(c.id, total);
    }
  }
  fire.sort(
    (a, b) =>
      minuteOf(a) - minuteOf(b) ||
      byDue(a, b) ||
      (a.summedtimes ?? 0) - (b.summedtimes ?? 0),
  );
  return {
    fire,
    keep: pending.flatMap((c) => {
      const left = afterFiring(c, fired.get(c.id) ?? 0);
      return left ? [left] : [];
    }),
    tick: new Set(
      clocks
        .filter(
          (k) =>
            k.every !== undefined &&
            k.next !== undefined &&
            k.next <= to &&
            k.value < k.segments,
        )
        .map((k) => k.id),
    ),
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
  /** One time of a recurring consequence. */
  readonly recurs?: true;
  /** A rumour of the world's reaching its place. */
  readonly rumour?: true;
  /** Witnesses whose knowledge file was full, who did not learn it: the GM's reply alone. */
  readonly unwritten?: readonly string[];
  /** A recurring one's times in this event past the one-by-one budget, summed: how many. */
  readonly summedtimes?: number;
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
  fire: readonly Firing[],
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
  /** The session log's lines, added at once (appendSessionLines). */
  const lines: { text: string; gm: boolean }[] = [];
  for (const c of fire) {
    const firedAt = Math.max(minuteOf(c), start);
    const { place, witnesses } = witnessesAt(c, firedAt, world);
    const about: Ref = { kind: "event", id: `${ev}.${firedKey(c)}` };
    for (const holder of witnesses) {
      const claim: Claim = {
        id: claimId(ev, holder, about),
        holder,
        about,
        mode: c.rumour ? "rumor" : "observed",
        aware: true,
        state: "active",
        asserts:
          c.summedtimes === undefined
            ? c.text
            : `${c.text} (${c.summedtimes} times)`,
        source: { kind: "event", ref: ev },
        sourceRevision: ctx.seq,
        at: ctx.seq,
        time: firedAt,
        secret: false,
      };
      added.set(holder, [...(added.get(holder) ?? []), claim]);
    }
    lines.push({
      text: `- ${c.summedtimes === undefined ? c.text : `${c.text} (${c.summedtimes} times)`} <!-- ${ev} ${firedKey(c)} -->`,
      // a rumour is the world's: the party's side of the session log has only what it saw
      gm: c.gm || c.rumour === true,
    });
    fired.push({
      id: c.id,
      ...(c.recurs ? { recurs: true as const } : {}),
      ...(c.rumour ? { rumour: true as const } : {}),
      ...(c.summedtimes === undefined ? {} : { summedtimes: c.summedtimes }),
      text: c.text,
      gm: c.gm,
      due: c.due,
      firedAt,
      place,
      witnesses,
    });
  }
  const changes: FileWrite[] = [];
  const unwritten = new Set<string>();
  for (const [holder, claims] of [...added].sort(([a], [b]) =>
    a < b ? -1 : 1,
  )) {
    const w = witnessWrite(world.knowledge(holder), claims);
    if (w.write !== null) changes.push(w.write);
    if (w.unwritten) unwritten.add(holder);
  }
  const session = appendSessionLines(world.session, ctx.today, lines);
  if (session !== null && lines.length)
    changes.push({ path: sessionPath(ctx.today), content: session });
  // who witnessed something but could not learn it, the file full: the GM's reply says so
  return {
    changes,
    fired: unwritten.size
      ? fired.map((f) => {
          const u = f.witnesses.filter((x) => unwritten.has(x));
          return u.length ? { ...f, unwritten: u } : f;
        })
      : fired,
  };
}

/** A claim the world's ticks wrote: a rumour heard, about a rumour's arrival (`ev-N.u<10 hex>`). */
const isWorldRumour = (c: Claim) =>
  c.mode === "rumor" &&
  c.about.kind === "event" &&
  /\.u[0-9a-f]{10}$/.test(c.about.id);

/** The most rumours of the world one holder keeps: past it, the oldest go. */
export const MAX_RUMOURS_HELD = 50;

/**
 * What a witness of firings learns (review m16 P1-4, round 2 P3-1, P3-2, round 3 F-2). It never
 * refuses: time passing is never stopped by a witness's knowledge file. The world's rumours are
 * bounded by what a player view can show, never by what it cannot: a rumour the holder already
 * holds (the same words, a rumour of the world's it can see) adds nothing; past MAX_RUMOURS_HELD
 * of them the oldest (in the order the party perceives claims) are forgotten; and those that would
 * pass the holder's cap of claims as views count them (GM-only lines aside) are not written. Any
 * other claim (a consequence witnessed) that does not fit the file is not written either, and
 * `unwritten` says so, for the GM's reply and for check (KNOWLEDGE_FULL).
 */
export function witnessWrite(
  k: Knowledge,
  claims: readonly Claim[],
): { readonly write: FileWrite | null; readonly unwritten: boolean } {
  const seen = k.claims.filter(
    (c) => isWorldRumour(c) && c.gmOnly !== true && c.state !== "forgotten",
  );
  const heard = new Set(seen.map((c) => c.asserts));
  let others = claims.filter((c) => !isWorldRumour(c));
  const fresh = claims.filter((c) => isWorldRumour(c) && !heard.has(c.asserts));
  const over = seen.length + fresh.length - MAX_RUMOURS_HELD;
  const forgotten = new Set(
    over > 0 ? [...seen].sort(perceivedClaimOrder).slice(0, over) : [],
  );
  const kept = k.claims.filter((c) => !forgotten.has(c));
  const visible = kept.filter((c) => c.gmOnly !== true).length;
  let rumours = fresh.slice(
    0,
    Math.max(0, MAX_CLAIMS_PER_HOLDER - visible - others.length),
  );
  let unwritten = false;
  for (;;) {
    const add = [...others, ...rumours];
    if (add.length === 0 && forgotten.size === 0)
      return { write: null, unwritten };
    const w = knowledgeWrite({ ...k, claims: kept }, add);
    if (!isRefusal(w)) return { write: w, unwritten };
    // the file is full: the newest rumour goes unwritten first, then what else it would learn
    if (rumours.length > 0) rumours = rumours.slice(0, -1);
    else if (others.length > 0) {
      others = [];
      unwritten = true;
    } else return { write: null, unwritten };
  }
}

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
 * Lets the clock run from the engine's time to `to`: the world's ticks for each day crossed
 * (module simulation, when `world.sim` is given: sim/tick.ts), then what comes due on the way and
 * the rumours the ticks spread, fired in time order (as of `where`, which knows who is where at
 * each minute). Returns the files it writes, what fired, the schedule left, the clocks, the
 * ticks' GM-only dice (in their own id space, sim/dice.ts tickRollId) and what the world did.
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
    readonly sim?: SimWorld | null;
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
      /** The ticks' GM-only dice. */
      rolls: readonly RollDraft[];
      /** What the world did on its own; absent when no tick ran. */
      sim?: SimRun;
    }
  | Refusal {
  const ran = world.sim
    ? runTicks({
        engine,
        to,
        entities: world.entities,
        party: world.config.party,
        where: world.where,
        w: world.sim,
        seq: ctx.seq,
      })
    : null;
  const clocks0 = ran ? ran.clocks : (engine.clocks ?? []);
  const { fire, keep, tick } = dueBy(engine.schedule.pending, to, clocks0);
  const all = ran?.arrivals.length
    ? [...fire, ...ran.arrivals].sort((a, b) => minuteOf(a) - minuteOf(b))
    : fire;
  const r = fireConsequences(
    all,
    engine.clock,
    ran ? { ...world, where: whereWithMoves(world.where, ran.moves) } : world,
    ctx,
  );
  if (isRefusal(r)) return r;
  const clocks = tickClocks(clocks0, tick, to, world.config.party, ctx);
  return {
    ...r,
    changes: [...(ran?.changes ?? []), ...r.changes],
    schedule: { ...engine.schedule, pending: keep },
    warnings: [],
    ticked: clocks.ticked,
    ...(clocks0.length ? { clocks: clocks.clocks } : {}),
    rolls: ran?.rolls ?? [],
    ...(ran ? { sim: ran } : {}),
  };
}
