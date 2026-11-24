import {
  decideRulesAdd,
  decideRulesApprove,
  isRefusal,
  isValidId,
  type RulesAddOutput,
  type RulesApproveOutput,
  recordedApprovals,
  rulePath,
  ruleShow,
  rulesList,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { fromRefusal } from "../errors.ts";
import type { Store } from "../store.ts";
import {
  gmFlag,
  guarded,
  lookupRule,
  many,
  opt,
  type Shown,
} from "./shared.ts";

const recordedNow = (store: Store) =>
  Effect.map(store.logs, (l) => recordedApprovals(l.events.lines));

const naturalsText = (o: { naturalTop?: number; naturalBottom?: number }) =>
  `${o.naturalTop === undefined ? "" : `; a natural ${o.naturalTop} gives the top band`}${o.naturalBottom === undefined ? "" : `; a natural ${o.naturalBottom} gives the bottom band`}`;

/** What the rule does, for the player to approve: its modifiers, its cost and each band's effects. */
const effectsText = (o: {
  effects?: readonly string[];
  modifiers?: string;
}) => [
  ...(o.modifiers === undefined
    ? []
    : [`Modifiers: ${o.modifiers}, each with a stated reason.`]),
  ...(o.effects?.length
    ? [`Effects (Bardo applies them): ${o.effects.join("; ")}.`]
    : []),
];

const ruleId = Argument.String("id").pipe(
  Argument.withDescription("The check's id (rules/<id>.md)"),
);

const rulesListBody = guarded(false, (view) =>
  Effect.gen(function* () {
    const { store } = yield* view;
    const files: { path: string; text: string }[] = [];
    for (const name of yield* store.listMarkdown("rules")) {
      const text = yield* store.read(`rules/${name}`);
      if (text !== null) files.push({ path: `rules/${name}`, text });
    }
    const l = rulesList(files, yield* recordedNow(store));
    const st = yield* store.state;
    return {
      command: "rules",
      revision: st.revision,
      data: { rules: l.rules, unreadable: l.unreadable },
      warnings: l.warnings,
      text: (d) =>
        d.rules
          .map(
            (r) =>
              `${r.id}  ${r.changed ? "CHANGED since approval" : r.status}  ${r.roll}${r.bands.length ? `  [${r.bands.join(", ")}]` : ""}`,
          )
          .join("\n") || "No rules yet. Draft one with bardo rules add.",
    } satisfies Shown<{
      rules: typeof l.rules;
      unreadable: typeof l.unreadable;
    }>;
  }),
);

const rulesAdd = Command.make(
  "add",
  {
    id: ruleId,
    roll: Flag.String("roll").pipe(
      Flag.withDescription("The check's dice: 2d6+WITS, d20+STR, 6d10>=8"),
    ),
    band: many(
      "band",
      'An outcome band, highest first: "10+:success", "7-9:partial", "-6:miss" (repeatable)',
    ),
    tie: Flag.String("tie").pipe(
      Flag.withDescription(
        "Who wins a tie in an opposed check (--vs): attacker, defender or stalemate",
      ),
      Flag.optional,
    ),
    text: Flag.String("text").pipe(
      Flag.withDescription("The rule in your own words, for the player"),
      Flag.optional,
    ),
    naturalTop: Flag.Int("natural-top").pipe(
      Flag.withDescription(
        "A face of the roll's die that lifts the check to its top band, whatever the total (20 on a d20)",
      ),
      Flag.optional,
    ),
    naturalBottom: Flag.Int("natural-bottom").pipe(
      Flag.withDescription(
        "A face of the roll's die that drops the check to its bottom band, whatever the total (1 on a d20)",
      ),
      Flag.optional,
    ),
    effect: many(
      "effect",
      'What an outcome does, Bardo applies it: "hit: target hp -1d8+STR", "miss: self gains off-balance for 1r", "cost: self ammo -1" (repeatable)',
    ),
    modifiers: Flag.String("modifiers").pipe(
      Flag.withDescription(
        "The situational modifiers a roll may add with a reason (roll --mod), such as -2..+2",
      ),
      Flag.optional,
    ),
  },
  (input) =>
    guarded(false, (view) =>
      Effect.gen(function* () {
        const { store } = yield* view;
        const exists = isValidId(input.id)
          ? (yield* store.read(rulePath(input.id))) !== null
          : false;
        const r = yield* store.commit((ctx) =>
          decideRulesAdd(
            {
              id: input.id,
              roll: input.roll,
              bands: input.band,
              tie: opt(input.tie),
              text: opt(input.text),
              naturalTop: opt(input.naturalTop),
              naturalBottom: opt(input.naturalBottom),
              effects: input.effect,
              modifiers: opt(input.modifiers),
            },
            { exists },
            ctx,
          ),
        );
        return {
          command: r.plan.command,
          revision: r.seq,
          data: r.plan.output,
          warnings: r.plan.warnings,
          text: (o) =>
            [
              `Drafted the check ${input.id}: roll ${o.roll}${o.bands.length ? `; ${o.bands.join(", ")}` : ""}${naturalsText(o)}.`,
              ...effectsText(o),
              `Show the player this exact rule${o.effects?.length ? ", effects included," : ""} and ask "use this rule?"; run bardo rules approve ${input.id} only after a yes.`,
            ].join(effectsText(o).length ? "\n" : " "),
        } satisfies Shown<RulesAddOutput>;
      }),
    ),
).pipe(Command.withDescription("Draft a named check (status: draft)"));

const rulesApprove = Command.make("approve", { id: ruleId }, (input) =>
  guarded(false, (view) =>
    Effect.gen(function* () {
      const { store } = yield* view;
      const r = yield* store.commitProbed((ctx) =>
        Effect.gen(function* () {
          return decideRulesApprove(
            input.id,
            {
              lookup: yield* lookupRule(store, input.id),
              recorded: yield* recordedNow(store),
            },
            ctx,
          );
        }),
      );
      if ("noop" in r)
        return {
          command: "rules",
          revision: r.seq,
          data: r.output,
          text: () => `${input.id} is already approved as it stands.`,
        } satisfies Shown<RulesApproveOutput>;
      return {
        command: r.plan.command,
        revision: r.seq,
        data: r.plan.output,
        warnings: r.plan.warnings,
        text: (o) =>
          [
            `Approved the check ${input.id}: roll ${o.roll}${o.bands.length ? `; ${o.bands.join(", ")}` : ""}${naturalsText(o)}.`,
            ...effectsText(o),
          ].join("\n"),
      } satisfies Shown<RulesApproveOutput>;
    }),
  ),
).pipe(
  Command.withDescription(
    "Approve a check, only after the player said yes to the exact rule shown",
  ),
);

const rulesListCommand = Command.make("list", {}, () => rulesListBody).pipe(
  Command.withDescription(
    "List the checks: id, status, roll, and whether one changed since approval",
  ),
);

const rulesShow = Command.make("show", { id: ruleId, gm: gmFlag }, (input) =>
  guarded(input.gm, (view) =>
    Effect.gen(function* () {
      const { store } = yield* view;
      const shown = ruleShow(
        input.id,
        yield* lookupRule(store, input.id),
        yield* recordedNow(store),
        input.gm,
      );
      if (isRefusal(shown)) return yield* fromRefusal(shown);
      const st = yield* store.state;
      const data = { view: input.gm ? "gm" : "party", ...shown };
      return {
        command: "rules",
        revision: st.revision,
        data,
        text: (d) =>
          [
            `${d.id} (${d.changed ? "CHANGED since approval: approve again after the player says yes" : d.status}): roll ${d.roll}`,
            ...(d.bands.length ? [`Bands: ${d.bands.join(", ")}`] : []),
            ...(d.naturalTop === undefined
              ? []
              : [`A natural ${d.naturalTop} gives the top band.`]),
            ...(d.naturalBottom === undefined
              ? []
              : [`A natural ${d.naturalBottom} gives the bottom band.`]),
            ...(d.tie ? [`Tie (opposed): ${d.tie} wins`] : []),
            ...effectsText(d),
            ...(d.text ? ["", d.text] : []),
            ...(d.gmText ? ["", `GM only: ${d.gmText}`] : []),
          ].join("\n"),
      } satisfies Shown<typeof data>;
    }),
  ),
).pipe(
  Command.withDescription(
    "Show one check as the player may see it; --gm adds its GM-only part",
  ),
);

export const rules = Command.make("rules", {}, () => rulesListBody).pipe(
  Command.withDescription(
    "Named checks: add a draft, approve it after the player says yes, list, show",
  ),
  Command.withSubcommands([
    rulesAdd,
    rulesApprove,
    rulesListCommand,
    rulesShow,
  ]),
);
