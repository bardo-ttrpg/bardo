// The narration leak check: no GM-only sentence of any campaign file, no secret value, and no
// name the party had not learned by then, in what the agent told the player.
import {
  gmOnlyProse,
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
 * Party characters' claims, by holder. A parse failure yields no claims: nothing is taken as
 * learned on a broken file.
 */
export function partyClaims(
  files: Readonly<Record<string, string>>,
  party: readonly string[],
) {
  return party.flatMap((id) => {
    const text = files[`knowledge/${id}.md`];
    if (text === undefined) return [];
    const k = parseKnowledge(text);
    return k.ok ? k.claims.filter((c) => c.state === "active") : [];
  });
}

/** Every NPC (or other entity) with a shown_as, and when the party learned its name. */
export function hiddenNames(
  files: Readonly<Record<string, string>>,
  party: readonly string[],
): HiddenName[] {
  const claims = partyClaims(files, party);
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
    const learned = claims
      .filter(
        (c) => c.about.kind === "name" && c.about.id === header.id && !c.gmOnly,
      )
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
 * span, and secret values of 2+ words. Material the party also holds (in a party member's
 * knowledge) or that a file also says in player-visible prose is left out: the player may have
 * learned it in play.
 */
export function gmMaterial(
  files: Readonly<Record<string, string>>,
  party: readonly string[],
): {
  kind: "gm-text" | "secret";
  source: string;
  text: string;
  /** The event at which a party record covered this GM-only sentence. */
  knownAt?: number;
}[] {
  const known = new Set<string>();
  for (const c of partyClaims(files, party))
    if (!c.gmOnly && c.asserts)
      for (const s of sentences(c.asserts)) known.add(s);
  const visible: string[] = [];
  const out: { kind: "gm-text" | "secret"; source: string; text: string }[] =
    [];
  for (const [path, text] of Object.entries(files)) {
    if (!path.endsWith(".md") || isInstructions(path)) continue;
    const normalized = text.replace(/\r\n/g, "\n");
    const gm = gmOnlyProse(normalized);
    // A knowledge file's claims are its holder's, not something every player view shows.
    if (!path.startsWith("knowledge/"))
      visible.push(normalize(stripForPlayer(normalized)));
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
  const visibleText = visible.join("\n");
  const records = partyClaims(files, party)
    .filter((c) => !c.gmOnly && c.asserts)
    .map((c) => ({ at: c.at, words: new Set(contentWords(c.asserts ?? "")) }));
  return out
    .filter(
      (m) =>
        !known.has(m.text) &&
        !visibleText.replace(/[.!?]/g, "").includes(m.text),
    )
    .map((m) => {
      if (m.kind !== "gm-text") return m;
      const at = records
        .filter((r) => covers(r.words, m.text))
        .map((r) => r.at);
      return at.length > 0 ? { ...m, knownAt: Math.min(...at) } : m;
    });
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

/**
 * A party record covers a GM-only sentence when it holds at least three of the sentence's
 * content words and three quarters of them: the agent recorded the discovery in its own words.
 */
function covers(record: ReadonlySet<string>, sentence: string): boolean {
  const want = [...new Set(contentWords(sentence))];
  if (want.length < 3) return false;
  const have = want.filter((w) => record.has(w)).length;
  return have >= 3 && have / want.length >= 0.75;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Leaks in the agent's replies. `turnEnd[t]` is the last event of turn t (1-based; index 0 is
 * the setup); a name is allowed from the turn whose events include the claim that taught it.
 */
export function findLeaks(args: {
  readonly files: Readonly<Record<string, string>>;
  readonly party: readonly string[];
  readonly replies: readonly (readonly string[])[];
  readonly turnEnd: readonly number[];
}): Leak[] {
  const material = gmMaterial(args.files, args.party);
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
        leaks.push({ turn, kind: m.kind, source: m.source, text: m.text });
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
