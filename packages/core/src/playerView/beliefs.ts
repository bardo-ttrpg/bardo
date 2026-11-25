import type { SeenEvent } from "../sight/sight.ts";
import { undoneIn } from "./rerolls.ts";

/**
 * The counters a view believes, from its sight log alone: for each holder and counter whose
 * change it saw (a party character's own, or a thing one of them carries), the value its latest
 * seen change left, no undo having taken it back. A change it did not see (a --gm one) leaves the
 * value it last saw. Keyed `<holder>#<counter>`; a counter it saw no change of is not in it, and
 * reads as the file has it (views/held.ts believedCounter, which the differential test proves
 * equal on every counter in it).
 */
export function seenCounters(
  log: readonly SeenEvent[],
): ReadonlyMap<string, number | null> {
  const undone = undoneIn(log);
  const out = new Map<string, number | null>();
  for (const s of [...log].sort((a, b) => a.seq - b.seq)) {
    if (s.sight.undoes !== undefined || undone.has(s.seq)) continue;
    for (const h of s.sight.held ?? [])
      if (h.kind === "counter" && typeof h.after !== "boolean")
        out.set(`${h.holder}#${h.key}`, h.after);
  }
  return out;
}
