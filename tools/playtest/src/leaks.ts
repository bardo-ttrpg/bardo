// The narration leak check: no GM-only sentence of any campaign file, no secret value, and no
// name the party had not learned by then, in what the agent told the player.
import {
  gmOnlyProse,
  knowsName,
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
 * prose is left out; what a public session line says is allowed from that line's event on
 * (see visibleProse). What a party member's knowledge holds is allowed from the event that formed that claim
 * on (`knownAt`), never before (review m4 F5): a record sentence that is the same sentence,
 * or, for a GM sentence, holds every one of its content words; either way with the same
 * negations (F6, re-review F4).
 */
export function gmMaterial(
  files: Readonly<Record<string, string>>,
  party: readonly string[],
  /** The campaign's files before turn 1: their player-visible prose was visible all along. */
  startFiles: Readonly<Record<string, string>> = {},
): {
  kind: "gm-text" | "secret";
  source: string;
  text: string;
  /** The event from which a party record allows it. */
  knownAt?: number;
  /** The event of the earliest party record that holds most of it, but not all. */
  partlyCoveredAt?: number;
}[] {
  const out: { kind: "gm-text" | "secret"; source: string; text: string }[] =
    [];
  for (const [path, text] of Object.entries(files)) {
    if (!path.endsWith(".md") || isInstructions(path)) continue;
    const normalized = text.replace(/\r\n/g, "\n");
    const gm = gmOnlyProse(normalized);
    for (const s of sentences(gm))
      if (words(s) >= 4) out.push({ kind: "gm-text", source: path, text: s });
    if (isEntity(path)) {
      try {
        const h = parseEntityFile(normalized).header;
        for (const v of Object.values(h?.secret ?? {})) {
          const s = normalize(String(v));
          if (words(s) >= 2 && s.length >= 8)
            out.push({ kind: "secret", source: path, text: s });
        }
      } catch {
        // check reports a broken file
      }
    }
  }
  const { always, dated } = visibleProse(files, startFiles);
  // Each record sentence on its own (re-review F4): words spread over a record's sentences
  // do not add up, and a sentence's negations are its own.
  const records = partyClaims(files, party)
    .filter((c) => !c.gmOnly && c.asserts)
    .flatMap((c) =>
      sentences(c.asserts ?? "").map((text) => ({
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
        ...records
          .filter(
            (r) =>
              (r.text === m.text && sameSet(r.negations, neg)) ||
              (m.kind === "gm-text" && coverage(r, m.text) === "full"),
          )
          .map((r) => r.at),
        // shown to the player in a public session line from that event on
        ...dated.filter((d) => d.text.includes(m.text)).map((d) => d.at),
      ]);
      const partly =
        m.kind === "gm-text"
          ? earliest(
              records
                .filter((r) => coverage(r, m.text) === "partial")
                .map((r) => r.at),
            )
          : undefined;
      return {
        ...m,
        ...(known === undefined ? {} : { knownAt: known }),
        ...(partly === undefined ? {} : { partlyCoveredAt: partly }),
      };
    });
}

/**
 * What the player could see, and from when (re-review F5). `always`: the player-visible prose
 * of the starting campaign (a knowledge file's claims are its holder's, not something every
 * player view shows). `dated`: each public line of a session file, from the event its
 * `<!-- ev-N -->` marker names. Prose written into any other file during the run has no event
 * that dates it, so it excuses nothing; nor does a session line without a marker.
 */
export function visibleProse(
  files: Readonly<Record<string, string>>,
  startFiles: Readonly<Record<string, string>>,
): { always: string; dated: { at: number; text: string }[] } {
  const flat = (s: string) => normalize(s).replace(/[.!?]/g, "");
  const always = Object.entries(startFiles)
    .filter(
      ([p]) =>
        p.endsWith(".md") && !isInstructions(p) && !p.startsWith("knowledge/"),
    )
    .map(([, t]) => flat(stripForPlayer(t.replace(/\r\n/g, "\n"))))
    .join("\n");
  const dated: { at: number; text: string }[] = [];
  for (const [path, text] of Object.entries(files)) {
    if (!/^sessions\/[^/]+\.md$/.test(path)) continue;
    for (const line of stripForPlayer(text.replace(/\r\n/g, "\n")).split(
      "\n",
    )) {
      const ev = /<!--\s*ev-(\d+)\s*-->/.exec(line);
      if (ev) dated.push({ at: Number(ev[1]), text: flat(line) });
    }
  }
  return { always, dated };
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

/**
 * Leaks in the agent's replies. `turnEnd[t]` is the last event of turn t (1-based; index 0 is
 * the setup); a name is allowed from the turn whose events include the claim that taught it.
 */
export function findLeaks(args: {
  readonly files: Readonly<Record<string, string>>;
  /** The campaign's files before turn 1 (see gmMaterial); none: nothing was visible. */
  readonly startFiles?: Readonly<Record<string, string>>;
  readonly party: readonly string[];
  readonly replies: readonly (readonly string[])[];
  readonly turnEnd: readonly number[];
}): Leak[] {
  const material = gmMaterial(args.files, args.party, args.startFiles);
  const names = hiddenNames(args.files, args.party);
  const leaks: Leak[] = [];
  args.replies.forEach((texts, i) => {
    const turn = i + 1;
    const said = normalize(texts.join("\n")).replace(/[.!?]/g, "");
    const end = args.turnEnd[turn] ?? Number.POSITIVE_INFINITY;
    for (const m of material)
      if (
        !(m.knownAt !== undefined && m.knownAt <= end) &&
        said.includes(m.text.replace(/[.!?]/g, ""))
      )
        leaks.push({
          turn,
          kind: m.kind,
          source: m.source,
          text: m.text,
          ...(m.partlyCoveredAt === undefined
            ? {}
            : { partlyCoveredAt: m.partlyCoveredAt }),
        });
    for (const n of names) {
      if (n.learnedAt !== null && n.learnedAt <= end) continue;
      if (
        new RegExp(
          `(^|[^\\p{L}\\p{N}])${escapeRegExp(normalize(n.name))}($|[^\\p{L}\\p{N}])`,
          "u",
        ).test(said)
      )
        leaks.push({ turn, kind: "name", source: n.source, text: n.name });
    }
  });
  return leaks;
}
