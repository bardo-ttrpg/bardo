import {
  engineOf,
  type FileWrite,
  type Plan,
  plan,
  validLine,
} from "../commands/plan.ts";
import { serializeEntityFile } from "../entity/entityFile.ts";
import { type Refusal, refuse } from "../errors.ts";
import { type EventLine, undoneSeqs } from "../log/events.ts";
import type { EngineState } from "../state.ts";
import type { ProgressClock } from "../story/clocks.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { effectivePlace } from "../world/whereabouts.ts";
import type { CommitContext, Entity } from "../world.ts";
import { CHRONICLE_PATH, chronicleWithout } from "./chronicle.ts";
import { type SimChange, simResultsOf, type TickResult } from "./results.ts";
import { MAX_SHIFT, simState } from "./state.ts";
import { setStock } from "./stock.ts";
import { SIM_DEFAULTS } from "./tuning.ts";

/** The results the world's ticks made, of the events no undo took back, with when each was overruled. */
export function liveResults(events: readonly EventLine[]): {
  readonly result: TickResult;
  readonly seq: number;
  readonly overruled: string | null;
}[] {
  const undone = undoneSeqs(events);
  const live = events.filter((e) => !undone.has(e.seq) && e.undoes === null);
  const overruled = new Map<string, string>();
  for (const e of live)
    if (e.command === "overrule" && typeof e.data.id === "string")
      overruled.set(
        e.data.id,
        typeof e.data.reason === "string" ? e.data.reason : "",
      );
  return live.flatMap((e) =>
    simResultsOf(e.data).map((result) => ({
      result,
      seq: e.seq,
      overruled: overruled.get(result.id) ?? null,
    })),
  );
}

export interface OverruleOutput {
  readonly id: string;
  readonly text: string;
  readonly reason: string;
  /** What was taken back, in words; what no longer stood as the result left it is left as it is. */
  readonly reverted: readonly string[];
}

/**
 * `bardo overrule <result> --reason`: the agent overrules one thing the world did, with a stated
 * reason, logged (ADR 0006). It takes back what the result changed where that still stands as the
 * result left it: a clock's segments, an NPC's leg (unless the party stands at either end: then
 * the party would see it, and the agent narrates instead), a market's stock, a rate's drift, a
 * rumour's spreading (who heard it keep it), its chronicle line. One event, nobody perceives it,
 * and undo takes it back.
 */
