import { elementAt, groupAt, isMember } from "../guards.ts";
import { sha256Hex } from "../hash.ts";
import { gmOnlyLines } from "../secrets.ts";
import {
  COMMENT_MARK,
  LINE_CONTROL,
  stripControl,
  utf8Length,
} from "../text.ts";

export type RefKind = "place" | "link" | "fact" | "event" | "name" | "quest";
/** How a fact is named in a Ref: the entity that holds it, `#`, then the fact's key. */
export type FactId = `${string}#${string}`;
export const isFactId = (s: string): s is FactId => s.includes("#");

/** What a claim is about. `event` ids are `ev-<seq>`, `place` and `name` ids are entity ids, `quest` ids quest ids. */
export type Ref =
  | { readonly kind: "fact"; readonly id: FactId }
  | {
      readonly kind: Exclude<RefKind, "fact">;
      readonly id: string;
    };
export type Mode =
  | "observed"
  | "told"
  | "inferred"
  | "belief"
  | "rumor"
  | "historical";
export type ClaimState = "active" | "distrusted" | "forgotten";
export type SourceRef = {
  /** `handout`: a handout taught it (its ref `<player>.<n>`), which is that player's alone. */
  readonly kind: "event" | "character" | "file" | "observation" | "handout";
  readonly ref: string;
};

export interface Claim {
  readonly id: string;
  readonly holder: string;
  readonly about: Ref;
  readonly mode: Mode;
  readonly aware: boolean;
  readonly state: ClaimState;
  readonly asserts?: string;
  readonly source: SourceRef;
  readonly sourceRevision: number;
  readonly at: number;
  readonly time?: number;
  readonly secret: boolean;
  readonly gmOnly?: true;
  readonly named?: string;
  /** For a claim about a secret (`about` is the fact `entity#key`): the stamp of its value. */
  readonly valued?: string;
  /**
   * For a claim about a fact: the stamp of the value its holder believes it holds, true or not
   * (learn --believes, or told by someone who believed it). Only the GM's misconceptions read
   * it: it never shows or unlocks anything in a player view.
   */
  readonly believed?: string;
}

/** The stamps already worked out: every lens stamps the same names again. */
const STAMPS_KEPT = 10_000;
const stamps = new Map<string, string>();

/**
 * The stamp a name claim stores for the name learned: 16 hex of SHA-256, case-blind, and blind to
 * the control and invisible characters output strips (review m2 r4 F2).
 */
export const nameStamp = (name: string): string => {
  const known = stamps.get(name);
  if (known !== undefined) return known;
  const stamp = sha256Hex(
    stripControl(name).normalize("NFC").trim().toLowerCase(),
  ).slice(0, 16);
  if (stamps.size >= STAMPS_KEPT) stamps.clear();
  stamps.set(name, stamp);
  return stamp;
};
const STAMP = /^[0-9a-f]{16}$/;

export type ClaimIssue =
  | "BAD_ID"
  | "BAD_HOLDER"
  | "BAD_ABOUT"
  | "BAD_MODE"
  | "BAD_STATE"
  | "BAD_ASSERTS"
  | "NO_PROVENANCE"
  | "BAD_NUMBER"
  | "UNAWARE_WITH_ASSERTS";

const NAME = /^[A-Za-z0-9_.-]{1,64}$/;
export const MODES: readonly Mode[] = [
  "observed",
  "told",
  "inferred",
  "belief",
  "rumor",
  "historical",
];
const STATES: readonly ClaimState[] = ["active", "distrusted", "forgotten"];
const REFS: readonly RefKind[] = [
  "place",
  "link",
  "fact",
  "event",
  "name",
  "quest",
];
const SOURCES = [
  "event",
  "character",
  "file",
  "observation",
  "handout",
] as const;
export const MAX_ASSERTS = 500;

/** A sentence that can be stored in a knowledge or session line. */
export const validSentence = (s: string) =>
  s.length > 0 &&
  s.length <= MAX_ASSERTS &&
  s === s.trim() &&
  !LINE_CONTROL.test(s) &&
  !COMMENT_MARK.test(s);

