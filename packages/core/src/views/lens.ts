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
import { stripControl } from "../text.ts";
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
  /**
   * Redacts unlearned names and secret values (the identity for the GM). By default the text is
   * campaign prose: a secret number is hidden wherever it stands, also inside something that
   * looks like an id, a date or a time (review m2 r3 F5). See RedactOptions for Bardo's own text.
   */
  readonly redact: (text: string, opts?: RedactOptions) => string;
  /**
   * One fact value: text redacted, a number equal to a secret value hidden. A boolean is never
   * hidden: a hidden value must not read as a yes (review m2 r2 R7).
   */
  readonly redactValue: (value: Scalar) => Scalar;
  /**
   * Whether the view must hide an entity's fact or counter `key` whatever its value: the key
   * is also under the entity's `secret:` (a secret counter, as the scene sheet hides it).
   */
  readonly hides: (entityId: string, key: string) => boolean;
  /**
   * Where `redact(text, { fixedWords: true })` may leave a hidden name alone because it is one
   * of Bardo's words: [start, end) of each such word in `text` (NFC). The boundary redacts it
   * after all when it overlaps campaign text (review m2 r4 F1). [] for the GM.
   */
  readonly fixedWordHits: (
    text: string,
  ) => readonly (readonly [number, number])[];
}

/** How `Lens.redact` treats a text that is not campaign prose. */
export interface RedactOptions {
  /**
   * The text is Bardo's own bookkeeping (an event or roll id, a timestamp, clock text), or text
   * Bardo rendered from data whose campaign fields were already redacted: a secret number inside
   * an id, a date or a time (r-12, 2026-11-12, 00:12) is not hidden there.
   */
  readonly bookkeeping?: boolean;
  /**
   * The text was rendered from data whose campaign fields were already redacted: a hidden name
   * that is one of Bardo's own words (PROTOCOL_WORDS, such as "End" or "Party") is left alone,
   * since what is left of it is Bardo's fixed text (review m2 r3 F4).
   */
  readonly fixedWords?: boolean;
}

/** An entity as a view names it: the id only when the name is known (review r3 F5). */
export interface Shown {
  readonly id?: string;
  readonly name: string;
}

// Characters output never carries (see text.ts); protections are normalized with the same class.
export { stripControl } from "../text.ts";

export const HIDDEN = "[hidden]";
/** What a player view shows in place of a value it hides. */
export type Hidden = typeof HIDDEN;
// A secret value is redacted from 2 characters on, as a whole word (a number as a whole
// token). A 1-character value would hit ordinary letters and digits, so it is not redacted in
// text: add refuses one and check reports SECRET_TOO_SHORT as an error, and the scene sheet
// hides a value equal to one whole (review r3 F4, r4 P2).
export const MIN_REDACTED = 2;

/**
 * Words Bardo's own output is made of: the keys and fixed values of its JSON, the words of its
 * fixed text, booleans, and the placeholders a player view shows. A secret value that is one of
 * them cannot be searched for without breaking the output or asserting something false (review
 * m2 r2 R6, R7), so it is not searched for at all: check reports SECRET_NOT_HIDEABLE, and the
 * player views hide the field by its key (a secret: field is never shown; a fact or counter
 * under the same key is a secret stat). leaks-all.test.ts checks that every JSON key Bardo
 * prints is listed here.
 */
