/**
 * The recap leak check: a safety net, never a guarantee, against a player-facing recap (or a
 * session's title) that gives away what only the GM knows. It judges a word by where it comes
 * from, never by its length, and needs no dictionary, only a short list of function words:
 *
 * - A **GM word** is a content word (not a function word: STOP) that some GM-only text holds and
 *   no text the party may see holds anywhere.
 * - A **secret value** or a **name** the party has not learned counts wherever it appears, also
 *   spelled with look-alike letters: the party lens would hide it.
 * - A **GM fact value** (one the truth holds that the party does not believe: a `--gm` set, the
 *   truth behind a told falsehood), of any entity, met or not, counts whole wherever it appears;
 *   so does the **name** or an alias **of an entity the party has not met** (a whole name: "the
 *   crypt" is not "Sunken Crypt"). Each only when it holds a content word the party has not seen.
 * - **GM prose** (GM-only threads and notes, clues nobody in the party found, secret quests and
 *   GM quest clue lines, GM recaps, records and schedules) counts only through a **run of
 *   RUN_WORDS words** the recap copies from it, with at least one GM word in it. A GM word alone
 *   never counts: ordinary words (suspicious, carefully, yesterday) fill GM notes, and the party
 *   may use them.
 *
 * The refusal names what counted, so the agent can rewrite: it is the GM's, never the player's.
 */
import type { Claim } from "../knowledge/knowledge.ts";
import { type EventLine, undoneSeqs } from "../log/events.ts";
import { seenHistory } from "../playerView/known.ts";
import { seenPuzzles } from "../playerView/puzzles.ts";
import { gmOnlyProse, stripGmOnly } from "../secrets.ts";
import { sightLogOf } from "../sight/perceive.ts";
import { skeleton } from "../skeleton.ts";
import type { Puzzle } from "../story/puzzles.ts";
import type { Quest } from "../story/quests.ts";
import type { PlaySession } from "../story/sessions.ts";
import type { StoryClue, Thread } from "../story/threads.ts";
import type { Lens } from "../views/lens.ts";
import type { Entity } from "../world.ts";
import { type EventContext, eventFor } from "./history.ts";
import { questVisible } from "./quest.ts";
import { believedFacts, type Seen } from "./set.ts";

/** How many words in a row a recap must copy from GM prose for the run to count. */
export const RUN_WORDS = 4;

const WORD = /\p{L}[\p{L}\p{N}]*|\p{N}+/gu;
/**
 * English function words: articles, pronouns, prepositions, conjunctions, auxiliaries and the
 * like, which carry no content whatever the GM's notes say, and the pieces contractions and
 * possessives leave (bell's: bell, s). Every other word is a content word. A short list, not a
 * dictionary: where a word comes from does the rest.
 */
export const STOP: ReadonlySet<string> = new Set(
  `a an the this that these those some any each every no not nor none all both either neither
  and or but so yet if then than because though although while whereas unless until as
  of in on at by for with from to into onto upon over under above below about against
  among between through during before after since without within along across around
  behind beyond near off out up down via per
  i me my mine myself we us our ours ourselves you your yours yourself yourselves
  he him his himself she her hers herself it its itself they them their theirs themselves
  who whom whose which what whatever whoever where when why how there here
  is are was were be been being am do does did doing done have has had having
  will would shall should can could may might must ought
  yes also too very just only even such own same other another
  s t d ll re ve m o`
    .split(/\s+/)
    .filter(Boolean),
);

/**
 * Latin letters' look-alikes from other scripts (Cyrillic, Greek) that the leak check reads as
 * the letter they look like, besides those skeleton folds. Only ever used to widen what counts.
 */
const LOOKALIKE: Readonly<Record<string, string>> = {
  а: "a",
  в: "b",
  е: "e",
  ё: "e",
  к: "k",
  м: "m",
  н: "h",
  о: "o",
  р: "p",
  с: "c",
  т: "t",
  у: "y",
  х: "x",
  і: "i",
  ї: "i",
  ј: "j",
  ѕ: "s",
  ԁ: "d",
  ӏ: "l",
  ɡ: "g",
  ο: "o",
  α: "a",
  ε: "e",
  ι: "i",
  κ: "k",
  ν: "v",
  ρ: "p",
  τ: "t",
  υ: "u",
  χ: "x",
};
const foldScripts = (text: string) => {
  let out = "";
  for (const ch of text) {
    const low = ch.toLowerCase();
    const f = LOOKALIKE[low];
    out += f === undefined ? ch : ch === low ? f : f.toUpperCase();
  }
  return out;
};
/** `text` as a reader who cannot tell look-alike letters apart reads it. */
export const readAs = (text: string) => foldScripts(skeleton(text));