export function validateClaim(c: Claim): ClaimIssue[] {
  const out = new Set<ClaimIssue>();
  if (!NAME.test(c.id)) out.add("BAD_ID");
  if (!NAME.test(c.holder)) out.add("BAD_HOLDER");
  const factOk =
    c.about.kind !== "fact" ||
    (c.about.id.split("#").length === 2 &&
      c.about.id.split("#").every((p) => NAME.test(p)));
  if (
    !REFS.includes(c.about.kind) ||
    !(c.about.kind === "fact" ? factOk : NAME.test(c.about.id)) ||
    (c.named !== undefined &&
      (c.about.kind !== "name" || !STAMP.test(c.named))) ||
    (c.valued !== undefined &&
      (c.about.kind !== "fact" || !STAMP.test(c.valued))) ||
    (c.believed !== undefined &&
      (c.about.kind !== "fact" || !STAMP.test(c.believed)))
  )
    out.add("BAD_ABOUT");
  if (!MODES.includes(c.mode)) out.add("BAD_MODE");
  if (!STATES.includes(c.state)) out.add("BAD_STATE");
  if (
    c.asserts !== undefined &&
    (!validSentence(c.asserts) || c.asserts === "-")
  )
    out.add("BAD_ASSERTS");
  if (!c.aware && c.asserts !== undefined) out.add("UNAWARE_WITH_ASSERTS");
  if (
    !c.source ||
    !SOURCES.includes(c.source.kind) ||
    !c.source.ref ||
    !NAME.test(c.source.ref)
  )
    out.add("NO_PROVENANCE");
  if (
    !Number.isSafeInteger(c.at) ||
    c.at < 0 ||
    !Number.isSafeInteger(c.sourceRevision) ||
    c.sourceRevision < 0 ||
    (c.time !== undefined && (!Number.isSafeInteger(c.time) || c.time < 0))
  )
    out.add("BAD_NUMBER");
  return [...out].sort();
}

export const refKey = (r: Ref) => `${r.kind}:${r.id}`;

export const claimId = (eventId: string, holder: string, about: Ref) =>
  `k_${sha256Hex(JSON.stringify([eventId, holder, refKey(about)])).slice(0, 24)}`;

/**
 * Whether a handout taught this claim. A handout is one player's: their characters' own views
 * read it, the party's view (the shared screen) does not (review m12 P3-C).
 */
export const isHandoutClaim = (c: Pick<Claim, "source">) =>
  c.source.kind === "handout";

export const knowledgePath = (holder: string) => {
  if (!NAME.test(holder)) throw new Error("BAD_HOLDER");
  return `knowledge/${holder}.md`;
};
export const MAX_KNOWLEDGE_FILE_BYTES = 48 * 1024;
export const MAX_CLAIMS_PER_HOLDER = 400;
const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
export const eventId = (seq: number) => `ev-${seq}`;
const MARKER = (holder: string) =>
  `<!-- bardo:knowledge v1 holder:${holder} -->`;

/** The sentence shown for a claim that carries no words of its own. */
export function describeClaim(c: Pick<Claim, "about" | "aware">): string {
  const what =
    c.about.kind === "place"
      ? `the place ${c.about.id}`
      : c.about.kind === "name"
        ? `the name of ${c.about.id}`
        : c.about.kind === "event"
          ? `event ${c.about.id}`
          : `${c.about.kind} ${c.about.id}`;
  return c.aware ? `Knows ${what}.` : `Does not know ${what}.`;
}

const sortClaims = (claims: readonly Claim[]) =>
  [...claims].sort((a, b) => a.at - b.at || cmp(a.id, b.id));

export function serializeClaimLine(c: Claim): string {
  const ev = eventId(c.at);
  const parts = [`k:${c.id}`, c.mode, `ev:${c.at}`];
  if (c.time !== undefined) parts.push(`t:${c.time}`);
  if (!(c.about.kind === "event" && c.about.id === ev))
    parts.push(`about:${refKey(c.about)}`);
  if (c.named !== undefined) parts.push(`nm:${c.named}`);
  if (c.valued !== undefined) parts.push(`sv:${c.valued}`);
  if (c.believed !== undefined) parts.push(`bv:${c.believed}`);
  if (!(c.source.kind === "event" && c.source.ref === ev))
    parts.push(`src:${c.source.kind}:${c.source.ref}`);
  if (c.sourceRevision !== c.at) parts.push(`rev:${c.sourceRevision}`);
  if (c.state !== "active") parts.push(c.state);
  if (c.secret) parts.push("secret");
  if (!c.aware) parts.push("unaware");
  if (c.asserts === undefined) parts.push("auto");
  const sentence = c.asserts ?? describeClaim(c);
  return `- ${sentence} <!-- ${parts.join(" ")} -->`;
}

