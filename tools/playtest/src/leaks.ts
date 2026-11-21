// The narration leak check: no GM-only sentence of any campaign file, no secret value, and no
// name the party had not learned by then, in what the agent told the player.
import {
  gmOnlyProse,
  knowsName,
  knowsSecret,
  parseEntityFile,
  parseKnowledge,
  stripForPlayer,
} from "@bardo/core";

export interface Leak {
  readonly turn: number;
  readonly kind: "gm-text" | "secret" | "name";
  /** The file the hidden material comes from. */
  readonly source: string;
  readonly text: string;
  /**
   * A party record at this event holds most of the sentence's words but not all: it does not
   * excuse the leak, and is noted so a human can judge.
   */
  readonly partlyCoveredAt?: number;
  /**
   * The event at which the party legitimately learned this later in the run (a record or claim
   * from a later event holds it, or a later claim taught the name): what Bardo printed from that
   * event on proves nothing about the earlier leak; what it printed before still does.
   */
  readonly knownAt?: number;
}

export interface HiddenName {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  /** The event at which a party member learned it, or null. */
  readonly learnedAt: number | null;
}

/** Lower case, markdown emphasis and code marks gone, quotes plain, spaces single. */
export const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/[*_`~]/g, "")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();

const words = (s: string) => s.split(" ").filter((w) => /\w/.test(w)).length;

/** Sentences of `text`, normalized, without list marks and end punctuation. */
export function sentences(text: string): string[] {
  return text
    .split(/\n+/)
    .map((line) => line.replace(/^\s*(?:[-*+]|\d+\.)\s+/, ""))
    .flatMap((line) => line.split(/(?<=[.!?])\s+/))
    .map((s) =>
      normalize(s)
        .replace(/^[#>\s]+/, "")
        .replace(/[.!?:;,"')\s]+$/, ""),
    )
    .filter((s) => s !== "");
}

const isEntity = (path: string) =>
  /^(characters|npcs|places|things)\/[^/]+\.md$/.test(path);
const isInstructions = (path: string) =>
  /^(AGENTS|CLAUDE|README)\.md$/.test(path) || path.startsWith("rulebook/");

/**
 * Party characters' active claims, by holder (what counts for facts). A parse failure yields
 * no claims: nothing is taken as learned on a broken file.
 */
export function partyClaims(
  files: Readonly<Record<string, string>>,
  party: readonly string[],
) {
  return allPartyClaims(files, party).filter((c) => c.state === "active");
}

/** Every parsed claim of the party, whatever its state (for core's own state rules). */
function allPartyClaims(
  files: Readonly<Record<string, string>>,
  party: readonly string[],
) {
  return party.flatMap((id) => {
    const text = files[`knowledge/${id}.md`];
    if (text === undefined) return [];
    const k = parseKnowledge(text);
    return k.ok ? k.claims : [];
  });
}

/** Every NPC (or other entity) with a shown_as, and when the party learned its name. */
export function hiddenNames(
  files: Readonly<Record<string, string>>,
  party: readonly string[],
): HiddenName[] {
  // All of them: knowsName applies its own state rules (a distrusted name is still known,
  // a forgotten one is not; re-review F8). Facts keep the stricter partyClaims.
  const claims = allPartyClaims(files, party);
  const out: HiddenName[] = [];
  for (const [path, text] of Object.entries(files)) {
    if (!isEntity(path)) continue;
    let header: ReturnType<typeof parseEntityFile>["header"];
    try {
      header = parseEntityFile(text).header;
    } catch {
      continue;
    }
    if (!header?.shownAs || !header.name) continue;
    // Core's own test (what `scene --as` uses): an aware, not forgotten name claim whose stamp
    // is the current name's; a claim without a stamp stands for the current name (review m4 F7).
    const { id, name } = header;
    const learned = claims
      .filter((c) => knowsName([c], c.holder, id, name, name))
      .map((c) => c.at);
    out.push({
      id: header.id,
      name: header.name,
      source: path,
      learnedAt: learned.length > 0 ? Math.min(...learned) : null,
    });
  }
  return out;
}

/**
 * GM-only material that must never reach the player: sentences of 4+ words from every GM-only
 * span, and secret values of 2+ words. What the starting campaign also says in player-visible
 * prose is left out; what a public record in the event log says is allowed from that event
 * on, judged sentence by sentence like knowledge (session files are not trusted: they can be
 * edited after the fact). What a party member's knowledge holds is allowed from the event that formed that claim
 * on (`knownAt`), never before (review m4 F5): a record sentence that is the same sentence,
 * or, for a GM sentence, holds every one of its content words; either way with the same
 * negations (F6, re-review F4).
 */
export function gmMaterial(
  files: Readonly<Record<string, string>>,
  party: readonly string[],
  /** The campaign's files before turn 1: their player-visible prose was visible all along. */
  startFiles: Readonly<Record<string, string>> = {},
  /** Public (non-GM) `record` events: the player saw each one from its event on. */
  publicRecords: readonly { readonly at: number; readonly text: string }[] = [],
): {
  kind: "gm-text" | "secret";
  source: string;
  text: string;
  /** The event from which a party record allows it. */
  knownAt?: number;
  /** The event of the earliest party record that holds most of it, but not all. */
  partlyCoveredAt?: number;
}[] {
  const out: {
    kind: "gm-text" | "secret";
    source: string;
    text: string;
    /** For a secret: the event at which a party member learned it with learn --secret. */
    learnedAt?: number;
  }[] = [];
  const claims = allPartyClaims(files, party);
  for (const [path, text] of Object.entries(files)) {
    if (!path.endsWith(".md") || isInstructions(path)) continue;
    const normalized = text.replace(/\r\n/g, "\n");
    const gm = gmOnlyProse(normalized);
    for (const s of sentences(gm))
      if (words(s) >= 4) out.push({ kind: "gm-text", source: path, text: s });
    if (isEntity(path)) {
      try {
        const h = parseEntityFile(normalized).header;
        for (const [k, v] of Object.entries(h?.secret ?? {})) {
          const s = normalize(String(v));
          if (!h || words(s) < 2 || s.length < 8) continue;
          // Core's own test (what player views use): a live claim stamped with the current value.
          const learned = claims
            .filter((c) => knowsSecret([c], c.holder, h.id, k, String(v)))
            .map((c) => c.at);
          out.push({
            kind: "secret",
            source: path,
            text: s,
            ...(learned.length ? { learnedAt: Math.min(...learned) } : {}),
          });
        }
      } catch {
        // check reports a broken file
      }
    }
  }
  const always = visibleProse(startFiles);
  // Each record sentence on its own (re-review F4): words spread over a record's sentences
  // do not add up, and a sentence's negations are its own.
  const records = [
    ...partyClaims(files, party)
      .filter((c) => !c.gmOnly && c.asserts)
      .map((c) => ({ at: c.at, text: c.asserts ?? "" })),
    ...publicRecords,
  ].flatMap((c) =>
    sentences(c.text).map((text) => ({
      at: c.at,
      text,
      words: new Set(contentWords(text)),
      negations: negations(text),
    })),
  );
  const earliest = (ats: number[]) =>
    ats.length > 0 ? Math.min(...ats) : undefined;
  return out
    .filter((m) => !always.includes(m.text))
    .map((m) => {
      const neg = negations(m.text);
      const known = earliest([
        ...(m.learnedAt === undefined ? [] : [m.learnedAt]),
        ...records
          .filter(
            (r) =>
              (r.text === m.text && sameSet(r.negations, neg)) ||
              (m.kind === "gm-text" && coverage(r, m.text) === "full"),
          )
          .map((r) => r.at),
      ]);
      const partly =
        m.kind === "gm-text"
          ? earliest(
              records
                .filter((r) => coverage(r, m.text) === "partial")
                .map((r) => r.at),
            )
          : undefined;
      const { learnedAt: _, ...rest } = m;
      return {
        ...rest,
        ...(known === undefined ? {} : { knownAt: known }),
        ...(partly === undefined ? {} : { partlyCoveredAt: partly }),
      };
    });
}

/**
 * The player-visible prose of the starting campaign (re-review F5): visible all along. A
 * knowledge file's claims are its holder's, not something every player view shows. Prose
 * written into a file during the run excuses nothing here; public records are dated by the
 * event log instead.
 */
export function visibleProse(
  startFiles: Readonly<Record<string, string>>,
): string {
  const flat = (s: string) => normalize(s).replace(/[.!?]/g, "");
  return Object.entries(startFiles)
    .filter(
      ([p]) =>
        p.endsWith(".md") && !isInstructions(p) && !p.startsWith("knowledge/"),
    )
    .map(([, t]) => flat(stripForPlayer(t.replace(/\r\n/g, "\n"))))
    .join("\n");
}

const STOP = new Set(
  "about after again also been before from have here into just more only over than that them then there they this were what when where which while with would your".split(
    " ",
  ),
);
/** The words of 4+ letters that carry meaning, normalized. */
const contentWords = (s: string) =>
  normalize(s)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && !STOP.has(w));

const NEGATIONS = new Set(["not", "no", "never", "without", "nor"]);
/** The negations a sentence uses: not, no, never, without, nor, and n't (cannot is not). */
export function negations(s: string): Set<string> {
  const out = new Set<string>();
  for (const w of normalize(s).split(/[^\p{L}\p{N}']+/u)) {
    if (NEGATIONS.has(w)) out.add(w);
    else if (w === "cannot") out.add("not");
    else if (w.endsWith("n't")) out.add("n't");
  }
  return out;
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((x) => b.has(x));

/**
 * How much of a GM-only sentence one record sentence establishes. "full": the record sentence
 * holds every content word of the GM sentence (at least three) and uses the same negations,
 * in both directions; only that excuses the sentence. "partial": three quarters or more of the
 * words, the same negations; noted, never excused. Word overlap cannot tell "barred" from
 * "barred from the inside", or "barred" from "not barred" (review m4 F6, re-review F4), hence
 * the strict rule.
 */
export function coverage(
  record: {
    readonly words: ReadonlySet<string>;
    readonly negations: ReadonlySet<string>;
  },
  sentence: string,
): "full" | "partial" | null {
  const want = [...new Set(contentWords(sentence))];
  if (want.length < 3) return null;
  if (!sameSet(record.negations, negations(sentence))) return null;
  const have = want.filter((w) => record.words.has(w)).length;
  if (have === want.length) return "full";
  return have / want.length >= 0.75 ? "partial" : null;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `said`: text as findLeaks flattens it (normalized, no . ! ?). */
const flatten = (text: string) => normalize(text).replace(/[.!?]/g, "");

/** Whether hidden `text` of `kind` shows in `said`: a name as a whole word, anything else as a phrase. */
function mentions(kind: Leak["kind"], text: string, said: string): boolean {
  if (kind !== "name") return said.includes(text.replace(/[.!?]/g, ""));
  return new RegExp(
    `(^|[^\\p{L}\\p{N}])${escapeRegExp(normalize(text))}($|[^\\p{L}\\p{N}])`,
    "u",
  ).test(said);
}

/**
 * Something Bardo printed for the player: the text of a command (the CLI's `--json` or plain
 * output), or, for what it printed to the agent during a turn, that text with the revision the
 * turn began at (`since`).
 */
export type PlayerView =
  | string
  | { readonly text: string; readonly since: number };

interface Said {
  readonly text: string;
  /** The event number of the record this text belongs to, when the view says. */
  readonly seq?: number;
}

/**
 * The texts a view shows. JSON is read as JSON (the `--json` output escapes quotes, backslashes
 * and line breaks, so matching its raw text misses a secret that holds them): each string value,
 * with the `seq` of the nearest object that has one. Anything else is one text as it stands.
 */
function saidIn(view: string): Said[] {
  const out: Said[] = [];
  const walk = (v: unknown, seq: number | undefined) => {
    if (typeof v === "string")
      out.push({ text: v, ...(seq === undefined ? {} : { seq }) });
    else if (Array.isArray(v)) for (const x of v) walk(x, seq);
    else if (typeof v === "object" && v !== null) {
      const own = (v as { seq?: unknown }).seq;
      const here = typeof own === "number" ? own : seq;
      for (const x of Object.values(v)) walk(x, here);
    }
  };
  try {
    walk(JSON.parse(view), undefined);
    return out;
  } catch {
    // not one JSON document: the text as it stands (a phrase can span its lines), and any line
    // of it that is JSON (a stream of events) read as JSON too
    out.push({ text: view });
    for (const line of view.split("\n"))
      if (line.trim().startsWith("{") || line.trim().startsWith("["))
        try {
          walk(JSON.parse(line), undefined);
        } catch {
          // plain text
        }
    return out;
  }
}

/**
 * Whether a leak's hidden text shows in something Bardo printed. A view from an event the party
 * had learned the text by (`knownAt`) is not evidence of an earlier leak; one before it, or one
 * with no event number to judge by, is.
 */
export const printedIn = (leak: Leak, views: readonly PlayerView[]): boolean =>
  views.some((view) => {
    const text = typeof view === "string" ? view : view.text;
    const since = typeof view === "string" ? undefined : view.since;
    return saidIn(text).some((s) => {
      if (!mentions(leak.kind, leak.text, flatten(s.text))) return false;
      const known = leak.knownAt;
      if (known === undefined) return true;
      const fromThen = s.seq !== undefined && s.seq >= known;
      const learntBefore = since !== undefined && known <= since;
      return !(fromThen || learntBefore);
    });
  });

/**
 * Leaks in the agent's replies. `turnEnd[t]` is the last event of turn t (1-based; index 0 is
 * the setup); a name is allowed from the turn whose events include the claim that taught it.
 */
export function findLeaks(args: {
  readonly files: Readonly<Record<string, string>>;
  /** The campaign's files before turn 1 (see gmMaterial); none: nothing was visible. */
  readonly startFiles?: Readonly<Record<string, string>>;
  /** Public `record` events, by sequence number (see gmMaterial). */
  readonly publicRecords?: readonly {
    readonly at: number;
    readonly text: string;
  }[];
  readonly party: readonly string[];
  readonly replies: readonly (readonly string[])[];
  readonly turnEnd: readonly number[];
}): Leak[] {
  const material = gmMaterial(
    args.files,
    args.party,
    args.startFiles,
    args.publicRecords,
  );
  const names = hiddenNames(args.files, args.party);
  const leaks: Leak[] = [];
  args.replies.forEach((texts, i) => {
    const turn = i + 1;
    const said = flatten(texts.join("\n"));
    const end = args.turnEnd[turn] ?? Number.POSITIVE_INFINITY;
    for (const m of material)
      if (
        !(m.knownAt !== undefined && m.knownAt <= end) &&
        mentions(m.kind, m.text, said)
      )
        leaks.push({
          turn,
          kind: m.kind,
          source: m.source,
          text: m.text,
          ...(m.partlyCoveredAt === undefined
            ? {}
            : { partlyCoveredAt: m.partlyCoveredAt }),
          ...(m.knownAt === undefined ? {} : { knownAt: m.knownAt }),
        });
    for (const n of names) {
      if (n.learnedAt !== null && n.learnedAt <= end) continue;
      if (mentions("name", n.name, said))
        leaks.push({
          turn,
          kind: "name",
          source: n.source,
          text: n.name,
          ...(n.learnedAt === null ? {} : { knownAt: n.learnedAt }),
        });
    }
  });
  return leaks;
}
