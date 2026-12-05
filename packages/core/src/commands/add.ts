import { type CampaignConfig, serializeConfig } from "../campaign/config.ts";
import {
  AGENT_FILE_STEMS_TEXT,
  isAgentFileName,
  isNewId,
  isValidId,
  MADE_ID,
  slugify,
} from "../campaign/path.ts";
import {
  type EntityHeader,
  type EntityKind,
  type Exit,
  folderFor,
  isManagedKey,
  MAX_CAPACITY,
  MAX_ENTITIES,
  MAX_ENTITY_FILE_BYTES,
  MAX_EXITS,
  MAX_QUANTITY,
  type Scalar,
  serializeEntityFile,
  validKey,
} from "../entity/entityFile.ts";
import {
  containersOf,
  isContainer,
  MAX_NESTING,
  usedOf,
} from "../entity/inventory.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import { isModuleOn, moduleOffRefusal } from "../modules/enabled.ts";
import { gmSection } from "../secrets.ts";
import { hasControl, utf8Length } from "../text.ts";
import {
  idRevealsName,
  MIN_REDACTED,
  nameInShownAs,
  secretFit,
  shownAsHoldsOtherName,
} from "../views/lens.ts";
import type { CommitContext, Entity } from "../world.ts";
import { engineOf, type Plan, plan, validLine, validProse } from "./plan.ts";

export interface AddInput {
  readonly kind: EntityKind;
  readonly name: string;
  readonly id?: string | undefined;
  readonly at?: string | undefined;
  readonly shownAs?: string | undefined;
  readonly exits?: readonly string[];
  readonly facts?: readonly string[];
  readonly counters?: readonly string[];
  readonly secrets?: readonly string[];
  readonly text?: string | undefined;
  readonly gmText?: string | undefined;
  /** A thing only: how many there are, when more than one. */
  readonly quantity?: number | undefined;
  /** A thing only: it is a container that holds this many (inventory.ts). */
  readonly capacity?: number | undefined;
  /** A faction only: one the party has not heard of. */
  readonly gm?: boolean;
}

export interface AddWorld {
  readonly config: CampaignConfig;
  readonly entities: ReadonlyMap<string, Entity>;
  readonly paths: ReadonlySet<string>;
}

const NUMBER = /^-?\d+(\.\d+)?$/;

/** "str=2" -> ["str", 2]; numbers, true and false are typed, anything else is text. */
export function parseAssignments(
  items: readonly string[],
  what: string,
): Record<string, Scalar> | Refusal {
  return parseKeyed(items, what, (key, raw) => {
    let value: Scalar;
    const n = Number(raw);
    if (
      NUMBER.test(raw) &&
      (raw.includes(".") ? Number.isFinite(n) : Number.isSafeInteger(n))
    )
      value = n;
    else if (raw === "true" || raw === "false") value = raw === "true";
    else value = raw;
    if (typeof value === "string" && !validLine(value))
      return refuse(
        "BAD_TEXT",
        `The value of “${key}” must be one line of up to 500 characters.`,
      );
    return value;
  });
}

/** "hp=+3" style counters: every value a whole number. */
export function parseCounterAssignments(
  items: readonly string[],
  what: string,
): Record<string, number> | Refusal {
  return parseKeyed(items, what, (key, raw) => {
    const value = Number(raw);
    return NUMBER.test(raw) && Number.isSafeInteger(value)
      ? value
      : refuse("USAGE", `${what} “${key}” must be a whole number.`);
  });
}

function parseKeyed<V>(
  items: readonly string[],
  what: string,
  parseValue: (key: string, raw: string) => V | Refusal,
): Record<string, V> | Refusal {
  const out: Record<string, V> = {};
  for (const item of items) {
    const eq = item.indexOf("=");
    if (eq <= 0)
      return refuse(
        "USAGE",
        `${what} must look like key=value (got “${item}”).`,
      );
    const key = item.slice(0, eq).trim().toLowerCase();
    const raw = item.slice(eq + 1).trim();
    if (!validKey(key))
      return refuse("USAGE", `“${key}” is not a valid ${what} name.`);
    if (isManagedKey(key))
      return refuse(
        "USAGE",
        `“${key}” is reserved for Bardo and cannot be a ${what}.`,
      );
    if (key in out) return refuse("USAGE", `${what} “${key}” is given twice.`);
    const value = parseValue(key, raw);
    if (isRefusal(value)) return value;
    out[key] = value;
  }
  return out;
}

