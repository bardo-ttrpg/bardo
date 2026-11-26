import type { EventLine } from "../log/events.ts";
import { eventSpecOf } from "../log/registry.ts";
import type { ShownEvent } from "./history.ts";

/** The keys of an event's data that name the people, places and things it involved. */
const NAMING_KEYS = [
  "who",
  "target",
  "vs",
  "id",
  "toward",
  "faction",
  "teller",
  "listener",
  "holder",
  "by",
  "witnesses",
  "movers",
  "to",
  "from",
  "at",
] as const;

const ids = (x: unknown): string[] =>
  typeof x === "string"
    ? [x]
    : Array.isArray(x)
      ? x.filter((v): v is string => typeof v === "string")
      : [];

/** Whether `viewers` went on this move or journey, rather than watched it (EventSpec.visits). */
export const wentOn = (e: EventLine, viewers: readonly string[]) =>
  eventSpecOf(e)?.visits === true &&
  ids(e.data.witnesses).some((w) => viewers.includes(w));

/**
 * The entities an event names in its data (who, where, what), its travel legs' places included.
 * A move's `from` maps each mover to where they left: the places `viewers` left (as world's
 * visited places read it), none without them. A move or a journey none of `viewers` went on names
 * its movers alone: those who only watched it saw no other place (review m10-fixes-6 P1-1).
 */
export const namedIn = (
  e: EventLine,
  viewers: readonly string[] = [],
): string[] =>
  eventSpecOf(e)?.visits === true && !wentOn(e, viewers)
    ? ids(e.data.movers)
    : [
        ...NAMING_KEYS.flatMap((k) => ids(e.data[k])),
        ...(typeof e.data.from === "object" && e.data.from !== null
          ? Object.entries(e.data.from).flatMap(([who, at]) =>
              viewers.includes(who) ? ids(at) : [],
            )
          : []),
        ...(Array.isArray(e.data.legs)
          ? e.data.legs.flatMap((l) =>
              typeof l === "object" && l !== null && "to" in l ? ids(l.to) : [],
            )
          : []),
      ];

/**
 * The ids an event names only as a witness, or, outside a move or journey, as where something
 * came from (a give's giver, a learn's teller): a view knows them from it only if it perceived
 * them there (sight/perceive.ts).
 */
export const bystandersIn = (e: EventLine): ReadonlySet<string> => {
  const giver = eventSpecOf(e)?.visits !== true;
  const about = new Set(
    NAMING_KEYS.filter(
      (k) => k !== "witnesses" && (k !== "from" || !giver),
    ).flatMap((k) => ids(e.data[k])),
  );
  return new Set(
    [...ids(e.data.witnesses), ...(giver ? ids(e.data.from) : [])].filter(
      (id) => !about.has(id),
    ),
  );
};

/**
 * The entities a view may come to know of from an event's line: a stand-in's own names, or what
 * the event names (namedIn) but those its line leaves out (ShownEvent.unnamed).
 */
export const lineNames = (
  e: EventLine,
  line: ShownEvent,
  viewers: readonly string[],
): string[] =>
  line.known !== undefined
    ? [...line.known]
    : line.standIn
      ? [...line.names]
      : namedIn(e, viewers).filter((id) => !line.unnamed.includes(id));
