import {
  beliefsOf,
  type Claim,
  changeText,
  decideGive,
  decideSet,
  factHistory,
  type GiveView,
  giveGateData,
  giveTarget,
  giveView,
  isModuleOn,
  type SetView,
  setGateData,
  setView,
  tonguesOf,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import { sightReply } from "./items.ts";
import { worldTongues } from "./lang.ts";
import {
  anyShown,
  beliefsBefore,
  calendarOf,
  clockNow,
  gmReplyFlag,
  guarded,
  isUnseen,
  many,
  namedIn,
  opt,
  partyReply,
  type Shown,
  type UnseenReply,
  unseenText,
  waitsForSetup,
} from "./shared.ts";
import { endedLines } from "./time.ts";

const setText = (d: SetView) => {
  const open = d.factChanges.filter((c) => !c.secret);
  const secret = d.factChanges.length - open.length;
  const changes = open.map((c) =>
    changeText(c.factKey, c.factBefore, c.factAfter, "->"),
  );
  const seen = d.witnesses.map((w) => w.name).join(", ");
  return [
    d.factChanges.length === 0 && !d.partySaw
      ? `Set ${d.name}: no party member saw it, so the party view does not show it (bardo scene --gm --as <id> shows it, never to the player).`
      : `Set ${d.name}: ${[...changes, ...(secret ? [`${secret} secret fact${secret > 1 ? "s" : ""}`] : [])].join(", ") || "nothing the party sees"}.`,
    d.gm
      ? "Nobody saw it (--gm): every view keeps what it knew."
      : seen
        ? `Seen by: ${seen}.`
        : "Nobody was there to see it.",
  ].join("\n");
};

/**
 * A set the party was there for that shows them no change: one that changes nothing, a change
 * only the truth or a secret had, an unset of a fact none of them knows. All read alike, so the
 * reply never shows that the truth was otherwise (review m7-fixes P3-A, m7-fixes-2 P3-3); it
 * points the GM to where a change of the truth shows (review m7-fixes-2 P3-5).
 */
export const unchangedForParty = (name: string) =>
  `Unchanged as far as the party knows: nothing they see of ${name} changed. It may still have changed the truth: bardo history --gm shows it (never to the player).`;

export const set = Command.make(
  "set",
  {
    id: Argument.String("id").pipe(
      Argument.withDescription("The character, NPC, place or thing"),
    ),
    assign: Argument.String("key=value").pipe(
      Argument.withDescription("Facts to set or change"),
      Argument.atLeast(0),
    ),
    secret: Flag.Boolean("secret").pipe(
      Flag.withDescription("The key=value facts are secret: facts"),
      Flag.withDefault(false),
    ),
    unset: many("unset", "Remove a fact (open or secret)"),
    reveal: many("reveal", "Move a secret fact into the open"),
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription(
        "Nobody sees the change: every view keeps what it knew",
      ),
      Flag.withDefault(false),
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why it changes"),
      Flag.optional,
    ),
    gmReply: gmReplyFlag,
  },
  (input) =>
    guarded(input.gmReply, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const entity = yield* store.entity(input.id);
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const setInput = {
          id: input.id,
          assign: input.assign,
          secret: input.secret,
          unset: input.unset,
          reveal: input.reveal,
          gm: input.gm,
          reason: opt(input.reason),
        };
        const { map: gearMap } = yield* store.entities;
        yield* waitsForSetup(store, "set", {
          id: input.id,
          ...setGateData(input.id, gearMap),
          keys: [
            ...input.assign.map((a) => a.split("=")[0]?.trim() ?? ""),
            ...input.unset,
            ...input.reveal,
          ],
        });
        const config = yield* store.config;
        const { party } = config;
        const tongues = isModuleOn(config, "languages")
          ? tonguesOf((yield* worldTongues(store)).pack)
          : null;
        const r = yield* store.commitWitnessed(
          ({ ctx, knowledge, events }) =>
            decideSet(
              setInput,
              {
                entity,
                entities: map,
                calendar,
                knowledge,
                facts: factHistory(events),
                party,
                tongues,
              },
              ctx,
            ),
          { events: true },
        );
        const o = "noop" in r ? r.output : r.plan.output;
        const { events } = yield* store.logs;
        const claims: Claim[] = [];
        for (const id of lens.viewers)
          claims.push(...(yield* store.knowledge(id)).claims);
        // the reply is the party's sight of the change (docs/perception.md, "Replies"): where the
        // party does not perceive the holder, it shows nothing but the clock, not even whether
        // anything changed; it names only the witnesses its line names; a --gm change, which
        // nobody sees, replies as the GM's
        const seen =
          "noop" in r || input.gm
            ? null
            : yield* partyReply(store, lens, r.seq, "set");
        const shown = setView(
          {
            ...o,
            present: namedIn(o.present, seen?.names ?? null),
          },
          lens,
          beliefsOf(events.lines, claims),
          r.seq,
        );
        const unseen =
          !input.gm && lens.kind !== "gm" && !shown.partySaw
            ? ({
                seen: false,
                line: null,
                clock: yield* clockNow(store),
              } satisfies UnseenReply)
            : null;
        return {
          command: "set",
          revision: r.seq,
          data: unseen ?? shown,
          warnings: unseen ? [] : "noop" in r ? r.warnings : r.plan.warnings,
          text: (d) =>
            isUnseen(d)
              ? unseenText(d)
              : d.partySaw && d.factChanges.length === 0
                ? unchangedForParty(d.name)
                : "noop" in r
                  ? `Unchanged: ${d.name} already holds that.`
                  : setText(d),
        } satisfies Shown<SetView | UnseenReply>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Set, change, unset or reveal facts of an entity; whoever is there sees the open changes",
  ),
);

