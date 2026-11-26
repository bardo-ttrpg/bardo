import {
  bondText,
  decideBond,
  FACTIONS,
  factHistory,
  isModuleOn,
  moduleOffRefusal,
  PARTY_KEY,
  PARTY_VIEWER,
  PARTY_WORD,
  seenBondReply,
  storedSight,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError, fromRefusal } from "../errors.ts";
import type { Success } from "../output.ts";
import { peopleView } from "./people.ts";
import {
  asFlag,
  calendarOf,
  clockNow,
  gmMark,
  gmReplyFlag,
  guarded,
  isUnseen,
  open,
  opt,
  run,
  type Shown,
  type UnseenReply,
  unseenText,
  viewSpec,
} from "./shared.ts";

const show = (input: {
  holder: string;
  toward: string | null;
  as: Parameters<typeof viewSpec>[0]["as"];
  gm: boolean;
}) =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const v = yield* peopleView(store, yield* viewSpec(input));
      const { lens } = v;
      if (!v.knowsOf(input.holder))
        return yield* bardoError(
          "UNKNOWN_ENTITY",
          `Nothing has the id “${input.holder}”.`,
        );
      if (v.hide.has(input.holder))
        return yield* fromRefusal(moduleOffRefusal(FACTIONS));
      const toward = input.toward === PARTY_WORD ? PARTY_KEY : input.toward;
      const bonds = v
        .bondsOf(input.holder)
        .filter((b) => toward === null || b.toward === toward);
      const name = v.name;
      const who = lens.display(input.holder);
      const data = {
        id: who.id ?? null,
        name: who.name,
        bonds: bonds.map((b) => ({
          toward: b.toward === PARTY_KEY ? PARTY_WORD : b.toward,
          towardName: name(b.toward),
          attitude: b.attitude,
          ...(b.note === undefined ? {} : { note: b.note }),
        })),
      };
      return {
        command: "bond",
        revision: (yield* store.state).revision,
        data,
        warnings: [],
        text: gmMark(
          lens.view,
          bonds.length
            ? `${who.name}: ${bonds.map((b) => bondText(b, name)).join("; ")}.`
            : `${who.name}: no bond ${lens.kind === "gm" ? "" : "the view knows of "}${toward === null ? "" : `toward ${name(toward)}`}`.trim(),
        ),
      } satisfies Success;
    }),
    { gm: input.gm },
  );

export const bond = Command.make(
  "bond",
  {
    holder: Argument.String("holder").pipe(
      Argument.withDescription(
        "Who holds the bond: a character, NPC or faction",
      ),
    ),
    toward: Argument.String("toward").pipe(
      Argument.withDescription("Whom it is toward (party: the whole party)"),
      Argument.optional,
    ),
    attitude: Argument.String("attitude").pipe(
      Argument.withDescription(
        "hostile, unfriendly, wary, neutral, friendly, loyal or devoted; or a step: +1, -1",
      ),
      Argument.optional,
    ),
    note: Flag.String("note").pipe(
      Flag.withDescription("A short note on the bond (owes her 30 coins)"),
      Flag.optional,
    ),
    clearNote: Flag.Boolean("clear-note").pipe(
      Flag.withDescription("Remove the bond's note"),
      Flag.withDefault(false),
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why it changes"),
      Flag.optional,
    ),
    as: asFlag,
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription(
        "On a change: nobody sees it, every view keeps what it knew. To show bonds: the truth (never show it to the player)",
      ),
      Flag.withDefault(false),
    ),
    gmReply: gmReplyFlag,
  },
  (input) => {
    const toward = opt(input.toward);
    const attitude = opt(input.attitude);
    const note = opt(input.note);
    if (attitude === null && note === null && !input.clearNote)
      return show({
        holder: input.holder,
        toward,
        as: input.as,
        gm: input.gm,
      });
    return guarded(input.gmReply || input.gm, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const config = yield* store.config;
        const { party } = config;
        const r = yield* store.commitWitnessed(
          ({ ctx, knowledge, events }) =>
            decideBond(
              {
                holder: input.holder,
                toward: toward ?? "",
                attitude,
                note,
                clearNote: input.clearNote,
                reason: opt(input.reason),
                gm: input.gm,
              },
              {
                entities: map,
                calendar,
                knowledge,
                facts: factHistory(events),
                party,
                factions: isModuleOn(config, FACTIONS),
              },
              ctx,
            ),
          { events: true },
        );
        const noop = "noop" in r;
        const o = noop ? r.output : r.plan.output;
        const { events } = yield* store.logs;
        const e = noop ? undefined : events.lines.find((x) => x.seq === r.seq);
        // the reply is the party's sight of the change (docs/perception.md, "Replies"): its line
        // when it read one; where it was there but read no change, it reads as unchanged, as a
        // change of nothing does; where none of it was there, nothing but the clock
        const partySaw = o.present.some((w) => lens.viewers.includes(w));
        const line =
          lens.kind === "gm"
            ? (e?.summary ?? null)
            : seenBondReply(
                e === undefined
                  ? null
                  : (storedSight(e, PARTY_VIEWER, party) ?? null),
                lens,
              );
        // a --gm step stops at the scale's end: the GM's reply says so (review m11 P2-2)
        const atEnd = lens.kind === "gm" && o.atEnd;
        const data:
          | UnseenReply
          | {
              bondLine: string | null;
              bondUnchanged: boolean;
              bondAtEnd?: true;
            } =
          lens.kind !== "gm" && !partySaw
            ? {
                seen: false,
                line: null,
                clock: yield* clockNow(store),
              }
            : {
                bondLine: line,
                bondUnchanged: line === null,
                ...(atEnd ? { bondAtEnd: true as const } : {}),
              };
        const end = atEnd ? "The step stopped at the end of the scale." : null;
        return {
          command: "bond",
          revision: r.seq,
          data,
          warnings: noop ? r.warnings : r.plan.warnings,
          text: (d) =>
            isUnseen(d) || !("bondUnchanged" in d)
              ? unseenText(d as UnseenReply)
              : d.bondUnchanged
                ? lens.kind === "gm"
                  ? end === null
                    ? "Unchanged: the bond already holds that."
                    : "Unchanged: the bond is already at the end of the scale, and a step past it records nothing."
                  : "Unchanged as far as the party knows: nothing they see of this bond changed. It may still have changed the truth: bardo history --gm shows it (never to the player)."
                : `${d.bondLine ?? "No change the party sees."}${end === null ? "" : `\n${end}`}${input.gm ? "\nNobody saw it (--gm): every view keeps what it knew." : ""}`,
        } satisfies Shown<typeof data>;
      }),
    );
  },
).pipe(
  Command.withDescription(
    "A bond: how someone feels about someone (hostile to devoted); whoever is there sees it change. Without an attitude: their bonds",
  ),
);
