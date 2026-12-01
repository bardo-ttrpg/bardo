import type { CampaignConfig } from "../campaign/config.ts";
import {
  type EntityHeader,
  isManagedKey,
  MAX_ENTITY_FILE_BYTES,
  type Scalar,
  serializeEntityFile,
  validKey,
} from "../entity/entityFile.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import { claimId } from "../knowledge/claimsFromEvents.ts";
import {
  type Claim,
  eventId,
  nameStamp,
  type Ref,
  secretFact,
} from "../knowledge/knowledge.ts";
import {
  decidesFollowing,
  HEARD_KEY,
  isLanguageKey,
  LANGUAGES_KEY,
  languageFactIssue,
  languageList,
  type Tongues,
} from "../languages/speakers.ts";
import { type EventLine, undoneSeqs } from "../log/events.ts";
import {
  type Believed,
  type FactChange,
  openSummary,
} from "../log/factChanges.ts";
import { eventSpecOf } from "../log/registry.ts";
import { PROGRESS_KEY } from "../story/clocks.ts";
import { utf8Length } from "../text.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { type Lens, MIN_REDACTED, secretFit } from "../views/lens.ts";
import { carrierOf, presentAt } from "../world/perception.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";
import { parseAssignments } from "./add.ts";
import { tickChange, tickedOf } from "./clock.ts";
import {
  type FileWrite,
  type Noop,
  type Plan,
  plan,
  validLine,
} from "./plan.ts";
import { puzzlesMetOf } from "./puzzleMet.ts";
import { knowledgeWrite } from "./record.ts";

export {
  type Believed,
  changeText,
  type FactChange,
  factChangesOf,
  openSummary,
} from "../log/factChanges.ts";

export interface SetInput {
  readonly id: string;
  /** key=value assignments. */
  readonly assign: readonly string[];
  /** The assignments set secret: facts. */
  readonly secret: boolean;
  readonly unset: readonly string[];
  readonly reveal: readonly string[];
  /** Teaches nobody: the change is the GM's alone. */
  readonly gm: boolean;
  readonly reason: string | null;
}

export interface SetOutput {
  readonly id: string;
  readonly factChanges: readonly FactChange[];
  /** Who learns the open changes: those there, when there is one. */
  readonly witnesses: readonly string[];
  /** Who was there to see the set (none with --gm), whatever it changed. */
  readonly present: readonly string[];
  readonly gm: boolean;
  readonly reason: string | null;
}

const listed = (items: readonly string[]) =>
  items.map((k) => k.trim().toLowerCase());

/**
 * `bardo set`: sets, changes, unsets or reveals facts of an entity after it was made. Values are
 * checked as `add` checks them; a secret value needs MIN_REDACTED characters. Those at the
 * entity's place learn the open changes (witnesses), as `record` has it; `--gm` and a secret
 * change teach nobody.
 */
