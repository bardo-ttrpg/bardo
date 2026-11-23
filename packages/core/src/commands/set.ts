import type { CampaignConfig } from "../campaign/config.ts";
import {
  type EntityHeader,
  MAX_ENTITY_FILE_BYTES,
  type Scalar,
  serializeEntityFile,
  validKey,
} from "../entity/entityFile.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import { isRecord } from "../guards.ts";
import { claimId } from "../knowledge/claimsFromEvents.ts";
import {
  type Claim,
  eventId,
  nameStamp,
  type Ref,
  secretFact,
} from "../knowledge/knowledge.ts";
import { witnessesOf } from "../knowledge/witnesses.ts";
import { type EventLine, undoneSeqs } from "../log/events.ts";
import { utf8Length } from "../text.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { type Lens, MIN_REDACTED, secretFit } from "../views/lens.ts";
import { standingAt } from "../world/whereabouts.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";
import { parseAssignments } from "./add.ts";
import {
  type FileWrite,
  type Noop,
  type Plan,
  plan,
  validLine,
} from "./plan.ts";
import { knowledgeWrite } from "./record.ts";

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

/** One fact a set changed, as its event keeps it: an open value, or only that a secret changed. */
export interface FactChange {
  readonly key: string;
  /** The open value before and after; null when there was none (absent, or secret). */
  readonly before: Scalar | null;
  readonly after: Scalar | null;
  /** The change was to a secret: fact; its values are not kept in the log. */
  readonly secret: boolean;
}

export interface SetOutput {
  readonly id: string;
  readonly factChanges: readonly FactChange[];
  readonly witnesses: readonly string[];
  readonly gm: boolean;
  readonly reason: string | null;
}

/** Those who see a change to an entity: whoever is at its place, as `record` has it. */
export function placeOfEntity(
  e: Entity,
  standing: ReadonlyMap<string, Entity>,
): string | null {
  if (e.header.kind === "place") return e.header.id;
  const at = e.header.at;
  if (at === null) return null;
  const where = standing.get(at);
  if (where?.header.kind === "place") return at;
  // a thing carried by someone: where its carrier is
  const carrierAt = where?.header.at ?? null;
  return carrierAt !== null && standing.get(carrierAt)?.header.kind === "place"
    ? carrierAt
    : null;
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
    /** The witnesses' knowledge, for a reveal they learn. */
    readonly knowledge?: (holder: string) => Knowledge;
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
  for (const k of unset)
    if (!has(h.facts, k) && !has(h.secret, k))
      return refuse("USAGE", `“${h.id}” has no fact “${k}” to unset.`);

  const facts: Record<string, Scalar> = { ...h.facts };
  const secret: Record<string, Scalar> = { ...h.secret };
  const changes: FactChange[] = [];
  const open = (k: string) => (has(facts, k) ? (facts[k] ?? null) : null);
  for (const [k, v] of Object.entries(assigned)) {
    if (input.secret) {
      if (secret[k] === v) continue;
      secret[k] = v;
      changes.push({ key: k, before: null, after: null, secret: true });
    } else {
      if (has(facts, k) && facts[k] === v) continue;
      changes.push({ key: k, before: open(k), after: v, secret: false });
      facts[k] = v;
    }
  }
  for (const k of unset) {
    if (has(secret, k)) {
      delete secret[k];
      changes.push({ key: k, before: null, after: null, secret: true });
    }
    if (has(facts, k)) {
      changes.push({ key: k, before: open(k), after: null, secret: false });
      delete facts[k];
    }
  }
  for (const k of reveal) {
    const v = secret[k] as Scalar;
    delete secret[k];
    changes.push({ key: k, before: open(k), after: v, secret: false });
    facts[k] = v;
  }
  const standing = standingAt(
    world.entities,
    world.calendar ?? null,
    ctx.minute,
  );
  const openChange = changes.some((c) => !c.secret);
  const place = placeOfEntity(e, standing);
  const seen =
    input.gm || !openChange
      ? { holders: [] }
      : witnessesOf(standing, { place, gm: false, who: null });
  // nobody is anywhere (an entity in no place) sees nothing, rather than refusing
  const witnesses = "_tag" in seen ? [] : [...seen.holders];
  if (
    !input.gm &&
    openChange &&
    (h.kind === "character" || h.kind === "npc") &&
    !witnesses.includes(h.id)
  )
    witnesses.push(h.id);
  witnesses.sort();
  const output: SetOutput = {
    id: h.id,
    factChanges: changes,
    witnesses,
    gm: input.gm,
    reason: input.reason,
  };
  if (changes.length === 0) return { noop: true, output, warnings };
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

const valueText = (v: Scalar) =>
  typeof v === "string" ? JSON.stringify(v) : String(v);

/** One open change in words: `mood "calm" to "glad"`, `mood set to "glad"`, `mood unset (was "calm")`. */
export function changeText(
  key: string,
  before: Scalar | null,
  after: Scalar | null,
  arrow = "to",
): string {
  if (after === null)
    return before === null
      ? `${key} unset`
      : `${key} unset (was ${valueText(before)})`;
  return before === null
    ? `${key} set to ${valueText(after)}`
    : `${key} ${valueText(before)} ${arrow} ${valueText(after)}`;
}

/** The open changes of a set, as a sentence; null when it changed only secrets. */
export function openSummary(
  name: string,
  changes: readonly FactChange[],
): string | null {
  const open = changes.filter((c) => !c.secret);
  if (open.length === 0) return null;
  return `${name}: ${open.map((c) => changeText(c.key, c.before, c.after)).join(", ")}`;
}

const isScalar = (v: unknown): v is Scalar =>
  typeof v === "string" || typeof v === "number" || typeof v === "boolean";

/** A set event's changes, as its data holds them; [] for a line that does not hold them. */
export function factChangesOf(data: Readonly<Record<string, unknown>>) {
  const c = data.changes;
  if (!Array.isArray(c)) return [];
  return c.flatMap((x): FactChange[] =>
    isRecord(x) &&
    typeof x.key === "string" &&
    typeof x.secret === "boolean" &&
    (x.before === null || isScalar(x.before)) &&
    (x.after === null || isScalar(x.after))
      ? [{ key: x.key, before: x.before, after: x.after, secret: x.secret }]
      : [],
  );
}

/** One open value of a fact a set event wrote, and who saw it. */
export interface Seen {
  readonly seq: number;
  readonly before: Scalar | null;
  readonly after: Scalar | null;
  readonly witnesses: readonly string[];
}

/**
 * Every open fact `bardo set` changed, per entity and key, in the order of the log (undone
 * events left out): what each change wrote and who saw it.
 */
export function factHistory(
  events: readonly EventLine[],
): ReadonlyMap<string, readonly Seen[]> {
  const undone = undoneSeqs(events);
  const out = new Map<string, Seen[]>();
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.command !== "set" || e.undoes !== null || undone.has(e.seq)) continue;
    const id = e.data.id;
    if (typeof id !== "string") continue;
    const w = e.data.witnesses;
    const witnesses = Array.isArray(w)
      ? w.filter((x): x is string => typeof x === "string")
      : [];
    for (const c of factChangesOf(e.data)) {
      if (c.secret) continue;
      const k = `${id}#${c.key}`;
      const list = out.get(k) ?? [];
      list.push({ seq: e.seq, before: c.before, after: c.after, witnesses });
      out.set(k, list);
    }
  }
  return out;
}

