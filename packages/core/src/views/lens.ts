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
}

export const HIDDEN = "[hidden]";
// Shorter secret values are not redacted (they would match ordinary words); check warns.
export const MIN_REDACTED = 3;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const key = (s: string) => s.normalize("NFC").toLowerCase();

/** Replaces every whole-word, case-insensitive occurrence of a term, longest first. */
function replacer(terms: ReadonlyMap<string, string>) {
  if (terms.size === 0) return (text: string) => text;
  const sorted = [...terms.keys()].sort((a, b) => b.length - a.length);
  const re = new RegExp(
    `(?<![\\p{L}\\p{N}_])(?:${sorted.map(escapeRe).join("|")})(?![\\p{L}\\p{N}_])`,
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
      if (typeof v === "boolean") continue;
      const s = String(v).trim();
      if (s.length >= MIN_REDACTED) secrets.set(key(s), HIDDEN);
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
  return {
    kind: spec.kind,
    view: viewLabel(spec),
    viewers,
    knows,
    redact: replacer(terms),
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
