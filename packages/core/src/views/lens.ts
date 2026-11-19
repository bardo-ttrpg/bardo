// Who is looking, and what they may see. The player watches the agent's terminal, so every
// command that prints world content prints it through a lens:
//
//   party      (the default) what at least one party member knows,
//   character  (--as <pc>) what one party character knows,
//   gm         (--gm) everything; every GM output is marked as such. --gm --as <id> shows what
//              any character or NPC knows; it is GM information, so it is marked as GM output.
//
// A non-GM lens hides GM-only prose and `secret:` facts (the commands leave them out) and
// redacts what is left: a name no viewer has learned becomes the entity's shown_as, and a
// `secret:` value becomes [hidden], wherever it appears (whole words, any case, possessives
// included). `bardo check` still warns about such repetitions so authors fix the source.
import type { CampaignConfig } from "../campaign/config.ts";
import { slugify } from "../campaign/path.ts";
import type { EntityHeader, Scalar } from "../entity/entityFile.ts";
import { type Refusal, refuse } from "../errors.ts";
import { type Claim, knowsName } from "../knowledge/knowledge.ts";
import type { Entity } from "../world.ts";

export type ViewSpec =
  | { readonly kind: "gm" }
  | { readonly kind: "party" }
  | {
      readonly kind: "character";
      readonly id: string;
      // --gm --as <id>: anyone's viewpoint, which is GM information (review r3 F6).
      readonly gm?: boolean;
    };

/** What output calls the view: "gm" for --gm, with or without --as. */
export const viewLabel = (spec: ViewSpec): ViewSpec["kind"] =>
  spec.kind === "character" && spec.gm ? "gm" : spec.kind;

/**
 * Refuses a view the caller may not take. A plain --as takes a party character only, and every
 * other id gets the same USAGE answer, so the refusal does not tell an NPC from a typo. With
 * --gm, --as takes any character or NPC.
 */
export function viewRefusal(
  spec: ViewSpec,
  world: {
    readonly config: CampaignConfig;
    readonly entities: ReadonlyMap<string, Entity>;
  },
): Refusal | null {
  if (spec.kind !== "character") return null;
  const me = world.entities.get(spec.id);
  if (!spec.gm)
    return world.config.party.includes(spec.id) &&
      me?.header.kind === "character"
      ? null
      : refuse(
          "USAGE",
          "--as takes a character in the party. To see what anyone else knows, use --gm --as <id> (GM information: never show it to the player).",
        );
  if (!me)
    return refuse("UNKNOWN_ENTITY", `No character has the id “${spec.id}”.`);
  if (me.header.kind !== "character" && me.header.kind !== "npc")
    return refuse("NOT_A_CHARACTER", `“${spec.id}” is not a character or NPC.`);
  return null;
}

export interface Lens {
  readonly kind: ViewSpec["kind"];
  // What output calls the view ("gm" for --gm --as too).
  readonly view: ViewSpec["kind"];
  // The characters whose knowledge the view shows ([] for the GM).
  readonly viewers: readonly string[];
  /** Whether the view may show this entity's real name (and id). */
  readonly knows: (entityId: string) => boolean;
  /**
   * How the view names an entity: its id and name when the name is known, else only its
   * shown_as. `header` stands in for an entity that is gone (an undone add).
   */
  readonly display: (
    entityId: string,
    header?: Pick<EntityHeader, "name" | "shownAs">,
  ) => Shown;
  /** Redacts unlearned names and secret values (the identity for the GM). */
  readonly redact: (text: string) => string;
  /** One fact value: text redacted, a number or boolean equal to a secret value hidden. */
  readonly redactValue: (value: Scalar) => Scalar;
}

/** An entity as a view names it: the id only when the name is known (review r3 F5). */
export interface Shown {
  readonly id?: string;
  readonly name: string;
}

export const HIDDEN = "[hidden]";
// A secret value is redacted from 2 characters on, as a whole word (a number or boolean as a
// whole token). A 1-character value would hit ordinary letters and digits, so it is not
// redacted in text: add refuses one and check reports SECRET_TOO_SHORT as an error, and the
// scene sheet hides a value equal to one whole (review r3 F4, r4 P2).
export const MIN_REDACTED = 2;