export function parseExits(items: readonly string[]): Exit[] | Refusal {
  const out: Exit[] = [];
  for (const item of items) {
    const [, to, mins] =
      /^([a-z][a-z0-9_-]{0,63})(?::(\d{1,6}))?$/.exec(item.trim()) ?? [];
    if (to === undefined || !isValidId(to))
      return refuse(
        "USAGE",
        `An exit looks like place-id or place-id:minutes (got “${item}”).`,
      );
    const minutes = mins === undefined ? null : Number(mins);
    if (minutes !== null && minutes > 100_000)
      return refuse("USAGE", "A leg takes at most 100,000 minutes.");
    if (out.some((e) => e.to === to))
      return refuse("USAGE", `The exit “${to}” is given twice.`);
    out.push({ to, minutes });
  }
  return out;
}

const exitInto = (
  id: string,
  entities: ReadonlyMap<string, Entity>,
): Entity | undefined => {
  for (const e of entities.values())
    if (e.header.kind === "place" && e.header.exits.some((x) => x.to === id))
      return e;
  return undefined;
};

/**
 * A free id made from shown_as: "a hooded pilgrim" -> hooded-pilgrim, then hooded-pilgrim-2. A
 * non-place skips an id a place's exit leads to (check would report BAD_EXIT).
 */
export function neutralId(
  shownAs: string,
  kind: EntityKind,
  world: Pick<AddWorld, "entities" | "paths">,
): string {
  const base =
    slugify(shownAs.replace(/^\s*(a|an|the)\s+/i, "")) ??
    slugify(shownAs) ??
    kind;
  // a neutral id keeps clear of the shape of an id Bardo makes (review m13 fixes 1 P3-2)
  const stem = MADE_ID.test(base) ? `${base}-x` : base;
  for (let n = 1; ; n++) {
    const id = n === 1 ? stem : `${stem.slice(0, 56).replace(/-+$/, "")}-${n}`;
    if (
      isNewId(id) &&
      !world.entities.has(id) &&
      !world.paths.has(`${folderFor(kind)}/${id}.md`) &&
      (kind === "place" || exitInto(id, world.entities) === undefined)
    )
      return id;
  }
}

/**
 * What add confirms: what was stored, without the GM-only text, the secret values or a name
 * hidden behind shown_as (only their count, and whether there is GM-only text).
 */
export interface AddOutput {
  readonly kind: EntityKind;
  readonly id: string;
  readonly name?: string;
  readonly shownAs?: string;
  readonly path: string;
  readonly at: string | null;
  readonly party: readonly string[];
  readonly secrets: number;
  readonly gmText: boolean;
  readonly seq: number;
}