/** What a player view's beliefs are decided from: the facts `bardo set` changed and the viewers' claims. */
export interface Beliefs {
  readonly facts: ReadonlyMap<string, readonly Seen[]>;
  readonly claims: readonly Claim[];
}

/**
 * The value of one fact as `viewers` believed it just before event `upTo`: the value of the
 * latest earlier change any viewer saw, or was told of with `learn --secret <id>:<key>` (a claim
 * stamped with the value it learned); when none of them knows of a change, the value from before
 * the first change, else `fallback` (the value when no earlier change is in the log).
 */
function believedValue(
  entityId: string,
  key: string,
  viewers: readonly string[],
  beliefs: Beliefs,
  upTo: number,
  fallback: Scalar | null,
): Scalar | null {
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
  return value;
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
 * when no earlier change of the fact is in the log: it is the value as first made.
 */
export const believedBefore = (
  beliefs: Beliefs,
  viewers: readonly string[],
  entityId: string,
  c: FactChange,
  seq: number,
): Scalar | null =>
  believedValue(entityId, c.key, viewers, beliefs, seq, c.before);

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
  const saw =
    lens.kind === "gm" || o.witnesses.some((w) => lens.viewers.includes(w));
  return {
    id: who.id,
    name: who.name,
    partySaw: saw,
    factChanges: (lens.kind === "gm"
      ? o.factChanges
      : saw
        ? o.factChanges.filter((c) => !c.secret)
        : []
    ).map((c) => ({
      factKey: c.key,
      factBefore:
        lens.kind === "gm" || c.secret
          ? c.before
          : believedBefore(beliefs, lens.viewers, o.id, c, seq),
      factAfter: c.after,
      secret: c.secret,
    })),
    witnesses: o.witnesses.map((w) => lens.display(w)),
    gm: o.gm,
  };
}
export type SetView = ReturnType<typeof setView>;

/** Whether a set or a give is character creation in setup: on a party character. */
export const isPartyCharacter = (config: CampaignConfig, id: unknown) =>
  typeof id === "string" && config.party.includes(id);
