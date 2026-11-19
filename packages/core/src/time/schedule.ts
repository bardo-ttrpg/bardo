// Scheduled consequences: what the world will do at a later time ("the bell-ringer returns in
// 2 hours"). Ported from the old time/Consequence.ts: a consequence is intent, not state; it
// waits in .bardo/state.json until the clock passes its time, then fires as part of the event
// that moved the clock (time advance, move or travel) and becomes history like any record.
// The old caps stay: at most 20 pending, at most 3 fired per advance. Due consequences beyond
// the third stay pending, are overdue, and fire first on the next advance: none is lost.
import type { CampaignConfig } from "../campaign/config.ts";
import type { FileWrite } from "../commands/plan.ts";
import { knowledgeWrite } from "../commands/record.ts";
import { appendSessionLine, sessionPath } from "../commands/session.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import { claimId } from "../knowledge/claimsFromEvents.ts";
import { type Claim, eventId, type Ref } from "../knowledge/knowledge.ts";
import { MAX_RECORD_WITNESSES } from "../knowledge/witnesses.ts";
import type { Consequence, EngineState } from "../state.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";

export const MAX_PENDING = 20;
export const MAX_FIRED_PER_ADVANCE = 3;

const num = (id: string) => Number(id.slice(1));
/** Time order: when it is due, then the order it was scheduled in. */
export const byDue = (a: Consequence, b: Consequence) =>
  a.due - b.due || num(a.id) - num(b.id);

/**
 * What fires when the clock reaches `to`: every pending consequence due by then (overdue ones
 * first), in time order, at most MAX_FIRED_PER_ADVANCE. The rest stay pending.
 */
export function dueBy(
  pending: readonly Consequence[],
  to: number,
): { fire: Consequence[]; keep: Consequence[]; deferred: number } {
  const due = pending.filter((c) => c.due <= to).sort(byDue);
  const fire = due.slice(0, MAX_FIRED_PER_ADVANCE);
  const fired = new Set(fire.map((c) => c.id));
  return {
    fire,
    keep: pending.filter((c) => !fired.has(c.id)),
    deferred: due.length - fire.length,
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
  let session = world.session;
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
      session,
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
  if (fire.length)
    changes.push({ path: sessionPath(ctx.today), content: session });
  return { changes, fired };
}

export const deferredWarning = (n: number): Warning => ({
  code: "CONSEQUENCES_DEFERRED",
  message: `${n} more scheduled consequence(s) came due; at most ${MAX_FIRED_PER_ADVANCE} fire per advance, so the rest fire first on the next one.`,
});

/** Refuses a schedule that would pass the cap. */
export const pendingRefusal = (pending: readonly Consequence[]) =>
  pending.length >= MAX_PENDING
    ? refuse(
        "TOO_MANY_PENDING",
        `${pending.length} consequences are already pending (at most ${MAX_PENDING}).`,
        "Cancel one with bardo time schedule --cancel <id>.",
      )
    : null;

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
    }
  | Refusal {
  const { fire, keep, deferred } = dueBy(engine.schedule.pending, to);
  const r = fireConsequences(fire, engine.clock, world, ctx);
  if (isRefusal(r)) return r;
  return {
    ...r,
    schedule: { next: engine.schedule.next, pending: keep },
    warnings: deferred ? [deferredWarning(deferred)] : [],
  };
}
