import type { EventLine } from "../log/events.ts";
import { type CalendarDef, minutesPerDay } from "../time/calendar.ts";
import { clockView } from "../time/clock.ts";
import { liveResults } from "./overrule.ts";

/** One day of the world log: what the world did, each result with its id and overrule. */
export interface WorldLogDay {
  readonly day: number;
  readonly date: string;
  readonly worldlog: readonly {
    readonly id: string;
    readonly kind: string;
    readonly text: string;
    readonly notable: boolean;
    readonly overruled: string | null;
  }[];
}

/**
 * `bardo world log --gm`: what the world did on its own, by day, newest last, of the events no
 * undo took back; the last `days` days that have anything (all with null).
 */
export function worldLog(
  events: readonly EventLine[],
  calendar: CalendarDef | null,
  days: number | null,
): WorldLogDay[] {
  const byDay = new Map<number, ReturnType<typeof liveResults>>();
  for (const r of liveResults(events))
    byDay.set(r.result.day, [...(byDay.get(r.result.day) ?? []), r]);
  const perDay = minutesPerDay(calendar);
  const all = [...byDay.keys()].sort((a, b) => a - b);
  return (days === null ? all : all.slice(-days)).map((d) => ({
    day: d + 1,
    date: clockView(d * perDay, calendar).text,
    worldlog: (byDay.get(d) ?? []).map(({ result, overruled }) => ({
      id: result.id,
      kind: result.kind,
      text: result.text,
      notable: result.notable === true,
      overruled,
    })),
  }));
}

/** The world log's lines. */
export const worldLogLines = (log: readonly WorldLogDay[]) =>
  log.length === 0
    ? [
        "The world has done nothing on its own yet (it moves as days pass, with the simulation module on).",
      ]
    : log.flatMap((d) => [
        `Day ${d.day} (${d.date}):`,
        ...d.worldlog.map(
          (r) =>
            `- ${r.id}${r.notable ? " *" : ""} ${r.text}${r.overruled === null ? "" : ` [overruled: ${r.overruled}]`}`,
        ),
      ]);
