// bardo roll.
import {
  decideRoll,
  type RollView,
  recordedApprovals,
  rerollOf,
  rollView,
  type ShownRoll,
  type ShownTerm,
  type Warning,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import { cryptoRng, guarded, lookupRule, opt, type Shown } from "./shared.ts";

const termText = (t: ShownTerm) => {
  const sign = t.sign < 0 ? "-" : "+";
  if (t.kind === "dice")
    return `${sign}${t.notation}[${t.dice.join(",")}]${t.pool === undefined ? "" : `=${t.value}`}`;
  if (t.kind === "stat") return `${sign}${t.name}(${t.value})`;
  return `${sign}${t.value}`;
};
const rollLine = (d: ShownRoll, who: string) =>
  `${d.id}: ${who} rolls ${d.terms.map(termText).join(" ").replace(/^\+/, "")} = ${d.total}${d.band ? ` (${d.band})` : ""}`;

export const roll = Command.make(
  "roll",
  {
    expr: Argument.String("dice").pipe(
      Argument.withDescription(
        "Dice to roll: 2d6+1, d20+STR, 4d6kh3, 6d10>=8 (leave out with --check)",
      ),
      Argument.optional,
    ),
    who: Flag.String("who").pipe(
      Flag.withDescription("Who rolls (needed for named stats like +STR)"),
      Flag.optional,
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why this roll happens"),
      Flag.optional,
    ),
    check: Flag.String("check").pipe(
      Flag.withDescription(
        "Roll an approved check from rules/<id>.md and report its band",
      ),
      Flag.optional,
    ),
    vs: Flag.String("vs").pipe(
      Flag.withDescription(
        "An opposed check: this character or NPC rolls it too; the higher total wins",
      ),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const who = opt(input.who);
        const check = opt(input.check);
        const vs = opt(input.vs);
        // A usage error, whatever the folder: checked before the campaign is opened.
        if (opt(input.expr) === null && check === null)
          return yield* bardoError(
            "USAGE",
            "Give the dice to roll (bardo roll 2d6+1), or an approved check (bardo roll --check <rule>).",
          );
        const { store, lens } = yield* view;
        const person = (id: string | null) =>
          Effect.gen(function* () {
            const e = id === null ? null : yield* store.entity(id);
            if (e && e.header.kind !== "character" && e.header.kind !== "npc")
              return yield* bardoError(
                "NOT_A_CHARACTER",
                `“${id}” is not a character or NPC.`,
              );
            return e;
          });
        const roller = yield* person(who);
        const opponent = yield* person(vs);
        const before = yield* store.logs;
        const r = yield* store.commit((ctx) =>
          Effect.gen(function* () {
            // The rule and the approvals recorded for it are read under the lock: an undo of
            // the approval that committed while this roll waited revokes it (review m2 F2).
            const rule =
              check === null ? null : yield* lookupRule(store, check);
            const { events } = yield* store.logs;
            return decideRoll(
              {
                expr: opt(input.expr),
                who,
                reason: opt(input.reason),
                check,
                vs,
              },
              {
                roller,
                opponent,
                rule: () => rule,
                recorded: recordedApprovals(events.lines),
              },
              ctx,
              cryptoRng,
            );
          }),
        );
        const warnings: Warning[] = [];
        for (const draft of r.plan.rolls) {
          const of = rerollOf(before.dice.lines, before.events.lines, {
            ...draft,
            seq: r.seq,
          });
          if (of)
            warnings.push({
              code: "REROLL",
              message: `${draft.id} repeats ${of} with nothing happening in between. Narrate the first result.`,
            });
        }
        // The reason and the rollers: this echoes only what the agent typed on this command
        // line, which the player already sees in the command itself, so it is not a leak; no
        // stored hidden material is added (review r3: F2 scope).
        const why = (d: ShownRoll) => (d.reason ? ` (${d.reason})` : "");
        return {
          command: r.plan.command,
          revision: r.seq,
          data: rollView(r.plan.output, lens),
          warnings: [...r.plan.warnings, ...warnings],
          text: (d) => {
            if ("attacker" in d) {
              const a = d.attacker;
              const b = d.defender;
              const winner = String(d.winner);
              return `${d.check}: ${rollLine(a, String(d.who))}; ${rollLine(b, String(d.vs))}. ${winner === "stalemate" ? "Stalemate" : `${winner === "attacker" ? d.who : d.vs} wins`}${why(a)}`;
            }
            return `${d.check ? `${d.check}: ` : ""}${rollLine(d, d.who ?? "GM")}${why(d)}`;
          },
        } satisfies Shown<RollView>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Roll dice fairly and log the roll with its reason, or an approved check with --check",
  ),
);