export function decideSet(
  input: SetInput,
  world: {
    readonly entity: Entity | null;
    readonly entities: ReadonlyMap<string, Entity>;
    readonly calendar?: CalendarDef | null;
    /** Each holder's knowledge: what the party and the witnesses believe, and a reveal they learn. */
    readonly knowledge?: (holder: string) => Knowledge;
    /** The facts `bardo set` changed so far (factHistory), for what they believe; none when absent. */
    readonly facts?: ReadonlyMap<string, readonly Seen[]>;
    /** The party, whose beliefs the event keeps for its views (no one else has a player view). */
    readonly party?: readonly string[];
    /** The world's languages, which a `languages` fact names (languages module on); null: any id. */
    readonly tongues?: Tongues | null;
  },
  ctx: CommitContext,
): Plan<SetOutput> | Noop<SetOutput> | Refusal {
  const e = world.entity;
  if (!e) return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.id}”.`);
  if (
    input.assign.length === 0 &&
    input.unset.length === 0 &&
    input.reveal.length === 0
  )
    return refuse(
      "USAGE",
      "Name what changes: key=value, --unset <key> or --reveal <key>.",
    );
  if (input.reason !== null && !validLine(input.reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  const assigned = parseAssignments(
    input.assign,
    input.secret ? "secret" : "fact",
  );
  if (isRefusal(assigned)) return assigned;
  const unset = listed(input.unset);
  const reveal = listed(input.reveal);
  const all = [...Object.keys(assigned), ...unset, ...reveal];
  for (const k of [...unset, ...reveal])
    if (!validKey(k))
      return refuse("USAGE", `“${k}” is not a valid fact name.`);
    else if (isManagedKey(k))
      return refuse(
        "USAGE",
        `“${k}” is reserved for Bardo${k.startsWith("relationship.") ? ": change a bond with bardo bond" : ""}.`,
      );

  // What a party character follows is what the party reads (who hears speech in a language
  // decides who follows it), so no fact that decides it is the GM's secret on one: no --gm and no
  // secret change, whether the languages module is on or off (it may be switched on later).
  if ((world.party ?? []).includes(e.header.id)) {
    const deciding = [...Object.keys(assigned), ...unset].filter(
      decidesFollowing,
    );
    const hidden = input.gm || input.secret;
    if (hidden && deciding.length > 0)
      return refuse(
        "USAGE",
        `${e.header.id} is a party character: what they follow is the party's to know, so ${deciding.join(", ")} takes no ${input.gm ? "--gm" : "--secret"}.`,
        `bardo set ${e.header.id} ${deciding[0]}=<value>, which the party sees.`,
      );
  }
  // while the languages module is on, the languages facts are its own (reserved)
  for (const [k, v] of Object.entries(assigned)) {
    if (!world.tongues || !isLanguageKey(k)) continue;
    if (k !== LANGUAGES_KEY && k !== HEARD_KEY)
      return refuse(
        "USAGE",
        `“${k}” is reserved for Bardo: a person's languages are ${LANGUAGES_KEY} and ${HEARD_KEY}.`,
      );
    if (input.secret)
      return refuse(
        "USAGE",
        `${k} is an open fact: who speaks what is heard by everyone there.`,
      );
    const issue = languageFactIssue(k, v, world.tongues);
    if (issue !== null)
      return refuse(
        languageList(v)?.length ? "UNKNOWN_LANGUAGE" : "USAGE",
        issue,
      );
  }

  const twice = all.find((k, i) => all.indexOf(k) !== i);
  if (twice !== undefined)
    return refuse("USAGE", `The fact “${twice}” is named twice.`);
  const h = e.header;
  const has = (o: Readonly<Record<string, Scalar>>, k: string) =>
    Object.hasOwn(o, k);
  const warnings: Warning[] = [];
  if (input.secret) {
    const fits = Object.values(assigned).map(secretFit);
    if (fits.some((f) => f === "short" || f === "empty"))
      return refuse(
        "BAD_INPUT",
        `A secret value needs at least ${MIN_REDACTED} characters: player views cannot hide a single letter or digit.`,
        "Use a longer value, or put it under ## GM only in the entity's file.",
      );
    if (fits.includes("unsearchable"))
      warnings.push({
        code: "SECRET_NOT_HIDEABLE",
        message:
          "A secret value is true, false, a word Bardo's own output uses or only punctuation: player views hide the secret field, but cannot hide that value where it appears elsewhere.",
      });
  } else
    for (const k of Object.keys(assigned))
      if (has(h.secret, k))
        return refuse(
          "USAGE",
          `“${k}” is a secret fact of ${h.id}: change it with --secret, or open it with --reveal ${k}.`,
        );
  for (const k of reveal)
    if (!has(h.secret, k))
      return refuse("UNKNOWN_SECRET", `“${h.id}” has no secret “${k}”.`);
  // Who would see an open change: whoever is at the entity's place, and a person themself
  // (presentAt); nobody with --gm.
  const present = input.gm
    ? []
    : presentAt(
        e,
        world.entities,
        world.calendar ?? null,
        ctx.minute,
        world.party ?? [],
      );
  const holders = [...new Set([...(world.party ?? []), ...present])];
  const beliefs: Beliefs = {
    facts: world.facts ?? new Map(),
    claims: holders.flatMap((x) => world.knowledge?.(x).claims ?? []),
  };
  const believes = (who: string, k: string, truth: Scalar | null) =>
    beliefOf(h.id, k, [who], beliefs, ctx.seq, truth).value;
  // Someone who would see it believes otherwise than the truth `v`: setting the fact to the value
  // it already holds, or unsetting one it lacks, shows them the truth (review m7-fixes P3-A).
  const teaches = (k: string, v: Scalar | null) =>
    present.some((w) => believes(w, k, v) !== v);
  // Where a party member would see it, an unset of a fact none of them knows of is never
  // refused: the reply must not tell a fact only the truth has from one nobody ever had
  // (review m7-fixes-2 P3-3). Elsewhere, a fact known nowhere is the GM's typo.
  const partyThere = present.some((x) => (world.party ?? []).includes(x));
  for (const k of unset)
    if (
      !partyThere &&
      !has(h.facts, k) &&
      !has(h.secret, k) &&
      holders.every((x) => believes(x, k, null) === null)
    )
      return refuse("USAGE", `“${h.id}” has no fact “${k}” to unset.`);

  const facts: Record<string, Scalar> = { ...h.facts };
  const secret: Record<string, Scalar> = { ...h.secret };
  const made: FactChange[] = [];
  const open = (k: string) => (has(facts, k) ? (facts[k] ?? null) : null);
  for (const [k, v] of Object.entries(assigned)) {
    if (input.secret) {
      if (secret[k] === v) continue;
      secret[k] = v;
      made.push({ key: k, before: null, after: null, secret: true });
    } else {
      if (has(facts, k) && facts[k] === v && !teaches(k, v)) continue;
      made.push({ key: k, before: open(k), after: v, secret: false });
      facts[k] = v;
    }
  }
  for (const k of unset) {
    if (has(secret, k)) {
      delete secret[k];
      made.push({ key: k, before: null, after: null, secret: true });
    }
    if (has(facts, k)) {
      made.push({ key: k, before: open(k), after: null, secret: false });
      delete facts[k];
    } else if (!has(h.secret, k) && teaches(k, null))
      made.push({ key: k, before: null, after: null, secret: false });
  }
  for (const k of reveal) {
    const v = secret[k] as Scalar;
    delete secret[k];
    made.push({ key: k, before: open(k), after: v, secret: false });
    facts[k] = v;
  }
  // what each party member believed before each open change, kept for the player views
  // (believedAt): only the party or a party character ever views one, never an NPC, so a
  // crowd of witnesses does not grow the event (review m7-fixes-2 P3-2)
  const changes = made.map(
    (c): FactChange =>
      c.secret
        ? c
        : {
            ...c,
            believed: believedAt(
              h.id,
              c.key,
              world.party ?? [],
              beliefs,
              ctx.seq,
              c.before,
            ),
          },
  );
  const openChange = changes.some((c) => !c.secret);
  const witnesses = openChange ? present : [];
  const output: SetOutput = {
    id: h.id,
    factChanges: changes,
    witnesses,
    present,
    gm: input.gm,
    reason: input.reason,
  };
  // Nothing changes: those there see the fact as it is (it reads as a set they saw that
  // changes nothing they believe).
  if (changes.length === 0)
    return { noop: true, output: { ...output, witnesses: present }, warnings };
  const header: EntityHeader = { ...h, facts, secret };
  const content = serializeEntityFile(header, e.body);
  if (utf8Length(content) > MAX_ENTITY_FILE_BYTES)
    return refuse("TOO_LARGE", `${e.path} would be larger than 64 KB.`);
  // Those who see a secret revealed learn its value, as learn --secret would teach it.
  const learnt: FileWrite[] = [];
  const revealed = changes.filter((c) => !c.secret && reveal.includes(c.key));
  if (revealed.length && world.knowledge)
    for (const holder of witnesses) {
      const ev = eventId(ctx.seq);
      const claims: Claim[] = revealed.map((c) => {
        const about: Ref = { kind: "fact", id: secretFact(h.id, c.key) };
        return {
          id: claimId(ev, holder, about),
          holder,
          about,
          mode: "observed",
          aware: true,
          state: "active",
          asserts: `${h.shownAs ?? h.name}: ${c.key} is ${String(c.after)}`,
          source: { kind: "event", ref: ev },
          sourceRevision: ctx.seq,
          at: ctx.seq,
          time: ctx.minute,
          secret: false,
          valued: nameStamp(String(c.after)),
        };
      });
      const w = knowledgeWrite(world.knowledge(holder), claims);
      if (isRefusal(w)) return w;
      learnt.push(w);
    }
  const why = input.reason ? ` (${input.reason})` : "";
  const shown = openSummary(h.name, changes);
  const secrets = changes.filter((c) => c.secret).length;
  return plan({
    command: "set",
    summary: `${shown ?? `${h.name}:`}${secrets ? `${shown ? ";" : ""} ${secrets} secret fact${secrets > 1 ? "s" : ""} changed` : ""}${why}`,
    data: {
      id: h.id,
      name: h.name,
      ...setGateData(h.id, world.entities),
      changes,
      witnesses,
      gm: input.gm,
      reason: input.reason,
    },
    changes: [{ path: e.path, content }, ...learnt],
    output,
    warnings,
  });
}