export function decideOverrule(
  input: {
    readonly id: string;
    readonly reason: string | null;
    /** The GM's reply was asked for: a refusal may name who is where. */
    readonly gm?: boolean;
  },
  world: {
    readonly events: readonly EventLine[];
    readonly entities: ReadonlyMap<string, Entity>;
    readonly party: readonly string[];
    readonly calendar: CalendarDef | null;
    readonly chronicle: string | null;
    /** The pack's cap on a rate's drift (tuning rateCap), which a tick never passes either. */
    readonly rateCap?: number;
  },
  ctx: CommitContext,
): Plan<OverruleOutput> | Refusal {
  if (input.reason === null)
    return refuse(
      "REASON_REQUIRED",
      'An overrule needs --reason "<why>": it is logged.',
    );
  if (!validLine(input.reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  const found = liveResults(world.events).find((x) => x.result.id === input.id);
  if (!found)
    return refuse(
      "UNKNOWN_RESULT",
      `No result of the world's has the id “${input.id}”.`,
      "bardo world log --gm lists them, with their ids.",
    );
  if (found.overruled !== null)
    return refuse("ALREADY_OVERRULED", `${input.id} was overruled already.`);
  const engine = engineOf(ctx);
  const partyAt = new Set(
    world.party.flatMap((id) => {
      const e = world.entities.get(id);
      const at = e
        ? effectivePlace(e, world.entities, world.calendar, engine.clock)
        : null;
      return at === null ? [] : [at];
    }),
  );
  let clocks = [...(engine.clocks ?? [])];
  const stock = Object.fromEntries(
    Object.entries(engine.sim?.stock ?? {}).map(([m, g]) => [m, { ...g }]),
  );
  const shifts: Record<string, number> = { ...(engine.shifts ?? {}) };
  let rumours = [...(engine.sim?.rumours ?? [])];
  const changes: FileWrite[] = [];
  const reverted: string[] = [];
  /** How much of a change `by` still stands in `now`: never more than is left of it on its side. */
  const left = (by: number, now: number) =>
    by > 0 ? Math.min(by, Math.max(0, now)) : -Math.min(-by, Math.max(0, -now));
  for (const c of found.result.changes) {
    const r = revert(c);
    if (typeof r !== "string") return r;
    if (r !== "") reverted.push(r);
  }
  // a result whose every change is gone (recovered, ticked back, walked on) has nothing to take
  // back; but the GM can always correct the record: its chronicle line goes, and the overrule is
  // logged (review m16 round 2 P3-2)
  if (
    found.result.changes.length > 0 &&
    reverted.length === 0 &&
    chronicleWithout(world.chronicle, input.id) === null
  )
    return refuse(
      "RESULT_GONE",
      `Nothing ${input.id} changed still stands as it left it.`,
      "bardo world log --gm shows what the world did since.",
    );
  function revert(c: SimChange): string | Refusal {
    switch (c.kind) {
      case "clock": {
        const k = clocks.find((x) => x.id === c.clock);
        if (!k) return "";
        // a gain stands as far as the clock still has segments; a setback, as far as it lacks them
        const value =
          k.value - left(c.by, c.by > 0 ? k.value : k.value - k.segments);
        if (value === k.value) return "";
        const { filled: _f, filledAt: _a, ...open } = k;
        const next: ProgressClock = value < k.segments ? open : { ...k, value };
        clocks = clocks.map((x) => (x.id === k.id ? { ...next, value } : x));
        return `${k.name}: ${k.value}/${k.segments} to ${value}/${k.segments}`;
      }
      case "moved": {
        const e = world.entities.get(c.who);
        if (!e || e.header.at !== c.to) return "";
        if (partyAt.has(c.from) || partyAt.has(c.to))
          return refuse(
            "OVERRULE_SEEN",
            // the NPC is named in the GM's reply alone (review m16 P3)
            input.gm
              ? `The party stands where ${e.header.name} would go back from or to: narrate it instead.`
              : "Taking that result back would change what the party sees where it stands: narrate it instead.",
          );
        changes.push({
          path: e.path,
          content: serializeEntityFile({ ...e.header, at: c.from }, e.body),
        });
        // walked back off a goal's place: the goal is not reached any more (#76)
        clocks = clocks.map((k) => {
          if (k.npc !== c.who || k.toward !== c.to || k.reached === undefined)
            return k;
          const { reached: _r, ...open } = k;
          return open;
        });
        return `${e.header.name} is back at ${world.entities.get(c.from)?.header.name ?? c.from}`;
      }
      case "stock": {
        // only what is left of it off the usual, never past the usual (review m16 P2-2)
        const now = stock[c.market]?.[c.good] ?? 0;
        const back = left(c.by, now);
        if (back === 0) return "";
        setStock(stock, c.market, c.good, now - back);
        return `${c.market}: ${c.good} stock ${back > 0 ? "-" : "+"}${Math.abs(back)}`;
      }
      case "rate": {
        // a rate drifts both ways, toward the pack's rate too: the drift taken back is the whole
        // step, not only its part past the pack's rate, as stock's is (#76)
        const now = shifts[c.currency] ?? 0;
        if (c.by === 0) return "";
        const cap = Math.min(world.rateCap ?? SIM_DEFAULTS.rateCap, MAX_SHIFT);
        const next = Math.max(-cap, Math.min(cap, now - c.by));
        if (next === now) return "";
        if (next === 0) delete shifts[c.currency];
        else shifts[c.currency] = next;
        return `${c.currency}: rate drift taken back`;
      }
      case "rumour": {
        if (!rumours.some((r) => r.id === c.rumour)) return "";
        rumours = rumours.filter((r) => r.id !== c.rumour);
        return "the rumour spreads no further";
      }
    }
  }
  const chronicle = chronicleWithout(world.chronicle, input.id);
  if (chronicle !== null) {
    changes.push({ path: CHRONICLE_PATH, content: chronicle });
    reverted.push("its chronicle line");
  }
  const state: EngineState = {
    ...engine,
    clocks,
    sim: simState(stock, rumours),
    shifts,
  };
  return plan({
    command: "overrule",
    summary: `Overruled ${input.id} (${input.reason}): ${found.result.text}${reverted.length ? `; ${reverted.join("; ")}` : ""}`,
    data: {
      action: "result",
      id: input.id,
      of: found.seq,
      kind: found.result.kind,
      text: found.result.text,
      reason: input.reason,
      reverted,
    },
    changes,
    state,
    output: {
      id: input.id,
      text: found.result.text,
      reason: input.reason,
      reverted,
    },
  });
}
