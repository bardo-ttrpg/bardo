import type { CampaignConfig } from "../campaign/config.ts";
import type { Scalar } from "../entity/entityFile.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import {
  believedStamp,
  type Claim,
  distrust,
  eventId,
  misconceptions,
  nameStamp,
} from "../knowledge/knowledge.ts";
import {
  MAX_VOICED_CLAIMS,
  tellerTag,
  toldClaims,
  toldPrefix,
  type VoicedClaim,
} from "../knowledge/telling.ts";
import { MAX_RECORD_WITNESSES } from "../knowledge/witnesses.ts";
import {
  type Hearing,
  hearingOf,
  knownLanguage,
  speaksOf,
  type Tongues,
} from "../languages/speakers.ts";
import { hasWord } from "../views/lens.ts";
import { perceivers, together } from "../world/perception.ts";
import { wayEnds } from "../world/ways.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";
import {
  type FileWrite,
  type Noop,
  type Plan,
  plan,
  validLine,
} from "./plan.ts";
import { knowledgeWrite } from "./record.ts";
import type { Seen } from "./set.ts";

const isPerson = (e: Entity | undefined) =>
  e !== undefined && (e.header.kind === "character" || e.header.kind === "npc");

export interface TellInput {
  readonly teller: string;
  readonly listener: string;
  /** What they talk about: an entity or a quest. */
  readonly about: string;
  /** Only these facts of it (keys); none: everything the teller believes of it. */
  readonly topics: readonly string[];
  readonly reason: string | null;
  /** The language it is told in (languages module): only those who speak it follow it. */
  readonly in?: string | null;
}

/** What tell answers. The sentences only when someone in the party heard them. */
export interface TellOutput {
  readonly event: string | null;
  readonly toldBy: string;
  readonly toldTo: string;
  /** Who heard it besides the listener, there at the place. */
  readonly overheardBy: readonly string[];
  readonly partyHeard: boolean;
  readonly toldText?: readonly string[];
  readonly toldClaims?: readonly string[];
  readonly inLanguage?: string;
  readonly languageName?: string;
  /** With --in: whether a party member followed it (the teller, or one who speaks it). */
  readonly partyFollowed?: boolean;
}

/** Whether a claim is something its holder can pass on about `about` (and its `topics`). */
function voices(
  c: Claim,
  about: string,
  topics: readonly string[],
  words: readonly string[],
): boolean {
  if (
    c.state === "forgotten" ||
    !c.aware ||
    c.asserts === undefined ||
    c.secret ||
    c.gmOnly
  )
    return false;
  if (c.about.kind === "fact") {
    const [owner, key = ""] = c.about.id.split("#");
    return owner === about && (topics.length === 0 || topics.includes(key));
  }
  if (topics.length) return false;
  // a hidden way is something told of either place it joins (world/ways.ts)
  if (c.about.kind === "link") {
    const ends = wayEnds(c.about.id);
    return ends !== null && (ends.from === about || ends.to === about);
  }
  if (c.about.kind !== "event") return c.about.id === about;
  const text = c.asserts;
  return words.some((w) => w.trim() !== "" && hasWord(text, w));
}

/**
 * What the teller passes on: the claims they hold about `about`, newest first, up to
 * MAX_VOICED_CLAIMS, as they believe them (true or not). One they hold as a rumour, a belief or an
 * inference, or doubt, is passed on as a rumour.
 */
export function voicedClaims(
  claims: readonly Claim[],
  teller: string,
  about: string,
  topics: readonly string[],
  words: readonly string[],
): VoicedClaim[] {
  return claims
    .filter((c) => c.holder === teller && voices(c, about, topics, words))
    .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, MAX_VOICED_CLAIMS)
    .map((claim) => ({
      claim,
      uncertain:
        claim.state === "distrusted" ||
        claim.mode === "rumor" ||
        claim.mode === "belief" ||
        claim.mode === "inferred",
    }));
}

/**
 * A teller passes on what they believe about something to a listener beside them. Everyone else
 * at the place who can hear (every character and NPC there) learns the same, as overheard.
 */
