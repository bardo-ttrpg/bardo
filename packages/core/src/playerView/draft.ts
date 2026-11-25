import { resolveNames, type SeenEvent } from "../sight/sight.ts";
import type { Namer } from "./history.ts";
import { undoneIn } from "./rerolls.ts";

/**
 * What happened since event `since` as a player view saw it, for the agent to write a recap
 * from, from its sight log alone (ADR 0007): the events it saw, its own rolls, the places a
 * viewer went to, the people it met, and the quest, thread and clue lines. Its texts are left for
 * the caller to redact, as the rest of the draft is.
 */
export function playerDraft(
  log: readonly SeenEvent[],
  namer: Namer,
  input: {
    readonly since: number;
    readonly sessionNo: number | null;
    readonly view: "party" | "character" | "gm";
  },
) {
  const undone = undoneIn(log);
  const inRange = log.filter(
    (s) =>
      s.seq > input.since && s.sight.undoes === undefined && !undone.has(s.seq),
  );
  const seen = inRange.flatMap((s) =>
    s.sight.line === null
      ? []
      : [
          {
            s,
            summary: resolveNames(s.sight.line, (id) => namer.display(id).name),
          },
        ],
  );
  const unique = (list: readonly string[]) => [...new Set(list)];
  const visited = unique(seen.flatMap(({ s }) => s.sight.visits ?? []));
  const met = unique(
    seen.flatMap(({ s }) =>
      s.sight.names.flatMap((n) => (n.kind === "npc" ? [n.id] : [])),
    ),
  );
  const names = (t: string) => resolveNames(t, (id) => namer.display(id).name);
  const rolls = log.flatMap((s) =>
    s.seq > input.since && !undone.has(s.seq)
      ? (s.sight.dice ?? []).map((d) => d)
      : [],
  );
  return {
    view: input.view,
    sessionNo: input.sessionNo,
    sinceEvent: input.since,
    draftEvents: seen.map(({ s, summary }) => ({
      seq: s.seq,
      command: s.sight.command,
      summary,
    })),
    draftRolls: rolls.map((r) => ({
      id: r.id,
      who: r.who,
      expr: r.expr,
      ...(r.target === undefined ? {} : { target: names(r.target) }),
      total: r.total,
      band: r.band,
      ...(r.forced
        ? { reason: null, forced: true as const }
        : { reason: r.reason === null ? null : names(r.reason) }),
      ...(r.label === undefined ? {} : { label: names(r.label) }),
    })),
    draftVisited: visited.map((id) => namer.display(id)),
    draftMet: met.map((id) => namer.display(id)),
    storyChanges: seen
      .filter(
        ({ s }) => s.sight.command === "quest" || s.sight.command === "thread",
      )
      .map(({ summary }) => summary),
    cluesFound: seen
      .filter(({ s }) => s.sight.command === "clue")
      .map(({ summary }) => summary),
  };
}
