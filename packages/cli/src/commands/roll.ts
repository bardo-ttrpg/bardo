import {
  combatSettings,
  decideRoll,
  type EffectsView,
  effectsWarnings,
  engineOf,
  gmLineOf,
  gmViewOf,
  isModuleOn,
  minutesPerDay,
  partyHolder,
  type RollView,
  recordedApprovals,
  rerollBetween,
  rerollOf,
  rollPerceives,
  rollView,
  type ShownRoll,
  type ShownTerm,
  type Warning,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import { leakCheck } from "./session.ts";
import {
  beliefsBefore,
  calendarOf,
  cryptoRng,
  gmReplyFlag,
  guarded,
  lookupRule,
  opt,
  partyRerollOf,
  reasonOf,
  type Shown,
  waitsForSetup,
} from "./shared.ts";
import { endedWhy } from "./time.ts";

/** A die's faces: a face a reroll replaced shows as ~1, a face that explodedAt as 6!. */
const facesText = (t: Extract<ShownTerm, { kind: "dice" }>) => {
  const rerolledAt = new Set(t.rerolledAt ?? []);
  const extra = new Set(t.explodedAt ?? []);
  return t.dice
    .map(
      (f, i) =>
        `${rerolledAt.has(i) ? "~" : ""}${f}${extra.has(i + 1) ? "!" : ""}`,
    )
    .join(",");
};
const termText = (t: ShownTerm) => {
  const sign = t.sign < 0 ? "-" : "+";
  if (t.kind === "dice")
    return `${sign}${t.notation}[${facesText(t)}]${t.pool === undefined ? "" : `=${t.value}`}`;
  if (t.kind === "stat") return `${sign}${t.name}(${t.value})`;
  return `${sign}${t.value}`;
};
const diceText = (d: ShownRoll) =>
  `${d.terms.map(termText).join(" ").replace(/^\+/, "")} = ${d.total}`;
const modLine = (d: ShownRoll) =>
  d.modReason === undefined || d.mod === undefined
    ? ""
    : ` ${d.mod >= 0 ? "+" : ""}${d.mod} (${d.modReason})`;
const rollLine = (d: ShownRoll, who: string, about?: string) =>
  `${d.id}: ${who} rolls ${d.terms.map(termText).join(" ").replace(/^\+/, "")}${about ? ` about ${about}` : ""}${modLine(d)} = ${d.total}${d.band ? ` (${d.band}${d.naturalBand ? `, natural ${d.naturalBand} face` : ""})` : ""}`;

/** The lines a check's effects add to its output: one per effect, then who was defeated. */
export const effectLines = (fx: EffectsView): string[] => [
  ...fx.applied.map((a) => {
    const head = a.band === "cost" ? "Cost" : a.band;
    if (a.kind === "condition")
      return `${head}: ${a.who.name} ${a.op === "add" ? (a.changed ? "is now" : "is still") : a.changed ? "is no longer" : "was not"} ${a.condition}${a.op === "add" && a.lasts ? ` (for ${a.lasts})` : ""}.`;
    if (a.secret && typeof a.after !== "number")
      return `${head}: ${a.who.name}'s secret counter ${a.counter} changed (its value is not shown).`;
    const r =
      a.roll === null ? undefined : fx.rolls.find((x) => x.id === a.roll);
    const dice = r ? ` (${r.id}: ${diceText(r)})` : "";
    if (typeof a.after !== "number")
      return `${head}: ${a.who.name}${typeof a.amount !== "number" ? `'s ${a.counter} changes` : a.amount < 0 ? ` takes ${-a.amount} ${a.counter}` : ` gains ${a.amount} ${a.counter}`}${dice}.`;
    return `${head}: ${a.who.name} ${a.counter} ${a.before ?? "unset"} -> ${a.after}${dice}${a.after <= 0 ? " (0 or below)" : ""}.`;
  }),
  ...fx.defeated.map((d) => `${d.name} is defeated and out of the fight.`),
  ...fx.ended.map(
    (e) => `${e.who.name} is no longer ${e.condition} (${endedWhy(e)}).`,
  ),
];

export const roll = Command.make(
  "roll",
  {
    expr: Argument.String("dice").pipe(
      Argument.withDescription(
        "Dice to roll: 2d6+1, d20+STR, 4d6kh3, 6d10>=8, 3d6!, 4dF, 2d6r1 (leave out with --check)",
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
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription(
        "A GM-only roll: no player view shows it or its total (history --gm does)",
      ),
      Flag.withDefault(false),
    ),
    gmReply: gmReplyFlag,
    target: Flag.String("target").pipe(
      Flag.withDescription(
        "Whom the roll is about; a check's target effects land on them (with --vs, the opponent unless this says otherwise)",
      ),
      Flag.optional,
    ),
    label: Flag.String("label").pipe(
      Flag.withDescription(
        'A short public label the party sees with the roll, such as "second attack": it marks a separate roll',
      ),
      Flag.optional,
    ),
    mod: Flag.String("mod").pipe(
      Flag.withDescription(
        "A situational modifier the rule allows, such as +2 or -1 (needs --mod-reason)",
      ),
      Flag.optional,
    ),
    modReason: Flag.String("mod-reason").pipe(
      Flag.withDescription('Why the modifier applies: "high ground"'),
      Flag.optional,
    ),
    force: Flag.Boolean("force").pipe(
      Flag.withDescription(
        "Let the effects reach a target who is not with the roller (story fiat); needs --reason",
      ),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    guarded(input.gm || input.gmReply, (view) =>
      Effect.gen(function* () {
        const who = opt(input.who);
        const check = opt(input.check);
        const vs = opt(input.vs);
        if (opt(input.expr) === null && check === null)
          return yield* bardoError(
            "USAGE",
            "Give the dice to roll (bardo roll 2d6+1), or an approved check (bardo roll --check <rule>).",
          );
        const { store, lens } = yield* view;
        yield* waitsForSetup(store, "roll", {
          check,
          vs,
          who,
          expr: opt(input.expr),
        });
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
        const targetId = opt(input.target);
        const target = targetId === null ? null : yield* store.entity(targetId);
        const config = yield* store.config;
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const before = yield* store.logs;
        const label = opt(input.label);
        const leaks = label === null ? undefined : yield* leakCheck(store);
        const r = yield* store.commit((ctx) =>
          Effect.gen(function* () {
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
                gm: input.gm,
                target: targetId,
                label,
                mod: opt(input.mod),
                modReason: opt(input.modReason),
                force: input.force,
              },
              {
                roller,
                opponent,
                target,
                rule: () => rule,
                recorded: recordedApprovals(events.lines),
                ...(leaks ? { leaks } : {}),
                effects: {
                  engine: engineOf(ctx),
                  combatOn: isModuleOn(config, "combat"),
                  items: isModuleOn(config, "items"),
                  defeat: isModuleOn(config, "combat")
                    ? combatSettings(config).defeat
                    : null,
                  minutesPerDay: minutesPerDay(calendar),
                  entities: map,
                  calendar,
                  party: config.party,
                },
              },
              ctx,
              cryptoRng,
            );
          }),
        );
        const warnings: Warning[] = [];
        // a target the party's line does not name: --target cannot part two rolls about them
        const unnamed =
          targetId !== null &&
          !rollPerceives(r.plan.data, config.party, targetId);
        for (const draft of r.plan.rolls.filter(
          (d) => d.effect === undefined,
        )) {
          // a GM-only roll as the GM's own output reads it; else as the party reads its sight
          // log with this roll in it (ADR 0007)
          const of =
            draft.gm === true
              ? rerollOf(before.dice.lines, before.events.lines, {
                  ...draft,
                  seq: r.seq,
                })
              : yield* partyRerollOf(store, draft.id, (first) => [
                  draft.reason,
                  reasonOf(before.dice.lines, first),
                ]);
          if (of)
            warnings.push({
              code: "REROLL",
              message: of.unreasoned
                ? `${draft.id} repeats ${of.of} ${rerollBetween(of)}, as the party sees them: your --reason on a forced roll, or on a roll about no party character, is no part of what they see. If these are two separate actions, say so where the party sees it: ${unnamed ? `give the roll a --label "<what it is>" (no party member perceives whom it is about, so --target does not part it)` : `give the roll --target <whom it is about> or a --label "<what it is>"`}, or bardo record what the first did before you roll again.`
                : `${draft.id} repeats ${of.of} ${rerollBetween(of)}. Narrate the first result.`,
            });
        }
        const why = (d: ShownRoll) =>
          `${d.reason ? ` (${d.reason})` : ""}${label === null ? "" : ` — ${label}`}`;
        const { counterBefore, knew } = yield* beliefsBefore(
          store,
          lens,
          r.seq,
        );
        // its people as the view's line names them: only those one of its viewers perceived
        const perceives = (id: string) =>
          lens.kind === "gm" || rollPerceives(r.plan.data, lens.viewers, id);
        // the GM's notes the party's line leaves out, the reply leaves out too (known issue 1)
        const data0 = r.plan.data;
        const aboutParty = [data0.who, data0.vs, data0.target].some(
          (id) => typeof id === "string" && config.party.includes(id),
        );
        const shown = rollView(
          r.plan.output,
          lens,
          counterBefore,
          knew,
          perceives,
          // the GM's open dice (a roll by no one) are rolled for the table, reason and all
          {
            reason:
              data0.forced === true ||
              (typeof data0.who === "string" && !aboutParty),
            modReason: typeof data0.who === "string" && !aboutParty,
          },
        );
        // for each side that is not the party's, one fixed pointer for the GM, whether the check
        // hit or missed: what its effects did to an NPC's or a thing's counters is the GM's alone
        const gmSides =
          lens.kind === "gm" || r.plan.output.effects === undefined
            ? []
            : [...new Set([who, vs, targetId])].filter(
                (id): id is string =>
                  id !== null &&
                  map.has(id) &&
                  partyHolder(id, map, config.party) === null,
              );
        // named as the view knows them: an id it does not know, or any side of a check none of
        // its viewers saw, stays out of its output
        const saw =
          r.plan.output.effects?.seen.some((w) => lens.viewers.includes(w)) ??
          false;
        const known = [
          ...new Set(
            gmSides.map((id) =>
              saw && perceives(id) ? (lens.display(id).id ?? "<id>") : "<id>",
            ),
          ),
        ];
        // whom it is about, as the view's line names them
        const about =
          lens.kind === "gm"
            ? (target?.header.name ?? null)
            : targetId !== null &&
                typeof r.plan.data.targetName === "string" &&
                rollPerceives(r.plan.data, config.party, targetId)
              ? lens.redact(r.plan.data.targetName)
              : null;
        const aboutData = about === null ? {} : { target: about };
        const data = known.length
          ? { ...shown, ...aboutData, gmView: known.map(gmViewOf) }
          : { ...shown, ...aboutData };
        return {
          command: r.plan.command,
          revision: r.seq,
          data,
          warnings: [
            ...r.plan.warnings,
            ...(data.effects ? effectsWarnings(data.effects) : []),
            ...warnings,
          ],
          text: (d) => {
            const fx = [
              ...(d.effects ? effectLines(d.effects) : []),
              ...known.map(gmLineOf),
            ];
            if ("attacker" in d) {
              const a = d.attacker;
              const b = d.defender;
              const winner = String(d.winner);
              return [
                `${d.check}: ${rollLine(a, String(d.who), d.target)}; ${rollLine(b, String(d.vs))}. ${winner === "stalemate" ? `Stalemate${d.effects ? ": no band's effects apply" : ""}` : `${winner === "attacker" ? d.who : d.vs} wins`}${why(a)}`,
                ...fx,
              ].join("\n");
            }
            return [
              `${d.check ? `${d.check}: ` : ""}${rollLine(d, d.who ?? "GM", d.target)}${why(d)}`,
              ...fx,
            ].join("\n");
          },
        } satisfies Shown<RollView & { target?: string; gmView?: string[] }>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Roll dice fairly and log the roll with its reason, or an approved check with --check",
  ),
);
