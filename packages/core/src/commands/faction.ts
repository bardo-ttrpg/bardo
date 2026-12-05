import type { CampaignConfig } from "../campaign/config.ts";
import {
  type EntityHeader,
  MAX_ENTITY_FILE_BYTES,
  type Scalar,
  serializeEntityFile,
} from "../entity/entityFile.ts";
import { type Refusal, refuse } from "../errors.ts";
import type { FactChange } from "../log/factChanges.ts";
import { isModuleOn, moduleOffRefusal } from "../modules/enabled.ts";
import { bondKey, MAX_BOND_NOTE, memberLine } from "../playerView/bonds.ts";
import { hasControl, utf8Length } from "../text.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { presentAt } from "../world/perception.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";
import { type Noop, type Plan, plan } from "./plan.ts";
import { type Beliefs, beliefOf, believedAt, type Seen } from "./set.ts";

export const FACTIONS = "factions";

/** The factions views hide: every one while the factions module is off, none while it is on. */
export const hiddenFactions = (
  config: CampaignConfig,
  entities: ReadonlyMap<string, Entity>,
): ReadonlySet<string> =>
  isModuleOn(config, FACTIONS)
    ? new Set()
    : new Set(
        [...entities.values()]
          .filter((e) => e.header.kind === "faction")
          .map((e) => e.header.id),
      );

export interface MembershipInput {
  readonly faction: string;
  readonly member: string;
  readonly leave: boolean;
  readonly rank: string | null;
  /** Teaches nobody: a secret member (a spy), or a secret leaving. */
  readonly gm: boolean;
}

export interface MembershipOutput {
  readonly id: string;
  readonly faction: string;
  readonly changes: readonly FactChange[];
  readonly present: readonly string[];
  readonly gm: boolean;
}

/**
 * `bardo faction join` and `leave`: a membership is a fact of the member
 * (`relationship.<faction>.member`: true, or the rank), so it follows the belief rule every fact
 * does: those who perceive the member learn it; `--gm` teaches nobody, so a secret member reads as
 * no member in every player view until the party learns it.
 */
export function decideMembership(
  input: MembershipInput,
  world: {
    readonly config: CampaignConfig;
    readonly entities: ReadonlyMap<string, Entity>;
    readonly calendar?: CalendarDef | null;
    readonly knowledge?: (holder: string) => Knowledge;
    readonly facts?: ReadonlyMap<string, readonly Seen[]>;
  },
  ctx: CommitContext,
): Plan<MembershipOutput> | Noop<MembershipOutput> | Refusal {
  if (!isModuleOn(world.config, FACTIONS)) return moduleOffRefusal(FACTIONS);
  const f = world.entities.get(input.faction);
  if (f?.header.kind !== "faction")
    return refuse(
      "UNKNOWN_FACTION",
      `No faction has the id “${input.faction}”.`,
    );
  const e = world.entities.get(input.member);
  if (!e)
    return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.member}”.`);
  if (e.header.kind !== "character" && e.header.kind !== "npc")
    return refuse(
      "NOT_A_CHARACTER",
      `“${input.member}” is a ${e.header.kind}: a member is a character or an NPC.`,
    );
  if (
    input.rank !== null &&
    (input.rank.trim() === "" ||
      input.rank.length > MAX_BOND_NOTE ||
      hasControl(input.rank))
  )
    return refuse(
      "BAD_TEXT",
      `--rank must be one line of 1 to ${MAX_BOND_NOTE} characters.`,
    );
  const h = e.header;
  const key = bondKey(f.header.id, "member");
  const truth = Object.hasOwn(h.facts, key) ? (h.facts[key] ?? null) : null;
  // joining again without --rank keeps the rank the member holds (#76)
  const after: Scalar | null = input.leave
    ? null
    : (input.rank ?? (typeof truth === "string" ? truth : true));
  const party = world.config.party;
  const present = input.gm
    ? []
    : presentAt(e, world.entities, world.calendar ?? null, ctx.minute, party);
  const holders = [...new Set([...party, ...present])];
  const beliefs: Beliefs = {
    facts: world.facts ?? new Map(),
    claims: holders.flatMap((x) => world.knowledge?.(x).claims ?? []),
  };
  const teaches = present.some(
    (w) => beliefOf(h.id, key, [w], beliefs, ctx.seq, truth).value !== after,
  );
  const output = (changes: FactChange[]): MembershipOutput => ({
    id: h.id,
    faction: f.header.id,
    changes,
    present,
    gm: input.gm,
  });
  if (input.leave && truth === null && !teaches)
    return refuse("NOT_A_MEMBER", `${h.id} is no member of ${f.header.id}.`);
  if (truth === after && !teaches) return { noop: true, output: output([]) };
  const facts: Record<string, Scalar> = { ...h.facts };
  if (after === null) delete facts[key];
  else facts[key] = after;
  const changes: FactChange[] = [
    {
      key,
      before: truth,
      after,
      secret: false,
      believed: believedAt(h.id, key, party, beliefs, ctx.seq, truth),
    },
  ];
  const header: EntityHeader = { ...h, facts };
  const content = serializeEntityFile(header, e.body);
  if (utf8Length(content) > MAX_ENTITY_FILE_BYTES)
    return refuse("TOO_LARGE", `${e.path} would be larger than 64 KB.`);
  return plan({
    command: "faction",
    summary:
      memberLine(h.name, f.header.name, truth, after) ??
      `${h.name} is still a member of ${f.header.name}`,
    data: {
      action: input.leave ? "leave" : "join",
      id: h.id,
      name: h.name,
      faction: f.header.id,
      changes,
      witnesses: present,
      gm: input.gm,
    },
    changes: [{ path: e.path, content }],
    output: output(changes),
  });
}