export function serializeKnowledge(holder: string, claims: readonly Claim[]) {
  const sorted = sortClaims(claims);
  const gm = sorted.filter((c) => c.gmOnly);
  return [
    `# What ${holder} knows`,
    MARKER(holder),
    "",
    ...sorted.filter((c) => !c.gmOnly).map(serializeClaimLine),
    ...(gm.length ? ["", "## GM only", "", ...gm.map(serializeClaimLine)] : []),
    "",
  ].join("\n");
}

export type KnowledgeParse =
  | { ok: true; holder: string; claims: Claim[] }
  | { ok: false; issues: string[] };

const LINE = /^- (.+?) <!-- (k:\S+(?: \S+)*) -->$/;

function parseClaimLine(line: string, holder: string): Claim | null {
  const m = LINE.exec(line);
  if (!m) return null;
  const sentence = groupAt(m, 1);
  const tokens = groupAt(m, 2).split(" ");
  const id = elementAt(tokens, 0).slice(2);
  const mode = tokens[1];
  const evTok = tokens[2];
  if (!isMember(MODES, mode)) return null;
  if (!evTok || !/^ev:\d{1,15}$/.test(evTok)) return null;
  const at = Number(evTok.slice(3));
  let time: number | undefined;
  let about: Ref = { kind: "event", id: eventId(at) };
  let source: SourceRef = { kind: "event", ref: eventId(at) };
  let sourceRevision = at;
  let state: ClaimState = "active";
  let secret = false;
  let aware = true;
  let auto = false;
  let named: string | undefined;
  let valued: string | undefined;
  let believed: string | undefined;
  const seen = new Set<string>();
  for (const tok of tokens.slice(3)) {
    const key = tok.includes(":") ? tok.slice(0, tok.indexOf(":")) : tok;
    if (seen.has(key)) return null;
    seen.add(key);
    const val = tok.slice(key.length + 1);
    if (key === "t") {
      if (!/^\d{1,15}$/.test(val)) return null;
      time = Number(val);
    } else if (key === "about") {
      const [k, ...rest] = val.split(":");
      const refId = rest.join(":");
      if (!isMember(REFS, k)) return null;
      if (k === "fact") {
        if (!isFactId(refId)) return null;
        about = { kind: k, id: refId };
      } else about = { kind: k, id: refId };
    } else if (key === "nm") {
      named = val;
    } else if (key === "sv") {
      valued = val;
    } else if (key === "bv") {
      believed = val;
    } else if (key === "src") {
      const [k, ...rest] = val.split(":");
      if (!isMember(SOURCES, k)) return null;
      source = { kind: k, ref: rest.join(":") };
    } else if (key === "rev") {
      if (!/^\d{1,15}$/.test(val)) return null;
      sourceRevision = Number(val);
    } else if (tok === "distrusted" || tok === "forgotten") {
      if (seen.has("state")) return null;
      seen.add("state");
      state = tok;
    } else if (tok === "secret") secret = true;
    else if (tok === "unaware") aware = false;
    else if (tok === "auto") auto = true;
    else return null;
  }
  const claim: Claim = {
    id,
    holder,
    about,
    mode,
    aware,
    state,
    ...(auto ? {} : { asserts: sentence }),
    source,
    sourceRevision,
    at,
    ...(time === undefined ? {} : { time }),
    secret,
    ...(named === undefined ? {} : { named }),
    ...(valued === undefined ? {} : { valued }),
    ...(believed === undefined ? {} : { believed }),
  };
  return validateClaim(claim).length === 0 ? claim : null;
}

