import {
  type EntityHeader,
  hasProfile,
  MAX_ENTITY_FILE_BYTES,
  serializeEntityFile,
} from "../entity/entityFile.ts";
import {
  isProfileField,
  PROFILE_FIELDS,
  type Profile,
  type ProfileField,
  profileFieldError,
} from "../entity/profile.ts";
import { type Refusal, refuse, type Warning } from "../errors.ts";
import { type EventLine, undoneSeqs } from "../log/events.ts";
import { utf8Length } from "../text.ts";
import type { CommitContext, Entity } from "../world.ts";
import { namedIn } from "./named.ts";
import { type Noop, type Plan, plan } from "./plan.ts";

export interface ProfileInput {
  readonly id: string;
  /** The fields to set, with their text. */
  readonly set: Readonly<Partial<Record<ProfileField, string>>>;
  /** The fields to remove. */
  readonly clear: readonly string[];
}

export interface ProfileOutput {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly profile: Profile;
  /** The fields this changed, set or cleared. */
  readonly changed: readonly ProfileField[];
  /** A party character's: the party's to read. */
  readonly party: boolean;
}

/**
 * `bardo profile`: sets or clears the fields of a person's profile (entity/profile.ts). It is the
 * GM's: no one learns it, and no player view shows an NPC's. A party character's is the player's
 * own notes, and the party's to read.
 */
export function decideProfile(
  input: ProfileInput,
  world: {
    readonly entity: Entity | null;
    readonly party: readonly string[];
  },
  _ctx: CommitContext,
): Plan<ProfileOutput> | Noop<ProfileOutput> | Refusal {
  const e = world.entity;
  if (!e) return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.id}”.`);
  const h = e.header;
  if (!hasProfile(h.kind))
    return refuse(
      "NOT_A_CHARACTER",
      `“${h.id}” is a ${h.kind}: only characters, NPCs and factions have a profile.`,
    );
  const clear = input.clear.map((f) => f.trim().toLowerCase());
  for (const f of clear)
    if (!isProfileField(f))
      return refuse(
        "USAGE",
        `--clear takes a field: ${PROFILE_FIELDS.join(", ")}.`,
      );
  for (const [f, text] of Object.entries(input.set)) {
    const bad = profileFieldError(text ?? "");
    if (bad !== null) return refuse("BAD_TEXT", `--${f}: ${bad}`);
    if (clear.includes(f))
      return refuse("USAGE", `--${f} and --clear ${f} at once.`);
  }
  const output = (
    profile: Profile,
    changed: ProfileField[],
  ): ProfileOutput => ({
    id: h.id,
    name: h.name,
    kind: h.kind,
    profile,
    changed,
    party: world.party.includes(h.id),
  });
  const before: Profile = h.profile ?? {};
  const after: Partial<Record<ProfileField, string>> = { ...before };
  const changed: ProfileField[] = [];
  for (const f of PROFILE_FIELDS) {
    const text = input.set[f];
    if (text !== undefined && after[f] !== text) {
      after[f] = text;
      changed.push(f);
    }
    if (clear.includes(f) && after[f] !== undefined) {
      delete after[f];
      changed.push(f);
    }
  }
  if (changed.length === 0) return { noop: true, output: output(before, []) };
  if (h.unreadProfile)
    return refuse(
      "BAD_PROFILE",
      `${e.path} holds a profile: block this Bardo cannot read, from an older campaign: Bardo will not write over it.`,
      "Rename or remove that block by hand (bardo check lists it), then run bardo check --accept.",
    );
  const header: EntityHeader = { ...h, profile: after };
  if (Object.keys(after).length === 0) delete header.profile;
  const content = serializeEntityFile(header, e.body);
  if (utf8Length(content) > MAX_ENTITY_FILE_BYTES)
    return refuse("TOO_LARGE", `${e.path} would be larger than 64 KB.`);
  const out = output(after, changed);
  const words = changed
    .map((f) => (after[f] === undefined ? `${f} cleared` : `${f} set`))
    .join(", ");
  return plan({
    command: "profile",
    summary: `${h.name}'s profile: ${words}`,
    data: {
      id: h.id,
      name: h.name,
      changed,
      party: out.party,
    },
    changes: [{ path: e.path, content }],
    output: out,
  });
}

/** How many events may name an NPC before check asks for their profile (NO_PROFILE). */
export const PROFILE_NUDGE = 10;

/**
 * The GM's warnings about profiles, for `check --gm` alone (whether an NPC has one is the GM's):
 * an NPC that PROFILE_NUDGE or more standing events name, with no profile (NO_PROFILE); and an
 * entity file whose profile: block this Bardo cannot read (PROFILE_UNREAD).
 */
export function profileWarnings(
  entities: ReadonlyMap<string, Entity>,
  events: readonly EventLine[],
): Warning[] {
  const undone = undoneSeqs(events);
  const count = new Map<string, number>();
  for (const e of events) {
    if (e.undoes !== null || undone.has(e.seq)) continue;
    for (const id of new Set(namedIn(e)))
      count.set(id, (count.get(id) ?? 0) + 1);
  }
  const out: Warning[] = [];
  for (const e of [...entities.values()].sort((a, b) =>
    a.header.id < b.header.id ? -1 : 1,
  )) {
    const h = e.header;
    if (h.unreadProfile)
      out.push({
        code: "PROFILE_UNREAD",
        message: `${h.id} has a profile: block this Bardo cannot read (an older campaign's own line): bardo profile will not write over it. Rename or remove it by hand.`,
        path: e.path,
      });
    const n = count.get(h.id) ?? 0;
    if (h.kind === "npc" && h.profile === undefined && n >= PROFILE_NUDGE)
      out.push({
        code: "NO_PROFILE",
        message: `${h.id} is in ${n} events but has no profile: give them one (bardo profile ${h.id} --personality … --motive … --voice …) and play them by it.`,
        path: e.path,
      });
  }
  return out;
}