/** One open value of a fact a set event wrote, and who saw it. */
export interface Seen {
  readonly seq: number;
  readonly before: Scalar | null;
  readonly after: Scalar | null;
  readonly witnesses: readonly string[];
}

/**
 * Every open fact an event changed (EventSpec.facts: `bardo set`), per entity and key, in the order of the log (undone
 * events left out): what each change wrote and who saw it. An entity made out of another
 * (EventSpec.derives: a part split off a stack) starts with its source's history.
 */
export function factHistory(
  events: readonly EventLine[],
): ReadonlyMap<string, readonly Seen[]> {
  const undone = undoneSeqs(events);
  const out = new Map<string, Seen[]>();
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    const spec = eventSpecOf(e);
    if (!spec || e.undoes !== null || undone.has(e.seq)) continue;
    // a part split off a stack starts with the stack's history alone: what anyone saw of it,
    // never what an earlier thing of the same id had (review m7-fixes-2 P3-6)
    const made = spec.derives?.(e.data) ?? null;
    if (made) {
      for (const k of [...out.keys()])
        if (k.startsWith(`${made.to}#`)) out.delete(k);
      for (const [k, list] of [...out])
        if (k.startsWith(`${made.from}#`))
          out.set(`${made.to}#${k.slice(made.from.length + 1)}`, [...list]);
    }
    const add = (id: string, c: FactChange, witnesses: readonly string[]) => {
      if (c.secret) return;
      const k = `${id}#${c.key}`;
      const list = out.get(k) ?? [];
      list.push({ seq: e.seq, before: c.before, after: c.after, witnesses });
      out.set(k, list);
    };
    // the progress clocks the clock passing ticked (commands/clock.ts): each a fact of its clock
    for (const t of tickedOf(e.data)) add(t.id, tickChange(t), t.witnesses);
    // the puzzles party characters came upon as they arrived (commands/puzzle.ts): facts of each
    for (const m of puzzlesMetOf(e.data))
      for (const c of m.changes) add(m.id, c, m.witnesses);
    const facts = spec.facts;
    if (!facts) continue;
    const id = e.data.id;
    if (typeof id !== "string") continue;
    const w = e.data.witnesses;
    const witnesses = Array.isArray(w)
      ? w.filter((x): x is string => typeof x === "string")
      : [];
    for (const c of facts(e.data)) add(id, c, witnesses);
  }
  return out;
}

