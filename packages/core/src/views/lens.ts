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
import type { Scalar } from "../entity/entityFile.ts";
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
  /** Redacts unlearned names and secret values (the identity for the GM). */
  readonly redact: (text: string) => string;
  /** One fact value: text redacted, a number or boolean equal to a secret value hidden. */
  readonly redactValue: (value: Scalar) => Scalar;
}

export const HIDDEN = "[hidden]";
// A secret value is redacted from 2 characters on, as a whole word (a number or boolean as a
// whole token). A 1-character value would hit ordinary letters and digits, so it is not
// redacted; check warns SECRET_TOO_SHORT and the guide says to avoid it (review r3 F4).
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

export function makeLens(
  spec: ViewSpec,
  world: {
    readonly config: CampaignConfig;
    readonly entities: ReadonlyMap<string, Entity>;
    // The knowledge of every viewer (the party's, or the one character's).
    readonly claims: readonly Claim[];
  },
): Lens {
  if (spec.kind === "gm")
    return {
      kind: "gm",
      view: "gm",
      viewers: [],
      knows: () => true,
      redact: (t) => t,
      redactValue: (v) => v,
    };
  const viewers = spec.kind === "party" ? world.config.party : [spec.id];
  const knows = (id: string) => {
    const e = world.entities.get(id);
    if (!e || e.header.shownAs === undefined || viewers.includes(id))
      return true;
    return viewers.some((v) => knowsName(world.claims, v, id));
  };
  const secrets = new Map<string, string>();
  for (const e of world.entities.values())
    for (const v of Object.values(e.header.secret)) {
      const s = secretToken(v);
      if (s !== null) secrets.set(key(s), HIDDEN);
    }
  const hideSecrets = replacer(secrets);
  const terms = new Map(secrets);
  for (const e of world.entities.values()) {
    if (knows(e.header.id) || e.header.shownAs === undefined) continue;
    const shown = hideSecrets(e.header.shownAs);
    for (const n of [e.header.name, ...(e.header.aliases ?? [])])
      if (n.trim().length > 0 && !secrets.has(key(n.trim())))
        terms.set(key(n.trim()), shown);
  }
  const redact = replacer(terms);
  return {
    kind: spec.kind,
    view: viewLabel(spec),
    viewers,
    knows,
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