export function decideAdd(
  input: AddInput,
  world: AddWorld,
  ctx: CommitContext,
): Plan<AddOutput> | Refusal {
  const invisible = (what: string) =>
    refuse(
      "BAD_INPUT",
      `${what} holds a control or invisible character (such as a zero-width space, a bidi control or a soft hyphen).`,
      "Retype it without one.",
    );
  if (hasControl(input.name)) return invisible("The name");
  if (input.shownAs !== undefined && hasControl(input.shownAs))
    return invisible("The --shown-as text");
  if (
    (input.secrets ?? []).some((s) => hasControl(s.slice(s.indexOf("=") + 1)))
  )
    return invisible("A --secret value");
  if (!validLine(input.name, 120))
    return refuse(
      "BAD_TEXT",
      "The name must be one line of up to 120 characters.",
    );
  if (input.shownAs !== undefined && !validLine(input.shownAs, 120))
    return refuse(
      "BAD_TEXT",
      "--shown-as must be one line of up to 120 characters.",
    );
  if (
    input.shownAs !== undefined &&
    nameInShownAs({ name: input.name, shownAs: input.shownAs })
  )
    return refuse("SHOWN_AS_REVEALS_NAME");
  if (
    input.id !== undefined &&
    input.shownAs !== undefined &&
    idRevealsName({ id: input.id, name: input.name, shownAs: input.shownAs })
  )
    return refuse("ID_REVEALS_NAME");
  if (input.shownAs !== undefined) {
    const me = {
      id: input.id ?? "",
      name: input.name,
      shownAs: input.shownAs,
    };
    for (const e of world.entities.values()) {
      if (shownAsHoldsOtherName(me, e.header))
        return refuse(
          "SHOWN_AS_REVEALS_NAME",
          "The --shown-as text holds the name another entity hides behind its own shown_as, so it would show that name. Pick a shown-as that names nobody.",
        );
      if (shownAsHoldsOtherName(e.header, me))
        return refuse(
          "SHOWN_AS_REVEALS_NAME",
          "Another entity's shown_as holds this name, so player views would show it there. Pick another --shown-as for that entity first, or leave --shown-as out here.",
        );
    }
  }
  if (input.id !== undefined && MADE_ID.test(input.id))
    return refuse(
      "BAD_ID",
      `“${input.id}” ends like the ids Bardo makes (-e<number>): choose another.`,
    );
  // a name that slugs to the shape of a made id keeps clear of it
  const slug = slugify(input.name);
  const named = slug !== null && MADE_ID.test(slug) ? `${slug}-x` : slug;
  const id =
    input.id ??
    (input.shownAs !== undefined
      ? neutralId(input.shownAs, input.kind, world)
      : named !== null && isAgentFileName(named)
        ? `${named}-2`
        : named);
  if (id !== null && isAgentFileName(id))
    return refuse(
      "BAD_ID",
      `“${id}” cannot be an id: it must not be a reserved device name or an agent instruction file name such as ${AGENT_FILE_STEMS_TEXT}.`,
      "Pass --id <other-id>, or leave --id out and Bardo makes one. The character can still be called that name.",
    );
  if (id === null || !isValidId(id))
    return refuse(
      "BAD_ID",
      `“${id ?? input.name}” cannot be an id.`,
      "Pass --id <id>.",
    );
  if (world.entities.has(id))
    return refuse(
      "ID_TAKEN",
      `The id “${id}” is taken.`,
      "Pass --id <other-id>.",
    );
  // a clock's value is the fact <id>#progress, so an entity never takes a clock's id; the words
  // are an entity's, so a GM clock's id reads as any taken one (review m11 P2-4)
  if ((engineOf(ctx).clocks ?? []).some((c) => c.id === id))
    return refuse(
      "ID_TAKEN",
      `The id “${id}” is taken.`,
      "Pass --id <other-id>.",
    );
  const path = `${folderFor(input.kind)}/${id}.md`;
  if (world.paths.has(path))
    return refuse(
      "ID_TAKEN",
      `${path} already exists.`,
      "Pass --id <other-id>.",
    );
  const into =
    input.kind === "place" ? undefined : exitInto(id, world.entities);
  if (into)
    return refuse(
      "EXIT_TARGET",
      `An exit of “${into.header.id}” leads to “${id}”, so only a place may have that id.`,
      `Pass --id <other-id>, or add the place first: bardo add place <name> --id ${id}.`,
    );
  if (world.entities.size >= MAX_ENTITIES) return refuse("TOO_MANY_ENTITIES");

  const warnings: Warning[] = [];
  let at: string | null = null;
  if (input.kind === "faction" && !isModuleOn(world.config, "factions"))
    return moduleOffRefusal("factions");
  if (input.gm === true && input.kind === "place") {
    if (!isModuleOn(world.config, "exploration"))
      return moduleOffRefusal("exploration");
  } else if (input.gm === true && input.kind !== "faction")
    return refuse(
      "USAGE",
      "Only a faction or a place is added with --gm: a faction the party has not heard of, a secret place it has not discovered.",
    );
  if (input.at !== undefined) {
    if (input.kind === "faction")
      return refuse(
        "BAD_LOCATION",
        "A faction stands nowhere: it has no --at.",
      );
    if (input.kind === "place")
      return refuse(
        "BAD_LOCATION",
        "A place has no --at. Link places with --exit.",
      );
    const target = world.entities.get(input.at);
    if (!target)
      return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.at}”.`);
    const ok =
      target.header.kind === "place" ||
      (input.kind === "thing" &&
        (target.header.kind === "character" ||
          target.header.kind === "npc" ||
          isContainer(target)));
    if (!ok)
      return refuse(
        "BAD_LOCATION",
        undefined,
        target.header.kind === "thing"
          ? `${target.header.id} is no container: give it a capacity first.`
          : undefined,
      );
    if (isContainer(target)) {
      const used = usedOf(target.header.id, world.entities);
      if (used + (input.quantity ?? 1) > (target.header.capacity ?? 0))
        return refuse(
          "CONTAINER_FULL",
          `${target.header.id} holds at most ${target.header.capacity}: it is full.`,
        );
      if (containersOf(target, world.entities).length + 1 > MAX_NESTING)
        return refuse(
          "CONTAINER_LOOP",
          `Things nest at most ${MAX_NESTING} containers deep.`,
        );
    }
    at = input.at;
  }
  if ((input.exits ?? []).length > MAX_EXITS)
    return refuse("TOO_LARGE", `A place has at most ${MAX_EXITS} exits.`);
  const exits = parseExits(input.exits ?? []);
  if (isRefusal(exits)) return exits;
  if (exits.length && input.kind !== "place")
    return refuse("USAGE", "Only places have exits.");
  for (const e of exits) {
    if (e.to === id) return refuse("USAGE", "A place cannot lead to itself.");
    const target = world.entities.get(e.to);
    if (!target)
      warnings.push({
        code: "DANGLING_EXIT",
        message: `The exit to “${e.to}” leads nowhere yet. Add that place too.`,
      });
    else if (target.header.kind !== "place")
      return refuse("NOT_A_PLACE", `“${e.to}” is not a place.`);
  }
  const facts = parseAssignments(input.facts ?? [], "fact");
  if (isRefusal(facts)) return facts;
  const counters = parseCounterAssignments(input.counters ?? [], "counter");
  if (isRefusal(counters)) return counters;
  const secret = parseAssignments(input.secrets ?? [], "secret");
  if (isRefusal(secret)) return secret;
  const fits = Object.values(secret).map(secretFit);
  if (fits.some((f) => f === "short" || f === "empty"))
    return refuse(
      "BAD_INPUT",
      `A secret value needs at least ${MIN_REDACTED} characters: player views cannot hide a single letter or digit.`,
      "Use a longer value, or put it under ## GM only with --gm-text.",
    );
  if (fits.includes("unsearchable"))
    warnings.push({
      code: "SECRET_NOT_HIDEABLE",
      message:
        "A secret value is a number, true, false, a word Bardo's own output uses or only punctuation: player views hide the secret field, but cannot hide that value where it appears elsewhere.",
    });
  if (input.quantity !== undefined) {
    if (input.kind !== "thing")
      return refuse("USAGE", "Only a thing has a --quantity.");
    if (
      !Number.isSafeInteger(input.quantity) ||
      input.quantity < 1 ||
      input.quantity > MAX_QUANTITY
    )
      return refuse(
        "USAGE",
        `--quantity takes a whole number from 1 to ${MAX_QUANTITY}.`,
      );
  }
  if (input.capacity !== undefined) {
    if (input.kind !== "thing")
      return refuse("USAGE", "Only a thing has a --capacity.");
    if (
      !Number.isSafeInteger(input.capacity) ||
      input.capacity < 1 ||
      input.capacity > MAX_CAPACITY
    )
      return refuse(
        "USAGE",
        `--capacity takes a whole number from 1 to ${MAX_CAPACITY}.`,
      );
  }
  for (const t of [input.text, input.gmText])
    if (t !== undefined && !validProse(t))
      return refuse(
        "BAD_TEXT",
        "Prose must be text of up to 8,000 characters.",
      );

  const header: EntityHeader = {
    kind: input.kind,
    id,
    name: input.name.normalize("NFC"),
    ...(input.shownAs === undefined
      ? {}
      : { shownAs: input.shownAs.normalize("NFC") }),
    at,
    ...(input.kind === "place" && input.gm === true
      ? { hidden: true as const }
      : {}),
    ...(input.quantity !== undefined && input.quantity > 1
      ? { quantity: input.quantity }
      : {}),
    ...(input.capacity !== undefined ? { capacity: input.capacity } : {}),
    exits,
    facts,
    counters,
    conditions: [],
    managed: {},
    secret,
    extra: [],
  };
  let body = "";
  if (input.text !== undefined) body += `\n${input.text.trim()}\n`;
  if (input.gmText !== undefined)
    body += `\n## GM only\n\n${gmSection(input.gmText.trim())}\n`;
  const content = serializeEntityFile(header, body);
  if (utf8Length(content) > MAX_ENTITY_FILE_BYTES) return refuse("TOO_LARGE");

  const changes = [{ path, content }];
  let party = world.config.party;
  if (input.kind === "character") {
    party = [...party, id];
    changes.push({
      path: "bardo.json",
      content: serializeConfig({ ...world.config, party }),
    });
  }
  const faction = input.kind === "faction";
  return plan({
    command: faction ? "faction" : "add",
    summary: `Added ${input.kind} ${id}${at ? ` at ${at}` : ""}`,
    data: faction
      ? { action: "add", kind: input.kind, id, at, gm: input.gm === true }
      : {
          kind: input.kind,
          id,
          at,
          ...(input.kind === "place" && input.gm === true ? { gm: true } : {}),
        },
    changes,
    output: {
      kind: input.kind,
      id,
      ...(header.shownAs === undefined
        ? { name: header.name }
        : { shownAs: header.shownAs }),
      path,
      at,
      party: [...party],
      secrets: Object.keys(header.secret).length,
      gmText: input.gmText !== undefined,
      seq: ctx.seq,
    },
    warnings,
  });
}