/** What a player view's beliefs are decided from: the facts `bardo set` changed and the viewers' claims. */
export interface Beliefs {
  readonly facts: ReadonlyMap<string, readonly Seen[]>;
  readonly claims: readonly Claim[];
}

/** What some viewers believe of one fact: its value, and the event they know it from (-1: none). */
export interface Belief {
  readonly value: Scalar | null;
  readonly at: number;
}

/**
 * The value of one fact as `viewers` believed it just before event `upTo`: the value of the
 * latest earlier change any viewer saw, or was told of with `learn --secret <id>:<key>` (a claim
 * stamped with the value it learned); when none of them knows of a change, the value from before
 * the first change, else `fallback` (the value when no earlier change is in the log). The
 * viewers together believe what the one of them who knows of the latest change believes.
 */
export function beliefOf(
  entityId: string,
  key: string,
  viewers: readonly string[],
  beliefs: Beliefs,
  upTo: number,
  fallback: Scalar | null,
): Belief {
  const prior = (beliefs.facts.get(`${entityId}#${key}`) ?? []).filter(
    (s) => s.seq < upTo,
  );
  const first = prior[0]?.before ?? (prior.length ? null : fallback);
  const valueAt = (seq: number): Scalar | null => {
    const last = prior.filter((s) => s.seq <= seq).at(-1);
    return last ? last.after : first;
  };
  let best = -1;
  let value = first;
  for (const s of prior)
    if (s.seq > best && s.witnesses.some((w) => viewers.includes(w))) {
      best = s.seq;
      value = s.after;
    }
  const id = secretFact(entityId, key);
  for (const c of beliefs.claims)
    if (
      viewers.includes(c.holder) &&
      c.about.kind === "fact" &&
      c.about.id === id &&
      c.state !== "forgotten" &&
      !c.gmOnly &&
      c.valued !== undefined &&
      c.at > best &&
      c.at < upTo
    ) {
      const v = valueAt(c.at);
      if (v !== null && nameStamp(String(v)) === c.valued) {
        best = c.at;
        value = v;
      }
    }
  return { value, at: best };
}

