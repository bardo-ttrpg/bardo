import type { SeenEvent, Sight } from "../sight/sight.ts";
import { seenFacts } from "./beliefs.ts";
import { BOND_PREFIX } from "./bonds.ts";
import { type Namer, readLine } from "./history.ts";

type Value = string | number | boolean;

/**
 * A holder's bond facts as a player view believes them, from its sight log alone (seenFacts):
 * each bond fact of `holder` it has news of, at its latest news; one it has none of, as `first`
 * has it (the holder's facts as they were before any change: commands/set.ts believedFacts with no
 * viewer). The same rule as every fact, so the property that proves seenFacts equal holds here.
 */
export function seenBondFacts(
  log: readonly SeenEvent[],
  holder: string,
  first: Readonly<Record<string, Value>>,
): Record<string, Value> {
  const out: Record<string, Value> = Object.fromEntries(
    Object.entries(first).filter(([k]) => k.startsWith(BOND_PREFIX)),
  );
  const prefix = `${holder}#${BOND_PREFIX}`;
  for (const [k, v] of seenFacts(log)) {
    if (!k.startsWith(prefix)) continue;
    const key = k.slice(holder.length + 1);
    if (v === null) delete out[key];
    else out[key] = v;
  }
  return out;
}

/**
 * The reply of a bond change to a player view, from its sight of the event alone: the line it
 * read, when it read the bond's own line; otherwise null (the unseen reply).
 */
export const seenBondReply = (
  sight: Sight | null,
  namer: Namer,
  command = "bond",
) =>
  sight !== null && sight.command === command && sight.line !== null
    ? readLine(sight.line, namer)
    : null;