export function parseKnowledge(text: string): KnowledgeParse {
  if (utf8Length(text) > MAX_KNOWLEDGE_FILE_BYTES)
    return { ok: false, issues: ["TOO_LARGE"] };
  const issues = new Set<string>();
  let holder = "";
  const claims: Claim[] = [];
  const seen = new Set<string>();
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const gm = gmOnlyLines(lines.join("\n"));
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const marker =
      /^<!-- bardo:knowledge v1 holder:([A-Za-z0-9_.-]{1,64}) -->$/.exec(line);
    if (marker) {
      if (holder) issues.add("BAD_HEADER");
      holder = groupAt(marker, 1);
      continue;
    }
    if (!holder || !line.startsWith("- ")) {
      issues.add("UNKNOWN_LINE");
      continue;
    }
    const parsed = parseClaimLine(line, holder);
    if (!parsed) {
      issues.add("BAD_CLAIM");
      continue;
    }
    const claim: Claim = gm[i] ? { ...parsed, gmOnly: true } : parsed;
    if (seen.has(claim.id)) issues.add("DUPLICATE_ID");
    seen.add(claim.id);
    claims.push(claim);
  }
  if (!holder) issues.add("BAD_HEADER");
  if (claims.length > MAX_CLAIMS_PER_HOLDER) issues.add("TOO_MANY_CLAIMS");
  return issues.size > 0
    ? { ok: false, issues: [...issues].sort() }
    : { ok: true, holder, claims: sortClaims(claims) };
}

export const forget = (c: Claim): Claim => ({ ...c, state: "forgotten" });
export const distrust = (c: Claim): Claim =>
  c.state === "forgotten" ? c : { ...c, state: "distrusted" };

export type TellRefusal =
  | "TELLER_DOES_NOT_KNOW"
  | "SECRET"
  | "FORGOTTEN"
  | "SELF"
  | "BAD_CLAIM";

const believedOf = (c: Claim): { believed?: string } => {
  const b = believedStamp(c);
  return b === undefined ? {} : { believed: b };
};

export function tell(
  claim: Claim,
  listener: string,
  eventIdRef: string,
  at: number,
  newId: string,
): { ok: true; claim: Claim } | { ok: false; code: TellRefusal } {
  if (claim.holder === listener) return { ok: false, code: "SELF" };
  if (claim.secret || claim.gmOnly) return { ok: false, code: "SECRET" };
  if (claim.state === "forgotten") return { ok: false, code: "FORGOTTEN" };
  if (!claim.aware) return { ok: false, code: "TELLER_DOES_NOT_KNOW" };
  const mode: Mode =
    claim.mode === "rumor" ||
    claim.mode === "belief" ||
    claim.mode === "inferred"
      ? "rumor"
      : "told";
  const out: Claim = {
    id: newId,
    holder: listener,
    about: claim.about,
    mode,
    aware: true,
    state: claim.state === "distrusted" ? "distrusted" : "active",
    ...(claim.asserts !== undefined ? { asserts: claim.asserts } : {}),
    source: { kind: "event", ref: eventIdRef },
    sourceRevision: claim.sourceRevision,
    at,
    secret: false,
    ...(claim.named === undefined ? {} : { named: claim.named }),
    // what the teller believed the fact holds goes with it: the GM's misconceptions follow it,
    // and no player view reads it (the value stamp, which unlocks a secret, stays the teller's)
    ...believedOf(claim),
  };
  return validateClaim(out).length > 0
    ? { ok: false, code: "BAD_CLAIM" }
    : { ok: true, claim: out };
}

export interface Topic {
  readonly about: Ref;
  readonly effective: Claim | null;
  readonly contested: readonly Claim[];
  readonly earlier: readonly Claim[];
  readonly stale: boolean;
  readonly distrusted: boolean;
}