export const PROTOCOL_WORDS: ReadonlySet<string> = new Set(
  [
    // booleans, nothing, placeholders and very common words
    "true false null undefined yes no none nothing hidden someone somewhere unset",
    "a an the and or of to in on at by for is it as be if not no with from",
    // the envelope
    "ok command revision data warnings warning error errors code message hint path report",
    // views and entities
    "view gm party character characters npc npcs place places thing things kind viewer",
    "id name names aliases shown_as shownas text gmtext secret secrets facts fact counters",
    "counter conditions condition sheet scenes scene present exits exit carrying minutes at",
    "knowledge claim claims mode distrusted told heard seen learned forgot holder",
    // history and the logs
    "events event rolls roll seq ts expr who reason check voided rerollof reroll summary",
    "undone undid total terms dice value sign notation pool stat band bands files folders",
    "dir repaired cleared accepted counts line archive kept",
    // rules
    "rules rule draft approved status changed tie unreadable roll attacker defender winner",
    "stalemate vs checks plain issue",
    // time, movement and fights
    "time clock calendar day text due in pending cancel cancelled fired gmfired witnesses",
    "duration advance schedule movers mover to legs leg arrive forced factor by from move",
    "travel fight action start turn turns round current order init left join leave end",
    "note tally tallytext who before after delta atorbelowzero minute op",
    "approval hash was secretstat",
    // the world (M3)
    "world weather festival prices good price travelpercent date season moon nextfestival",
    "daysuntil regions files joined routines skipped pack npc home slots pinned window",
    "seed resume routine",
    // world pack use after a seed (M4)
    "goods terrains",
  ]
    .join(" ")
    .split(/\s+/)
    .filter(Boolean),
);

/** How a secret value can be hidden in a player view. */
export type SecretFit =
  // searched for wherever it appears (from 2 characters on, and not a protocol word)
  | "searchable"
  // a single character: add refuses it, check reports SECRET_TOO_SHORT
  | "short"
  // a boolean, a protocol word or pure punctuation: hidden by its key only (see PROTOCOL_WORDS)
  | "unsearchable"
  // empty: nothing to hide
  | "empty";

/**
 * A secret value as Bardo searches for it: without the characters output never carries, trimmed,
 * NFC. Length and hideability are judged on this form (review m2 r4 F2).
 */
const normalSecret = (value: Scalar) =>
  stripControl(String(value)).trim().normalize("NFC");

export function secretFit(value: Scalar): SecretFit {
  if (typeof value === "boolean") return "unsearchable";
  const s = normalSecret(value);
  if (s === "") return "empty";
  if (s.length < MIN_REDACTED) return "short";
  if (!/[\p{L}\p{N}]/u.test(s) || PROTOCOL_WORDS.has(s.toLowerCase()))
    return "unsearchable";
  return "searchable";
}

