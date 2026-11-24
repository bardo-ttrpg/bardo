/**
 * The recap leak check: a safety net, never a guarantee, against a player-facing recap (or a
 * session's title) that gives away what only the GM knows. It works without a dictionary:
 *
 * - A **secret value** or a **name** the party has not learned counts wherever it appears, also
 *   spelled with look-alike letters: the party lens would hide it.
 * - A **GM fact value** (one the truth holds that the party does not believe, such as the truth
 *   behind a told falsehood) counts as a whole value, wherever it appears.
 * - **GM prose** (GM-only threads and notes, clues nobody in the party found, secret quests and
 *   GM quest clue lines, GM recaps, records and schedules) counts only through its **rare words**
 *   (of RARE_LETTERS letters or more) and through a **run of three words** the recap copies from
 *   it, of which at least two are content words (of five letters or more, not common).
 * - Nothing counts that a text the party may see also holds (a word, or a run), and no common word
 *   counts, so ordinary prose passes.
 *
 * The refusal names what counted, so the agent can rewrite: it is the GM's, never the player's.
 */
import type { Claim } from "../knowledge/knowledge.ts";
import { type EventLine, undoneSeqs } from "../log/events.ts";
import { gmOnlyProse, stripGmOnly } from "../secrets.ts";
import { skeleton } from "../skeleton.ts";
import type { Quest } from "../story/quests.ts";
import type { PlaySession } from "../story/sessions.ts";
import type { StoryClue, Thread } from "../story/threads.ts";
import type { Lens } from "../views/lens.ts";
import type { Entity } from "../world.ts";
import { type EventContext, eventFor } from "./history.ts";
import { questVisible } from "./quest.ts";
import { believedFacts, type Seen } from "./set.ts";

/** A GM prose word this long or longer counts on its own: short words are too ordinary. */
export const RARE_LETTERS = 9;
/** A content word: one this long or longer, and not common. */
const CONTENT_LETTERS = 5;
/** A value counts only when it holds a word this long or longer that is not common. */
const TERM_LETTERS = 4;

const WORD = /\p{L}[\p{L}\p{N}]*|\p{N}+/gu;
/**
 * Common English words of four letters or more: they tell nothing whatever the GM's notes say
 * (a GM note's "night" is no secret). A short list, not a dictionary: the rules above do the rest.
 */