export function resolveTopics(
  claims: readonly Claim[],
  latestRevision: Readonly<Record<string, number>>,
): Topic[] {
  const groups = new Map<string, Claim[]>();
  for (const c of claims) {
    if (c.state === "forgotten") continue;
    const k = refKey(c.about);
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  const out: Topic[] = [];
  for (const [key, list] of [...groups].sort((x, y) => cmp(x[0], y[0]))) {
    const sorted = [...list].sort((a, b) => b.at - a.at || cmp(a.id, b.id));
    const [first] = sorted;
    if (first === undefined) continue;
    const newest = sorted.filter((c) => c.at === first.at);
    const view = (c: Claim) => `${c.aware}|${c.asserts ?? ""}`;
    const contested = new Set(newest.map(view)).size > 1;
    const effective = contested ? null : first;
    const latest = Object.hasOwn(latestRevision, key)
      ? latestRevision[key]
      : undefined;
    out.push({
      about: first.about,
      effective,
      contested: contested ? newest : [],
      earlier: sorted.filter((c) => c.at !== first.at),
      stale:
        effective !== null &&
        latest !== undefined &&
        latest > effective.sourceRevision,
      distrusted: effective?.state === "distrusted",
    });
  }
  return out;
}

/** The stamp of the value a claim about a fact says it holds: believed, else the value learned. */
export const believedStamp = (c: Claim): string | undefined =>
  c.about.kind === "fact" ? (c.believed ?? c.valued) : undefined;

export function misconceptions(
  claims: readonly Claim[],
  canonValue: (r: Ref) => string | undefined,
): Claim[] {
  return claims.filter((c) => {
    if (c.state === "forgotten" || !c.aware || c.asserts === undefined)
      return false;
    const v = canonValue(c.about);
    return v !== undefined && v !== c.asserts;
  });
}

export type Viewer =
  | { readonly kind: "owner" }
  | { readonly kind: "narrator" }
  | { readonly kind: "npc"; readonly id: string }
  | { readonly kind: "player"; readonly id: string };

export type ClaimView = {
  readonly claim: Claim;
  readonly exposure: "own" | "private";
};
/**
 * The order a player view lists claims in: what the party perceives of them alone (the in-game
 * minute, the words, and what they are about, an occurrence by its place in its event, never the
 * event's number), never the claim id or the event number, which hidden events shift.
 */
export const perceivedClaimKey = (c: Claim): string => {
  const about =
    c.about.kind === "event"
      ? `event:${c.about.id.replace(/^ev-\d+/, "")}`
      : refKey(c.about);
  return about;
};
export const perceivedClaimOrder = (a: Claim, b: Claim): number =>
  (a.time ?? -1) - (b.time ?? -1) ||
  (a.asserts ?? "").localeCompare(b.asserts ?? "", "en") ||
  perceivedClaimKey(a).localeCompare(perceivedClaimKey(b), "en");

export function visibleClaims(
  claims: readonly Claim[],
  viewer: Viewer,
  includeHistory = false,
): ClaimView[] {
  const out: ClaimView[] = [];
  for (const claim of claims) {
    if (viewer.kind === "owner") {
      if (claim.state === "forgotten" && !includeHistory) continue;
      out.push({ claim, exposure: "private" });
    } else if (viewer.kind === "narrator") {
      if (claim.state !== "forgotten") out.push({ claim, exposure: "private" });
    } else if (
      viewer.id === claim.holder &&
      claim.state !== "forgotten" &&
      !claim.gmOnly
    )
      out.push({ claim, exposure: "own" });
  }
  // a player sees its claims in an order the party perceives (perceivedClaimOrder)
  return viewer.kind === "player"
    ? out.sort((x, y) => perceivedClaimOrder(x.claim, y.claim))
    : out;
}

/**
 * The stamp of the name a name claim unlocks: the one it stores, or, for a claim written
 * before stamps, the entity's current name (none when the entity is gone).
 */
export const claimedStamp = (c: Claim, current: string | undefined) =>
  c.named ?? (current === undefined ? undefined : nameStamp(current));

/**
 * True when `viewer` holds a live claim that names `entity` by exactly `name`. `current` is
 * the entity's current name, which a claim without a stamp stands for.
 */
export const knowsName = (
  claims: readonly Claim[],
  viewer: string,
  entity: string,
  name: string,
  current: string | undefined,
) => {
  const want = nameStamp(name);
  return claims.some(
    (c) =>
      c.holder === viewer &&
      c.about.kind === "name" &&
      c.about.id === entity &&
      c.aware &&
      c.state !== "forgotten" &&
      !c.gmOnly &&
      claimedStamp(c, current) === want,
  );
};

/** The fact id of an entity's secret `key`: `entity#key`. */
export const secretFact = (entity: string, key: string): FactId =>
  `${entity}#${key}`;

/**
 * True when `viewer` holds a live claim that it learned the secret `key` of `entity` while it
 * held exactly `value`. A claim learned for an earlier value stops counting when the value changes.
 */
export const knowsSecret = (
  claims: readonly Claim[],
  viewer: string,
  entity: string,
  key: string,
  value: string,
) => {
  const want = nameStamp(value);
  const id = secretFact(entity, key);
  return claims.some(
    (c) =>
      c.holder === viewer &&
      c.about.kind === "fact" &&
      c.about.id === id &&
      c.aware &&
      c.state !== "forgotten" &&
      !c.gmOnly &&
      c.valued === want,
  );
};
