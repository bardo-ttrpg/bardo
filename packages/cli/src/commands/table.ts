import {
  decideTableAdd,
  decideTableRoll,
  gmLoggedTables,
  isRefusal,
  isTableId,
  type PickView,
  parseTableFile,
  rerollBetween,
  rerollOf,
  type TableAddOutput,
  type TableFiles,
  type TableRollOutput,
  type TableShow,
  tableList,
  tablePath,
  tableShow,
  type Warning,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError, fromRefusal } from "../errors.ts";
import type { Store } from "../store.ts";
import {
  anyShown,
  calendarOf,
  cryptoRng,
  gmFlag,
  gmReplyFlag,
  guarded,
  many,
  opt,
  partyReply,
  partyRerollOf,
  reasonOf,
  type Shown,
  type UnseenReply,
  unseenText,
  waitsForSetup,
} from "./shared.ts";

/** Every file under tables/, read and parsed, by the id its name gives, marked when the log made it with --gm. */
export const tableFiles = (store: Store) =>
  Effect.gen(function* () {
    const gm = gmLoggedTables((yield* store.logs).events.lines);
    const files = new Map<
      string,
      {
        text: string;
        parse: ReturnType<typeof parseTableFile>;
        gmLogged: boolean;
      }
    >();
    for (const name of yield* store.listMarkdown("tables")) {
      const id = name.slice(0, -".md".length);
      const text = yield* store.read(`tables/${name}`);
      if (text !== null)
        files.set(id, {
          text,
          parse: parseTableFile(text),
          gmLogged: gm.has(id),
        });
    }
    return files satisfies TableFiles;
  });

/** The body without the `# <name>` heading a table file starts with. */
const withoutTitle = (text: string, name: string) =>
  text
    .replace(
      new RegExp(
        `^#\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*(\\n|$)`,
      ),
      "",
    )
    .trim();

const tableId = Argument.String("id").pipe(
  Argument.withDescription("The table's id (tables/<id>.md)"),
);

const listBody = (gm: boolean) =>
  guarded(gm, (view) =>
    Effect.gen(function* () {
      const { store } = yield* view;
      const l = tableList(yield* tableFiles(store), gm);
      const warnings: Warning[] = l.unreadable.map((path) => ({
        code: "BAD_FILE",
        message: `${path} is not a readable table. Run bardo check.`,
        path,
      }));
      return {
        command: "table",
        revision: (yield* store.state).revision,
        data: { view: gm ? "gm" : "party", ...l },
        warnings,
        text: (d) =>
          d.tableList.length
            ? d.tableList
                .map(
                  (t) =>
                    `${t.tableId}  ${t.tableName}  ${t.tableDice}  ${t.entryCount} entries${t.gm ? "  GM only" : ""}`,
                )
                .join("\n")
            : `No tables yet. Write one with bardo table add, or copy a starter: ${d.starterNames.map((n) => `starter:${n}`).join(", ")}.`,
      } satisfies Shown<{ view: string } & typeof l>;
    }),
  );

const tableListCommand = Command.make("list", { gm: gmFlag }, (input) =>
  listBody(input.gm),
).pipe(
  Command.withDescription(
    "List the campaign's tables; --gm adds the GM-only ones",
  ),
);

