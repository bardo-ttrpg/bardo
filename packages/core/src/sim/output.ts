import type { EngineState } from "../state.ts";
import type { Lens } from "../views/lens.ts";
import { DIGEST_SHOWN, type TickResult } from "./results.ts";
import type { SimRun } from "./tick.ts";

/** What an event that ran ticks records of them, and what its output carries for the GM's reply. */
export interface SimRecord {
  /** Days crossed, and the first and last day ticked (0-based). */
  readonly days: number;
  readonly first: number;
  readonly last: number;
  readonly results: readonly TickResult[];
  /** Results past the cap, counted only. */
  readonly more?: number;
}

export const simRecord = (ran: SimRun): SimRecord => ({
  days: ran.days,
  first: ran.first,
  last: ran.last,
  results: ran.results,
  ...(ran.more ? { more: ran.more } : {}),
});

/** The event data of the ticks an event ran: `sim`, which no player view reads. */
export const simData = (ran: SimRun | undefined) =>
  ran ? { sim: simRecord(ran) } : {};

/** The engine state the ticks leave (the stock, the rumours and the rate shifts). */
export const simStateOf = (
  ran: SimRun | undefined,
): Pick<EngineState, "sim" | "shifts"> =>
  ran ? { sim: ran.sim, shifts: ran.shifts } : {};

/** An output with what the world did, for the GM's reply alone. */
export type WithSim<O> = O & { readonly sim?: SimRecord };

export const withSimOutput = <O extends object>(
  o: O,
  ran: SimRun | undefined,
): WithSim<O> => (ran ? { ...o, sim: simRecord(ran) } : o);

/** An output without what the world did: what every view but the GM's reads. */
export const withoutSim = <O extends object>(o: WithSim<O>): O => {
  const { sim: _, ...rest } = o;
  return rest as O;
};

/**
 * The world's digest as the GM's reply shows it ("While you were away"), the first few results
 * and how many more; nothing in any other view.
 */
export const simView = (o: { readonly sim?: SimRecord }, lens: Lens) =>
  lens.kind === "gm" && o.sim && o.sim.days > 0
    ? {
        whileAway: {
          days: o.sim.days,
          shown: o.sim.results.slice(0, DIGEST_SHOWN).map((r) => ({
            id: r.id,
            day: r.day + 1,
            text: r.text,
          })),
          more:
            o.sim.results.length -
            Math.min(o.sim.results.length, DIGEST_SHOWN) +
            (o.sim.more ?? 0),
        },
      }
    : {};
export type SimView = NonNullable<ReturnType<typeof simView>["whileAway"]>;

/** The digest's lines; none when the view has none. */
export const digestLines = (d: { readonly whileAway?: SimView }): string[] => {
  const w = d.whileAway;
  if (!w) return [];
  if (w.shown.length === 0)
    return [
      `While you were away (${w.days} day${w.days === 1 ? "" : "s"}): the world did nothing of note.`,
    ];
  return [
    `While you were away (${w.days} day${w.days === 1 ? "" : "s"}):`,
    ...w.shown.map((r) => `- day ${r.day}: ${r.text} [${r.id}]`),
    ...(w.more > 0
      ? [`...and ${w.more} more: bardo world log --gm lists every one.`]
      : []),
    "Narrate only what the party sees or hears; bardo overrule <id> --reason takes one back.",
  ];
};
