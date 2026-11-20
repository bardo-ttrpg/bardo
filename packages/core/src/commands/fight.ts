// bardo fight [start|turn|join|leave|end] — a generic fight tracker (fight/tracker.ts).
//
//   fight start <ids...> [--order a,b,c | --initiative <expr>]
//                        one fight at a time (FIGHT_ACTIVE); --initiative rolls for each
//                        combatant (logged with the reason "initiative"), high to low
//   fight turn [--note]  the next combatant still in the fight; counts rounds
//   fight join <id> [--after <id>] / fight leave <id> [--reason]
//   fight end [--note]   clears the fight and tallies the checks rolled during it
//
// Every fight event's witnesses are its combatants. Bardo applies no damage: the rules give
// the numbers, and the agent applies them with bardo counter and bardo condition.
import type { CampaignConfig } from "../campaign/config.ts";
import { canonicalExpr, parseExpr, rollExpr, statNames } from "../dice/expr.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import { type Tally, tally, tallyText } from "../fight/tally.ts";
import {
  currentOf,
  inFight,
  joinFight,
  leaveFight,
  MAX_COMBATANTS,
  nextTurn,
} from "../fight/tracker.ts";
import type { Rng } from "../rng.ts";
import type { Combatant, EngineState, Fight } from "../state.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { HIDDEN, type Lens, redactKeys } from "../views/lens.ts";
import { standingAt } from "../world/whereabouts.ts";
import type { CommitContext, Entity } from "../world.ts";
import {
  engineOf,
  type Plan,
  plan,
  type RollDraft,
  validLine,
} from "./plan.ts";
import { partyPlace } from "./record.ts";
import { addsSecretStat, rollIdFor, statsOf } from "./roll.ts";

export interface FightWorld {
  readonly config: CampaignConfig;
  readonly entities: ReadonlyMap<string, Entity>;
  // Routines put NPCs where they are now (world/whereabouts.ts).
  readonly calendar?: CalendarDef | null;
  // How a refusal names people (the party view); the GM's names without one.
  readonly display?: (id: string) => { readonly name: string };
}

const nameOf = (w: FightWorld, id: string) =>
  w.entities.get(id)?.header.name ?? id;

function person(w: FightWorld, id: string): Entity | Refusal {
  const e = w.entities.get(id);
  if (!e)
    return refuse("UNKNOWN_ENTITY", `No character or NPC has the id “${id}”.`);
  if (e.header.kind !== "character" && e.header.kind !== "npc")
    return refuse("NOT_A_CHARACTER", `“${id}” is not a character or NPC.`);
  return e;
}

const running = (engine: EngineState): Fight | Refusal =>
  engine.fight ??
  refuse("NO_FIGHT", undefined, "Start one with bardo fight start <ids...>.");

const noteRefusal = (note: string | null, flag = "--note") =>
  note !== null && !validLine(note, 200)
    ? refuse("BAD_TEXT", `${flag} must be one line of up to 200 characters.`)
    : null;

/** What a fight command reports about the fight. */
export function fightStatus(f: Fight) {
  const cur = currentOf(f);
  return {
    round: f.round,
    turns: f.turns,
    current: cur?.id ?? null,
    order: f.order.map((c) => ({
      id: c.id,
      init: c.init,
      in: c.left === null,
      ...(c.left ? { reason: c.left.reason } : {}),
      // Whether the initiative used a secret stat: views hide `init` then (review m2 r3 F1).
      secretInit: c.secretInit === true,
    })),
  };
}
export type FightStatus = ReturnType<typeof fightStatus>;

/** An initiative roll: its roller is always the combatant who rolled it. */
export type InitiativeRoll = RollDraft & { readonly who: string };

/** What a fight command reports: the fight's status, and what the action adds to it. */
export type FightOutput = FightStatus &
  (
    | { readonly action: "status" }
    | { readonly action: "start"; readonly rolls: readonly InitiativeRoll[] }
    | { readonly action: "turn"; readonly note: string | null }
    | { readonly action: "join"; readonly id: string }
    | {
        readonly action: "leave";
        readonly id: string;
        readonly reason: string | null;
      }
    | {
        readonly action: "end";
        readonly tally: Tally;
        readonly tallyText: string;
        readonly note: string | null;
      }
  );