/** The text a secret value is matched by, any type; null when it is too short to redact. */
export function secretToken(value: Scalar): string | null {
  const s = String(value).trim().normalize("NFC");
  return s.length >= MIN_REDACTED ? s : null;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const key = (s: string) => s.normalize("NFC").toLowerCase();
// Whole words: no letter, digit or _ on either side, and a number is not part of a longer one
// (4.42 does not contain the token 42).
const BEFORE = "(?<![\\p{L}\\p{N}_])(?<!\\p{N}[.,])";
const AFTER = "(?![\\p{L}\\p{N}_])(?![.,]\\p{N})";

/** Whether `text` holds `term` as a whole word, ignoring case. */
export function hasWord(text: string, term: string): boolean {
  return new RegExp(`${BEFORE}${escapeRe(key(term))}${AFTER}`, "iu").test(
    text.normalize("NFC"),
  );
}

/** Replaces every whole-word, case-insensitive occurrence of a term, longest first. */
function replacer(terms: ReadonlyMap<string, string>) {
  if (terms.size === 0) return (text: string) => text;
  const sorted = [...terms.keys()].sort((a, b) => b.length - a.length);
  const re = new RegExp(
    `${BEFORE}(?:${sorted.map(escapeRe).join("|")})${AFTER}`,
    "giu",
  );
  const lookup = (m: string) =>
    terms.get(key(m)) ??
    terms.get(
      sorted.find((t) => new RegExp(`^${escapeRe(t)}$`, "iu").test(m)) ?? "",
    ) ??
    HIDDEN;
  return (text: string) => text.normalize("NFC").replace(re, lookup);
}

const STOP_WORDS = new Set(["a", "an", "the", "of", "and"]);
const wordsOf = (s: string) =>
  (slugify(s) ?? "").split("-").filter((w) => w !== "" && !STOP_WORDS.has(w));

/**
 * Whether an entity's id gives away the name it hides behind shown_as: the id holds a word of
 * its name or aliases that its shown_as does not hold (review r3 F5).
 */
export function idRevealsName(
  h: Pick<EntityHeader, "id" | "name" | "aliases" | "shownAs">,
): boolean {
  if (h.shownAs === undefined) return false;
  const shown = new Set(wordsOf(h.shownAs));
  const hidden = new Set(
    [h.name, ...(h.aliases ?? [])]
      .flatMap(wordsOf)
      .filter((w) => !shown.has(w)),
  );
  return h.id.split(/[-_]/).some((part) => hidden.has(part));
}

/**
 * What a player view must keep hiding about one entity: its real names while it has shown_as,
 * and its secret values. Every event that writes or adopts an entity file keeps this for the
 * file's before and after content (EventLine.protect), so history and knowledge stay redacted
 * after the entity is undone or deleted (review r3 F3).
 */
export interface Protected {
  readonly id: string;
  readonly names: readonly string[]; // the name and aliases; [] without shown_as
  readonly shownAs?: string;
  readonly secrets: readonly string[]; // secretToken of each secret value
}

/** The protected part of an entity, or null when it hides nothing. */
export function protectedOf(h: EntityHeader): Protected | null {
  const secrets = [
    ...new Set(
      Object.values(h.secret)
        .map(secretToken)
        .filter((t): t is string => t !== null),
    ),
  ];
  if (h.shownAs === undefined && secrets.length === 0) return null;
  return {
    id: h.id,
    names:
      h.shownAs === undefined
        ? []
        : [h.name, ...(h.aliases ?? [])].filter((n) => n.trim() !== ""),
    ...(h.shownAs === undefined ? {} : { shownAs: h.shownAs }),
    secrets,
  };
}

const isStrs = (x: unknown): x is string[] =>
  Array.isArray(x) && x.every((s) => typeof s === "string");
/** Validates a Protected entry read back from the event log. */
export function isProtected(x: unknown): x is Protected {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false;
  const o = x as Record<string, unknown>;
  return (
    typeof o.id === "string" &&
    isStrs(o.names) &&
    isStrs(o.secrets) &&
    (o.shownAs === undefined || typeof o.shownAs === "string")
  );
}

export function makeLens(
  spec: ViewSpec,
  world: {
    readonly config: CampaignConfig;
    readonly entities: ReadonlyMap<string, Entity>;
    // The knowledge of every viewer (the party's, or the one character's).
    readonly claims: readonly Claim[];
    // What the event log says entities hid, including entities that are gone now.
    readonly retired?: readonly Protected[];
  },
): Lens {
  if (spec.kind === "gm")
    return {
      kind: "gm",
      view: "gm",
      viewers: [],
      knows: () => true,
      display: (id, header) => ({
        id,
        name: world.entities.get(id)?.header.name ?? header?.name ?? id,
      }),
      redact: (t) => t,
      redactValue: (v) => v,
    };
  const viewers = spec.kind === "party" ? world.config.party : [spec.id];
  const learned = (id: string) =>
    viewers.includes(id) || viewers.some((v) => knowsName(world.claims, v, id));
  // Every protection: what each event recorded about the files it wrote, oldest first, then
  // what the current entities hide. A protection stands for the identity that held the id when
  // it was written, so a later entity that reuses the id (with no shown_as, or other names)
  // never lifts it (review r4 P1).
  const current = [...world.entities.values()].flatMap((e) => {
    const p = protectedOf(e.header);
    return p ? [p] : [];
  });
  const all = [...(world.retired ?? []), ...current];
  const nameKey = (n: string) => key(n.trim());
  const namesOf = (p: Pick<Protected, "names">) =>
    new Set(p.names.map(nameKey).filter((n) => n !== ""));
  // Every name an id has been hidden behind, by any identity.
  const hiddenNames = new Map<string, Set<string>>();
  for (const p of all) {
    const s = hiddenNames.get(p.id) ?? new Set<string>();
    for (const n of namesOf(p)) s.add(n);
    hiddenNames.set(p.id, s);
  }
  /**
   * Whether the view may show the names a protection hides: only when a viewer has learned the
   * name of its id and the id still means that identity. That is, the current entity with the
   * id holds every one of those names, or, the entity being gone, every identity hidden behind
   * the id had the same names (fail closed: a learned name of one never teaches another).
   */
  const lifted = (p: Protected) => {
    if (p.shownAs === undefined) return true;
    if (!learned(p.id)) return false;
    const names = namesOf(p);
    const e = world.entities.get(p.id)?.header;
    const held = e
      ? new Set([e.name, ...(e.aliases ?? [])].map(nameKey))
      : (hiddenNames.get(p.id) ?? new Set<string>());
    return (
      [...names].every((n) => held.has(n)) &&
      (e ? true : held.size === names.size)
    );
  };
  // The latest protection that hid a name behind the id, for an entity that is gone.
  const latestNamed = (id: string) =>
    all.findLast((p) => p.id === id && p.shownAs !== undefined);
  const knows = (id: string) => {
    const e = world.entities.get(id);
    if (e) return e.header.shownAs === undefined || learned(id);
    const p = latestNamed(id);
    return p === undefined || lifted(p);
  };
  const secrets = new Map<string, string>();
  for (const p of all)
    for (const t of p.secrets) if (t !== "") secrets.set(key(t), HIDDEN);
  const hideSecrets = replacer(secrets);
  const terms = new Map(secrets);
  // Each protection that is not lifted hides its names behind its own shown_as, and an id that
  // gives a hidden name away is hidden like the name (it reaches prose through --from, a path
  // or a summary). Later protections win, so current entities have the last word.
  for (const p of all) {
    if (p.shownAs === undefined || lifted(p)) continue;
    const shown = hideSecrets(p.shownAs);
    const [name = p.id, ...aliases] = p.names;
    const reveals = idRevealsName({
      id: p.id,
      name,
      aliases,
      shownAs: p.shownAs,
    });
    for (const n of reveals ? [...p.names, p.id] : p.names)
      if (nameKey(n) !== "" && !secrets.has(nameKey(n)))
        terms.set(nameKey(n), shown);
  }
  const redact = replacer(terms);
  const display = (
    id: string,
    header?: Pick<EntityHeader, "name" | "shownAs">,
  ): Shown => {
    const e = world.entities.get(id)?.header;
    const gone = e ? undefined : latestNamed(id);
    const shownAs = e ? e.shownAs : (gone?.shownAs ?? header?.shownAs);
    const known = e
      ? knows(id)
      : gone
        ? lifted(gone)
        : shownAs === undefined || learned(id);
    if (!known) return { name: hideSecrets(shownAs as string) };
    const name = e?.name ?? header?.name ?? gone?.names[0] ?? id;
    return { id, name: redact(name) };
  };
  return {
    kind: spec.kind,
    view: viewLabel(spec),
    viewers,
    knows,
    display,
    redact,
    redactValue: (v) =>
      typeof v === "string"
        ? redact(v)
        : secrets.has(key(String(v)))
          ? HIDDEN
          : v,
  };
}

/** Every string inside `value` passed through the lens (objects and arrays are copied). */
export function redactDeep<T>(lens: Lens, value: T): T {
  if (lens.kind === "gm") return value;
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return lens.redact(v);
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v === "object" && v !== null)
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [k, walk(x)]),
      );
    return v;
  };
  return walk(value) as T;
}