export function decideTell(
  input: TellInput,
  world: {
    readonly config: CampaignConfig;
    /** The entities as they stand now (routines placed: standingAt). */
    readonly entities: ReadonlyMap<string, Entity>;
    readonly knowledge: (holder: string) => Knowledge;
    /** The quests' ids and titles, for --about a quest. */
    readonly quests?: readonly {
      readonly id: string;
      readonly title: string;
    }[];
    /** The progress clocks, for --about a public clock (its value is a fact of it). */
    readonly clocks?: readonly {
      readonly id: string;
      readonly name: string;
      readonly gm?: true;
    }[];
    /** The world's languages, for --in. */
    readonly tongues?: Tongues;
  },
  ctx: CommitContext,
): Plan<TellOutput> | Noop<TellOutput> | Refusal {
  const teller = world.entities.get(input.teller);
  const listener = world.entities.get(input.listener);
  for (const [id, e] of [
    [input.teller, teller],
    [input.listener, listener],
  ] as const) {
    if (!e)
      return refuse(
        "UNKNOWN_ENTITY",
        `No character or NPC has the id “${id}”.`,
      );
    if (!isPerson(e))
      return refuse("NOT_A_CHARACTER", `“${id}” is not a character or NPC.`);
  }
  if (!teller || !listener) return refuse("INTERNAL");
  if (input.teller === input.listener)
    return refuse("USAGE", "Nobody tells themselves.");
  const subject = world.entities.get(input.about);
  const quest = (world.quests ?? []).find((q) => q.id === input.about);
  const clock = (world.clocks ?? []).find(
    (c) => c.id === input.about && c.gm !== true,
  );
  if (!subject && !quest && !clock)
    return refuse(
      "UNKNOWN_ENTITY",
      `Nothing has the id “${input.about}”.`,
      "--about takes an entity, a quest or a progress clock.",
    );
  if (input.reason !== null && !validLine(input.reason))
    return refuse(
      "BAD_TEXT",
      "The reason must be one line of up to 500 characters.",
    );
  if (!together(teller, listener, world.entities))
    return refuse(
      "NOT_TOGETHER",
      `${input.teller} and ${input.listener} are not at the same place, so one cannot tell the other.`,
      "Bring them together first (bardo move), or have the listener learn it another way (bardo learn --from).",
    );
  // everyone who perceives the teller hears it
  const hearers = perceivers(teller, world.entities, world.config.party)
    .filter((id) => id !== input.teller)
    .sort((a, b) =>
      a === input.listener ? -1 : b === input.listener ? 1 : a < b ? -1 : 1,
    );
  if (hearers.length > MAX_RECORD_WITNESSES)
    return refuse("TOO_MANY_WITNESSES");
  let hearing: Hearing | null = null;
  if (input.in != null) {
    if (!world.tongues) return refuse("INTERNAL");
    const lang = knownLanguage(input.in, world.tongues);
    if (typeof lang !== "string") return lang;
    if (!speaksOf(teller.header.facts, world.tongues).includes(lang))
      return refuse(
        "NOT_SPOKEN",
        `${input.teller} does not speak ${world.tongues.names.get(lang) ?? lang}.`,
        // never their languages: who speaks what may be the GM's secret
        `Give them the language first: bardo set ${input.teller} languages="<what they speak>, ${lang}".`,
      );
    hearing = hearingOf(hearers, world.entities, lang, world.tongues);
  }
  // those who follow it: everyone who hears, or, in a language, those who speak it (the truth,
  // which decides only what they learn)
  const followers = hearing?.understood ?? hearers;
  // a claim names it by its name, an alias, its shown_as (with or without its article), or a
  // quest's title
  const shownAs = subject?.header.shownAs;
  const words = subject
    ? [
        subject.header.name,
        ...(subject.header.aliases ?? []),
        ...(shownAs === undefined
          ? []
          : [shownAs, shownAs.replace(/^(?:a|an|the)\s+/i, "")]),
      ]
    : quest
      ? [quest.title]
      : clock
        ? [clock.name]
        : [];
  const voiced = voicedClaims(
    world.knowledge(input.teller).claims,
    input.teller,
    input.about,
    input.topics,
    words,
  );
  const partyHeard = [input.teller, ...hearers].some((h) =>
    world.config.party.includes(h),
  );
  const partyFollowed = [input.teller, ...followers].some((h) =>
    world.config.party.includes(h),
  );
  const ev = eventId(ctx.seq);
  const base = {
    toldBy: input.teller,
    toldTo: input.listener,
    overheardBy: hearers.filter((h) => h !== input.listener),
    partyHeard,
    ...(hearing
      ? {
          inLanguage: hearing.language,
          languageName: hearing.languageName,
          partyFollowed,
        }
      : {}),
  };
  if (voiced.length === 0 && (hearing === null || partyFollowed))
    return {
      noop: true,
      output: { event: null, ...base },
      warnings: [
        {
          code: "NOTHING_TO_TELL",
          message: `${input.teller} believes nothing about ${input.about}${input.topics.length ? ` (${input.topics.join(", ")})` : ""} to tell: nothing was recorded. Teach them first (bardo learn ${input.teller} "<what they believe>"), or let them say they do not know.`,
        },
      ],
    };
  // only what the teller believes decides it, never the truth, which a player view may not read
  const plain =
    subject !== undefined &&
    voiced.every((v) => believedStamp(v.claim) === undefined);
  const warnings = plain
    ? [
        {
          code: "PLAIN_TELLING",
          message: `${input.teller} passed on sentences alone, which Bardo cannot hold against the truth: no view will ever call them false. If this is a lie, give the teller the false belief about a fact, with the truth set: bardo set ${input.about} <key>=<the truth> --gm, then bardo learn ${input.teller} "<what they believe>" --believes ${input.about}:<key>=<the false value>, then tell again.`,
        },
      ]
    : [];
  const tag = tellerTag(input.teller, teller.header.shownAs !== undefined);
  const changes: FileWrite[] = [];
  const made = new Map<string, Claim>();
  // In a language, who follows it may be the GM's secret, and so is what each hearer learned
  // before: it is an event whatever is new to them, and it writes every hearer's knowledge file
  // (as it was, for one who does not follow it), so neither whether it is an event nor the files
  // it touches (what undo lists) tell who followed it. Without a language, as ever: an event when
  // it is new to someone there.
  let fresh = hearing !== null;
  for (const holder of hearers) {
    const k = world.knowledge(holder);
    const told = toldClaims({
      voiced,
      teller: input.teller,
      listener: holder,
      eventId: ev,
      at: ctx.seq,
      existing: k.claims,
      tag,
    }).map((c) => ({ ...c, time: ctx.minute }));
    if (hearing === null && told.length === 0) continue;
    fresh = true;
    if (!followers.includes(holder) || told.length === 0) {
      const same = knowledgeWrite(k, []);
      if (isRefusal(same)) return same;
      changes.push(same);
      continue;
    }
    const w = knowledgeWrite(k, told);
    if (isRefusal(w)) return w;
    changes.push(w);
    for (const c of told) made.set(c.id, c);
  }
  const sentences = voiced.flatMap(({ claim }) =>
    claim.asserts === undefined ? [] : [claim.asserts],
  );
  const shown = partyFollowed
    ? { toldText: sentences, toldClaims: [...made.keys()] }
    : {};
  if (!fresh)
    return {
      noop: true,
      output: { event: null, ...base, ...shown },
      warnings: [
        {
          code: "ALREADY_TOLD",
          message: `Everyone there has heard this from ${input.teller} already: nothing was recorded.`,
        },
      ],
    };
  return plan({
    command: "tell",
    summary: `${teller.header.name} told ${listener.header.name}${hearing ? ` in ${hearing.languageName}` : ""}${input.reason ? ` (${input.reason})` : ""}: ${sentences.join(" ")}`,
    data: {
      teller: input.teller,
      listener: input.listener,
      about: input.about,
      ...(input.topics.length ? { topics: input.topics } : {}),
      // the GM's note: a player view leaves it out of a telling between people outside the party
      ...(input.reason ? { reason: input.reason } : {}),
      witnesses: hearers,
      told: [...made.keys()],
      // in a language: what was said, the GM's prose to every view that did not follow it
      ...(hearing ? { ...hearing, said: sentences.join(" ") } : {}),
    },
    changes,
    warnings,
    output: { event: ev, ...base, ...shown },
  });
}

