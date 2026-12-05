import type { CampaignConfig } from "../campaign/config.ts";
import type { Scalar } from "../entity/entityFile.ts";
import { CONDITION, isManagedKey, validKey } from "../entity/entityFile.ts";
import { type Refusal, refuse, type Warning } from "../errors.ts";
import {
  type Claim,
  claimedStamp,
  claimId,
  eventId,
  forget,
  knowledgePath,
  nameStamp,
  type Ref,
  secretFact,
  serializeKnowledge,
} from "../knowledge/knowledge.ts";
import { toldClaimId } from "../knowledge/telling.ts";
import { PARTY_KEY, parseBondKey } from "../playerView/bonds.ts";
import {
  type EngineState,
  MAX_TOLD,
  MAX_TOLD_LEARNERS,
  type Told,
} from "../state.ts";
import { PROGRESS_KEY, type ProgressClock } from "../story/clocks.ts";
import type { Quest } from "../story/quests.ts";
import { timerOf } from "../time/timers.ts";
import {
  HIDDEN,
  makeLens,
  numericSecret,
  type Protected,
  secretToken,
} from "../views/lens.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";
import { PARTY_WORD } from "./bond.ts";
import { engineOf, type Noop, type Plan, plan, validLine } from "./plan.ts";
import { knowledgeWrite } from "./record.ts";

/** The command that sets a fact's truth unseen: a bond's is bardo bond, any other bardo set. */
const truthCommand = (owner: string, key: string) => {
  const bond = parseBondKey(key);
  if (bond === null) return `bardo set ${owner} ${key}=<the truth> --gm`;
  const toward = bond.toward === PARTY_KEY ? PARTY_WORD : bond.toward;
  return bond.part === "member"
    ? `bardo faction join ${toward} ${owner} --gm`
    : bond.part === "note"
      ? `bardo bond ${owner} ${toward} --note "<the truth>" --gm`
      : `bardo bond ${owner} ${toward} <the truth> --gm`;
};

export interface LearnInput {
  readonly who: string;
  readonly fact: string | null;
  readonly from: string | null;
  readonly name: string | null;
  readonly forget: string | null;
  /** `<entity>:<key>`: they learn the current value of that entity's secret. */
  readonly secret: string | null;
  /** A quest they learn of: a secret quest shows in their views from now on. */
  readonly quest?: string | null;
  /** `<holder>:<condition>`: they learn whether the holder has that condition now. */
  readonly condition?: string | null;
  /**
   * `<entity>:<key>=<value>`: they come to believe the fact holds that value, true or not. Only
   * the GM's misconceptions read the value; the claim is the sentence.
   */
  readonly believes?: string | null;
}

