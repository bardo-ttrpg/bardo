import type { Warning } from "../errors.ts";
import type { Combatant, Fight } from "../state.ts";

export const MAX_COMBATANTS = 32;

export const inFight = (f: Fight) => f.order.filter((c) => c.left === null);
export const currentOf = (f: Fight): Combatant | null =>
  f.order[f.current]?.left === null ? (f.order[f.current] ?? null) : null;

/** The fight with the turn passed to the next combatant still in it; null when none is. */
export function nextTurn(f: Fight): Fight | null {
  const n = f.order.length;
  if (inFight(f).length === 0) return null;
  let i = f.current;
  let round = f.round;
  for (let step = 0; step < n; step++) {
    i++;
    if (i >= n) {
      i = 0;
      round++;
    }
    if (f.order[i]?.left === null)
      return { ...f, current: i, round, turns: f.turns + 1 };
  }
  return null;
}

/**
 * The fight with `id` in it: a newcomer after `after` (or last), someone who had left back in
 * their old place (or after `after`). Whoever has the turn keeps it.
 */
export function joinFight(f: Fight, id: string, after: string | null): Fight {
  const holder = f.order[f.current]?.id;
  const rest = f.order.filter((c) => c.id !== id);
  const was = f.order.find((c) => c.id === id);
  const joined: Combatant = {
    id,
    init: was?.init ?? null,
    left: null,
    ...(was?.secretInit ? { secretInit: true as const } : {}),
  };
  let order: Combatant[];
  if (after !== null) {
    const at = rest.findIndex((c) => c.id === after);
    order = [...rest.slice(0, at + 1), joined, ...rest.slice(at + 1)];
  } else if (was) order = f.order.map((c) => (c.id === id ? joined : c));
  else order = [...rest, joined];
  const current = Math.max(
    0,
    order.findIndex((c) => c.id === holder),
  );
  return { ...f, order, current };
}

/** The fight with `id` out of it. The turn stays where it is until the next `fight turn`. */
export const leaveFight = (
  f: Fight,
  id: string,
  reason: string | null,
): Fight => ({
  ...f,
  order: f.order.map((c) => (c.id === id ? { ...c, left: { reason } } : c)),
});

/** The one side that still has anyone in the fight, when the fight has sides and only one does. */
export function standingSide(f: Fight): string | null {
  const sides = new Set(f.order.flatMap((c) => (c.side ? [c.side] : [])));
  if (sides.size < 2) return null;
  const left = new Set(inFight(f).flatMap((c) => (c.side ? [c.side] : [])));
  return left.size === 1 ? ([...left][0] ?? null) : null;
}

/** The warning that only one side has anyone still in the fight, or none. */
export const oneSideLeft = (f: Fight | null): Warning[] => {
  const side = f === null ? null : standingSide(f);
  return side === null
    ? []
    : [
        {
          code: "ONE_SIDE_LEFT",
          message: `Only the side ${side} has anyone still in the fight. End it with bardo fight end when the story agrees.`,
        },
      ];
};
