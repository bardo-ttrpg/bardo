import {
  type AdvancementRule,
  type CreationRule,
  combatSettings,
  decideAdvance,
  decideXp,
  factHistory,
  isModuleOn,
  PARTY_VIEWER,
  parseAdvancement,
  parseCreation,
  ruleKindOf,
  seenBondReply,
  storedSight,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import type { Store } from "../store.ts";
import { counterReply } from "./counter.ts";
import {
  anyShown,
  calendarOf,
  clockNow,
  gmReplyFlag,
  guarded,
  opt,
  type Shown,
  type UnseenReply,
  unseenText,
} from "./shared.ts";

/** The campaign's rules of one growth kind that read, by id. */
const growthRules = <R>(
  store: Store,
  kind: "advancement" | "creation",
  parse: (text: string) => { ok: true; rule: R } | { ok: false; issue: string },
) =>
  Effect.gen(function* () {
    const out: { id: string; rule: R | null; issue: string | null }[] = [];
    for (const name of yield* store.listMarkdown("rules")) {
      const text = yield* store.read(`rules/${name}`);
      if (text === null || ruleKindOf(text) !== kind) continue;
      const p = parse(text);
      out.push({
        id: name.slice(0, -".md".length),
        rule: p.ok ? p.rule : null,
        issue: p.ok ? null : p.issue,
      });
    }
    return out;
  });

/** The campaign's one advancement rule; null when it has none. A broken one is BAD_FILE. */
export const advancementRule = (store: Store) =>
  Effect.gen(function* () {
    const all = yield* growthRules<AdvancementRule>(
      store,
      "advancement",
      parseAdvancement,
    );
    const first = all[0];
    if (first === undefined) return null;
    if (all.length > 1)
      return yield* bardoError(
        "BAD_FILE",
        `The campaign has ${all.length} advancement rules (${all.map((r) => r.id).join(", ")}): it keeps one.`,
        "Merge them into one, or remove one, then run bardo check --accept.",
      );
    if (first.rule === null)
      return yield* bardoError(
        "BAD_FILE",
        `rules/${first.id}.md does not read [${first.issue}].`,
        "bardo check names the problem. Fix it by hand, then run bardo check --accept.",
      );
    return first.rule;
  });

/** A creation rule by id, or the campaign's only one; null when there is none. */
export const creationRule = (store: Store, id: string | null) =>
  Effect.gen(function* () {
    const all = yield* growthRules<CreationRule>(
      store,
      "creation",
      parseCreation,
    );
    const found =
      id === null
        ? all.length === 1
          ? all[0]
          : undefined
        : all.find((r) => r.id === id);
    if (found === undefined) {
      if (id === null && all.length > 1)
        return yield* bardoError(
          "USAGE",
          `The campaign has ${all.length} creation rules: name one with --by-rule (${all.map((r) => r.id).join(", ")}).`,
        );
      return null;
    }
    if (found.rule === null)
      return yield* bardoError(
        "BAD_FILE",
        `rules/${found.id}.md does not read [${found.issue}].`,
        "bardo check names the problem. Fix it by hand, then run bardo check --accept.",
      );
    return found.rule;
  });

const who = Argument.String("character").pipe(
  Argument.withDescription("The character or NPC"),
);
const reasonFlag = Flag.String("reason").pipe(
  Flag.withDescription("Why (the deed, the session's end)"),
  Flag.optional,
);

export const xp = Command.make(
  "xp",
  {
    id: who,
    amount: Argument.String("n").pipe(
      Argument.withDescription("How much experience: a whole number"),
    ),
    reason: reasonFlag,
    gmReply: gmReplyFlag,
  },
  (input) =>
    guarded(input.gmReply, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const rule = yield* advancementRule(store);
        const entity = yield* store.entity(input.id);
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const r = yield* store.commit((ctx) =>
          decideXp(
            {
              id: input.id,
              amount: input.amount,
              reason: opt(input.reason),
            },
            {
              rule,
              entity,
              defeat: isModuleOn(config, "combat")
                ? combatSettings(config).defeat
                : null,
              party: config.party,
              entities: map,
              calendar,
            },
            ctx,
          ),
        );
        return yield* counterReply(store, lens, r);
      }),
    ),
).pipe(
  Command.withDescription(
    "Add experience by the campaign's advancement rule (a counter change)",
  ),
);

export const advance = Command.make(
  "advance",
  { id: who, reason: reasonFlag, gmReply: gmReplyFlag },
  (input) =>
    guarded(input.gmReply, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const rule = yield* advancementRule(store);
        const entity = yield* store.entity(input.id);
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const r = yield* store.commitWitnessed(
          ({ ctx, knowledge, events }) =>
            decideAdvance(
              { id: input.id, reason: opt(input.reason) },
              {
                entity,
                rule,
                party: config.party,
                entities: map,
                calendar,
                beliefs: {
                  facts: factHistory(events),
                  claims: config.party.flatMap((p) => knowledge(p).claims),
                },
              },
              ctx,
            ),
          { events: true },
        );
        // the reply is the party's sight of the advance; the GM's is the whole of it
        const { events } = yield* store.logs;
        const e = events.lines.find((x) => x.seq === r.seq);
        const line =
          lens.kind === "gm"
            ? (e?.summary ?? null)
            : seenBondReply(
                e === undefined
                  ? null
                  : (storedSight(e, PARTY_VIEWER, config.party) ?? null),
                lens,
                "advance",
              );
        if (line === null)
          return anyShown({
            command: "advance",
            revision: r.seq,
            data: {
              seen: false,
              line: null,
              clock: yield* clockNow(store),
            },
            warnings: [],
            text: (d) => unseenText(d),
          } satisfies Shown<UnseenReply>);
        const o = r.plan.output;
        return anyShown({
          command: "advance",
          revision: r.seq,
          data:
            lens.kind === "gm"
              ? { advanceLine: line, ...o }
              : { advanceLine: line },
          warnings: [],
          text: (d) => `${d.advanceLine}.`,
        } satisfies Shown<{ advanceLine: string }>);
      }),
    ),
).pipe(
  Command.withDescription(
    "Apply the next level of the advancement rule, once its threshold is met",
  ),
);
