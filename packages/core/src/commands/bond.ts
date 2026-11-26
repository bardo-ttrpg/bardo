import {
  type EntityHeader,
  MAX_ENTITY_FILE_BYTES,
  type Scalar,
  serializeEntityFile,
} from "../entity/entityFile.ts";
import { type Refusal, refuse } from "../errors.ts";
import type { FactChange } from "../log/factChanges.ts";
import { moduleOffRefusal } from "../modules/enabled.ts";
import {
  ATTITUDES,
  type Attitude,
  attitudeAt,
  attitudeValue,
  bondKey,
  bondLine,
  isAttitude,
  MAX_BOND_NOTE,
  PARTY_KEY,
} from "../playerView/bonds.ts";
import { hasControl, utf8Length } from "../text.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { presentAt } from "../world/perception.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";
import { type Noop, type Plan, plan, validLine } from "./plan.ts";
import { type Beliefs, beliefOf, believedAt, type Seen } from "./set.ts";

/** What `<toward>` names the whole party with. */
export const PARTY_WORD = "party";

export interface BondInput {
  readonly holder: string;
  /** An id, or PARTY_WORD. */
  readonly toward: string;
  /** An attitude word, or a step (`+1`, `-2`); null: the note alone. */
  readonly attitude: string | null;
  readonly note: string | null;
  readonly clearNote: boolean;
  readonly reason: string | null;
  /** Teaches nobody: the change is the GM's alone. */
  readonly gm: boolean;
}

export interface BondOutput {
  readonly id: string;
  /** The id it is toward, or null for the whole party. */
  readonly toward: string | null;
  readonly changes: readonly FactChange[];
  readonly witnesses: readonly string[];
  readonly present: readonly string[];
  readonly gm: boolean;
  readonly reason: string | null;
  /** A step went past the end of the scale: the attitude stopped there. */
  readonly atEnd: boolean;
}

/** Whether an entity kind holds bonds and is someone a bond is toward. */
export const bondsWith = (kind: string) =>
  kind === "character" || kind === "npc" || kind === "faction";

/**
 * `bardo bond`: sets how a holder feels about someone, on the fixed scale (playerView/bonds.ts),
 * and the bond's note. A bond is a fact of its holder (`relationship.<toward>`), so it follows
 * the belief rule `set` does: whoever perceives the holder learns a change; a faction, which
 * stands nowhere, is heard of by the party (word gets around); `--gm` teaches nobody. A step
 * moves the true attitude.
 */