/** What distrust answers. */
export interface DistrustOutput {
  readonly event: string | null;
  readonly holder: string;
  readonly doubtedClaims: readonly string[];
  readonly doubtedTeller: string | null;
}

/**
 * The holder doubts one claim, or everything one teller told them (tell, or learn --from). A
 * doubted claim shows as doubted in the holder's views; it is still what they heard.
 */
export function decideDistrust(
  input: { readonly holder: string; readonly target: string },
  world: {
    readonly entities: ReadonlyMap<string, Entity>;
    readonly knowledge: Knowledge;
    /** The claims a teller gave this holder, by the log (tell and learn --from events). */
    readonly fromTeller: (teller: string) => ReadonlySet<string>;
  },
  ctx: CommitContext,
): Plan<DistrustOutput> | Noop<DistrustOutput> | Refusal {
  const holder = world.entities.get(input.holder);
  if (!holder)
    return refuse(
      "UNKNOWN_ENTITY",
      `No character or NPC has the id “${input.holder}”.`,
    );
  if (!isPerson(holder))
    return refuse(
      "NOT_A_CHARACTER",
      `“${input.holder}” is not a character or NPC.`,
    );
  const live = world.knowledge.claims.filter((c) => c.state !== "forgotten");
  const one = live.find((c) => c.id === input.target);
  const teller = one ? null : world.entities.get(input.target);
  let targets: Claim[];
  if (one) targets = [one];
  else if (teller && isPerson(teller)) {
    const given = world.fromTeller(input.target);
    const prefixes = [
      toldPrefix(input.target),
      toldPrefix(tellerTag(input.target, true)),
    ];
    targets = live.filter(
      (c) => given.has(c.id) || prefixes.some((p) => c.id.startsWith(p)),
    );
  } else
    return refuse(
      "UNKNOWN_CLAIM",
      `${input.holder} holds no claim “${input.target}”, and no character or NPC has that id.`,
      `bardo scene --as ${input.holder} lists the claims they hold.`,
    );
  const ev = eventId(ctx.seq);
  const fresh = targets.filter((c) => c.state !== "distrusted");
  const output = {
    event: ev,
    holder: input.holder,
    doubtedClaims: fresh.map((c) => c.id),
    doubtedTeller: one ? null : input.target,
  };
  if (fresh.length === 0)
    return {
      noop: true,
      output: { ...output, event: null },
      warnings: [
        {
          code: "ALREADY_DOUBTED",
          message: targets.length
            ? `${input.holder} doubts that already: nothing changed.`
            : `${input.holder} holds nothing from ${input.target}: nothing changed.`,
        },
      ],
    };
  const ids = new Set(fresh.map((c) => c.id));
  const w = knowledgeWrite(
    { ...world.knowledge, claims: [] },
    world.knowledge.claims.map((c) => (ids.has(c.id) ? distrust(c) : c)),
  );
  if (isRefusal(w)) return w;
  return plan({
    command: "distrust",
    summary: one
      ? `${input.holder} doubts ${one.asserts ?? one.id}`
      : `${input.holder} doubts what ${input.target} told them (${fresh.length} claim${fresh.length === 1 ? "" : "s"})`,
    data: {
      holder: input.holder,
      claims: [...ids],
      ...(one ? {} : { teller: input.target }),
    },
    changes: [w],
    output,
  });
}

