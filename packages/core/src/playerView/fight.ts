import type { PresentFight } from "../sight/sight.ts";
import type { Namer } from "./history.ts";

/**
 * The running fight as a player view shows it (`bardo fight`, the brief's fight), from its sight
 * of the present alone (docs/perception.md, "Fights"): the round and turns it was shown, whose
 * turn it is, and the order as it last saw each combatant, named as the view knows them now. The
 * shape of commands/fight.ts FightView for a status.
 */
export function playerFight(f: PresentFight, namer: Namer) {
  return {
    action: "status" as const,
    round: f.round,
    turns: f.turns,
    current: f.current === null ? null : namer.display(f.current),
    order: f.order.map((c) => ({
      ...c,
      ...namer.display(c.id),
      id: namer.display(c.id).id,
      init: c.init,
    })),
    ...(f.standing === undefined ? {} : { standing: f.standing }),
  };
}