/** The fact or counter keys of an entity that are also under its secret: (secret stats). */
export const secretStats = (e: Entity | null | undefined): string[] =>
  e
    ? Object.keys(e.header.secret).filter(
        (k) => typeof (e.header.facts[k] ?? e.header.counters[k]) === "number",
      )
    : [];

/**
 * A fight as the view may see it: combatants named as the view knows them, and the initiative
 * of anyone with a secret stat hidden (it may have been rolled with it). It is hidden when the
 * fight recorded that the roll used a secret stat (the provenance written at fight start, review
 * m2 r3 F1), or when the combatant has a secret stat now.
 */
export function fightView(
  lens: Lens,
  entities: ReadonlyMap<string, Entity>,
  o: FightOutput,
) {
  const recorded = new Set(
    o.order.filter((c) => c.secretInit).map((c) => c.id),
  );
  const secretInit = (id: string) =>
    lens.kind !== "gm" &&
    (recorded.has(id) || secretStats(entities.get(id)).length > 0);
  return {
    action: o.action,
    round: o.round,
    turns: o.turns,
    current: o.current === null ? null : lens.display(o.current),
    order: o.order.map(({ secretInit: _s, ...c }) => ({
      ...c,
      ...lens.display(c.id),
      id: lens.display(c.id).id,
      init: c.init !== null && secretInit(c.id) ? HIDDEN : c.init,
    })),
    ...("id" in o ? { who: lens.display(o.id) } : {}),
    ...("rolls" in o
      ? {
          rolls: o.rolls.map((r) => ({
            id: r.id,
            who: lens.display(r.who),
            expr: r.expr,
            total:
              lens.kind !== "gm" && (r.secretStat === true || secretInit(r.who))
                ? HIDDEN
                : r.total,
          })),
        }
      : {}),
    ...("tallyText" in o ? { tallyText: o.tallyText } : {}),
    ...("note" in o ? { note: o.note } : {}),
    // Band labels come from the campaign's rules: the tally's keys are redacted explicitly.
    ...("tally" in o
      ? { tally: { ...o.tally, bands: redactKeys(lens, o.tally.bands) } }
      : {}),
  };
}
export type FightView = ReturnType<typeof fightView>;