const isPerson = (e: Entity | undefined) =>
  e !== undefined && (e.header.kind === "character" || e.header.kind === "npc");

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
      readonly secret: string | null;
      readonly quest?: string;
      readonly condition?: string;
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
    /** The campaign's quests, for --quest. */
    readonly quests?: readonly Quest[];
    /**
     * The whole campaign as a player view sees it, for --secret: whether the learner's view will
     * show the value. Without it, learn warns only for a value Bardo cannot search for.
     */
    readonly view?: {
      readonly config: CampaignConfig;
      readonly entities: ReadonlyMap<string, Entity>;
      readonly retired: readonly Protected[];
    };
    /** The progress clocks, for --secret <clock>:progress. */
    readonly clocks?: readonly ProgressClock[];
    /** For --condition: whether the learner believes the holder has it now (conditionBelief). */
    readonly believes?: (holder: string, condition: string) => boolean;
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
    if (
      input.fact !== null ||
      input.from !== null ||
      input.name !== null ||
      input.secret !== null ||
      (input.quest ?? null) !== null ||
      (input.condition ?? null) !== null ||
      (input.believes ?? null) !== null
    )
      return refuse(
        "USAGE",
        "--forget takes no fact, --from, --name, --secret, --quest, --condition or --believes.",
      );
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
  let current: string | undefined;
  let valued: string | undefined;
  let secretValue: Scalar | undefined;
  if (input.secret !== null) {
    if (input.name !== null)
      return refuse("USAGE", "Learn a name or a secret, not both at once.");
    const at = input.secret.indexOf(":");
    const owner = input.secret.slice(0, at);
    const key = input.secret.slice(at + 1).toLowerCase();
    if (at < 1 || key === "")
      return refuse("USAGE", "--secret takes <entity>:<key>.");
    // a public progress clock's value is a fact of the clock (<clock>:progress); a GM clock is
    // no player view's, and nobody learns it. progress is a key no entity holds, so it reaches
    // the clock even where an older campaign's entity shares the clock's id (review m11 P2-4)
    const clock =
      key === PROGRESS_KEY
        ? (world.clocks ?? []).find((c) => c.id === owner && c.gm !== true)
        : undefined;
    const header =
      clock === undefined ? world.entities.get(owner)?.header : undefined;
    if (header === undefined && clock === undefined)
      return refuse("UNKNOWN_ENTITY", `Nothing has the id “${owner}”.`);
    const value =
      header !== undefined && Object.hasOwn(header.secret, key)
        ? header.secret[key]
        : undefined;
    // An open fact is learned the same way: being told of it, after a change it did not see.
    const open =
      clock !== undefined
        ? clock.value
        : value === undefined && header && Object.hasOwn(header.facts, key)
          ? header.facts[key]
          : undefined;
    const known = value ?? open;
    if (known === undefined)
      return refuse("UNKNOWN_SECRET", `“${owner}” has no secret “${key}”.`);
    about = { kind: "fact", id: secretFact(owner, key) };
    valued = nameStamp(String(known));
    secretValue = value;
  }
  let believed: string | undefined;
  let believing: { owner: string; key: string } | null = null;
  const believes = input.believes ?? null;
  if (believes !== null) {
    if (
      input.name !== null ||
      input.secret !== null ||
      (input.quest ?? null) !== null ||
      (input.condition ?? null) !== null
    )
      return refuse(
        "USAGE",
        "--believes takes no --name, --secret, --quest or --condition.",
      );
    const m = /^([^:=]+):([^=]+)=(.+)$/.exec(believes);
    const owner = m?.[1]?.trim() ?? "";
    const key = m?.[2]?.trim().toLowerCase() ?? "";
    const value = m?.[3]?.trim() ?? "";
    if (!m || owner === "" || key === "" || value === "")
      return refuse(
        "USAGE",
        "--believes takes <entity>:<key>=<value>, such as vask:loyalty=loyal.",
      );
    // no entity holds a key Bardo manages, so no truth stands behind such a belief and no
    // command could set one: refused from the key alone (review m11-fixes-1 P3-6)
    if (isManagedKey(key) && parseBondKey(key) === null)
      return refuse(
        "USAGE",
        key.split(".")[0] === PROGRESS_KEY
          ? `“${key}” is reserved for Bardo and cannot be a fact, so no one can believe it: a progress clock's value moves only by its ticks, and a belief about it would have no truth to stand against.`
          : `“${key}” is reserved for Bardo and cannot be a fact, so no one can believe it.`,
        key.split(".")[0] === PROGRESS_KEY
          ? `Teach the true value with bardo learn <who> "…" --secret ${owner}:progress, or record the rumour with a plain bardo learn.`
          : `Use a fact of your own: --believes ${owner}:fate=${value}, with the truth bardo set ${owner} fate=<the truth> --gm, or a plain bardo learn.`,
      );
    // the tip names bardo set, which takes only a valid fact name (review m11-fixes-2 P3-C)
    if (!validKey(key))
      return refuse(
        "USAGE",
        `“${key}” is not a valid fact name: a fact name starts with a letter and holds lowercase letters, digits, _, . or -.`,
      );
    if (!world.entities.has(owner))
      return refuse("UNKNOWN_ENTITY", `Nothing has the id “${owner}”.`);
    about = { kind: "fact", id: secretFact(owner, key) };
    believed = nameStamp(value);
    believing = { owner, key };
  }
  const condText = input.condition ?? null;
  let told: { holder: string; name: string; held: boolean } | null = null;
  if (condText !== null) {
    if (
      input.name !== null ||
      input.secret !== null ||
      (input.quest ?? null) !== null
    )
      return refuse(
        "USAGE",
        "Learn of a condition, a quest, a name or a secret, one at a time.",
      );
    const at = condText.indexOf(":");
    const owner = condText.slice(0, at);
    const name = condText
      .slice(at + 1)
      .trim()
      .toLowerCase();
    if (at < 1 || !CONDITION.test(name))
      return refuse(
        "USAGE",
        "--condition takes <holder>:<condition>, such as hollis:poisoned.",
      );
    const header = world.entities.get(owner)?.header;
    if (header === undefined)
      return refuse("UNKNOWN_ENTITY", `Nothing has the id “${owner}”.`);
    told = {
      holder: header.id,
      name,
      held: header.conditions.includes(name),
    };
  }
  const quest = input.quest ?? null;
  if (quest !== null) {
    if (input.name !== null || input.secret !== null)
      return refuse(
        "USAGE",
        "Learn of a quest, a name or a secret, one at a time.",
      );
    const q = (world.quests ?? []).find((x) => x.id === quest);
    if (!q) return refuse("UNKNOWN_QUEST", `No quest has the id “${quest}”.`);
    if (q.kind !== "secret")
      return refuse(
        "QUEST_NOT_SECRET",
        `Quest ${q.id} is a ${q.kind} quest: ${q.kind === "personal" ? "it shows to its owner alone" : "every player view shows it already"}, so learning of it changes nothing.`,
        "Use --quest for a secret quest; for anything else, learn the fact itself.",
      );
    if (holder.header.kind !== "character")
      return refuse(
        "NOT_A_CHARACTER",
        `“${input.who}” is an NPC: only a player character learns of a quest, since a secret quest shows in the player views of those who learned of it.`,
      );
    about = { kind: "quest", id: quest };
  }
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
          claimedStamp(c, current) === named)) &&
      (valued === undefined ||
        (c.about.kind === "fact" &&
          c.about.id === about.id &&
          c.valued === valued)) &&
      (believed === undefined ||
        (c.about.kind === "fact" &&
          c.about.id === about.id &&
          c.believed === believed)) &&
      (quest === null || (c.about.kind === "quest" && c.about.id === quest)),
  );
  // a condition told again is news when they believe otherwise of it now
  const stale =
    told !== null &&
    (world.believes?.(told.holder, told.name) ?? !told.held) !== told.held;
  if (already && !stale)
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
  // the same sentence told again of a condition they believe otherwise of: the claim they hold
  // stays one claim, and the event teaches the condition (review m9-fixes-2 P3)
  const claim: Claim = already ?? {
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
    ...(valued === undefined ? {} : { valued }),
    ...(believed === undefined ? {} : { believed }),
  };
  const write = already ? null : knowledgeWrite(world.knowledge, [claim]);
  if (write !== null && "_tag" in write) return write;
  const engine = told === null ? null : toldState(ctx, told, input.who);
  if (engine !== null && "_tag" in engine) return engine;
  const warnings: Warning[] =
    secretValue !== undefined &&
    stillHidden(
      secretValue,
      input.who,
      [...world.knowledge.claims, claim],
      world.view,
    )
      ? [
          {
            code: "SECRET_STILL_HIDDEN",
            message: `Player views still show this secret as ${HIDDEN}: Bardo cannot search for this value, or another entity keeps the same words secret (now or earlier). Tell it to the player only after they can see it.`,
          },
        ]
      : [];
  // the same tip on every belief, whatever the truth holds: the reply never tells whether the
  // entity has a fact there (check --gm and scene --gm --as do)
  if (believing)
    warnings.push({
      code: "BELIEF_TIP",
      message: `For a lie, the truth must be set too: ${truthCommand(believing.owner, believing.key)}. bardo check --gm warns BELIEF_WITHOUT_TRUTH for a belief with no truth to hold it against, and bardo scene --gm --as <who> lists misconceptions.`,
    });
  return plan({
    command: "learn",
    summary: `${input.who} learned${input.from ? ` from ${input.from}` : ""}: ${input.fact}`,
    data: {
      who: input.who,
      claim: claim.id,
      from: input.from,
      name: input.name,
      secret: input.secret,
      ...(quest === null ? {} : { quest }),
      ...(told === null ? {} : { condition: told }),
    },
    changes: write === null ? [] : [write],
    ...(engine ?? {}),
    warnings,
    output: {
      event: ev,
      who: input.who,
      claim: claim.id,
      mode: claim.mode,
      text: input.fact,
      from: input.from,
      name: input.name,
      secret: input.secret,
      ...(quest === null ? {} : { quest }),
      ...(condText === null ? {} : { condition: condText }),
    },
  });
}