/**
 * The claims about facts that `holder` holds whose entity has no such fact, now or as a secret:
 * there is no truth to hold them against, so no view can ever list them as misconceptions. For
 * the GM view alone, as misconceptionsOf is: whether the fact exists is the truth's.
 */
export function beliefsWithoutTruth(
  holder: string,
  claims: readonly Claim[],
  entities: ReadonlyMap<string, Entity>,
): { claim: string; text: string; fact: string }[] {
  const latest = new Map<string, Claim>();
  for (const c of claims)
    if (
      c.holder === holder &&
      c.about.kind === "fact" &&
      believedStamp(c) !== undefined &&
      c.state !== "forgotten" &&
      (latest.get(c.about.id)?.at ?? -1) <= c.at
    )
      latest.set(c.about.id, c);
  return [...latest.values()].flatMap((c) => {
    const [id = "", key = ""] = c.about.id.split("#");
    const h = entities.get(id)?.header;
    return h && !Object.hasOwn(h.facts, key) && !Object.hasOwn(h.secret, key)
      ? [{ claim: c.id, text: c.asserts ?? "", fact: c.about.id }]
      : [];
  });
}

/** check --gm's warning for each belief `holder` holds that has no truth to hold it against. */
export const beliefWithoutTruthWarnings = (
  holder: string,
  claims: readonly Claim[],
  entities: ReadonlyMap<string, Entity>,
): Warning[] =>
  beliefsWithoutTruth(holder, claims, entities).map((b) => {
    const [owner = "", key = ""] = b.fact.split("#");
    return {
      code: "BELIEF_WITHOUT_TRUTH",
      message: `${entities.get(holder)?.header.name ?? holder} believes “${b.text}” [${b.claim}], but ${owner} has no fact “${key}”: there is no truth to hold it against, so no view lists it as a misconception. For a lie, set the truth: bardo set ${owner} ${key}=<the truth> --gm.`,
    };
  });