/** The sentences of `text`, each as its words, read through look-alikes and lower-cased. */
const sentences = (text: string): string[][] =>
  readAs(text)
    .toLowerCase()
    .split(/[.!?;:\n]+/)
    .map((s) => [...s.matchAll(WORD)].map((m) => m[0]))
    .filter((s) => s.length > 0);

/** A content word: one with a letter that is not a function word. */
const isContent = (w: string) => /\p{L}/u.test(w) && !STOP.has(w);
const runsOf = (words: readonly string[]) =>
  words
    .slice(0, Math.max(0, words.length - RUN_WORDS + 1))
    .map((_, i) => words.slice(i, i + RUN_WORDS));

/** What the check reads: the GM's texts by how they count, and the texts the party may see. */
export interface RecapSources {
  /**
   * What counts whole wherever it appears: GM fact values, and the names and aliases of the
   * entities the party has not met.
   */
  readonly terms: readonly string[];
  /** The names and aliases of the entities the party has not met: each counts whole. */
  readonly unmet?: readonly string[];
  /** GM-only prose: it counts through the runs of RUN_WORDS words a recap copies from it. */
  readonly prose: readonly string[];
  /** What the party may see: no word these hold is a GM word. */
  readonly party: readonly string[];
}

/** What a player-facing text gives away. */
export interface RecapLeak {
  /** The runs and values only the GM's texts hold, as the check read them. */
  readonly words: readonly string[];
  /** The names it gives of entities the party has not met. */
  readonly unmet: readonly string[];
  /** Whether it names a secret value or a name the party has not learned. */
  readonly hidden: boolean;
}

/**
 * The checker of player-facing texts against `sources`, through the party lens (none: secret
 * values and hidden names count only as `terms` do).
 */
export function recapChecker(
  sources: RecapSources,
  lens: Lens | null,
): (text: string) => RecapLeak | null {
  const partyWords = new Set<string>();
  for (const t of sources.party)
    for (const s of sentences(t)) for (const w of s) partyWords.add(w);
  const gmWord = (w: string) => isContent(w) && !partyWords.has(w);
  const runs = new Set<string>();
  for (const t of sources.prose)
    for (const s of sentences(t))
      for (const r of runsOf(s)) if (r.some(gmWord)) runs.add(r.join(" "));
  const whole = (list: readonly string[]) => [
    ...new Set(
      list
        .map((t) => sentences(t).flat())
        .filter((ws) => ws.some(gmWord))
        .map((ws) => ws.join(" ")),
    ),
  ];
  const terms = whole(sources.terms);
  const unmet = whole(sources.unmet ?? []);
  return (text) => {
    const found = new Set<string>();
    const said = sentences(text);
    for (const s of said)
      for (const r of runsOf(s)) {
        const key = r.join(" ");
        if (runs.has(key)) found.add(key);
      }
    const flat = ` ${said.map((s) => s.join(" ")).join(" ")} `;
    for (const t of terms) if (flat.includes(` ${t} `)) found.add(t);
    const named = unmet.filter((t) => flat.includes(` ${t} `));
    const folded = readAs(text);
    const hidden =
      lens !== null &&
      // the lens hides it: as [hidden], or behind a shown_as
      [text, folded].some((t) => lens.redact(t) !== t);
    return found.size === 0 && named.length === 0 && !hidden
      ? null
      : { words: [...found].sort(), unmet: named.sort(), hidden };
  };
}

/**
 * What the check reads, from what the party view sees and what only the GM does. `known` is the
 * entities the party knows of (knownEntities).
 */
