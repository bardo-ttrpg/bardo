import type { CampaignConfig } from "../campaign/config.ts";
import { slugify } from "../campaign/path.ts";
import type { EntityHeader, Scalar } from "../entity/entityFile.ts";
import { groupAt, isRecord, isStringArray } from "../guards.ts";
import {
  type Claim,
  knowsName,
  knowsSecret,
  nameStamp,
} from "../knowledge/knowledge.ts";
import { CORE, MODULES } from "../modules/modules.ts";
import { nameToken, outsideTokens } from "../sight/sight.ts";
import { escapeRe, stripControl } from "../text.ts";
import type { Entity } from "../world.ts";

export type ViewSpec =
  | { readonly kind: "gm" }
  | { readonly kind: "party" }
  | {
      readonly kind: "character";
      readonly id: string;
      readonly gm?: boolean;
    };

/** What output calls the view: "gm" for --gm, with or without --as. */
export const viewLabel = (spec: ViewSpec): ViewSpec["kind"] =>
  spec.kind === "character" && spec.gm ? "gm" : spec.kind;

export interface Lens {
  readonly kind: ViewSpec["kind"];
  readonly view: ViewSpec["kind"];
  readonly viewers: readonly string[];
  /** The party's characters, whoever the view is: what tells an event about the party from one about others. */
  readonly party: readonly string[];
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
   * Redacts unlearned names and secret values (the identity for the GM). A secret number is never
   * searched for (issue #67): only its secret field is hidden. See RedactOptions for Bardo's own
   * text.
   */
  readonly redact: (text: string, opts?: RedactOptions) => string;
  /**
   * One fact value: text redacted. A number or a boolean is never hidden by its value (issue #67,
   * review m2 r2 R7): a secret one is hidden by its key (`hides`).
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
  /**
   * Text with every name the view has not learned written as its entity's name token
   * (sight/sight.ts nameToken), and nothing else changed: what a sight holds, so it holds no
   * hidden name and a name learned later renames it when it is read. A name two hidden entities
   * share reads as `redact` reads it. The identity for the GM.
   */
  readonly tokenize: (text: string) => string;
  /**
   * How a name tokenize wrote as a token reads now (sight/sight.ts nameToken): the name itself
   * once the view learns it, its entity's shown-as until then, as the entity was when the name was
   * written, whatever has since taken its id; `[hidden]` when nothing tells what it was. A name
   * written as an ordinary word (`asWord`) reads `[hidden]`, never as its shown-as (issue #66).
   */
  readonly textName: (id: string, stamp: string, asWord?: boolean) => string;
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

export { stripControl } from "../text.ts";

export const HIDDEN = "[hidden]";
/** What a player view shows in place of a value it hides. */
export type Hidden = typeof HIDDEN;
export const MIN_REDACTED = 2;

/**
 * Words Bardo's own output is made of: the keys and fixed values of its JSON, the words of its
 * fixed text, booleans, and the placeholders a player view shows. A secret value that is one of
 * them cannot be searched for without breaking the output or asserting something false (review
 * m2 r2 R6, R7), so it is not searched for at all: check reports SECRET_NOT_HIDEABLE, and the
 * player views hide the field by its key (a secret: field is never shown; a fact or counter
 * under the same key is a secret stat). The core and each module list the words of their own
 * output (ModuleSpec.words); leaks-all.test.ts checks that every JSON key Bardo prints is here.
 */
export const PROTOCOL_WORDS: ReadonlySet<string> = new Set(
  [
    "true false null undefined yes no none nothing hidden someone somewhere unset",
    "a an the and or of to in on at by for is it as be if not no with from",
    "ok command revision data warnings warning error errors code message hint path report",
    ...[CORE, ...MODULES].flatMap((m) => m.words),
  ]
    .join(" ")
    .split(/\s+/)
    .filter(Boolean),
);

/** How a secret value can be hidden in a player view. */
export type SecretFit = "searchable" | "short" | "unsearchable" | "empty";

const normalSecret = (value: Scalar) =>
  stripControl(String(value)).trim().normalize("NFC");

/** Whether a secret value reads as a number: never searched for, whatever its length (issue #67). */
export const numericSecret = (value: Scalar) =>
  typeof value === "number" || NUMERIC.test(normalSecret(value));

export function secretFit(value: Scalar): SecretFit {
  if (typeof value === "boolean") return "unsearchable";
  const s = normalSecret(value);
  if (s === "") return "empty";
  // before the length: a one-digit secret stat is hidden by its key, never refused (PR #80 review)
  if (numericSecret(value)) return "unsearchable";
  if (s.length < MIN_REDACTED) return "short";
  if (!/[\p{L}\p{N}]/u.test(s) || PROTOCOL_WORDS.has(s.toLowerCase()))
    return "unsearchable";
  return "searchable";
}

/** The text a secret value is searched for by; null when it cannot be (see secretFit). */
export function secretToken(value: Scalar): string | null {
  return secretFit(value) === "searchable" ? normalSecret(value) : null;
}

const key = (s: string) => stripControl(s).normalize("NFC").toLowerCase();
// `_` joins a word to the next (max_hp, pip_max): a name inside such a word is no name. But a run
// of `_` at a word's edge is Markdown's _emphasis_ or __strong__ around a name, which counts (#68)
const BEFORE = "(?<![\\p{L}\\p{N}])(?<![\\p{L}\\p{N}]_+)(?<!\\p{N}[.,])";
const AFTER = "(?![\\p{L}\\p{N}])(?!_+[\\p{L}\\p{N}])(?![.,]\\p{N})";

/** Whether `text` holds `term` as a whole word, ignoring case. */
export function hasWord(text: string, term: string): boolean {
  return new RegExp(`${BEFORE}${escapeRe(key(term))}${AFTER}`, "iu").test(
    stripControl(text).normalize("NFC"),
  );
}

interface Keep {
  readonly core: string;
  readonly at: number;
}
const WORDISH = /[\p{L}\p{N}_]/u;
const NUMERIC = /^[+-]?\p{N}+(?:[.,]\p{N}+)?$/u;
const PART_BEFORE = /(?:[\p{L}\p{N}_]-|\p{N}:)$/u;
const PART_AFTER = /^(?:-[\p{L}\p{N}]|:\p{N})/u;
const inBookkeeping = (text: string, at: number, word: string) =>
  NUMERIC.test(word) &&
  (PART_BEFORE.test(text.slice(Math.max(0, at - 2), at)) ||
    PART_AFTER.test(text.slice(at + word.length, at + word.length + 2)));
const ARTICLE_BEFORE = /(^|[^\p{L}\p{N}_])(a|an|the)(\s+)$/iu;
const STARTS_WITH_ARTICLE = /^(a|an|the)\s/i;

interface ReplaceOptions {
  readonly bookkeeping?: boolean;
  readonly skip?: (term: string) => boolean;
}

function replacer(
  terms: ReadonlyMap<string, string>,
  keeps: ReadonlyMap<string, readonly Keep[]> = new Map(),
  cased: ReadonlySet<string> = new Set(),
) {
  if (terms.size === 0)
    return (
      text: string,
      _get?: (term: string, asWord: boolean) => string | null,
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
    get?: (term: string, asWord: boolean) => string | null,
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
      // a name written with a capital, met in lower case, may be an ordinary word ("will" for
      // "Will"): it is hidden, never shown as the name's disguise, which would tell the party
      // whose name it is and that they exist (issue #66). `get` decides; without one it is hidden.
      const asWord = t !== undefined && cased.has(t) && !/^\p{Lu}/u.test(word);
      const got =
        t === undefined
          ? undefined
          : get
            ? get(t, asWord)
            : asWord
              ? undefined
              : terms.get(t);
      // null: the term stays as it is written
      if (got === null) continue;
      let rep = got ?? HIDDEN;
      let head = text.slice(last, at);
      const art = ARTICLE_BEFORE.exec(head);
      if (art && STARTS_WITH_ARTICLE.test(rep)) {
        const article = groupAt(art, 2);
        head = head.slice(
          0,
          head.length - article.length - groupAt(art, 3).length,
        );
        if (/^\p{Lu}/u.test(article))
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
  readonly names: readonly string[];
  readonly shownAs?: string;
  readonly secrets: readonly string[];
  /**
   * The entity this one never stood apart from (an undone split's part, retiredOf): its
   * protection lifts as that one's does. Never kept in the log.
   */
  readonly of?: string;
}

const normalName = (s: string) => stripControl(s).normalize("NFC");

/**
 * What is worked out once per header: a frozen header (as the store hands them out) never
 * changes, so a lens built again over the same entities does not walk every header again.
 */
const once = <T>(f: (h: EntityHeader) => T) => {
  const memo = new WeakMap<EntityHeader, T>();
  return (h: EntityHeader): T => {
    if (!Object.isFrozen(h)) return f(h);
    if (memo.has(h)) return memo.get(h) as T;
    const v = f(h);
    memo.set(h, v);
    return v;
  };
};

/** A header's secrets, and its facts that hold a secret token, each with its token. */
const secretTokensOf = once((h: EntityHeader) => {
  const out: { k: string; v: string; t: string; fact: boolean }[] = [];
  for (const [k, v] of Object.entries(h.secret)) {
    const t = secretToken(v);
    if (t !== null) out.push({ k, v: String(v), t, fact: false });
  }
  for (const [k, v] of Object.entries(h.facts)) {
    const t = secretToken(v);
    if (t !== null) out.push({ k, v: String(v), t, fact: true });
  }
  return out;
});

export const protectedOf = once(protectionOf);

function protectionOf(h: EntityHeader): Protected | null {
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
    ...(p.of === undefined ? {} : { of: p.of }),
    names:
      shownAs === undefined
        ? []
        : p.names.map(normalName).filter((n) => n.trim() !== ""),
    ...(shownAs === undefined ? {} : { shownAs }),
    secrets,
  };
}

/** Validates a Protected entry read back from the event log. */
export function isProtected(x: unknown): x is Protected {
  return (
    isRecord(x) &&
    typeof x.id === "string" &&
    isStringArray(x.names) &&
    isStringArray(x.secrets) &&
    (x.shownAs === undefined || typeof x.shownAs === "string")
  );
}

/**
 * For each secret token some viewer has learned, the entities whose current secret holds it and
 * is learned. A token is shown only when every protection that holds it, current or retired,
 * belongs to one of those entities: a value another entity also keeps secret stays hidden.
 */
function learnedSecrets(
  entities: ReadonlyMap<string, Entity>,
  knows: (entity: string, key: string, value: string) => boolean,
): Map<string, Set<string>> {
  const learned = new Map<string, Set<string>>();
  const unlearned = new Set<string>();
  for (const [id, e] of entities) {
    for (const { k, v, t, fact } of secretTokensOf(e.header)) {
      // A secret revealed with bardo set --reveal is an open fact now; its old protection is
      // lifted only for a viewer who learned that value (who saw the reveal, or was told).
      if (fact) {
        if (knows(id, k, v))
          learned.set(key(t), new Set([...(learned.get(key(t)) ?? []), id]));
      } else if (!knows(id, k, v)) unlearned.add(`${id}\u0000${key(t)}`);
      else learned.set(key(t), new Set([...(learned.get(key(t)) ?? []), id]));
    }
  }
  for (const [t, ids] of learned)
    for (const id of ids) if (unlearned.has(`${id}\u0000${t}`)) ids.delete(id);
  return learned;
}

export function makeLens(
  spec: ViewSpec,
  world: {
    readonly config: CampaignConfig;
    readonly entities: ReadonlyMap<string, Entity>;
    readonly claims: readonly Claim[];
    readonly retired?: readonly Protected[];
  },
): Lens {
  if (spec.kind === "gm")
    return {
      kind: "gm",
      view: "gm",
      viewers: [],
      party: world.config.party,
      knows: () => true,
      display: (id, header) => ({
        id,
        name: world.entities.get(id)?.header.name ?? header?.name ?? id,
      }),
      redact: (t) => t,
      redactValue: (v) => v,
      hides: () => false,
      fixedWordHits: () => [],
      tokenize: (t) => t,
      textName: (id, stamp) =>
        [
          world.entities.get(id)?.header.name ?? "",
          ...(world.retired ?? []).flatMap((p) => (p.id === id ? p.names : [])),
        ].find((n) => nameStamp(n) === stamp) ?? id,
    };
  const viewers = spec.kind === "party" ? world.config.party : [spec.id];
  const nameKey = (n: string) => key(n.trim());
  const learned = (id: string, name: string) => {
    const now = world.entities.get(id)?.header.name;
    return (
      (viewers.includes(id) &&
        now !== undefined &&
        nameKey(now) === nameKey(name)) ||
      viewers.some((v) => knowsName(world.claims, v, id, name, now))
    );
  };
  const current = [...world.entities.values()].flatMap((e) => {
    const p = protectedOf(e.header);
    return p ? [p] : [];
  });
  const all = [...(world.retired ?? []), ...current].flatMap((p) => {
    const n = normalProtected(p);
    return n ? [n] : [];
  });
  const lifted = (p: Protected) => {
    if (p.shownAs === undefined) return true;
    const name = p.names[0];
    return (
      name !== undefined &&
      (learned(p.id, name) || (p.of !== undefined && learned(p.of, name)))
    );
  };
  const latestNamed = (id: string) =>
    all.findLast((p) => p.id === id && p.shownAs !== undefined);
  const knows = (id: string) => {
    const e = world.entities.get(id);
    if (e) return e.header.shownAs === undefined || learned(id, e.header.name);
    const p = latestNamed(id);
    return p === undefined || lifted(p);
  };
  const known = learnedSecrets(world.entities, (id, k, v) =>
    viewers.some((viewer) => knowsSecret(world.claims, viewer, id, k, v)),
  );
  const secrets = new Map<string, string>();
  const learnedOf = (t: string, p: Protected) => {
    const ids = known.get(key(t));
    return ids?.has(p.id) || (p.of !== undefined && ids?.has(p.of)) === true;
  };
  for (const p of all)
    for (const t of p.secrets)
      if (t !== "" && !learnedOf(t, p)) secrets.set(key(t), HIDDEN);
  const hideSecrets = replacer(secrets);
  const terms = new Map(secrets);
  const kinds = new Map<string, string>();
  const tokenOf = new Map<string, string | null>();
  const cased = new Set<string>();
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
        if (/^\p{Lu}/u.test(n.trim())) cased.add(nameKey(n));
        kinds.set(nameKey(n), world.entities.get(p.id)?.header.kind ?? "");
        const was = tokenOf.get(nameKey(n));
        tokenOf.set(
          nameKey(n),
          was === undefined || was === p.id ? p.id : null,
        );
      }
  }
  const keeps = new Map<string, Keep[]>();
  const keep = (k: string, core: string, at: number) =>
    keeps.set(k, [...(keeps.get(k) ?? []), { core, at }]);
  const own = new Map<string, Set<string>>();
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
  if (nameRe !== null)
    for (const id of ids) {
      if (terms.has(key(id))) continue;
      for (const m of id.matchAll(nameRe)) {
        const k = key(m[0]);
        if (secrets.has(k)) continue;
        if (own.get(id)?.has(k)) keep(k, id, m.index);
        else terms.set(key(id), HIDDEN);
      }
    }
  const base = replacer(terms, keeps, cased);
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
  const looping = new Set<string>();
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
  const shownOrHidden = (k: string, asWord: boolean) =>
    asWord ? HIDDEN : resolve(k);
  const resolve = (k: string): string => {
    const done = resolved.get(k);
    if (done !== undefined) return done;
    let r = looping.has(k)
      ? fallback(k)
      : base(terms.get(k) ?? HIDDEN, shownOrHidden);
    if (termsIn(r).length) r = fallback(k);
    resolved.set(k, r);
    return r;
  };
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
  const redact = (text: string, how: RedactOptions = {}) => {
    const opts: ReplaceOptions = {
      bookkeeping: how.bookkeeping === true,
      ...(how.fixedWords ? { skip: (t: string) => fixedNames.has(t) } : {}),
    };
    let out = base(text, shownOrHidden, opts);
    for (let i = 0; i < 3 && termsIn(out, opts).length; i++)
      out = base(out, shownOrHidden, opts);
    return termsIn(out, opts).length ? base(out, () => HIDDEN, opts) : out;
  };
  const tokenize = (text: string) =>
    outsideTokens(text, (part) =>
      base(part, (t, asWord) => {
        const id = tokenOf.get(t);
        if (id === undefined) return null;
        // the token keeps that it was written as a word: it reads [hidden] until the name is
        // learned, and the name after (textName), whatever its case
        return id === null
          ? shownOrHidden(t, asWord)
          : nameToken(id, nameStamp(t), asWord);
      }),
    );
  const textName = (id: string, stamp: string, asWord = false) => {
    const p = all.findLast(
      (q) => q.id === id && q.names.some((n) => nameStamp(n) === stamp),
    );
    const name = p?.names.find((n) => nameStamp(n) === stamp);
    if (p === undefined || name === undefined) return HIDDEN;
    return p.shownAs === undefined || lifted(p)
      ? redact(name)
      : asWord
        ? HIDDEN
        : redact(hideSecrets(p.shownAs));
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
    if (!known)
      return {
        name: shownAs === undefined ? HIDDEN : redact(hideSecrets(shownAs)),
      };
    const name = e?.name ?? header?.name ?? gone?.names[0] ?? id;
    return { id, name: redact(name) };
  };
  return {
    kind: spec.kind,
    view: viewLabel(spec),
    viewers,
    party: world.config.party,
    knows,
    display,
    redact,
    redactValue: (v) => (typeof v === "string" ? redact(v) : v),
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
    tokenize,
    textName,
  };
}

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
  "threadStatus",
  "tie",
  "type",
  "view",
  "was",
  "winner",
]);
const BOOKKEEPING_FIELDS = new Set([
  "ts",
  "id",
  "questId",
  "threadId",
  "clueId",
  "event",
  "claim",
  "forgot",
  "rolls",
  "rerollOf",
  "voided",
  "path",
]);
const BARDO_SHAPE =
  /^(?:ev-\d+|r-\d+(?:-\d+|-w\d+)?|[cg]\d+|q\d+(?:-\d+)?|(?:th|cl)\d+(?:-\d+)?|k_[0-9a-f]{24}|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z|sessions\/\d{4}-\d{2}-\d{2}\.md)$/;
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
  "started",
  "startedAt",
  "window",
  "daysUntil",
  "regions",
  "places",
  "files",
  "joined",
  "routines",
  "skipped",
]);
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
  // a fight's damage tally, by counter
  "dealt",
  "taken",
]);
const isClock = (o: object | null) =>
  isRecord(o) &&
  typeof o.minute === "number" &&
  typeof o.text === "string" &&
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

interface SchemaVisit {
  readonly string: (value: string, kind: FieldKind) => string;
  readonly number: (value: number, campaign: boolean) => unknown;
  readonly mapKey?: (key: string) => string;
}

function bySchema(value: unknown, visit: SchemaVisit): unknown {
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
 * redacted by the output schema (fixed values never); a number is never hidden by its value
 * (issue #67). Object keys are the output's schema and stay as they are
 * (review m2 r2 R6): a key taken from the campaign (a band label, a fact key) is redacted where
 * it is made, with `redactKeys`. A boolean stays as it is (R7). The GM view is the identity. The
 * result is typed `unknown`.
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
    else {
      const prev = out[rk];
      // V is the caller's own value type: two numbers sum to a number, which is a V only when
      // V includes number, as it does for the counters and band counts this is called with.
      if (typeof prev === "number" && typeof v === "number")
        out[rk] = (prev + v) as V;
    }
  }
  return out;
}
