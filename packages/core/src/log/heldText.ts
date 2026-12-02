import { isRecord } from "../guards.ts";

/**
 * How a player view words what a check or the clock did to counters and conditions (the belief
 * rule, views/held.ts): a party character's counter from the value the party believed before;
 * an NPC's or a thing's counter only by how much it changed and the dice, never its values; a
 * secret counter only that it changed.
 */
export interface HeldWords {
  readonly name: (id: string) => string;
  /** What the player views believed a party character's counter held before this event; `truth` when they knew of no --gm change. */
  readonly counterBefore: (
    holder: string,
    counter: string,
    truth: number | null,
  ) => number | null;
  /** Whether the view believed `holder` had `condition` before this event; absent: the truth's own words. */
  readonly knew?: (holder: string, condition: string) => boolean;
}

/** "Hollis is now cursed (for 1h)", from whether the reader believed they had it before. */
export const conditionWords = (
  who: string,
  condition: string,
  knew: boolean,
  has: boolean,
  lasts: string | null,
) =>
  `${who} ${knew === has ? (has ? "is" : "is not") : has ? "is now" : "is no longer"} ${condition}${lasts !== null ? ` (for ${lasts})` : ""}`;

const num = (x: unknown) => (typeof x === "number" ? x : null);

/** Whether `name` is a secret counter of its holder: also under its `secret:`, so no player view reads its values. */
export const isSecretCounter = (
  h: { readonly secret: Readonly<Record<string, unknown>> },
  name: string,
) => Object.hasOwn(h.secret, name);

/** A counter changed by hand or by a level, in words: a secret counter only that it changed. */
export const counterChangeWords = (
  key: string,
  before: number | null,
  after: number,
  secret: boolean,
) =>
  secret
    ? `the secret counter ${key} changed`
    : `${key} ${before === null ? "set" : before} to ${after}`;

/** One applied counter change as a player view words it; `before` is what the party believed. */
export function counterWords(
  a: {
    readonly counter: string;
    readonly amount: number;
    readonly after: number | null;
    readonly secret: boolean;
    readonly party: boolean;
    readonly setValue: boolean;
    readonly dice: string | null;
  },
  who: string,
  before: number | null,
): string {
  const dice = a.dice ? ` (${a.dice})` : "";
  if (a.secret) return `${who}: the secret counter ${a.counter} changed`;
  if (a.party)
    return `${who} ${a.counter} ${before ?? "unset"} to ${a.after}${dice}`;
  if (a.setValue) return `${who}'s ${a.counter} changes${dice}`;
  return a.amount < 0
    ? `${who} takes ${-a.amount} ${a.counter}${dice}`
    : `${who} gains ${a.amount} ${a.counter}${dice}`;
}

/**
 * The lines of a check's effects as a player view sees them, from its event's data: each effect
 * in order, then who it defeated.
 */
export function effectWords(fx: unknown, words: HeldWords): string[] {
  if (!isRecord(fx)) return [];
  const lines: string[] = [];
  // a counter changed twice in one check: the second from what the first left
  const now = new Map<string, number | null>();
  // a condition as the view believed it before, then as this check left it
  const held = new Map<string, boolean>();
  for (const a of Array.isArray(fx.applied) ? fx.applied : []) {
    if (!isRecord(a) || typeof a.who !== "string") continue;
    const who = words.name(a.who);
    if (a.kind === "condition" && typeof a.condition === "string") {
      const add = a.op === "add";
      const lasts = typeof a.lasts === "string" ? ` (${a.lasts})` : "";
      if (!words.knew) {
        lines.push(
          add
            ? `${who} is ${a.changed === true ? "now " : "still "}${a.condition}${lasts}`
            : `${who} is no longer ${a.condition}`,
        );
        continue;
      }
      const k = `${a.who}#${a.condition}`;
      const knew = held.get(k) ?? words.knew(a.who, a.condition);
      held.set(k, add);
      lines.push(
        `${conditionWords(who, a.condition, knew, add, null)}${lasts}`,
      );
      continue;
    }
    if (a.kind !== "counter" || typeof a.counter !== "string") continue;
    const k = `${a.who}#${a.counter}`;
    const before = now.has(k)
      ? (now.get(k) ?? null)
      : words.counterBefore(a.who, a.counter, num(a.before));
    now.set(k, num(a.after));
    lines.push(
      counterWords(
        {
          counter: a.counter,
          amount: num(a.amount) ?? 0,
          after: num(a.after),
          secret: a.secret === true,
          party: a.party === true,
          setValue: a.setValue === true,
          dice: typeof a.dice === "string" ? a.dice : null,
        },
        who,
        before,
      ),
    );
  }
  for (const id of Array.isArray(fx.defeated) ? fx.defeated : [])
    if (typeof id === "string")
      lines.push(`${words.name(id)} is defeated and out of the fight`);
  return lines;
}

/**
 * "; Gob is no longer bleeding" for the conditions that ended in an event and that the view
 * saw end: it knew of the condition, and one of its viewers was there when it ended. `sees`
 * gets a told time's learners (`told`) for the end of one.
 */
export function endedWords(
  ended: unknown,
  sees: (
    holder: string,
    condition: string,
    witnesses: unknown,
    told: readonly string[] | undefined,
  ) => boolean,
  name: (id: string) => string,
): string {
  const seen = new Set<string>();
  return (Array.isArray(ended) ? ended : [])
    .flatMap((x) => {
      if (
        !isRecord(x) ||
        typeof x.holder !== "string" ||
        typeof x.condition !== "string" ||
        !sees(
          x.holder,
          x.condition,
          x.witnesses,
          x.told === true
            ? (Array.isArray(x.witnesses) ? x.witnesses : []).filter(
                (w): w is string => typeof w === "string",
              )
            : undefined,
        )
      )
        return [];
      // a told end and the truth's own, each seen by one of the viewers, are one end to the view
      const key = `${x.holder}#${x.condition}`;
      if (seen.has(key)) return [];
      seen.add(key);
      return [`; ${name(x.holder)} is no longer ${x.condition}`];
    })
    .join("");
}
