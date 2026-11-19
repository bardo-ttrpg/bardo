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
): { kind: "gm-text" | "secret"; source: string; text: string }[] {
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
  return out.filter(
    (m) =>
      !known.has(m.text) && !visibleText.replace(/[.!?]/g, "").includes(m.text),
  );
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
    for (const m of material)
      if (said.includes(m.text.replace(/[.!?]/g, "")))
        leaks.push({ turn, kind: m.kind, source: m.source, text: m.text });
    const end = args.turnEnd[turn] ?? Number.POSITIVE_INFINITY;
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
