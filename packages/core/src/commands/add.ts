// bardo add character|npc|place|thing <name> — a new entity file, and for a character a place
// in the party.

import { type CampaignConfig, serializeConfig } from "../campaign/config.ts";
import { isValidId, slugify } from "../campaign/path.ts";
import {
  type EntityHeader,
  type EntityKind,
  type Exit,
  folderFor,
  isManagedKey,
  MAX_ENTITIES,
  MAX_ENTITY_FILE_BYTES,
  MAX_EXITS,
  type Scalar,
  serializeEntityFile,
  validKey,
} from "../entity/entityFile.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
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
import { type Plan, plan, validLine, validProse } from "./plan.ts";

export interface AddInput {
  readonly kind: EntityKind;
  readonly name: string;
  readonly id?: string | undefined;
  readonly at?: string | undefined;
  readonly shownAs?: string | undefined;
  readonly exits?: readonly string[]; // "place" or "place:minutes"
  readonly facts?: readonly string[]; // "key=value"
  readonly counters?: readonly string[]; // "key=number"
  readonly secrets?: readonly string[]; // "key=value"
  readonly text?: string | undefined;
  readonly gmText?: string | undefined;
}

export interface AddWorld {
  readonly config: CampaignConfig;
  readonly entities: ReadonlyMap<string, Entity>;
  readonly paths: ReadonlySet<string>; // every entity-folder file that exists, parsed or not
}

/** "str=2" -> ["str", 2]; numbers, true and false are typed, anything else is text. */
export function parseAssignments(
  items: readonly string[],
  what: string,
  numbersOnly = false,
): Record<string, Scalar> | Refusal {
  // The refusals below quote the item as typed: this echoes only what the agent typed on this
  // command line, which the player already sees in the command itself, so it is not a leak; no
  // stored hidden material is added (review r3: F2 scope).
  const out: Record<string, Scalar> = {};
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
    let value: Scalar;
    if (/^-?\d+(\.\d+)?$/.test(raw) && Number.isFinite(Number(raw)))
      value = Number(raw);
    else if (raw === "true" || raw === "false") value = raw === "true";
    else value = raw;
    if (
      numbersOnly &&
      (typeof value !== "number" || !Number.isSafeInteger(value))
    )
      return refuse("USAGE", `${what} “${key}” must be a whole number.`);
    if (typeof value === "string" && !validLine(value))
      return refuse(
        "BAD_TEXT",
        `The value of “${key}” must be one line of up to 500 characters.`,
      );
    out[key] = value;
  }
  return out;
}

export function parseExits(items: readonly string[]): Exit[] | Refusal {
  const out: Exit[] = [];
  for (const item of items) {
    const m = /^([a-z][a-z0-9_-]{0,63})(?::(\d{1,6}))?$/.exec(item.trim());
    if (!m || !isValidId(m[1] as string))
      return refuse(
        "USAGE",
        `An exit looks like place-id or place-id:minutes (got “${item}”).`,
      );
    const minutes = m[2] === undefined ? null : Number(m[2]);
    if (minutes !== null && minutes > 100_000)
      return refuse("USAGE", "A leg takes at most 100,000 minutes.");
    if (out.some((e) => e.to === m[1]))
      return refuse("USAGE", `The exit “${m[1]}” is given twice.`);
    out.push({ to: m[1] as string, minutes });
  }
  return out;
}

/** The first place whose exit leads to `id`, if any: only a place may take such an id. */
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
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base.slice(0, 56).replace(/-+$/, "")}-${n}`;
    if (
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
  // A name, shown-as or secret value with a control or invisible character could never be
  // matched in what player views print, which strips them (review m2 r4 F2). The message
  // quotes no value.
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
  // A shown-as that holds the name hides nothing, and a chosen --id that gives the hidden name
  // away would show it wherever the id shows: both are refused here, while the agent can still
  // pick freely (playtest finding 10a). The messages quote neither the name nor the shown-as.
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
  // Nor may a shown-as hold another entity's hidden name, or the new hidden name be held by
  // another entity's shown-as: the one would be shown in place of the other (review m2 r2 R2).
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
  // An NPC hidden behind --shown-as gets its id from what players see, never from its name:
  // ids appear in command output (review r3 F5).
  const id =
    input.id ??
    (input.shownAs !== undefined
      ? neutralId(input.shownAs, input.kind, world)
      : slugify(input.name));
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
  const path = `${folderFor(input.kind)}/${id}.md`;
  if (world.paths.has(path))
    return refuse(
      "ID_TAKEN",
      `${path} already exists.`,
      "Pass --id <other-id>.",
    );
  // An exit may lead to an id nobody has yet (DANGLING_EXIT); whatever takes that id later must
  // be a place, or the exit would lead to a character or thing (check: BAD_EXIT).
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
  if (input.at !== undefined) {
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
        (target.header.kind === "character" || target.header.kind === "npc"));
    if (!ok) return refuse("BAD_LOCATION");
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
  const counters = parseAssignments(input.counters ?? [], "counter", true);
  if (isRefusal(counters)) return counters;
  const secret = parseAssignments(input.secrets ?? [], "secret");
  if (isRefusal(secret)) return secret;
  // Player views cannot hide a value shorter than 2 characters (it would match ordinary text),
  // so such a secret is refused, not stored (review r4 P2). The message quotes no value.
  const fits = Object.values(secret).map(secretFit);
  if (fits.some((f) => f === "short" || f === "empty"))
    return refuse(
      "BAD_INPUT",
      `A secret value needs at least ${MIN_REDACTED} characters: player views cannot hide a single letter or digit.`,
      "Use a longer value, or put it under ## GM only with --gm-text.",
    );
  // A boolean or a word of Bardo's own output cannot be searched for: it is kept, hidden by its
  // key only (review m2 r2 R7). The message quotes no value.
  if (fits.includes("unsearchable"))
    warnings.push({
      code: "SECRET_NOT_HIDEABLE",
      message:
        "A secret value is true, false, a word Bardo's own output uses or only punctuation: player views hide the secret field, but cannot hide that value where it appears elsewhere.",
    });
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
    exits,
    facts: facts as Record<string, Scalar>,
    counters: counters as Record<string, number>,
    conditions: [],
    managed: {},
    secret: secret as Record<string, Scalar>,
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
  return plan({
    command: "add",
    summary: `Added ${input.kind} ${id}${at ? ` at ${at}` : ""}`,
    data: { kind: input.kind, id, at },
    changes,
    // The player may read this output: it confirms what was stored without echoing the GM-only
    // text, the secret values or a name hidden behind shown_as.
    // The id, path and shown_as: this echoes only what the agent typed on this command line, which
    // the player already sees in the command itself, so it is not a leak; no stored hidden
    // material is added (review r3: F2 scope). An id made for a shown-as entity comes from its
    // shown-as text.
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
