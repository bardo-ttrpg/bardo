import { madeId, slugify } from "../campaign/path.ts";
import { type Currency, moneyText } from "../economy/currency.ts";
import {
  type EntityHeader,
  MAX_ENTITIES,
  serializeEntityFile,
} from "../entity/entityFile.ts";
import {
  BROKEN,
  DURABILITY,
  DURABILITY_MAX,
  VALUE_KEY,
} from "../entity/inventory.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import type { FactChange } from "../log/factChanges.ts";
import type { Rng } from "../rng.ts";
import { rollTable } from "../tables/roll.ts";
import { diceNotation, GM_TABLE } from "../tables/table.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { presentAt } from "../world/perception.ts";
import type { CommitContext, Entity } from "../world.ts";
import { splitId } from "./give.ts";
import { type Plan, plan, validLine } from "./plan.ts";
import { rollIdFor } from "./stats.ts";
import {
  reachable,
  reachedName,
  readTables,
  type TableFiles,
  tableOf,
  tableRollRefusal,
} from "./table.ts";

/** The rarity scale of the items module, commonest first. Its words are reserved (NEWLY_RESERVED). */
export const RARITIES = [
  "common",
  "uncommon",
  "rare",
  "very rare",
  "legendary",
] as const;
export type Rarity = (typeof RARITIES)[number];
export const RARITY_KEY = "rarity";
export const isRarity = (x: unknown): x is Rarity =>
  typeof x === "string" && (RARITIES as readonly string[]).includes(x);

/** The most durability a thing has. */
export const MAX_DURABILITY = 10_000;

/** What a table entry says of an item, its dice filled in. */
export interface ItemEntry {
  readonly name: string;
  readonly rarity?: Rarity;
  readonly value?: number;
  readonly durability?: number;
}

const PART = /^(rarity|value|durability):\s*(.+?)\s*$/;
const NUMBER = /^-?\d{1,9}$/;
const ONE_DICE = /^\{[^{}]+\}$/;

/**
 * Whether an entry's text, as written (dice and tables not yet rolled), describes an item:
 * `<name>; rarity: <word>; value: <n>; durability: <n>`, every part but the name optional, a
 * number given as itself or as one dice placeholder (`value: {2d6}`). Checked for every entry
 * before any die, so a refusal never depends on what the dice show.
 */
export function itemEntryIssue(text: string): string | null {
  const [name = "", ...parts] = text.split(";");
  if (name.trim() === "") return "it names no item before its first ;";
  const seen = new Set<string>();
  for (const p of parts) {
    const m = PART.exec(p.trim());
    if (!m) return `“${p.trim()}” is not rarity:, value: or durability:`;
    const [, key = "", v = ""] = m;
    if (seen.has(key)) return `it gives ${key}: twice`;
    seen.add(key);
    if (key === "rarity" ? !isRarity(v) : !NUMBER.test(v) && !ONE_DICE.test(v))
      return key === "rarity"
        ? `rarity: is one of ${RARITIES.join(", ")}`
        : `${key}: is a whole number or one dice placeholder ({2d6})`;
  }
  return null;
}

/** An entry's text as rolled: the item it describes. Read from the right, so a name keeps its own words. */
export function readItemEntry(text: string, fallback: string): ItemEntry {
  const parts = text.split(";");
  const out: { rarity?: Rarity; value?: number; durability?: number } = {};
  while (parts.length > 1) {
    const last = parts.at(-1) ?? "";
    const m = PART.exec(last.trim());
    if (!m) break;
    parts.pop();
    const [, key = "", v = ""] = m;
    if (key === "rarity" && isRarity(v)) out.rarity = v;
    else if (key !== "rarity" && NUMBER.test(v)) {
      const n = Math.max(0, Number(v));
      if (key === "value") out.value = n;
      else out.durability = Math.min(MAX_DURABILITY, n);
    }
  }
  const name = parts.join(";").trim().replace(/\s+/g, " ").slice(0, 80);
  return { name: name === "" ? fallback : name, ...out };
}

export interface ItemRollInput {
  readonly table: string;
  /** Who receives it, or the place it lies at. */
  readonly to: string | null;
  readonly at: string | null;
  readonly reason: string | null;
  readonly gm: boolean;
}