const COMMON = new Set(
  `about above after again against along already although always among another anyone anything
  around asked away back became because become before began behind being below beside better
  between beyond bring brought built called came cannot carry caught cause certain change clear
  close come coming could dark days death didnt doing done door doors down during early earth
  either enough even evening ever every everyone everything eyes face fact fall family father
  feel felt field find first floor followed food found friend front full gave give given going
  gone great green ground group grown half hands happened hard head heard heart heavy held help
  here high himself home hope hours house however human hundred inside instead itself just keep
  kept kind knew know known large last later least leave left less light like little live long
  looked looking made make making many matter maybe means might mind moment money more morning
  most mother much must myself name near need never night nothing noticed number often only open
  order other others outside over own part people perhaps person place placed plain point power
  quite rather ready really reason rest rested right road room round said same saying seemed seen
  sense seven several shall short should shown side since small something sometimes soon sound
  speak stand started still stood story strange strong such sudden suddenly sure taken taking
  tell than that their them themselves then there these they thing things think those though
  thought three through time together told took toward town tried turned under until upon used
  very voice wait walked wall want wanted watch water week well went were what whatever when
  where whether which while white whole whom whose wide will within without woman women words
  work world would years young yourself quiet quietly slept sleep asleep tired journey arrived
  across ahead alone answer anyway bright broke broken cold dawn dusk empty fire friends gather
  gathered later looked meant nearby party reached returned search searched searching silent
  spent stayed talked thanks travel travelled waited walking watched weather someone somewhere
  somebody anybody nobody yes none true false also into onto from with have this been your
  some each only once them they when then what will just like over very much more most such`
    .split(/\s+/)
    .filter((w) => w.length >= TERM_LETTERS),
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

const isContent = (w: string) => w.length >= CONTENT_LETTERS && !COMMON.has(w);
const runsOf = (words: readonly string[]) =>
  words.slice(0, -2).map((_, i) => words.slice(i, i + 3));

/** What the check reads: the GM's texts by how they count, and the texts the party may see. */
export interface RecapSources {
  /** Values that count as a whole wherever they appear: GM fact values. */
  readonly terms: readonly string[];
  /** GM-only prose: it counts through its rare words and the three-word runs a recap copies. */
  readonly prose: readonly string[];
  /** What the party may see: no word or run these hold counts. */
  readonly party: readonly string[];
}

/** What a player-facing text gives away. */
export interface RecapLeak {
  /** The words, runs and values only the GM's texts hold, as the check read them. */
  readonly words: readonly string[];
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
  const partyRuns = new Set<string>();
  for (const t of sources.party)
    for (const s of sentences(t)) {
      for (const w of s) partyWords.add(w);
      for (const r of runsOf(s)) partyRuns.add(r.join(" "));
    }
  const unseen = (w: string) => isContent(w) && !partyWords.has(w);
  const rare = new Set<string>();
  const runs = new Set<string>();
  for (const t of sources.prose)
    for (const s of sentences(t)) {
      for (const w of s) if (w.length >= RARE_LETTERS && unseen(w)) rare.add(w);
      for (const r of runsOf(s)) {
        const key = r.join(" ");
        if (
          r.filter(isContent).length >= 2 &&
          r.some(unseen) &&
          !partyRuns.has(key)
        )
          runs.add(key);
      }
    }
  const terms = [
    ...new Set(
      sources.terms
        .map((t) => sentences(t).flat())
        .filter((ws) =>
          ws.some(
            (w) =>
              w.length >= TERM_LETTERS && !COMMON.has(w) && !partyWords.has(w),
          ),
        )
        .map((ws) => ws.join(" ")),
    ),
  ];
  return (text) => {
    const found = new Set<string>();
    const said = sentences(text);
    for (const s of said) {
      for (const w of s) if (rare.has(w)) found.add(w);
      for (const r of runsOf(s)) {
        const key = r.join(" ");
        if (runs.has(key)) found.add(key);
      }
    }
    const flat = ` ${said.map((s) => s.join(" ")).join(" ")} `;
    for (const t of terms) if (flat.includes(` ${t} `)) found.add(t);
    const folded = readAs(text);
    const hidden =
      lens !== null &&
      // the lens hides it: as [hidden], or behind a shown_as
      [text, folded].some((t) => lens.redact(t) !== t);
    return found.size === 0 && !hidden
      ? null
      : { words: [...found].sort(), hidden };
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
  },
  lens: Lens,
): RecapSources {
  const terms: string[] = [];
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
    // an entity the party has not met is neither: its words exempt nothing, and count for nothing
    if (!world.known.has(h.id)) continue;
    party.push(stripGmOnly(e.body));
    if (lens.knows(h.id)) party.push(h.name, ...(h.aliases ?? []));
    if (h.shownAs) party.push(h.shownAs);
    const believed = believedFacts(e, lens.viewers, world.facts, world.claims);
    for (const [k, v] of Object.entries(h.facts)) {
      const b = believed[k];
      if (b !== undefined) party.push(String(b));
      if (b === undefined || String(b) !== String(v)) terms.push(String(v));
    }
  }
  for (const c of world.schedule) (c.gm ? prose : party).push(c.text);
  const undone = undoneSeqs(world.events);
  for (const e of world.events) {
    if (undone.has(e.seq) || e.undoes !== null) continue;
    const shown = eventFor(lens, e, world.context);
    if (shown !== null) party.push(shown);
    else if (typeof e.data.text === "string") prose.push(e.data.text);
  }
  for (const c of world.claims)
    if (lens.viewers.includes(c.holder) && !c.gmOnly && c.asserts)
      party.push(c.asserts);
  for (const s of world.sessions) {
    party.push(...(s.title ? [s.title] : []), ...(s.recap ? [s.recap] : []));
    if (s.gmRecap) prose.push(s.gmRecap);
  }
  return { terms, prose, party };
}