/** The text a secret value is searched for by; null when it cannot be (see secretFit). */
export function secretToken(value: Scalar): string | null {
  return secretFit(value) === "searchable" ? normalSecret(value) : null;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Terms are compared as output shows them: without control or invisible characters (r4 F2).
const key = (s: string) => stripControl(s).normalize("NFC").toLowerCase();
// Whole words: no letter, digit or _ on either side, and a number is not part of a longer one
// (4.42 does not contain the token 42).
const BEFORE = "(?<![\\p{L}\\p{N}_])(?<!\\p{N}[.,])";
const AFTER = "(?![\\p{L}\\p{N}_])(?![.,]\\p{N})";

/** Whether `text` holds `term` as a whole word, ignoring case. */
export function hasWord(text: string, term: string): boolean {
  return new RegExp(`${BEFORE}${escapeRe(key(term))}${AFTER}`, "iu").test(
    stripControl(text).normalize("NFC"),
  );
}

/** Where a term sits inside a longer phrase that must stay as it is (see `replacer`). */
interface Keep {
  readonly core: string; // the phrase, NFC
  readonly at: number; // where the term starts inside it
}
const WORDISH = /[\p{L}\p{N}_]/u;
// A number inside an identifier, a date or a time (r-12, ev-12, 2026-11-12, 00:12). In Bardo's
// own bookkeeping (RedactOptions.bookkeeping) a secret number is not hidden there; in campaign
// prose it is (review m2 r3 F5).
const NUMERIC = /^[+-]?\p{N}+(?:[.,]\p{N}+)?$/u;
const PART_BEFORE = /(?:[\p{L}\p{N}_]-|\p{N}:)$/u;
const PART_AFTER = /^(?:-[\p{L}\p{N}]|:\p{N})/u;
const inBookkeeping = (text: string, at: number, word: string) =>
  NUMERIC.test(word) &&
  (PART_BEFORE.test(text.slice(Math.max(0, at - 2), at)) ||
    PART_AFTER.test(text.slice(at + word.length, at + word.length + 2)));
const ARTICLE_BEFORE = /(^|[^\p{L}\p{N}_])(a|an|the)(\s+)$/iu;
const STARTS_WITH_ARTICLE = /^(a|an|the)\s/i;

/**
 * Replaces every whole-word, case-insensitive occurrence of a term, longest first. A term that
 * sits inside one of its `keeps` phrases (the shown_as that holds the name, an id that holds
 * it) is left alone, so a replacement never lands inside an id or doubles a phrase
 * ("the scarred Thug" stays, "scarred-thug" stays). A replacement that starts with an article
 * takes the place of an article before the term ("the Thug" -> "a scarred thug"), so articles
 * never stack. The [hidden] placeholder is never rewritten. `get` gives the replacement of a
 * term (default: its value in `terms`), so a lens can resolve replacements that hold other
 * terms (see makeLens).
 */
interface ReplaceOptions {
  // A number inside an id, a date or a time is left alone (Bardo's own bookkeeping).
  readonly bookkeeping?: boolean;
  // Terms left alone wherever they appear.
  readonly skip?: (term: string) => boolean;
}

function replacer(
  terms: ReadonlyMap<string, string>,
  keeps: ReadonlyMap<string, readonly Keep[]> = new Map(),
) {
  if (terms.size === 0)
    return (
      text: string,
      _get?: (term: string) => string,
      _opts?: ReplaceOptions,
    ) => text.normalize("NFC");
  const sorted = [...terms.keys()].sort((a, b) => b.length - a.length);
  const re = new RegExp(
    `${BEFORE}(?:${sorted.map(escapeRe).join("|")})${AFTER}`,
    "giu",
  );
  const termOf = (m: string) =>
    terms.has(key(m))
      ? key(m)
      : sorted.find((t) => new RegExp(`^${escapeRe(t)}$`, "iu").test(m));
  const fits = (text: string, at: number, k: Keep) => {
    const start = at - k.at;
    const end = start + k.core.length;
    if (start < 0 || end > text.length) return false;
    if (key(text.slice(start, end)) !== key(k.core)) return false;
    return (
      !WORDISH.test(text.slice(start - 1, start) || " ") &&
      !WORDISH.test(text.slice(end, end + 1) || " ")
    );
  };
  return (
    input: string,
    get?: (term: string) => string,
    opts: ReplaceOptions = {},
  ) => {
    const text = input.normalize("NFC");
    let out = "";
    let last = 0;
    for (const m of text.matchAll(re)) {
      const at = m.index;
      const word = m[0];
      const t = termOf(word);
      if (
        t !== undefined &&
        (keeps.get(t) ?? []).some((k) => fits(text, at, k))
      )
        continue;
      if (t !== undefined && opts.skip?.(t)) continue;
      if (opts.bookkeeping && inBookkeeping(text, at, word)) continue;
      if (at > 0 && key(text.slice(at - 1, at + word.length + 1)) === HIDDEN)
        continue;
      let rep =
        (t === undefined ? undefined : get ? get(t) : terms.get(t)) ?? HIDDEN;
      let head = text.slice(last, at);
      const art = ARTICLE_BEFORE.exec(head);
      if (art && STARTS_WITH_ARTICLE.test(rep)) {
        head = head.slice(
          0,
          head.length - (art[2] as string).length - (art[3] as string).length,
        );
        if (/^\p{Lu}/u.test(art[2] as string))
          rep = rep.charAt(0).toUpperCase() + rep.slice(1);
      }
      out += head + rep;
      last = at + word.length;
    }
    return out + text.slice(last);
  };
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

const withoutArticle = (s: string) =>
  s
    .replace(/^\s*(a|an|the)\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Whether an entity's shown_as holds its name or an alias (without a leading article), as a
 * whole word or phrase: such a shown_as hides nothing (playtest finding 10a).
 */
export function nameInShownAs(
  h: Pick<EntityHeader, "name" | "shownAs"> & {
    readonly aliases?: readonly string[] | undefined;
  },
): boolean {
  if (h.shownAs === undefined) return false;
  const shown = h.shownAs.replace(/\s+/g, " ");
  return [h.name, ...(h.aliases ?? [])].some((n) => {
    const bare = withoutArticle(n);
    return bare !== "" && hasWord(shown, bare);
  });
}

type Disguised = Pick<EntityHeader, "id" | "name" | "shownAs"> & {
  readonly aliases?: readonly string[] | undefined;
};

/**
 * Whether `a`'s shown_as holds the hidden name (or an alias) of another entity `b` that hides
 * behind a shown_as: replacing b's name with a's shown_as would then name b, so a disguise name
 * must not hold any hidden name (review m2 r2 R2).
 */
export function shownAsHoldsOtherName(a: Disguised, b: Disguised): boolean {
  if (a.shownAs === undefined || b.shownAs === undefined || a.id === b.id)
    return false;
  const shown = a.shownAs.replace(/\s+/g, " ");
  return [b.name, ...(b.aliases ?? [])].some((n) => {
    const bare = withoutArticle(n);
    return bare !== "" && hasWord(shown, bare);
  });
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

/** A name or shown_as as a protection keeps it: as output shows it (review m2 r4 F2). */
const normalName = (s: string) => stripControl(s).normalize("NFC");

/** The protected part of an entity, or null when it hides nothing. */
export function protectedOf(h: EntityHeader): Protected | null {
  return normalProtected({
    id: h.id,
    names: h.shownAs === undefined ? [] : [h.name, ...(h.aliases ?? [])],
    ...(h.shownAs === undefined ? {} : { shownAs: h.shownAs }),
    secrets: Object.values(h.secret).map(String),
  });
}

/**
 * A protection with its names, shown_as and secrets normalized the way output is sanitized:
 * control and invisible characters stripped (review m2 r4 F2), so the protection matches the
 * output it guards. A secret that is too short or not searchable once normalized is dropped,
 * as secretToken drops it. Null when nothing is left to hide.
 */
export function normalProtected(p: Protected): Protected | null {
  const secrets = [
    ...new Set(
      p.secrets.map(secretToken).filter((t): t is string => t !== null),
    ),
  ];
  const shownAs =
    p.shownAs === undefined || normalName(p.shownAs).trim() === ""
      ? undefined
      : normalName(p.shownAs);
  if (shownAs === undefined && secrets.length === 0) return null;
  return {
    id: p.id,
    names:
      shownAs === undefined
        ? []
        : p.names.map(normalName).filter((n) => n.trim() !== ""),
    ...(shownAs === undefined ? {} : { shownAs }),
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
      hides: () => false,
      fixedWordHits: () => [],
    };
  const viewers = spec.kind === "party" ? world.config.party : [spec.id];
  const nameKey = (n: string) => key(n.trim());
  /**
   * Whether a viewer knows the entity with this id by exactly this name: the viewer is that
   * entity and it bears the name now, or a viewer's name claim names it. A claim stores the
   * name it learned, so learning the name of one identity never unlocks another that held the
   * id before or after (review r4 P1, r5 P1); a claim without a stored name stands for the
   * entity's current name only.
   */
  const learned = (id: string, name: string) => {
    const now = world.entities.get(id)?.header.name;
    return (
      (viewers.includes(id) &&
        now !== undefined &&
        nameKey(now) === nameKey(name)) ||
      viewers.some((v) => knowsName(world.claims, v, id, name, now))
    );
  };
  // Every protection: what each event recorded about the files it wrote, oldest first, then
  // what the current entities hide. A protection stands for the identity that held the id when
  // it was written.
  const current = [...world.entities.values()].flatMap((e) => {
    const p = protectedOf(e.header);
    return p ? [p] : [];
  });
  // Protections read back from the event log are normalized like current ones (r4 F2).
  const all = [...(world.retired ?? []), ...current].flatMap((p) => {
    const n = normalProtected(p);
    return n ? [n] : [];
  });
  /** Whether the view may show the names a protection hides: a viewer learned its name. */
  const lifted = (p: Protected) => {
    if (p.shownAs === undefined) return true;
    const name = p.names[0];
    return name !== undefined && learned(p.id, name);
  };
  // The latest protection that hid a name behind the id, for an entity that is gone.
  const latestNamed = (id: string) =>
    all.findLast((p) => p.id === id && p.shownAs !== undefined);
  const knows = (id: string) => {
    const e = world.entities.get(id);
    if (e) return e.header.shownAs === undefined || learned(id, e.header.name);
    const p = latestNamed(id);
    return p === undefined || lifted(p);
  };
  const secrets = new Map<string, string>();
  for (const p of all)
    for (const t of p.secrets) if (t !== "") secrets.set(key(t), HIDDEN);
  const hideSecrets = replacer(secrets);
  const terms = new Map(secrets);
  const kinds = new Map<string, string>(); // a hidden name's key -> its entity's kind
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
      if (nameKey(n) !== "" && !secrets.has(nameKey(n))) {
        terms.set(nameKey(n), shown);
        kinds.set(nameKey(n), world.entities.get(p.id)?.header.kind ?? "");
      }
  }
  // Where a hidden name must stay as it is (playtest finding 10b): inside its own shown_as
  // (the shown_as holds the name, so writing the shown_as over it would double the phrase) and
  // inside an id that holds it as a word without giving it away (an id is never rewritten). An
  // id that holds another entity's hidden name is hidden whole instead.
  const keeps = new Map<string, Keep[]>();
  const keep = (k: string, core: string, at: number) =>
    keeps.set(k, [...(keeps.get(k) ?? []), { core, at }]);
  const own = new Map<string, Set<string>>(); // id -> the keys of its hidden names
  for (const p of all) {
    if (p.shownAs === undefined || lifted(p)) continue;
    const names = p.names
      .map(nameKey)
      .filter((k) => terms.get(k) !== undefined);
    own.set(p.id, new Set([...(own.get(p.id) ?? []), ...names]));
    const core = withoutArticle(p.shownAs).normalize("NFC");
    for (const k of names) {
      const at = new RegExp(`${BEFORE}${escapeRe(k)}${AFTER}`, "iu").exec(
        core,
      )?.index;
      if (at !== undefined) keep(k, core, at);
    }
  }
  const nameRe =
    terms.size === 0
      ? null
      : new RegExp(
          `${BEFORE}(?:${[...terms.keys()]
            .sort((a, b) => b.length - a.length)
            .map(escapeRe)
            .join("|")})${AFTER}`,
          "giu",
        );
  const ids = new Set([...world.entities.keys(), ...all.map((p) => p.id)]);
  for (const id of nameRe === null ? [] : ids) {
    if (terms.has(key(id))) continue;
    for (const m of id.matchAll(nameRe as RegExp)) {
      const k = key(m[0]);
      if (secrets.has(k)) continue; // a secret inside an id is hidden where it stands
      if (own.get(id)?.has(k)) keep(k, id, m.index);
      else terms.set(key(id), HIDDEN);
    }
  }
  // A replacement may hold another hidden name ("a clerk called Obsidian", review m2 r2 R2).
  // Each replacement is resolved to a fixed point: the names it holds are replaced by their own
  // resolved replacements. One that reaches a cycle of such names falls back to "someone" (or
  // "somewhere" for a place), and so does one whose result still holds a hidden name. So one
  // pass of `redact` hides every name, and text and JSON hide the same things.
  const base = replacer(terms, keeps);
  const termsIn = (text: string, opts: ReplaceOptions = {}) => {
    const found: string[] = [];
    base(
      text,
      (t) => {
        found.push(t);
        return "";
      },
      opts,
    );
    return found;
  };
  const deps = new Map([...terms].map(([k, v]) => [k, termsIn(v)]));
  const colour = new Map<string, "open" | "done">();
  const looping = new Set<string>(); // reaches a cycle
  const visit = (k: string): boolean => {
    const c = colour.get(k);
    if (c === "done") return looping.has(k);
    if (c === "open") return true;
    colour.set(k, "open");
    let loops = false;
    for (const d of deps.get(k) ?? []) if (visit(d)) loops = true;
    colour.set(k, "done");
    if (loops) looping.add(k);
    return loops;
  };
  for (const k of [...terms.keys()].sort()) visit(k);
  const fallback = (k: string) => {
    const f = kinds.get(k) === "place" ? "somewhere" : "someone";
    return terms.has(f) ? HIDDEN : f;
  };
  const resolved = new Map<string, string>();
  const resolve = (k: string): string => {
    const done = resolved.get(k);
    if (done !== undefined) return done;
    let r = looping.has(k)
      ? fallback(k)
      : base(terms.get(k) ?? HIDDEN, resolve);
    if (termsIn(r).length) r = fallback(k);
    resolved.set(k, r);
    return r;
  };
  // Hidden names that are also Bardo's own words: left alone in text Bardo rendered from data
  // it already redacted (RedactOptions.fixedWords).
  const fixedNames = new Set(
    [...terms.keys()].filter((k) => !secrets.has(k) && PROTOCOL_WORDS.has(k)),
  );
  const fixedRe =
    fixedNames.size === 0
      ? null
      : new RegExp(
          `${BEFORE}(?:${[...fixedNames]
            .sort((a, b) => b.length - a.length)
            .map(escapeRe)
            .join("|")})${AFTER}`,
          "giu",
        );
  /** Text with every hidden name and secret value replaced, to a fixed point. */
  const redact = (text: string, how: RedactOptions = {}) => {
    const opts: ReplaceOptions = {
      bookkeeping: how.bookkeeping === true,
      ...(how.fixedWords ? { skip: (t: string) => fixedNames.has(t) } : {}),
    };
    let out = base(text, resolve, opts);
    // Public text next to a replacement can spell a hidden name ("Grey" + "wolf").
    for (let i = 0; i < 3 && termsIn(out, opts).length; i++)
      out = base(out, resolve, opts);
    return termsIn(out, opts).length ? base(out, () => HIDDEN, opts) : out;
  };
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
        : shownAs === undefined ||
          (header?.name !== undefined && learned(id, header.name));
    if (!known) return { name: redact(hideSecrets(shownAs as string)) };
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
        : typeof v === "number" && secrets.has(key(String(v)))
          ? HIDDEN
          : v,
    hides: (id, k) => {
      const secret = world.entities.get(id)?.header.secret;
      return secret !== undefined && Object.hasOwn(secret, k.toLowerCase());
    },
    fixedWordHits: (text) =>
      fixedRe === null
        ? []
        : [...text.matchAll(fixedRe)].map(
            (m) => [m.index, m.index + m[0].length] as const,
          ),
  };
}

// ---- the output schema ------------------------------------------------------------------------
// A player view hides only what campaign text holds (review m2 r3 F4, F5). The JSON fields of
// Bardo's output are of three kinds, by where they sit in the output's schema:
//
//   fixed        Bardo's own enum and protocol values (an action, a view, a kind, a command, a
//                code, a status): never rewritten, whatever an entity is called.
//   bookkeeping  what Bardo itself writes: timestamps, event, roll, consequence and claim ids,
//                session paths, clock text, and counts. A secret number inside an id, a date
//                or a time is not hidden there, and a number there is never hidden; hidden
//                names still are.
//   campaign     everything else: text that comes from the campaign or the agent. Every hidden
//                name and secret value is hidden, numbers inside ids, dates and times included.
//
// An unknown field is campaign text, so a new field can only over-hide. The entries of a
// campaign map (CAMPAIGN_MAPS: facts, counters, conditions, secrets, any front-matter map) are
// campaign content whatever their keys are called: a fact named `action` or a counter named
// `round` is the campaign's, not Bardo's (review m2 r4 F1).

/** JSON fields whose values are Bardo's fixed words: never rewritten. */
export const FIXED_FIELDS: ReadonlySet<string> = new Set([
  "action",
  "approval",
  "code",
  "command",
  "hash",
  "kind",
  "mode",
  "op",
  "sign",
  "status",
  "tie",
  "type",
  "view",
  "was",
  "winner",
]);
// Fields that hold Bardo's own ids, timestamps and paths, when their value has Bardo's shape.
const BOOKKEEPING_FIELDS = new Set([
  "ts",
  "id",
  "event",
  "claim",
  "forgot",
  "rolls",
  "rerollOf",
  "voided",
  "path",
]);
const BARDO_SHAPE =
  /^(?:ev-\d+|r-\d+(?:-\d+)?|c\d+|k_[0-9a-f]{24}|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z|sessions\/\d{4}-\d{2}-\d{2}\.md)$/;
// Numbers Bardo counts itself (events, rounds, minutes of its clock): never hidden.
const COUNT_FIELDS = new Set([
  "seq",
  "revision",
  "round",
  "turns",
  "minute",
  "day",
  "undid",
  "line",
  "pending",
  "gmFired",
  "started",
  "startedAt",
  // the world (M3): offscreen windows, days to a festival, and what world seed made
  "window",
  "daysUntil",
  "regions",
  "places",
  "files",
  "joined",
  "routines",
  "skipped",
]);
// Fields whose values are all counts.
const COUNTS = new Set(["counts"]);
/**
 * Maps whose keys and values come from the campaign: an entity's front-matter maps (facts,
 * counters, conditions, managed, secret) as any output carries them. Their entries are campaign
 * content, whatever their keys.
 */
export const CAMPAIGN_MAPS: ReadonlySet<string> = new Set([
  "facts",
  "counters",
  "conditions",
  "managed",
  "secret",
  "secrets",
]);
/** A clock as Bardo prints it: {minute, text, day}; its text is Bardo's clock text. */
const isClock = (o: object | null) =>
  o !== null &&
  !Array.isArray(o) &&
  typeof (o as { minute?: unknown }).minute === "number" &&
  typeof (o as { text?: unknown }).text === "string" &&
  Object.keys(o).every((k) => k === "minute" || k === "text" || k === "day");

export type FieldKind = "fixed" | "bookkeeping" | "campaign";

/**
 * Which kind of field a string sits in (see the top of this section). `key` is the field's key
 * in Bardo's schema: null for an entry of a campaign map (or the top level), which is campaign.
 */
export function fieldKind(
  key: string | null,
  value: string,
  parent: object | null = null,
): FieldKind {
  if (key === null) return "campaign";
  if (FIXED_FIELDS.has(key)) return "fixed";
  if (BOOKKEEPING_FIELDS.has(key) && BARDO_SHAPE.test(value))
    return "bookkeeping";
  if (key === "text" && isClock(parent)) return "bookkeeping";
  return "campaign";
}

/** What a walk over the output schema does with each value it meets. */
interface SchemaVisit {
  readonly string: (value: string, kind: FieldKind) => string;
  // `campaign`: the number sits in a campaign field (not a fixed field or one of Bardo's counts).
  readonly number: (value: number, campaign: boolean) => unknown;
  // The key of a campaign map's entry (campaign-made); other keys are the schema's own.
  readonly mapKey?: (key: string) => string;
}

/** `value` walked field by field by the output schema (see the top of this section). */
function bySchema(value: unknown, visit: SchemaVisit): unknown {
  // `k` is the field's key in Bardo's schema; null inside a campaign map, whose entries are
  // campaign content whatever their keys (review m2 r4 F1).
  const walk = (
    v: unknown,
    k: string | null,
    parent: object | null,
    counts: boolean,
  ): unknown => {
    if (typeof v === "string") return visit.string(v, fieldKind(k, v, parent));
    if (typeof v === "number")
      return visit.number(
        v,
        !counts &&
          !(k !== null && (FIXED_FIELDS.has(k) || COUNT_FIELDS.has(k))),
      );
    if (Array.isArray(v)) return v.map((x) => walk(x, k, parent, counts));
    if (typeof v === "object" && v !== null) {
      const map = k !== null && CAMPAIGN_MAPS.has(k);
      return Object.fromEntries(
        Object.entries(v).map(([k2, x]) => [
          map && visit.mapKey ? visit.mapKey(k2) : k2,
          walk(x, map ? null : k2, map ? null : v, k !== null && COUNTS.has(k)),
        ]),
      );
    }
    return v;
  };
  return walk(value, null, null, false);
}

/**
 * `value` as a player view may see it, field by field (see the top of this section). With
 * `numbers`, a number in a campaign field equal to a secret value becomes [hidden] too.
 */
function redactBySchema(lens: Lens, value: unknown, numbers: boolean): unknown {
  if (lens.kind === "gm") return value;
  return bySchema(value, {
    string: (v, kind) =>
      kind === "fixed"
        ? v
        : lens.redact(v, { bookkeeping: kind === "bookkeeping" }),
    number: (v, campaign) => (numbers && campaign ? lens.redactValue(v) : v),
  });
}

/**
 * `value` with every non-empty string that is not a fixed field, and every key of a campaign
 * map, wrapped in `open` and `close`: so text rendered from it shows which parts came from the
 * data (boundary.ts; review m2 r4 F1). Empty strings stay empty, so a renderer's tests of them
 * do not change.
 */
export function markData(value: unknown, open: string, close: string): unknown {
  const wrap = (s: string) => (s === "" ? s : `${open}${s}${close}`);
  return bySchema(value, {
    string: (v, kind) => (kind === "fixed" ? v : wrap(v)),
    number: (v) => v,
    mapKey: wrap,
  });
}

/**
 * `value` with every string redacted by the output schema, and nothing else changed: for views
 * that hide what they know to be secret themselves (the scene sheet hides secret stats by key),
 * and for the text Bardo renders from data (boundary.ts).
 */
export function redactStrings<T>(lens: Lens, value: T): T {
  return redactBySchema(lens, value, false) as T;
}

/**
 * `value` as a player view may see it, the last safety net of the output boundary: strings
 * redacted by the output schema (fixed values never), and every number in a campaign field
 * equal to a secret value hidden. Object keys are the output's schema and stay as they are
 * (review m2 r2 R6): a key taken from the campaign (a band label, a fact key) is redacted where
 * it is made, with `redactKeys`. A boolean stays as it is (R7). The GM view is the identity. A
 * hidden number becomes the string [hidden]: the result is honestly typed `unknown`.
 */
export function redactDeep(lens: Lens, value: unknown): unknown {
  return redactBySchema(lens, value, true);
}

/**
 * A record whose keys come from the campaign (band labels, fact or counter keys), with its keys
 * redacted: keys that redact alike are merged, numbers summed, the first value kept otherwise.
 */
export function redactKeys<V>(
  lens: Lens,
  record: Readonly<Record<string, V>>,
): Record<string, V> {
  if (lens.kind === "gm") return { ...record };
  const out: Record<string, V> = {};
  for (const [k, v] of Object.entries(record)) {
    const rk = lens.redact(k);
    if (!Object.hasOwn(out, rk)) out[rk] = v;
    else if (typeof out[rk] === "number" && typeof v === "number")
      out[rk] = ((out[rk] as number) + v) as V;
  }
  return out;
}