const tableShowCommand = Command.make(
  "show",
  { id: tableId, gm: gmFlag },
  (input) =>
    guarded(input.gm, (view) =>
      Effect.gen(function* () {
        const { store } = yield* view;
        const shown = tableShow(input.id, yield* tableFiles(store), input.gm);
        if (isRefusal(shown)) return yield* fromRefusal(shown);
        const data = { view: input.gm ? "gm" : "party", ...shown };
        return {
          command: "table",
          revision: (yield* store.state).revision,
          data,
          text: (d) =>
            [
              `${d.tableId}: ${d.tableName} (${d.tableDice}${d.gm ? ", GM only" : ""})`,
              ...(withoutTitle(d.tableText, d.tableName)
                ? ["", withoutTitle(d.tableText, d.tableName), ""]
                : []),
              ...d.tableEntries.map((e) => `- ${e.entryKey}: ${e.entryText}`),
            ].join("\n"),
        } satisfies Shown<{ view: string } & TableShow>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Show one table's entries as the player may see them; --gm for a GM-only table",
  ),
);

const tableAdd = Command.make(
  "add",
  {
    id: tableId,
    name: Flag.String("name").pipe(
      Flag.withDescription("The table's name"),
      Flag.optional,
    ),
    entry: many(
      "entry",
      'One entry (repeatable): "3-5: <text>" with --dice, "<weight>: <text>" or "<text>" without; {1d4} rolls dice, {table:<id>} rolls another table',
    ),
    dice: Flag.String("dice").pipe(
      Flag.withDescription(
        "The dice (2d6, 1d100, d66); without them the entries are rolled by weight",
      ),
      Flag.optional,
    ),
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription(
        "A GM-only table: no player view shows it or what it gives",
      ),
      Flag.withDefault(false),
    ),
    text: Flag.String("text").pipe(
      Flag.withDescription("What the table is for, in your own words"),
      Flag.optional,
    ),
    from: Flag.String("from").pipe(
      Flag.withDescription(
        "Copy one of Bardo's starter tables into the campaign: starter:<name>",
      ),
      Flag.optional,
    ),
  },
  // A GM-only table's output is the GM view, which names it; a party view never would.
  (input) =>
    guarded(input.gm, (view) =>
      Effect.gen(function* () {
        const { store } = yield* view;
        const r = yield* store.commit((ctx) =>
          Effect.gen(function* () {
            const files = yield* tableFiles(store);
            const exists = isTableId(input.id)
              ? (yield* store.read(tablePath(input.id))) !== null
              : false;
            return decideTableAdd(
              {
                id: input.id,
                name: opt(input.name),
                entries: input.entry,
                dice: opt(input.dice),
                gm: input.gm,
                text: opt(input.text),
                from: opt(input.from),
              },
              { exists, files },
              ctx,
            );
          }),
        );
        return {
          command: r.plan.command,
          revision: r.seq,
          data: r.plan.output,
          warnings: r.plan.warnings,
          text: (o) =>
            `Added the ${o.gm ? "GM-only table" : "table"} ${o.tableId}: ${o.tableName} (${o.tableDice}, ${o.entryCount} entries)${o.starterFrom ? `, copied from the starter ${o.starterFrom}` : ""}. Edit tables/${o.tableId}.md to fit the campaign, then run bardo check --accept.`,
        } satisfies Shown<TableAddOutput>;
      }),
    ),
).pipe(
  Command.withDescription(
    "Write a table into the campaign, or copy a starter table with --from starter:<name>",
  ),
);

export const pickLines = (p: PickView, depth = 0): string[] => [
  `${"  ".repeat(depth)}${p.pickRoll}: ${p.tableId} ${p.pickTotal} → ${p.pickText}`,
  ...p.pickNested.flatMap((n) => pickLines(n, depth + 1)),
];

const tableRoll = Command.make(
  "roll",
  {
    id: tableId,
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why this roll happens"),
      Flag.optional,
    ),
    who: Flag.String("who").pipe(
      Flag.withDescription(
        "The character it is rolled for (in setup: a party character's creation)",
      ),
      Flag.optional,
    ),
    count: Flag.Int("count").pipe(
      Flag.withDescription("How many times to roll (1 to 20)"),
      Flag.withDefault(1),
    ),
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription(
        "A GM-only roll: no player view shows it or what it gives (needed for a GM-only table)",
      ),
      Flag.withDefault(false),
    ),
    gmReply: gmReplyFlag,
  },
  (input) =>
    guarded(input.gm || input.gmReply, (view) =>
      Effect.gen(function* () {
        const { store, lens } = yield* view;
        const who = opt(input.who);
        yield* waitsForSetup(store, "table", {
          action: "roll",
          who,
          ...(input.gm ? { gm: true } : {}),
        });
        if (who !== null) {
          const e = yield* store.entity(who);
          if (!e)
            return yield* bardoError(
              "UNKNOWN_ENTITY",
              `No character or NPC has the id “${who}”.`,
            );
          if (e.header.kind !== "character" && e.header.kind !== "npc")
            return yield* bardoError(
              "NOT_A_CHARACTER",
              `“${who}” is not a character or NPC.`,
            );
        }
        const before = yield* store.logs;
        const roller = who === null ? null : yield* store.entity(who);
        const { map } = yield* store.entities;
        const { calendar } = yield* calendarOf(store);
        const config = yield* store.config;
        const r = yield* store.commit((ctx) =>
          Effect.gen(function* () {
            return decideTableRoll(
              {
                id: input.id,
                count: input.count,
                who,
                reason: opt(input.reason),
                gm: input.gm,
              },
              {
                files: yield* tableFiles(store),
                ...(roller
                  ? {
                      present: {
                        roller,
                        entities: map,
                        calendar,
                        party: config.party,
                      },
                    }
                  : {}),
              },
              ctx,
              cryptoRng,
            );
          }),
        );
        const warnings: Warning[] = [];
        const first = r.plan.rolls[0];
        // a GM-only roll as the GM's own output reads it; else as the party reads its sight log
        // with this roll in it (ADR 0007)
        const of =
          first === undefined
            ? null
            : first.gm === true
              ? rerollOf(before.dice.lines, before.events.lines, {
                  ...first,
                  seq: r.seq,
                })
              : yield* partyRerollOf(store, first.id, (earlier) => [
                  first.reason,
                  reasonOf(before.dice.lines, earlier),
                ]);
        if (of && first)
          warnings.push({
            code: "REROLL",
            message: of.unreasoned
              ? `${first.id} repeats ${of.of} ${rerollBetween(of)}, as the party sees them: your --reason on a roll about no party character is no part of what they see. If these are two separate rolls, bardo record what the first one gave before you roll again.`
              : `${first.id} repeats ${of.of} ${rerollBetween(of)}. Narrate the first result.`,
          });
        // the reply is the party's sight of the roll (docs/perception.md, "Replies"): one by
        // someone it does not perceive shows it nothing but the clock, and the GM's --reason on a
        // roll by someone outside the party is no part of what it reads; --gm in full
        // (a roll by no one is the GM's open dice: the table's, whoever reads it)
        const seen =
          who === null ? null : yield* partyReply(store, lens, r.seq, "table");
        if (seen?.unseen)
          return anyShown({
            command: r.plan.command,
            revision: r.seq,
            data: seen.unseen,
            warnings: [],
            text: (d) => unseenText(d),
          } satisfies Shown<UnseenReply>);
        const own = who === null || config.party.includes(who);
        return anyShown({
          command: r.plan.command,
          revision: r.seq,
          data:
            lens.kind === "gm" || own
              ? r.plan.output
              : { ...r.plan.output, reason: null },
          warnings: [...r.plan.warnings, ...warnings],
          text: (o) =>
            [
              `${o.tableName}${o.reason ? ` (${o.reason})` : ""}:`,
              ...o.tablePicks.flatMap((p) => pickLines(p)),
            ].join("\n"),
        } satisfies Shown<TableRollOutput>);
      }),
    ),
).pipe(
  Command.withDescription(
    "Roll on a table: every die and the entry it chose are logged with the reason",
  ),
);

export const table = Command.make("table", { gm: gmFlag }, (input) =>
  listBody(input.gm),
).pipe(
  Command.withDescription(
    "Random tables: list, show, add (or copy a starter), roll",
  ),
  Command.withSubcommands([
    tableAdd,
    tableRoll,
    tableListCommand,
    tableShowCommand,
  ]),
);