const believedValue = (
  entityId: string,
  key: string,
  viewers: readonly string[],
  beliefs: Beliefs,
  upTo: number,
  fallback: Scalar | null,
): Scalar | null =>
  beliefOf(entityId, key, viewers, beliefs, upTo, fallback).value;

/**
 * What each holder believed of a fact just before a set changed it, kept in the set's event so
 * that a player view shows the change as its viewers saw it then, whatever is undone or learned
 * later (review m7-fixes P3-D): `first` for a viewer who knew of no change, else theirs.
 */
export function believedAt(
  entityId: string,
  key: string,
  holders: readonly string[],
  beliefs: Beliefs,
  seq: number,
  fallback: Scalar | null,
): Believed {
  const by: Record<string, Belief> = {};
  for (const h of [...new Set(holders)].sort()) {
    const b = beliefOf(entityId, key, [h], beliefs, seq, fallback);
    if (b.at >= 0) by[h] = b;
  }
  return {
    first: beliefOf(entityId, key, [], beliefs, seq, fallback).value,
    by,
  };
}

/** The before `viewers` saw, from what the event kept (believedAt): the holder's who knew of the latest change. */
export function keptBefore(
  b: Believed,
  viewers: readonly string[],
): Scalar | null {
  let best: Belief | null = null;
  for (const v of viewers) {
    const mine = Object.hasOwn(b.by, v) ? b.by[v] : undefined;
    if (mine && (best === null || mine.at > best.at)) best = mine;
  }
  return best === null ? b.first : best.value;
}

/**
 * The open facts of an entity as `viewers` believe them (the belief rule for changed facts): for
 * a fact `bardo set` changed, the value of the latest change any viewer saw or was told of (see
 * believedValue); when none of them knows of a change, the value from before the first one,
 * absent if there was none. A fact no set changed is as it is. The GM view is the truth.
 */