/**
 * The engine after learn --condition: the learner leaves any time they were told of it before,
 * and is told the time it has left when the truth's has one (state.ts Told). Nothing when that
 * changes nothing; a refusal when the told times are full, so none is ever dropped.
 */
function toldState(
  ctx: CommitContext,
  told: {
    readonly holder: string;
    readonly name: string;
    readonly held: boolean;
  },
  who: string,
): { state?: EngineState } | Refusal {
  const engine = engineOf(ctx);
  const same = (t: Told) =>
    t.holder === told.holder && t.condition === told.name;
  const timer = told.held
    ? timerOf(engine.timers, told.holder, told.name)
    : null;
  const end =
    timer === null
      ? null
      : timer.round !== undefined
        ? { round: timer.round }
        : { minute: timer.minute };
  const sameEnd = (t: Told) =>
    end !== null &&
    (end.round !== undefined ? t.round === end.round : t.minute === end.minute);
  const before = engine.told ?? [];
  const left = before
    .map((t) =>
      same(t) ? { ...t, learners: t.learners.filter((l) => l !== who) } : t,
    )
    .filter((t) => t.learners.length > 0);
  const at = left.findIndex((t) => same(t) && sameEnd(t));
  const full = (what: string) =>
    refuse(
      "TOO_LARGE",
      `${what} Nothing was changed.`,
      `Tell them without --condition (bardo learn ${who} "<sentence>"), or once a told time has run out.`,
    );
  if (
    end !== null &&
    at >= 0 &&
    (left[at]?.learners.length ?? 0) >= MAX_TOLD_LEARNERS
  )
    return full(
      `At most ${MAX_TOLD_LEARNERS} characters can hold the time learn --condition told them of one condition (${told.holder}:${told.name}).`,
    );
  if (end !== null && at < 0 && left.length >= MAX_TOLD)
    return full(
      `At most ${MAX_TOLD} times told by learn --condition are kept at once.`,
    );
  const next: Told[] =
    end === null
      ? left
      : at >= 0
        ? left.map((t, i) =>
            i === at ? { ...t, learners: [...t.learners, who].sort() } : t,
          )
        : [
            ...left,
            {
              holder: told.holder,
              condition: told.name,
              learners: [who],
              ...end,
            },
          ];
  return JSON.stringify(next) === JSON.stringify(before)
    ? {}
    : { state: { ...engine, told: next } };
}

/** Whether a party learner's view would still hide the secret value it just learned. */
function stillHidden(
  value: Scalar,
  who: string,
  claims: readonly Claim[],
  view: Parameters<typeof decideLearn>[1]["view"],
): boolean {
  if (view !== undefined && !view.config.party.includes(who)) return false;
  const token = secretToken(value);
  // a number is never hidden by its value, so a learned one already shows (issue #67)
  if (token === null) return !numericSecret(value);
  if (view === undefined) return false;
  return makeLens({ kind: "character", id: who }, { ...view, claims })
    .redact(token)
    .includes(HIDDEN);
}
