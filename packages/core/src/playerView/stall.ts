import type { SeenEvent } from "../sight/sight.ts";
import { undoneIn } from "./rerolls.ts";

/** Where a stall count starts: the touching event, and the clock when it happened. */
export interface SeenTouch {
  readonly seq: number;
  readonly at: number;
}

/**
 * A player view's stall counts, from its sight log alone (docs/perception.md, "Story records"):
 * how many events it saw came after event `seq`, and the latest event it saw, no undo having taken
 * it back, that moved each quest and each thread. An event it did not see neither moves a count
 * nor starts one.
 */
export function seenStalls(log: readonly SeenEvent[]): {
  readonly eventsSince: (seq: number) => number;
  readonly quest: (id: string) => SeenTouch | null;
  readonly thread: (id: string) => SeenTouch | null;
} {
  const shown = log.filter((s) => s.sight.line !== null);
  const undone = undoneIn(log);
  const quests = new Map<string, SeenTouch>();
  const threads = new Map<string, SeenTouch>();
  for (const s of [...shown].sort((a, b) => a.seq - b.seq)) {
    const t = s.sight.touches;
    if (t === undefined || s.sight.undoes !== undefined || undone.has(s.seq))
      continue;
    (t.kind === "quest" ? quests : threads).set(t.id, {
      seq: s.seq,
      at: s.minute,
    });
  }
  return {
    eventsSince: (seq) => shown.filter((s) => s.seq > seq).length,
    quest: (id) => quests.get(id) ?? null,
    thread: (id) => threads.get(id) ?? null,
  };
}
