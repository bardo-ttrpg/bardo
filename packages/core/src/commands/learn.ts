// bardo learn <who> "<fact>" [--from <teller>] [--name <id>] [--forget <claimId>] — one
// character or NPC learns (or forgets) one thing, privately. Nobody else gains anything.
import { type Refusal, refuse } from "../errors.ts";
import { claimId } from "../knowledge/claimsFromEvents.ts";
import {
  type Claim,
  claimedStamp,
  eventId,
  forget,
  knowledgePath,
  nameStamp,
  type Ref,
  serializeKnowledge,
} from "../knowledge/knowledge.ts";
import { toldClaimId } from "../knowledge/telling.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";
import { type Noop, type Plan, plan, validLine } from "./plan.ts";
import { knowledgeWrite } from "./record.ts";

export interface LearnInput {
  readonly who: string;
  readonly fact: string | null;
  readonly from: string | null;
  readonly name: string | null;
  readonly forget: string | null;
}

const isPerson = (e: Entity | undefined) =>
  e !== undefined && (e.header.kind === "character" || e.header.kind === "npc");

// A told claim's id names its teller (told.<teller>.<hash>) when the teller's id leaves room
// and the teller hides no name behind shown_as: claim ids appear in player views, and an id can
// give a hidden name away (review r3 F5).
const claimIdFor = (
  input: LearnInput,
  ev: string,
  about: Ref,
  teller: Entity | undefined,
) => {
  if (input.from !== null && teller?.header.shownAs === undefined) {
    const told = toldClaimId(input.from, ev, "said");
    if (told.length <= 64) return told;
  }
  return claimId(ev, input.who, about);
};

/** What learn answers: a claim forgotten, or one learned. It echoes only what was typed. */
export type LearnOutput =
  | {
      readonly event: string;
      readonly who: string;
      readonly forgot: string;
    }
  | {
      readonly event: string;
      readonly who: string;
      readonly claim: string;
      readonly mode: Claim["mode"];
      readonly text: string;
      readonly from: string | null;
      readonly name: string | null;
    };
/** The claim they already hold, when learn has nothing new. */
export interface LearnKnown {
  readonly event: null;
  readonly who: string;
  readonly claim: string;
  readonly text: string | undefined;
}

export type LearnDecision = Plan<LearnOutput> | Refusal | Noop<LearnKnown>;

export function decideLearn(
  input: LearnInput,
  world: {
    readonly entities: ReadonlyMap<string, Entity>;
    readonly knowledge: Knowledge;
  },
  ctx: CommitContext,
): LearnDecision {
  const holder = world.entities.get(input.who);
  if (!holder)
    return refuse(
      "UNKNOWN_ENTITY",
      `No character or NPC has the id “${input.who}”.`,
    );
  if (!isPerson(holder))
    return refuse(
      "NOT_A_CHARACTER",
      `“${input.who}” is not a character or NPC.`,
    );
  const ev = eventId(ctx.seq);

  if (input.forget !== null) {
    if (input.fact !== null || input.from !== null || input.name !== null)
      return refuse("USAGE", "--forget takes no fact, --from or --name.");
    const target = world.knowledge.claims.find((c) => c.id === input.forget);
    if (!target || target.state === "forgotten")
      return refuse(
        "UNKNOWN_CLAIM",
        `${input.who} holds no claim “${input.forget}”.`,
      );
    const claims = world.knowledge.claims.map((c) =>
      c.id === input.forget ? forget(c) : c,
    );
    return plan({
      command: "learn",
      summary: `${input.who} forgot ${input.forget}`,
      data: { who: input.who, forget: input.forget },
      changes: [
        {
          path: knowledgePath(input.who),
          content: serializeKnowledge(input.who, claims),
        },
      ],
      output: { event: ev, who: input.who, forgot: input.forget },
    });
  }

  if (input.fact === null)
    return refuse("USAGE", "learn needs a fact, or --forget <claimId>.");
  if (!validLine(input.fact))
    return refuse(
      "BAD_TEXT",
      "The fact must be one line of up to 500 characters.",
    );
  let about: Ref = { kind: "event", id: ev };
  // The name learned is the entity's name now; the claim keeps it, so it never unlocks an
  // identity that held the id before or after (review r5 P1).
  let current: string | undefined;
  if (input.name !== null) {
    current = world.entities.get(input.name)?.header.name;
    if (current === undefined)
      return refuse("UNKNOWN_ENTITY", `Nothing has the id “${input.name}”.`);
    about = { kind: "name", id: input.name };
  }
  const named = current === undefined ? undefined : nameStamp(current);
  if (input.from !== null) {
    const teller = world.entities.get(input.from);
    if (!teller)
      return refuse(
        "UNKNOWN_ENTITY",
        `No character or NPC has the id “${input.from}”.`,
      );
    if (!isPerson(teller))
      return refuse(
        "NOT_A_CHARACTER",
        `“${input.from}” is not a character or NPC.`,
      );
    if (input.from === input.who)
      return refuse("USAGE", "Nobody tells themselves.");
  }
  const already = world.knowledge.claims.find(
    (c) =>
      c.state !== "forgotten" &&
      !c.gmOnly &&
      c.asserts === input.fact &&
      (input.name === null ||
        (c.about.kind === "name" &&
          c.about.id === input.name &&
          claimedStamp(c, current) === named)),
  );
  if (already)
    return {
      noop: true,
      output: {
        event: null,
        who: input.who,
        claim: already.id,
        text: already.asserts,
      },
      warnings: [
        {
          code: "ALREADY_KNOWN",
          message: `${input.who} already holds this (${already.id}).`,
        },
      ],
    };
  const claim: Claim = {
    id: claimIdFor(
      input,
      ev,
      about,
      input.from === null ? undefined : world.entities.get(input.from),
    ),
    holder: input.who,
    about,
    mode: input.from === null ? "observed" : "told",
    aware: true,
    state: "active",
    asserts: input.fact,
    source: { kind: "event", ref: ev },
    sourceRevision: ctx.seq,
    at: ctx.seq,
    time: ctx.minute,
    secret: false,
    ...(named === undefined ? {} : { named }),
  };
  const write = knowledgeWrite(world.knowledge, [claim]);
  if ("_tag" in write) return write;
  return plan({
    command: "learn",
    summary: `${input.who} learned${input.from ? ` from ${input.from}` : ""}: ${input.fact}`,
    data: {
      who: input.who,
      claim: claim.id,
      from: input.from,
      name: input.name,
    },
    changes: [write],
    output: {
      event: ev,
      who: input.who,
      claim: claim.id,
      mode: claim.mode,
      text: input.fact,
      from: input.from,
      name: input.name,
    },
  });
}