export function believedFacts(
  e: Entity,
  viewers: readonly string[],
  history: ReadonlyMap<string, readonly Seen[]>,
  claims: readonly Claim[] = [],
): Record<string, Scalar> {
  const out: Record<string, Scalar> = { ...e.header.facts };
  const prefix = `${e.header.id}#`;
  for (const [k, seen] of history) {
    if (!k.startsWith(prefix) || seen.length === 0) continue;
    const key = k.slice(prefix.length);
    // progress is a clock's value, never an entity's fact: an older campaign's entity that shares
    // a clock's id never reads it (review m11 P2-4)
    if (key === PROGRESS_KEY) continue;
    const value = believedValue(
      e.header.id,
      key,
      viewers,
      { facts: history, claims },
      Number.POSITIVE_INFINITY,
      null,
    );
    if (value === null) delete out[key];
    else out[key] = value;
  }
  return out;
}

/**
 * The value `viewers` believed a fact held just before set event `seq` changed it: what a
 * player view shows as its "before", never the file's truth, which may be a change they did not
 * see (a `--gm` set, or one made where none of them was). The change's own `before` stands only
 * when no earlier change of the fact is in the log: it is the value as first made. A set
 * that kept what its viewers believed (FactChange.believed) is read from that.
 */
export const believedBefore = (
  beliefs: Beliefs,
  viewers: readonly string[],
  entityId: string,
  c: FactChange,
  seq: number,
): Scalar | null =>
  c.believed
    ? keptBefore(c.believed, viewers)
    : believedValue(entityId, c.key, viewers, beliefs, seq, c.before);

/** The beliefs of the events `events` and the claims `claims` (see Beliefs). */
export const beliefsOf = (
  events: readonly EventLine[],
  claims: readonly Claim[],
): Beliefs => ({ facts: factHistory(events), claims });

/**
 * A set as the view may see it: the entity named as the view knows it, its open changes only
 * when someone in the view saw them, each from the value the view believed before it (set event
 * `seq`, read with `beliefs`), never from a value the view did not see.
 */
export function setView(
  o: SetOutput,
  lens: Lens,
  beliefs: Beliefs,
  seq: number,
) {
  const who = lens.display(o.id);
  // the view saw it when one of its viewers was there, whatever it changed: a secret change,
  // or none, reads like a change they saw nothing of (review m7-fixes-2 P3-3)
  const saw =
    lens.kind === "gm" || o.present.some((w) => lens.viewers.includes(w));
  return {
    id: who.id,
    name: who.name,
    partySaw: saw,
    factChanges: (lens.kind === "gm"
      ? o.factChanges
      : saw
        ? o.factChanges.filter((c) => !c.secret)
        : []
    )
      .map((c) => ({
        factKey: c.key,
        factBefore:
          lens.kind === "gm" || c.secret
            ? c.before
            : believedBefore(beliefs, lens.viewers, o.id, c, seq),
        factAfter: c.after,
        secret: c.secret,
      }))
      // a change to what the view believed already is none to it (review m7-fixes P3-A)
      .filter(
        (c) => lens.kind === "gm" || c.secret || c.factBefore !== c.factAfter,
      ),
    witnesses: o.present.map((w) => lens.display(w)),
    gm: o.gm,
  };
}
export type SetView = ReturnType<typeof setView>;

/** Whether a set or a give is character creation in setup: on a party character. */
export const isPartyCharacter = (config: CampaignConfig, id: unknown) =>
  typeof id === "string" && config.party.includes(id);

/**
 * What the setup gate reads of a set beside its holder: the one who carries a thing, through any
 * container (registry: set's creation test). A thing's value or rarity set while a party
 * character carries it is their starting gear (review m13 P2-4).
 */
export function setGateData(id: string, entities: ReadonlyMap<string, Entity>) {
  const e = entities.get(id);
  const carrier = e?.header.kind === "thing" ? carrierOf(e, entities) : null;
  return carrier === null ? {} : { carrier };
}
