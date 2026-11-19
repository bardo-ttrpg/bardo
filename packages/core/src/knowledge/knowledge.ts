// Character-owned knowledge, ported from the old storyteller package (memory/knowledge.ts).
// A claim is what one character or NPC holds, with where it came from. Pure.
//
// Boundaries (fail closed):
//   - claims are private to their holder; another character's claims are never visible,
//   - a secret claim is visible only to its holder and the GM, and can never be told,
//   - telling creates a NEW claim in the listener, never reveals the teller's record,
//     never upgrades hearsay to observation,
//   - a forgotten claim is not knowledge; a distrusted one is returned but flagged,
//   - no provenance, no claim.
//
// On disk (knowledge/<holder>.md) each claim is one readable line:
//
//   - The bell hangs in the mill loft. <!-- k:k_3f2a… observed ev:12 t:480 -->
//
// The marker holds the id, the mode, the event that formed the claim (ev:N) and the clock
// minute (t:N); anything that differs from its default follows (see serializeKnowledge).
import { sha256Hex } from "../hash.ts";
import { gmOnlyLines } from "../secrets.ts";
import { stripControl, utf8Length } from "../text.ts";

export type RefKind = "place" | "link" | "fact" | "event" | "name";
export interface Ref {
  readonly kind: RefKind;
  readonly id: string; // fact: "<subject>#<key>"; name: the entity id whose name is known
}
export type Mode =
  | "observed" // the holder saw or did it
  | "told" // another character said so
  | "inferred"
  | "belief"
  | "rumor"
  | "historical"; // learned from a record or lore, with its source
export type ClaimState = "active" | "distrusted" | "forgotten";
export type SourceRef = {
  readonly kind: "event" | "character" | "file" | "observation";
  readonly ref: string;
};

export interface Claim {
  readonly id: string;
  readonly holder: string;
  readonly about: Ref;
  readonly mode: Mode;
  // false: an explicit record that the holder is NOT aware of the topic.
  readonly aware: boolean;
  readonly state: ClaimState;
  // What the holder takes to be true, as one sentence.
  readonly asserts?: string;
  readonly source: SourceRef;
  // Revision of the referent this claim was formed against.
  readonly sourceRevision: number;
  readonly at: number; // campaign revision (event number) when formed
  readonly time?: number; // campaign clock, in minutes, when formed
  readonly secret: boolean;
  // Written by the GM under a "## GM only" heading of the knowledge file: a note about the
  // holder, not something the holder knows. Never in a player view, never told, never a name.
  readonly gmOnly?: true;
  // A name claim: the nameStamp of the exact name the holder learned. It unlocks that name
  // only, never another identity that held the id before or after (review r5 P1). A claim
  // without it (written before the stamp existed) unlocks the entity's current name only.
  readonly named?: string;
}

/**
 * The stamp a name claim stores for the name learned: 16 hex of SHA-256, case-blind, and blind to
 * the control and invisible characters output strips (review m2 r4 F2).
 */
export const nameStamp = (name: string) =>
  sha256Hex(stripControl(name).normalize("NFC").trim().toLowerCase()).slice(
    0,
    16,
  );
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
const REFS: readonly RefKind[] = ["place", "link", "fact", "event", "name"];
const SOURCES = ["event", "character", "file", "observation"] as const;
export const MAX_ASSERTS = 500;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
const BAD_TEXT = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]|<!--|-->/;

/** A sentence that can be stored in a knowledge or session line. */
export const validSentence = (s: string) =>
  s.length > 0 &&
  s.length <= MAX_ASSERTS &&
  s === s.trim() &&
  !BAD_TEXT.test(s);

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
    (c.named !== undefined && (c.about.kind !== "name" || !STAMP.test(c.named)))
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

// ---- persistence: knowledge/<holder>.md, one readable line per claim -------------------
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
  const sentence = m[1] as string;
  const tokens = (m[2] as string).split(" ");
  const id = (tokens[0] as string).slice(2);
  const mode = tokens[1] as Mode;
  const evTok = tokens[2];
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
      about = { kind: k as RefKind, id: rest.join(":") };
    } else if (key === "nm") {
      named = val;
    } else if (key === "src") {
      const [k, ...rest] = val.split(":");
      source = { kind: k as SourceRef["kind"], ref: rest.join(":") };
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
      holder = marker[1] as string;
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

// ---- transitions: pure, return a new claim, never mutate ------------------------------
export const forget = (c: Claim): Claim => ({ ...c, state: "forgotten" });
export const distrust = (c: Claim): Claim =>
  c.state === "forgotten" ? c : { ...c, state: "distrusted" };

export type TellRefusal =
  | "TELLER_DOES_NOT_KNOW"
  | "SECRET"
  | "FORGOTTEN"
  | "SELF"
  | "BAD_CLAIM";

// What B says to A. The listener gets their own claim, at best `told`, sourced to the
// telling event. Hearsay stays hearsay. Secrets, forgotten claims and ignorance cannot
// be told. The teller's record is not touched or exposed.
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
  };
  return validateClaim(out).length > 0
    ? { ok: false, code: "BAD_CLAIM" }
    : { ok: true, claim: out };
}

// ---- reading: resolution, conflicts, freshness ----------------------------------------
export interface Topic {
  readonly about: Ref;
  readonly effective: Claim | null;
  readonly contested: readonly Claim[];
  readonly earlier: readonly Claim[];
  readonly stale: boolean;
  readonly distrusted: boolean;
}

// Per topic, newest wins; equal-age disagreement is contested, not resolved. Forgotten
// claims are not knowledge and never take part.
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
    const first = sorted[0] as Claim;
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

// A claim differs from the established value: a misconception. Derived on demand and only
// for the GM, never shown to the holder, who believes it.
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

// Who is looking: the GM (the agent, full view) or one character.
export type Viewer =
  | { readonly kind: "owner" }
  | { readonly kind: "narrator" }
  | { readonly kind: "npc"; readonly id: string }
  | { readonly kind: "player"; readonly id: string };

export type ClaimView = {
  readonly claim: Claim;
  readonly exposure: "own" | "private"; // private: GM view of someone else's
};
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
  return out;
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