export interface ItemRollOutput {
  readonly id: string;
  readonly item: ItemEntry;
  readonly table: string;
  readonly roll: string;
  readonly total: number;
  readonly to: string;
  readonly gm: boolean;
  readonly witnesses: readonly string[];
}

const withoutName = ({ name: _n, ...rest }: ItemEntry) => rest;

/** An item in words: `Iron Sword (rare, value 1g 5b (Marks), durability 10)`. */
export const itemText = (i: ItemEntry, base: Currency) => {
  const bits = [
    ...(i.rarity ? [i.rarity] : []),
    ...(i.value !== undefined ? [`value ${moneyText(i.value, base)}`] : []),
    ...(i.durability !== undefined ? [`durability ${i.durability}`] : []),
  ];
  return `${i.name}${bits.length ? ` (${bits.join(", ")})` : ""}`;
};

/**
 * `bardo item roll`: rolls a table whose entries describe items and makes the thing it gives, held
 * by `to` or lying `at` a place. Its dice are logged as a table roll's; `--gm` makes a roll and a
 * thing no player view shows. Undo takes the thing away again. Those who perceive its receiver,
 * or the place it lies at, see it come (presentAt), and learn its rarity and value as facts.
 */
export function decideItemRoll(
  input: ItemRollInput,
  world: {
    readonly files: TableFiles;
    readonly entities: ReadonlyMap<string, Entity>;
    readonly paths: ReadonlySet<string>;
    readonly calendar?: CalendarDef | null;
    readonly party?: readonly string[];
    readonly base: Currency;
  },
  ctx: CommitContext,
  rng: Rng,
): Plan<ItemRollOutput> | Refusal {
  if ((input.to === null) === (input.at === null))
    return refuse(
      "USAGE",
      "Say where the item goes: --to <holder> or --at <place>.",
    );
  const whereId = input.to ?? input.at ?? "";
  const where = world.entities.get(whereId);
  if (!where)
    return refuse("UNKNOWN_ENTITY", `Nothing has the id “${whereId}”.`);
  const person =
    where.header.kind === "character" || where.header.kind === "npc";
  if (input.to !== null ? !person : where.header.kind !== "place")
    return refuse(
      "BAD_LOCATION",
      input.to !== null
        ? "--to names a character or an NPC who receives the item."
        : "--at names the place the item lies at.",
    );
  // a --gm item is no player view's: it cannot be in a party character's hands (review m13 P3-11)
  if (input.gm && person && (world.party ?? []).includes(where.header.id))
    return refuse(
      "USAGE",
      "A --gm item cannot go to a party character: they would hold it, and their sheet would show it.",
      "Roll it --at a place, or to an NPC, or without --gm.",
    );
  if (input.reason !== null && !validLine(input.reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  const t = tableOf(input.table, world.files, input.gm);
  if (isRefusal(t)) return t;
  const tables = readTables(world.files);
  if (!input.gm && (t.gm || reachable(t, tables).some((x) => x.gm)))
    return refuse(
      "TABLE_GM_ONLY",
      `That table is or names ${GM_TABLE}: no player view may show what it gives.`,
      "Roll it with --gm, and never show that output to the player.",
    );
  const bad = t.entries
    .map((e, i) => ({ i, issue: itemEntryIssue(e.text) }))
    .find((x) => x.issue !== null);
  if (bad)
    return refuse(
      "BAD_ITEM_ENTRY",
      `Entry ${bad.i + 1} of ${t.id} does not describe an item: ${bad.issue}.`,
      "Write each entry as <name>; rarity: <word>; value: <n>; durability: <n> (every part but the name optional), then bardo check.",
    );
  if (world.entities.size >= MAX_ENTITIES) return refuse("TOO_MANY_ENTITIES");
  const who = person ? where.header.id : null;
  const r = rollTable(rng, t.id, 1, {
    lookup: (id) => tables.get(id) ?? null,
    who,
    reason: input.reason,
    gm: input.gm,
    rollId: (n) => rollIdFor(ctx.seq, n),
  });
  if (!r.ok)
    return tableRollRefusal(t.id, 1, r, reachedName(world.files, input.gm));
  const [pick] = r.picks;
  if (pick === undefined) return refuse("INTERNAL");
  const item = readItemEntry(pick.text, t.name);
  const id = splitId(
    slugify(item.name) ?? "item",
    ctx.seq,
    world.entities,
    world.paths,
  );
  if (id === null)
    return refuse(
      "ID_TAKEN",
      `The id ${madeId(slugify(item.name) ?? "item", ctx.seq)} is held by a file made by hand.`,
    );
  const header: EntityHeader = {
    kind: "thing",
    id,
    name: item.name,
    at: where.header.id,
    exits: [],
    facts: {
      ...(item.rarity ? { [RARITY_KEY]: item.rarity } : {}),
      ...(item.value !== undefined ? { [VALUE_KEY]: item.value } : {}),
    },
    counters:
      item.durability === undefined
        ? {}
        : { [DURABILITY]: item.durability, [DURABILITY_MAX]: item.durability },
    conditions: item.durability === 0 ? [BROKEN] : [],
    managed: {},
    secret: {},
    extra: [],
  };
  const made: Entity = { path: `things/${id}.md`, header, body: "" };
  const after = new Map(world.entities).set(id, made);
  // those who perceive the one who receives it, or the place it lies at, see it come
  const witnesses = input.gm
    ? []
    : presentAt(
        where,
        after,
        world.calendar ?? null,
        ctx.minute,
        world.party ?? [],
      );
  const changes: FactChange[] = Object.entries(header.facts).map(
    ([key, v]) => ({
      key,
      before: null,
      after: v,
      secret: false,
    }),
  );
  const shown = `${input.gm ? "GM-only: " : ""}${item.name} was rolled on ${t.name} (${diceNotation(t)}): ${pick.total}: ${itemText(item, world.base)}; ${input.to !== null ? `it went to ${where.header.name}` : `it lies at ${where.header.name}`}${input.reason ? ` (${input.reason})` : ""}`;
  const warnings: Warning[] =
    input.reason === null
      ? [
          {
            code: "ROLL_WITHOUT_REASON",
            message: "Give every roll a --reason, so history explains it.",
          },
        ]
      : [];
  return plan({
    command: "item",
    summary: shown,
    data: {
      action: "roll",
      id,
      table: t.id,
      ...(input.to !== null
        ? { to: where.header.id }
        : { at: where.header.id }),
      ...(who !== null ? { who } : {}),
      reason: input.reason,
      // what a player line is built from (registry itemSeen)
      tableName: t.name,
      dice: diceNotation(t),
      total: pick.total,
      bits: itemText({ name: "", ...withoutName(item) }, world.base),
      changes,
      witnesses,
      ...(input.gm ? { gm: true } : {}),
    },
    changes: [{ path: made.path, content: serializeEntityFile(header, "") }],
    rolls: r.rolls,
    output: {
      id,
      item,
      table: t.id,
      roll: pick.roll,
      total: pick.total,
      to: where.header.id,
      gm: input.gm,
      witnesses,
    },
    warnings,
  });
}

/** The GM's warnings about items (check --gm): a rarity off the scale, and a broken thing still equipped. */
export function itemWarnings(entities: ReadonlyMap<string, Entity>): Warning[] {
  const out: Warning[] = [];
  for (const e of [...entities.values()].sort((a, b) =>
    a.header.id < b.header.id ? -1 : 1,
  )) {
    if (e.header.kind !== "thing") continue;
    const r = e.header.facts[RARITY_KEY];
    if (r !== undefined && !isRarity(r))
      out.push({
        code: "BAD_RARITY",
        message: `${e.header.id} has rarity ${JSON.stringify(r)}, which is not on the scale (${RARITIES.join(", ")}).`,
        path: e.path,
      });
    if (e.header.equipped !== undefined && e.header.conditions.includes(BROKEN))
      out.push({
        code: "BROKEN_EQUIPPED",
        message: `${e.header.id} is broken but still equipped: tell the player, and bardo unequip it if it can no longer be used.`,
        path: e.path,
      });
  }
  return out;
}
