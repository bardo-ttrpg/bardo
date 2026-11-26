/**
 * The safety stop: anyone at the table may pause the game (an X-card) at any time. While it is
 * paused, nothing that changes the game runs but undo, the limits, resume and a session-zero
 * answer to the limits question; the read-only views run as always. A pause stands in the log:
 * it is never undone (undo while paused rewinds the game, and the pause stays), and resume ends
 * it. Its reason is the GM's alone.
 */
import { type Noop, type Plan, plan, validLine } from "../commands/plan.ts";
import { type Refusal, refuse } from "../errors.ts";
import type { EventLine } from "../log/events.ts";
import type { CommitContext } from "../world.ts";

export interface Pause {
  /** The event that paused the game. */
  readonly seq: number;
  readonly minute: number;
  readonly reason: string | null;
}

/** The pause standing now, from the log: the latest pause with no resume after it, or null. */
export function pauseOf(events: readonly EventLine[]): Pause | null {
  let now: Pause | null = null;
  for (const e of events) {
    if (e.command !== "pause" || e.undoes !== null) continue;
    if (e.data.action === "pause")
      now = {
        seq: e.seq,
        minute: e.minute,
        reason: typeof e.data.reason === "string" ? e.data.reason : null,
      };
    else if (e.data.action === "resume") now = null;
  }
  return now;
}

/**
 * The events a paused game still records: undo, the limits, pause and resume, and the files'
 * own bookkeeping, which changes nothing in the game (adopting a hand edit, repairing a torn
 * log, writing the guide again, a format upgrade).
 */
const KEEPS_RUNNING: ReadonlySet<string> = new Set([
  "undo",
  "limits",
  "pause",
  "accept",
  "repair",
  "guide",
  "upgrade",
]);

/**
 * Whether a change may run while paused: those above, and the limits answer of session zero (a
 * safety edit is always possible).
 */
export function runsWhilePaused(
  command: string,
  data: Readonly<Record<string, unknown>>,
): boolean {
  if (KEEPS_RUNNING.has(command)) return true;
  return (
    command === "setup" &&
    data.action === "answer" &&
    data.question === "limits"
  );
}

export const PAUSE_HINT =
  "Stop the scene and check in with the players. Rewind with bardo undo or skip past it, as they choose, then run bardo resume.";

/** PAUSED for a change that waits for the pause to end; null when it may run. */
export function pauseGate(
  command: string,
  data: Readonly<Record<string, unknown>>,
  events: readonly EventLine[],
): Refusal | null {
  if (runsWhilePaused(command, data)) return null;
  const p = pauseOf(events);
  if (p === null) return null;
  return refuse(
    "PAUSED",
    `The game is paused (a safety stop, event ${p.seq}): nothing changes until bardo resume.`,
    PAUSE_HINT,
  );
}

export interface PauseOutput {
  readonly gamePaused: boolean;
  /** The event that paused the game. */
  readonly pausedAt: number | null;
}

export function decidePause(
  input: { readonly reason: string | null },
  events: readonly EventLine[],
  ctx: CommitContext,
): Plan<PauseOutput> | Noop<PauseOutput> | Refusal {
  if (input.reason !== null && !validLine(input.reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  const p = pauseOf(events);
  if (p !== null)
    return { noop: true, output: { gamePaused: true, pausedAt: p.seq } };
  return plan({
    command: "pause",
    summary: `The game is paused: a safety stop${input.reason ? ` (${input.reason})` : ""}`,
    data: {
      action: "pause",
      ...(input.reason === null ? {} : { reason: input.reason }),
    },
    undoable: false,
    output: { gamePaused: true, pausedAt: ctx.seq },
  });
}

export function decideResume(
  events: readonly EventLine[],
): Plan<PauseOutput> | Noop<PauseOutput> {
  const p = pauseOf(events);
  if (p === null)
    return { noop: true, output: { gamePaused: false, pausedAt: null } };
  return plan({
    command: "pause",
    summary: "The game resumes",
    data: { action: "resume", from: p.seq },
    undoable: false,
    output: { gamePaused: false, pausedAt: p.seq },
  });
}