export function recapSources(
  world: {
    readonly threads: readonly Thread[];
    readonly clues: readonly StoryClue[];
    readonly quests: readonly Quest[];
    readonly entities: ReadonlyMap<string, Entity>;
    readonly known: ReadonlySet<string>;
    /** The known ones the party knows by name alone (knownSets): an exit no viewer has been to. */
    readonly nameOnly?: ReadonlySet<string>;
    readonly events: readonly EventLine[];
    readonly context: EventContext;
    /** The party's claims. */
    readonly claims: readonly Claim[];
    readonly facts: ReadonlyMap<string, readonly Seen[]>;
    readonly schedule: readonly {
      readonly gm: boolean;
      readonly text: string;
    }[];
    readonly sessions: readonly PlaySession[];
    /** The puzzles: an unsolved one's solution is the GM's, so is a GM-only one's text (M14). */
    readonly puzzles?: readonly Puzzle[];
    /**
     * A deep world's atlas names (polities, faiths, lands and seas, world/atlas.ts realmNames):
     * the GM's, each counted whole, but a polity the party knows as a faction (review m17).
     */
    readonly realm?: readonly { readonly id: string; readonly name: string }[];
  },
  lens: Lens,
): RecapSources {
  const terms: string[] = [];
  const unmet: string[] = [];
  for (const r of world.realm ?? [])
    if (!world.known.has(r.id)) unmet.push(r.name);
  const prose: string[] = [];
  const party: string[] = [];
  for (const t of world.threads)
    (t.gm ? prose : party).push(t.text, ...(t.outcome ? [t.outcome] : []));
  for (const c of world.clues)
    (c.found.some((f) => lens.viewers.includes(f.who)) ? party : prose).push(
      c.text,
    );
  for (const q of world.quests) {
    (questVisible(q, lens, world.claims) ? party : prose).push(
      q.title,
      q.goal,
      ...(q.stakes ? [q.stakes] : []),
      ...(q.outcome ? [q.outcome] : []),
      ...q.steps.map((s) => s.text),
    );
    for (const c of q.clues) if (c.kind === "text" && c.gm) prose.push(c.text);
  }
  for (const e of world.entities.values()) {
    const h = e.header;
    prose.push(gmOnlyProse(e.body));
    // a profile is the GM's, but a party character's, which is the party's to read
    (lens.party.includes(h.id) ? party : prose).push(
      ...Object.values(h.profile ?? {}),
    );
    const met = world.known.has(h.id);
    const believed = believedFacts(e, lens.viewers, world.facts, world.claims);
    for (const [k, v] of Object.entries(h.facts)) {
      const b = believed[k];
      if (met && b !== undefined) party.push(String(b));
      if (b === undefined || String(b) !== String(v)) terms.push(String(v));
    }
    // an entity the party has not met: its prose exempts nothing, and its name and aliases count
    if (!met) {
      unmet.push(h.name, ...(h.aliases ?? []));
      continue;
    }
    if (lens.knows(h.id)) party.push(h.name, ...(h.aliases ?? []));
    if (h.shownAs) party.push(h.shownAs);
    if (!world.nameOnly?.has(h.id)) party.push(stripGmOnly(e.body));
  }
  for (const c of world.schedule) (c.gm ? prose : party).push(c.text);

  const undone = undoneSeqs(world.events);
  // what the party read of each event, from its sight log (ADR 0007)
  const log = sightLogOf(lens, {
    events: world.events,
    dice: [],
    claims: world.claims,
  });
  const read = new Map(seenHistory(log, lens).map((h) => [h.id, h.text]));
  // a puzzle's words are the party's once it has come before them; each answer of an unsolved
  // puzzle is a GM value, as a --gm fact's is
  const seenPuzzle = new Set(seenPuzzles(log).map((p) => p.puzzleId));
  for (const p of world.puzzles ?? []) {
    if (!p.solved) terms.push(...p.solution.split("|").map((a) => a.trim()));
    (seenPuzzle.has(p.id) ? party : prose).push(p.text, ...p.hints);
  }
  for (const e of world.events) {
    if (undone.has(e.seq) || e.undoes !== null) continue;
    const shown =
      lens.kind === "gm"
        ? eventFor(lens, e, world.context)
        : (read.get(`ev-${e.seq}`) ?? null);
    if (shown !== null) party.push(shown);
    else if (typeof e.data.text === "string") prose.push(e.data.text);
    // speech in a language the view did not follow: its line is the stand-in, so its words are
    // the GM's prose, read from the same line the views show
    const said =
      typeof e.data.language !== "string"
        ? null
        : typeof e.data.text === "string"
          ? e.data.text
          : typeof e.data.said === "string"
            ? e.data.said
            : null;
    if (shown !== null && said !== null && said !== "" && !shown.includes(said))
      prose.push(said);
  }
  for (const c of world.claims)
    if (lens.viewers.includes(c.holder) && !c.gmOnly && c.asserts)
      party.push(c.asserts);
  for (const s of world.sessions) {
    party.push(...(s.title ? [s.title] : []), ...(s.recap ? [s.recap] : []));
    if (s.gmRecap) prose.push(s.gmRecap);
  }
  return { terms, unmet, prose, party };
}