const giveText = (d: GiveView) => {
  const named = (r: { id?: string; name: string }) =>
    r.id && r.id !== r.name ? `${r.name} [${r.id}]` : r.name;
  const what = d.splitFrom
    ? `${d.giveCount} of ${named(d.splitFrom)}`
    : named(d.thing);
  const how = !d.splitFrom
    ? ""
    : d.joinedStack
      ? `, joining ${named(d.thing)} (${d.stackNow} now)`
      : `, as ${named(d.thing)}`;
  return [
    `${what} went ${d.intoContainer ? "into" : "to"} ${d.givenTo.name}${how}${d.forced ? " [forced]" : ""}.`,
    d.witnesses.length
      ? `Seen by: ${d.witnesses.map((w) => w.name).join(", ")}.`
      : "Nobody was there to see it.",
    ...endedLines(d),
  ].join("\n");
};

export const give = Command.make(
  "give",
  {
    thing: Argument.String("thing").pipe(
      Argument.withDescription("The thing that changes hands"),
    ),
    to: Flag.String("to").pipe(
      Flag.withDescription(
        "Who receives it, or the place it is put down at (with --out-of: default where the container is)",
      ),
      Flag.optional,
    ),
    into: Flag.String("into").pipe(
      Flag.withDescription(
        "Put it into this container (a thing with a capacity)",
      ),
      Flag.optional,
    ),
    outOf: Flag.String("out-of").pipe(
      Flag.withDescription("Take it out of this container"),
      Flag.optional,
    ),
    count: Flag.Int("count").pipe(
      Flag.withDescription("How many of a stack (default: all of it)"),
      Flag.optional,
    ),
    force: Flag.Boolean("force").pipe(
      Flag.withDescription(
        "Story fiat: giver and receiver need not be together",
      ),
      Flag.withDefault(false),
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why (needed with --force)"),
      Flag.optional,
    ),
    gmReply: gmReplyFlag,
  },
  (input) =>
    guarded(input.gmReply, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const { map, paths } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const count = opt(input.count);
        if (count !== null && count < 1)
          return yield* bardoError(
            "USAGE",
            "--count takes a whole number from 1.",
          );
        const where = {
          thing: input.thing,
          to: opt(input.to),
          into: opt(input.into),
          outOf: opt(input.outOf),
        };
        yield* waitsForSetup(
          store,
          "give",
          giveGateData(input.thing, giveTarget(where, map), input.force, map),
        );
        const { party } = yield* store.config;
        const r = yield* store.commitWitnessed(
          ({ ctx, knowledge, events }) =>
            decideGive(
              {
                ...where,
                count,
                force: input.force,
                reason: opt(input.reason),
              },
              {
                entities: map,
                paths,
                calendar,
                knowledge,
                facts: factHistory(events),
                party,
              },
              ctx,
            ),
          { events: true },
        );
        // into or out of a container (M13), the party's reply is its stored line, the one path
        // every M13 command replies by (review m13 fixes 1 P2-A): a container the party did not
        // perceive is named in neither
        if (where.into !== null || where.outOf !== null)
          return yield* sightReply(store, lens, r, "give", "giveLine");
        const { knew } = yield* beliefsBefore(store, lens, r.seq);
        const seen = yield* partyReply(store, lens, r.seq, "give");
        const o = r.plan.output;
        return anyShown({
          command: "give",
          revision: r.seq,
          data:
            seen.unseen ??
            giveView(
              {
                ...o,
                // the far giver of a forced give is not the party's to know
                from:
                  o.from === null
                    ? null
                    : (namedIn([o.from], seen.names)[0] ?? null),
                witnesses: namedIn(o.witnesses, seen.names),
              },
              lens,
              knew,
            ),
          warnings: seen.unseen ? [] : r.plan.warnings,
          text: (d) => (isUnseen(d) ? unseenText(d) : giveText(d)),
        } satisfies Shown<GiveView | UnseenReply>);
      }),
    ),
).pipe(
  Command.withDescription(
    "Hand a thing over, or put it down at a place; --count splits a stack; witnesses learn it",
  ),
);