/** One claim its holder holds that the truth says otherwise: the GM view's alone. */
export interface Misconception {
  readonly claim: string;
  readonly text: string;
  /** The fact it is about (`entity#key`), and what the truth holds there. */
  readonly fact: string;
  readonly truth: Scalar;
}

/**
 * The claims about facts that `holder` holds whose value the truth says otherwise: what they
 * believe (the latest such claim for each fact, or a change of it they saw since) against the
 * value in the files now. For the GM view alone: a player view never says a belief is false.
 */
export function misconceptionsOf(
  holder: string,
  claims: readonly Claim[],
  entities: ReadonlyMap<string, Entity>,
  facts: ReadonlyMap<string, readonly Seen[]>,
): Misconception[] {
  const truth = (fact: string): Scalar | undefined => {
    const [id = "", key = ""] = fact.split("#");
    const h = entities.get(id)?.header;
    if (!h) return undefined;
    return Object.hasOwn(h.facts, key)
      ? h.facts[key]
      : Object.hasOwn(h.secret, key)
        ? h.secret[key]
        : undefined;
  };
  const latest = new Map<string, Claim>();
  for (const c of claims)
    if (
      c.holder === holder &&
      c.about.kind === "fact" &&
      believedStamp(c) !== undefined &&
      c.state !== "forgotten" &&
      (latest.get(c.about.id)?.at ?? -1) <= c.at
    )
      latest.set(c.about.id, c);
  // a change of the fact they saw after the claim is what they believe now
  const current = [...latest.values()].map((c) => {
    const seen = (facts.get(c.about.id) ?? []).findLast(
      (s) => s.seq > c.at && s.witnesses.includes(holder),
    );
    return seen === undefined
      ? c
      : {
          ...c,
          believed: nameStamp(String(seen.after ?? "")),
        };
  });
  const wrong = misconceptions(
    current.map((c) => ({ ...c, asserts: believedStamp(c) ?? "" })),
    (r) => {
      const v = r.kind === "fact" ? truth(r.id) : undefined;
      return v === undefined ? undefined : nameStamp(String(v));
    },
  );
  return wrong.flatMap((w) => {
    const c = latest.get(w.about.id);
    const v = truth(w.about.id);
    return c && v !== undefined
      ? [{ claim: c.id, text: c.asserts ?? "", fact: w.about.id, truth: v }]
      : [];
  });
}