export function decideFightStart(
  input: {
    readonly ids: readonly string[];
    readonly order: readonly string[] | null;
    readonly initiative: string | null;
    // Start it although a combatant is not here (story fiat); needs a reason.
    readonly force?: boolean;
    readonly reason?: string | null;
  },
  world: FightWorld,
  ctx: CommitContext,
  rng: Rng,
): Plan<FightOutput> | Refusal {
  const engine = engineOf(ctx);
  if (engine.fight)
    return refuse(
      "FIGHT_ACTIVE",
      `A fight started at event ${engine.fight.started} is still running.`,
      "End it with bardo fight end, or bring newcomers in with bardo fight join.",
    );
  const ids = [...new Set(input.ids)];
  if (ids.length === 0) return refuse("USAGE", "Name the combatants.");
  if (ids.length > MAX_COMBATANTS)
    return refuse("USAGE", `At most ${MAX_COMBATANTS} combatants.`);
  const people: Entity[] = [];
  for (const id of ids) {
    const p = person(world, id);
    if (isRefusal(p)) return p;
    people.push(p);
  }
  if (input.order !== null && input.initiative !== null)
    return refuse("USAGE", "Give --order or --initiative, not both.");
  const force = input.force === true;
  const reason = input.reason ?? null;
  if (force && reason === null)
    return refuse(
      "REASON_REQUIRED",
      'fight start --force skips the presence check, so it needs --reason "<why>".',
    );
  if (reason !== null && !validLine(reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  // Everyone in a fight stands at one place: the party's when it stands together, else the
  // first combatant's. Routines decide where NPCs are now (an NPC that is elsewhere by its
  // routine is not here).
  if (!force) {
    const standing = standingAt(
      world.entities,
      world.calendar ?? null,
      engine.clock,
    );
    const placeOf = (id: string) => standing.get(id)?.header.at ?? null;
    const party = partyPlace(world.config, standing);
    const here =
      party !== null && ids.some((id) => world.config.party.includes(id))
        ? party
        : placeOf(ids[0] as string);
    const away = ids.filter((id) => here === null || placeOf(id) !== here);
    if (away.length) {
      const show =
        world.display ?? ((id: string) => ({ name: nameOf(world, id) }));
      return refuse(
        "NOT_HERE",
        `${away.map((id) => show(id).name).join(", ")} ${away.length === 1 ? "is" : "are"} not here.`,
        'Move them first, or fight start --force --reason "<why>" for story fiat.',
      );
    }
  }
  let ordered: Combatant[] = ids.map((id) => ({ id, init: null, left: null }));
  // Combatants whose initiative adds a secret stat: the summary leaves their total out.
  let secretInit = new Set<string>();
  const rolls: InitiativeRoll[] = [];
  if (input.order !== null) {
    const order = [...new Set(input.order)];
    if (order.length !== ids.length || order.some((id) => !ids.includes(id)))
      return refuse(
        "USAGE",
        "--order must list exactly the combatants, each once.",
      );
    ordered = order.map((id) => ({ id, init: null, left: null }));
  } else if (input.initiative !== null) {
    const parsed = parseExpr(input.initiative);
    if (!parsed.ok)
      return refuse(
        "BAD_DICE",
        "--initiative is not a valid dice expression (for example d20+AGI).",
      );
    const names = statNames(parsed.expr);
    secretInit = new Set(
      people.filter((p) => addsSecretStat(names, p)).map((p) => p.header.id),
    );
    const totals: number[] = [];
    for (const [n, p] of people.entries()) {
      const stats = statsOf(names, p);
      if (isRefusal(stats)) return stats;
      const r = rollExpr(rng, parsed.expr, stats);
      if (!Number.isSafeInteger(r.total))
        return refuse("BAD_DICE", "The total is too large to record.");
      totals.push(r.total);
      rolls.push({
        id: rollIdFor(ctx.seq, n),
        expr: canonicalExpr(parsed.expr),
        who: p.header.id,
        reason: "initiative",
        check: null,
        terms: r.terms,
        total: r.total,
        secretStat: secretInit.has(p.header.id),
      });
    }
    // High to low; a tie keeps the order the combatants were named in.
    ordered = ids
      .map((id, i) => ({ id, init: totals[i] as number, left: null, i }))
      .sort((a, b) => b.init - a.init || a.i - b.i)
      .map(({ id, init }) => ({
        id,
        init,
        left: null,
        ...(secretInit.has(id) ? { secretInit: true as const } : {}),
      }));
  }
  const fight: Fight = {
    started: ctx.seq,
    startedAt: engine.clock,
    round: 1,
    current: 0,
    turns: 0,
    order: ordered,
  };
  const warnings: Warning[] = [];
  const combat = world.config.combat ?? null;
  if (combat === "none")
    warnings.push({
      code: "NO_COMBAT_RULES",
      message:
        'This campaign has no combat rules ("combat": "none"). Agree with the player how each exchange is resolved; Bardo only tracks the turns.',
    });
  else if (combat === null)
    warnings.push({
      code: "COMBAT_RULES_UNSET",
      message:
        'bardo.json does not say how fights are resolved ("combat": null). Ask the player, then set "combat" to a rule id or "none".',
    });
  const first = ordered[0]?.id as string;
  return plan({
    command: "fight",
    summary: `${force ? `[forced: ${reason}] ` : ""}Fight started: ${ordered.map((c) => `${nameOf(world, c.id)}${c.init === null || secretInit.has(c.id) ? "" : ` (${c.init})`}`).join(", ")}. Round 1: ${nameOf(world, first)}'s turn`,
    data: {
      action: "start",
      combatants: ordered.map((c) => c.id),
      initiative: input.initiative,
      witnesses: ordered.map((c) => c.id),
      ...(force ? { forced: true, reason } : {}),
    },
    rolls,
    state: { ...engine, fight },
    output: { action: "start", ...fightStatus(fight), rolls },
    warnings,
  });
}

export function decideFightTurn(
  input: { readonly note: string | null },
  world: FightWorld,
  ctx: CommitContext,
): Plan<FightOutput> | Refusal {
  const engine = engineOf(ctx);
  const f = running(engine);
  if (isRefusal(f)) return f;
  const bad = noteRefusal(input.note);
  if (bad) return bad;
  const next = nextTurn(f);
  if (!next)
    return refuse(
      "NOT_IN_FIGHT",
      "No one is left in the fight.",
      "End it with bardo fight end, or bring someone in with bardo fight join.",
    );
  const who = (currentOf(next) as Combatant).id;
  return plan({
    command: "fight",
    summary: `Round ${next.round}: ${nameOf(world, who)}'s turn${input.note ? ` (${input.note})` : ""}`,
    data: {
      action: "turn",
      round: next.round,
      who,
      note: input.note,
      witnesses: inFight(next).map((c) => c.id),
    },
    state: { ...engine, fight: next },
    output: { action: "turn", ...fightStatus(next), note: input.note },
  });
}

export function decideFightJoin(
  input: { readonly id: string; readonly after: string | null },
  world: FightWorld,
  ctx: CommitContext,
): Plan<FightOutput> | Refusal {
  const engine = engineOf(ctx);
  const f = running(engine);
  if (isRefusal(f)) return f;
  const p = person(world, input.id);
  if (isRefusal(p)) return p;
  if (inFight(f).some((c) => c.id === input.id))
    return refuse(
      "ALREADY_IN_FIGHT",
      `${nameOf(world, input.id)} is already in the fight.`,
    );
  if (input.after !== null && !inFight(f).some((c) => c.id === input.after))
    return refuse(
      "NOT_IN_FIGHT",
      `--after names someone who is not in the fight.`,
    );
  if (
    f.order.length >= MAX_COMBATANTS &&
    !f.order.some((c) => c.id === input.id)
  )
    return refuse("USAGE", `At most ${MAX_COMBATANTS} combatants.`);
  const next = joinFight(f, input.id, input.after);
  return plan({
    command: "fight",
    summary: `${nameOf(world, input.id)} joined the fight${input.after ? ` after ${nameOf(world, input.after)}` : ""}`,
    data: {
      action: "join",
      id: input.id,
      after: input.after,
      witnesses: inFight(next).map((c) => c.id),
    },
    state: { ...engine, fight: next },
    output: { action: "join", id: input.id, ...fightStatus(next) },
  });
}

export function decideFightLeave(
  input: { readonly id: string; readonly reason: string | null },
  world: FightWorld,
  ctx: CommitContext,
): Plan<FightOutput> | Refusal {
  const engine = engineOf(ctx);
  const f = running(engine);
  if (isRefusal(f)) return f;
  const bad = noteRefusal(input.reason, "--reason");
  if (bad) return bad;
  if (!inFight(f).some((c) => c.id === input.id))
    return refuse("NOT_IN_FIGHT", `“${input.id}” is not in the fight.`);
  const next = leaveFight(f, input.id, input.reason);
  return plan({
    command: "fight",
    summary: `${nameOf(world, input.id)} left the fight${input.reason ? ` (${input.reason})` : ""}`,
    data: {
      action: "leave",
      id: input.id,
      reason: input.reason,
      witnesses: inFight(f).map((c) => c.id),
    },
    state: { ...engine, fight: next },
    output: {
      action: "leave",
      id: input.id,
      reason: input.reason,
      ...fightStatus(next),
    },
  });
}

/** A roll from the dice log, for the end-of-fight tally. */
export interface FightRoll {
  readonly seq: number;
  readonly check: string | null;
  readonly band?: string | null;
  readonly voided: boolean;
}

export function decideFightEnd(
  input: { readonly note: string | null; readonly rolls: readonly FightRoll[] },
  _world: FightWorld,
  ctx: CommitContext,
): Plan<FightOutput> | Refusal {
  const engine = engineOf(ctx);
  const f = running(engine);
  if (isRefusal(f)) return f;
  const bad = noteRefusal(input.note);
  if (bad) return bad;
  const t = tally(
    input.rolls.filter(
      (r) => r.seq > f.started && r.check !== null && !r.voided,
    ),
  );
  return plan({
    command: "fight",
    summary: `Fight ended after ${f.round} round(s), ${f.turns} turn(s); ${tallyText(t)}${input.note ? ` (${input.note})` : ""}`,
    data: {
      action: "end",
      rounds: f.round,
      turns: f.turns,
      tally: t,
      note: input.note,
      witnesses: f.order.map((c) => c.id),
    },
    state: { ...engine, fight: null },
    output: {
      action: "end",
      ...fightStatus(f),
      tally: t,
      tallyText: tallyText(t),
      note: input.note,
    },
  });
}