export function decideBond(
  input: BondInput,
  world: {
    readonly entities: ReadonlyMap<string, Entity>;
    readonly calendar?: CalendarDef | null;
    readonly knowledge?: (holder: string) => Knowledge;
    readonly facts?: ReadonlyMap<string, readonly Seen[]>;
    readonly party: readonly string[];
    /** Whether a faction may hold or be the toward of a bond (the factions module is on). */
    readonly factions?: boolean;
  },
  ctx: CommitContext,
): Plan<BondOutput> | Noop<BondOutput> | Refusal {
  const e = world.entities.get(input.holder);
  if (!e)
    return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.holder}”.`);
  const towardKind = world.entities.get(input.toward)?.header.kind;
  if (
    (e.header.kind === "faction" || towardKind === "faction") &&
    !world.factions
  )
    return moduleOffRefusal("factions");
  const h = e.header;
  if (!bondsWith(h.kind))
    return refuse(
      "NOT_A_CHARACTER",
      `“${h.id}” is a ${h.kind}: only characters, NPCs and factions hold bonds.`,
    );
  const party = input.toward === PARTY_WORD;
  const towardEntity = party ? undefined : world.entities.get(input.toward);
  if (!party && !towardEntity)
    return refuse(
      "UNKNOWN_ENTITY",
      `Nothing has the id “${input.toward}”.`,
      `A bond is toward a character, an NPC, a faction, or ${PARTY_WORD} (the whole party).`,
    );
  if (towardEntity && !bondsWith(towardEntity.header.kind))
    return refuse(
      "NOT_A_CHARACTER",
      `“${input.toward}” is a ${towardEntity.header.kind}: a bond is toward a character, an NPC, a faction or the party.`,
    );
  if (input.toward === h.id)
    return refuse("USAGE", "A bond is toward someone else.");
  if (input.reason !== null && !validLine(input.reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  if (
    input.note !== null &&
    (input.note.trim() === "" ||
      input.note.length > MAX_BOND_NOTE ||
      hasControl(input.note))
  )
    return refuse(
      "BAD_TEXT",
      `--note must be one line of 1 to ${MAX_BOND_NOTE} characters.`,
    );
  if (input.note !== null && input.clearNote)
    return refuse("USAGE", "--note and --clear-note at once.");
  if (input.attitude === null && input.note === null && !input.clearNote)
    return refuse("USAGE", "Name the attitude, a --note or --clear-note.");
  const t = party ? PARTY_KEY : input.toward;
  const aKey = bondKey(t);
  const nKey = bondKey(t, "note");
  const truth = (k: string) =>
    Object.hasOwn(h.facts, k) ? (h.facts[k] ?? null) : null;
  let attitude: Attitude | null = null;
  let atEnd = false;
  if (input.attitude !== null) {
    const a = input.attitude.trim().toLowerCase();
    const step = /^[+-][1-6]$/.test(a) ? Number(a) : null;
    if (step === null && !isAttitude(a))
      return refuse(
        "BAD_ATTITUDE",
        `The attitude is one of ${ATTITUDES.join(", ")}, or a step such as +1 or -1.`,
      );
    // a step moves the truth, so the party would read where the bond truly stood: a public change
    // names the attitude it shows, and every public step is refused, whatever the truth
    // (review m11 P2-2)
    if (step !== null && !input.gm)
      return refuse(
        "BAD_ATTITUDE",
        "A step (+1, -1) moves the bond from where it truly stands: it is for a --gm change alone.",
        `Name the attitude the party sees (bardo bond ${h.id} ${input.toward} friendly), or add --gm to step it unseen.`,
      );
    const now = truth(aKey);
    if (step === null) attitude = a as Attitude;
    else {
      const to = attitudeValue(isAttitude(now) ? now : "neutral") + step;
      attitude = attitudeAt(to);
      atEnd = attitudeValue(attitude) !== to;
    }
  }
  const present = input.gm
    ? []
    : h.kind === "faction"
      ? [...world.party]
      : presentAt(e, world.entities, world.calendar ?? null, ctx.minute, [
          ...world.party,
        ]);
  const holders = [...new Set([...world.party, ...present])];
  const beliefs: Beliefs = {
    facts: world.facts ?? new Map(),
    claims: holders.flatMap((x) => world.knowledge?.(x).claims ?? []),
  };
  // someone who would see it believes otherwise than the truth: setting it to what it holds
  // shows them the truth, as set does
  const teaches = (k: string, v: Scalar | null) =>
    present.some(
      (w) => beliefOf(h.id, k, [w], beliefs, ctx.seq, truth(k)).value !== v,
    );
  const facts: Record<string, Scalar> = { ...h.facts };
  const made: FactChange[] = [];
  const change = (k: string, v: Scalar | null) => {
    if (truth(k) === v && !teaches(k, v)) return;
    made.push({ key: k, before: truth(k), after: v, secret: false });
    if (v === null) delete facts[k];
    else facts[k] = v;
  };
  if (attitude !== null) change(aKey, attitude);
  if (input.note !== null) change(nKey, input.note);
  if (input.clearNote && (truth(nKey) !== null || teaches(nKey, null)))
    change(nKey, null);
  const changes = made.map(
    (c): FactChange => ({
      ...c,
      believed: believedAt(
        h.id,
        c.key,
        world.party,
        beliefs,
        ctx.seq,
        c.before,
      ),
    }),
  );
  const output: BondOutput = {
    id: h.id,
    toward: party ? null : input.toward,
    changes,
    witnesses: present,
    present,
    gm: input.gm,
    reason: input.reason,
    atEnd,
  };
  if (changes.length === 0) return { noop: true, output };
  const header: EntityHeader = { ...h, facts };
  const content = serializeEntityFile(header, e.body);
  if (utf8Length(content) > MAX_ENTITY_FILE_BYTES)
    return refuse("TOO_LARGE", `${e.path} would be larger than 64 KB.`);
  const towardName = party ? "the party" : (towardEntity?.header.name ?? t);
  return plan({
    command: "bond",
    summary:
      bondLine(h.name, towardName, changes, input.reason) ??
      `${h.name}'s bond with ${towardName} is as it was`,
    data: {
      id: h.id,
      name: h.name,
      ...(party ? { party: true } : { toward: input.toward }),
      changes,
      witnesses: present,
      gm: input.gm,
      reason: input.reason,
    },
    changes: [{ path: e.path, content }],
    output,
  });
}
