import {
  type CampaignConfig,
  combatChoice,
  combatSettings,
  parseDefeat,
  roundSeconds,
  serializeConfig,
} from "../campaign/config.ts";
import { canonicalExpr, parseExpr, rollExpr, statNames } from "../dice/expr.ts";
import { isRefusal, type Refusal, refuse, type Warning } from "../errors.ts";
import { dueOutOfFight } from "../fight/roundsHolder.ts";
import {
  aggregateDamage,
  type FightCheck,
  fightEndText,
  type Hit,
  hitsSeen,
  sawCheck,
  type Tally,
  tally,
  tallyText,
} from "../fight/tally.ts";
import {
  currentOf,
  DEFEATED,
  inFight,
  joinFight,
  leaveFight,
  MAX_COMBATANTS,
  nextTurn,
  oneSideLeft,
  standingSide,
} from "../fight/tracker.ts";
import type { ViewCount } from "../fight/viewCount.ts";
import { elementAt, isRecord } from "../guards.ts";
import { type EventLine, undoneSeqs } from "../log/events.ts";
import { rollPerceives } from "../log/perceived.ts";
import type { Rng } from "../rng.ts";
import { simData, simRecord, simStateOf } from "../sim/output.ts";
import type { SimRun, SimWorld } from "../sim/tick.ts";
import {
  type Combatant,
  type EngineState,
  type Fight,
  MAX_CLOCK_MINUTES,
} from "../state.ts";
import type { Ticked } from "../story/clocks.ts";
import { type CalendarDef, minutesPerDay } from "../time/calendar.ts";
import { formatDuration } from "../time/duration.ts";
import { type Fired, passTime } from "../time/schedule.ts";
import {
  type EndedSeen,
  endedData,
  endedSummary,
  endedView,
  endedWitnessed,
  endsBy,
  endTimed,
  entitiesAfter,
  metOnArrival,
} from "../time/timers.ts";
import { HIDDEN, type Lens, redactKeys } from "../views/lens.ts";
import { fightPerceivers, placeOf } from "../world/perception.ts";
import { routineWhere, standingAt } from "../world/whereabouts.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";
import type { AppliedEffect } from "./effects.ts";
import {
  engineOf,
  type FileWrite,
  type Noop,
  type Plan,
  plan,
  type RollDraft,
  validLine,
} from "./plan.ts";
import { partyPlace } from "./record.ts";
import { addsSecretStat, rollIdFor, statsOf } from "./stats.ts";
import { type FiredView, firedData, firedView, passedData } from "./time.ts";

/**
 * Refuses a combatant the campaign's defeat rule already takes out, or one marked defeated: the
 * rule "takes a combatant out of the fight the moment it is met", so one may not start or join
 * already met (#76).
 */
function notDefeated(world: FightWorld, p: Entity): Refusal | null {
  const rule = combatSettings(world.config).defeat;
  const value = rule === null ? undefined : p.header.counters[rule.counter];
  const met =
    rule !== null && typeof value === "number" && value <= rule.atMost;
  if (!met && !p.header.conditions.includes(DEFEATED)) return null;
  return refuse(
    "ALREADY_DEFEATED",
    met && rule !== null
      ? `${nameOf(world, p.header.id)} is already defeated (they meet the defeat rule ${rule.counter}<=${rule.atMost}).`
      : `${nameOf(world, p.header.id)} is marked ${DEFEATED}.`,
    met && rule !== null
      ? `Raise ${rule.counter} first (bardo counter), or leave them out.`
      : `Remove the condition first (bardo condition ${p.header.id} remove ${DEFEATED}), or leave them out.`,
  );
}

export interface FightWorld {
  readonly config: CampaignConfig;
  readonly entities: ReadonlyMap<string, Entity>;
  readonly calendar?: CalendarDef | null;
  readonly display?: (id: string) => { readonly name: string };
  /** For a round that moves the clock: what fires on the way is learned and written down. */
  readonly knowledge?: (holder: string) => Knowledge;
  readonly session?: string | null;
  /** The world's ticks (module simulation), for a round that crosses a day; absent when it is off. */
  readonly sim?: SimWorld | null;
}

export const MAX_FIGHT_SIDES = 8;
const SIDE = /^[a-z][a-z0-9_-]{0,31}$/;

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

export function fightStatus(f: Fight) {
  const cur = currentOf(f);
  const standing = standingSide(f);
  return {
    round: f.round,
    turns: f.turns,
    current: cur?.id ?? null,
    order: f.order.map((c) => ({
      id: c.id,
      init: c.init,
      in: c.left === null,
      ...(c.left ? { reason: c.left.reason } : {}),
      secretInit: c.secretInit === true,
      ...(c.side ? { side: c.side } : {}),
    })),
    ...(standing === null ? {} : { standing }),
  };
}
export type FightStatus = ReturnType<typeof fightStatus>;

/** An initiative roll: its roller is always the combatant who rolled it. */
export type InitiativeRoll = RollDraft & { readonly who: string };

export type FightOutput = FightStatus &
  (
    | { readonly action: "status" }
    | { readonly action: "start"; readonly rolls: readonly InitiativeRoll[] }
    | {
        readonly action: "turn";
        readonly note: string | null;
        /** The clock minutes the new round added (combat.round), when it added any. */
        readonly minutes?: number;
        readonly fired?: readonly Fired[];
        readonly ended?: readonly EndedSeen[];
      }
    | { readonly action: "join"; readonly id: string }
    | {
        readonly action: "leave";
        readonly id: string;
        readonly reason: string | null;
        readonly ended?: readonly EndedSeen[];
      }
    | {
        readonly action: "end";
        /** Every check of the fight: the GM's tally. */
        readonly tally: Tally;
        readonly tallyText: string;
        readonly note: string | null;
        /** Each check rolled in the fight, and who saw it: each view tallies those it saw. */
        readonly checks: readonly FightCheck[];
        /** Each counter decrease a check's effects made in the fight, by whom on whom. */
        readonly hits?: readonly Hit[];
        readonly ended?: readonly EndedSeen[];
      }
  );

/** The damage a fight's end shows the view, only when there is some it may see. */
const damageField = (o: FightOutput, lens: Lens) => {
  const d = "hits" in o && o.hits ? damageOf(o.hits, lens) : [];
  return d.length ? { damage: d } : {};
};

const viewersOf = (lens: Lens) => (lens.kind === "gm" ? null : lens.viewers);

/**
 * Per combatant, what the checks' effects took from others and what they lost, by counter, of
 * the checks the view saw (sawCheck); a player view leaves secret counters out.
 */
export function damageOf(hits: readonly Hit[], lens: Lens) {
  const viewers = viewersOf(lens);
  const { shown, tookOnly } = hitsSeen(hits, viewers);
  return aggregateDamage(shown, (id) => lens.display(id), tookOnly).map(
    (d) => ({
      ...d,
      dealt: redactKeys(lens, d.dealt),
      taken: redactKeys(lens, d.taken),
    }),
  );
}
export type Damage = ReturnType<typeof damageOf>;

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
  /** Whether the view knew of a condition just before this event, for the ones that ended. */
  knew?: (holder: string, condition: string) => boolean,
  /** A player view's count of the fight, as it was shown it (fight/viewCount.ts); the truth when null. */
  count: ViewCount | null = null,
  /** Whether the view saw this combatant go out of the fight (sight/perceive.ts sawGoOut); absent: yes. */
  sawOut: (id: string) => boolean = () => true,
) {
  const recorded = new Set(
    o.order.filter((c) => c.secretInit).map((c) => c.id),
  );
  const secretInit = (id: string) =>
    lens.kind !== "gm" &&
    (recorded.has(id) || secretStats(entities.get(id)).length > 0);
  const counted = lens.kind === "gm" || count === null ? o : count;
  return {
    action: o.action,
    round: counted.round,
    turns: counted.turns,
    current: o.current === null ? null : lens.display(o.current),
    order: o.order.map(({ secretInit: _s, ...seen }) => {
      // one the view did not see go reads as it last saw them: still in the fight
      const { reason: _gone, ...still } = seen;
      const c =
        lens.kind !== "gm" && !seen.in && !sawOut(seen.id)
          ? { ...still, in: true }
          : seen;
      // why someone outside the party left is the GM's note, unless Bardo's own defeat took them
      // out (review m10-fixes-6)
      const { reason: _why, ...open } = c;
      const note =
        "reason" in c && typeof c.reason === "string" && c.reason !== DEFEATED;
      return {
        ...(lens.kind === "gm" || lens.party.includes(c.id) || !note
          ? c
          : open),
        ...lens.display(c.id),
        id: lens.display(c.id).id,
        init: c.init !== null && secretInit(c.id) ? HIDDEN : c.init,
      };
    }),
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
    ...("checks" in o
      ? { tallyText: tallyText(viewTally(o.checks, lens)) }
      : {}),
    ...("note" in o ? { note: o.note } : {}),
    ...(o.standing === undefined ? {} : { standing: o.standing }),
    ...("minutes" in o && o.minutes !== undefined
      ? { minutes: o.minutes }
      : {}),
    ...shownFired(o, lens),
    ...shownEnded(o, lens, knew),
    ...damageField(o, lens),
    ...("checks" in o
      ? (() => {
          const t = viewTally(o.checks, lens);
          return { tally: { ...t, bands: redactKeys(lens, t.bands) } };
        })()
      : {}),
  };
}
export type FightView = ReturnType<typeof fightView>;

/** What fired with a new round, only when the view saw something fire. */
const shownFired = (o: FightOutput, lens: Lens): Partial<FiredView> => {
  if (!("fired" in o) || !o.fired?.length) return {};
  const v = firedView(lens, o.fired);
  return v.fired.length ? v : {};
};

/** The tally of the checks of a fight that the view saw (sawCheck). */
const viewTally = (checks: readonly FightCheck[], lens: Lens) =>
  tally(checks.filter((c) => sawCheck(c, viewersOf(lens))));

const shownEnded = (
  o: FightOutput,
  lens: Lens,
  knew?: (holder: string, condition: string) => boolean,
) => {
  const ended =
    "ended" in o && o.ended?.length ? endedView(o.ended, lens, knew) : [];
  return ended.length ? { ended } : {};
};

/**
 * Who sees a fight event: the combatants it names (`named`), and whoever perceives someone still
 * in the fight at `minute` (world/perception.ts): a party member who stands at its place sees it
 * as its fight view shows it.
 */
const fightWitnesses = (
  world: FightWorld,
  fight: Fight,
  minute: number,
  named: readonly string[],
) =>
  [
    ...new Set([
      ...named,
      ...fightPerceivers(
        fight,
        standingAt(world.entities, world.calendar ?? null, minute),
        world.config.party,
      ),
    ]),
  ].sort();

export function decideFightStart(
  input: {
    readonly ids: readonly string[];
    readonly order: readonly string[] | null;
    readonly initiative: string | null;
    readonly force?: boolean;
    readonly reason?: string | null;
    /** The sides, as "name:id,id" (fight start --side); none: a fight without sides. */
    readonly sides?: readonly string[];
  },
  world: FightWorld,
  ctx: CommitContext,
  rng: Rng,
): Plan<FightOutput> | Refusal {
  const engine = engineOf(ctx);
  if (engine.fight)
    return refuse(
      "FIGHT_ACTIVE",
      "A fight is already running.",
      "End it with bardo fight end, or bring newcomers in with bardo fight join.",
    );
  const sideOf = new Map<string, string>();
  const sideNames: string[] = [];
  for (const text of input.sides ?? []) {
    const m = /^([^:]+):(.+)$/.exec(text.trim());
    const name = m?.[1]?.trim() ?? "";
    const members = (m?.[2] ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    if (!m || !SIDE.test(name) || members.length === 0)
      return refuse(
        "USAGE",
        '--side looks like "heroes:ana,bo": a side name (lowercase letters, digits, - or _), a colon, and its combatants.',
      );
    if (sideNames.includes(name))
      return refuse("USAGE", `The side “${name}” is named twice.`);
    sideNames.push(name);
    for (const id of members) {
      if (sideOf.has(id)) return refuse("USAGE", `“${id}” is on two sides.`);
      sideOf.set(id, name);
    }
  }
  if (sideNames.length > MAX_FIGHT_SIDES)
    return refuse("USAGE", `At most ${MAX_FIGHT_SIDES} sides.`);
  if (sideNames.length === 1)
    return refuse(
      "USAGE",
      "A fight with sides has at least two; leave --side out for a fight without sides.",
    );
  const ids = [...new Set([...input.ids, ...sideOf.keys()])];
  const sideless = sideNames.length ? ids.filter((id) => !sideOf.has(id)) : [];
  if (sideless.length)
    return refuse(
      "USAGE",
      `${sideless.join(", ")} ${sideless.length === 1 ? "is" : "are"} on no side; with --side, every combatant is on one.`,
    );
  if (ids.length === 0) return refuse("USAGE", "Name the combatants.");
  if (ids.length > MAX_COMBATANTS)
    return refuse("USAGE", `At most ${MAX_COMBATANTS} combatants.`);
  const people: Entity[] = [];
  for (const id of ids) {
    const p = person(world, id);
    if (isRefusal(p)) return p;
    const out = notDefeated(world, p);
    if (out !== null) return out;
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
  if (!force) {
    const standing = standingAt(
      world.entities,
      world.calendar ?? null,
      engine.clock,
    );
    const where = (id: string) => {
      const e = standing.get(id);
      return e ? placeOf(e, standing) : null;
    };
    const party = partyPlace(world.config, standing);
    const here =
      party !== null && ids.some((id) => world.config.party.includes(id))
        ? party
        : where(elementAt(ids, 0));
    const away = ids.filter((id) => here === null || where(id) !== here);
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
    ordered = ids
      .map((id, i) => ({ id, init: elementAt(totals, i), left: null, i }))
      .sort((a, b) => b.init - a.init || a.i - b.i)
      .map(({ id, init }) => ({
        id,
        init,
        left: null,
        ...(secretInit.has(id) ? { secretInit: true as const } : {}),
      }));
  }
  const sided = ordered.map((c) => {
    const side = sideOf.get(c.id);
    return side === undefined ? c : { ...c, side };
  });
  const fight: Fight = {
    started: ctx.seq,
    startedAt: engine.clock,
    round: 1,
    current: 0,
    turns: 0,
    order: sided,
  };
  const warnings: Warning[] = [];
  const combat = combatChoice(world.config);
  if (combat.kind === "none")
    warnings.push({
      code: "NO_COMBAT_RULES",
      message:
        'This campaign has no combat rules ("combat": "none"). Agree with the player how each exchange is resolved; Bardo only tracks the turns.',
    });
  else if (combat.kind === "unset")
    warnings.push({
      code: "COMBAT_RULES_UNSET",
      message:
        'bardo.json does not say how fights are resolved ("combat": null). Ask the player, then set "combat" to a rule id or "none".',
    });
  const first = elementAt(ordered, 0).id;
  return plan({
    command: "fight",
    summary: `${force ? `[forced: ${reason}] ` : ""}Fight started: ${ordered.map((c) => `${nameOf(world, c.id)}${c.init === null || secretInit.has(c.id) ? "" : ` (${c.init})`}`).join(", ")}. ${
      sideNames.length
        ? `Sides: ${sideNames
            .map(
              (n) =>
                `${n} (${ordered
                  .filter((c) => sideOf.get(c.id) === n)
                  .map((c) => nameOf(world, c.id))
                  .join(", ")})`,
            )
            .join(" vs ")}. `
        : ""
    }Round 1: ${nameOf(world, first)}'s turn${!force && reason !== null ? ` (${reason})` : ""}`,
    data: {
      action: "start",
      combatants: ordered.map((c) => c.id),
      ...(sideNames.length
        ? {
            sides: Object.fromEntries(
              sideNames.map((n) => [
                n,
                ordered.filter((c) => sideOf.get(c.id) === n).map((c) => c.id),
              ]),
            ),
          }
        : {}),
      initiative: input.initiative,
      witnesses: fightWitnesses(
        world,
        fight,
        engine.clock,
        ordered.map((c) => c.id),
      ),
      ...(force ? { forced: true } : {}),
      ...(reason !== null ? { reason } : {}),
    },
    rolls,
    state: { ...engine, fight },
    output: { action: "start", ...fightStatus(fight), rolls },
    warnings,
  });
}

/**
 * Passes the turn. When it begins a new round, the conditions that last until that round end,
 * and with a round length (bardo.json combat.round) the clock runs on by it: what is scheduled
 * on the way fires, and clock conditions due end, all in this event.
 */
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
  const turned = nextTurn(f);
  const current = turned ? currentOf(turned) : null;
  if (!turned || !current)
    return refuse(
      "NOT_IN_FIGHT",
      "No one is left in the fight.",
      "End it with bardo fight end, or bring someone in with bardo fight join.",
    );
  const newRound = turned.round > f.round;
  const seconds = newRound
    ? (combatSettings(world.config).roundSeconds ?? 0)
    : 0;
  const carried = (f.carry ?? 0) + seconds;
  const minutes = Math.floor(carried / 60);
  const { carry: _carry, ...rest } = turned;
  const next: Fight = carried % 60 ? { ...rest, carry: carried % 60 } : rest;
  const to = engine.clock + minutes;
  if (to > MAX_CLOCK_MINUTES)
    return refuse("BAD_DURATION", "The clock cannot run that far.");
  let changes: FileWrite[] = [];
  let fired: Fired[] = [];
  let schedule = engine.schedule;
  let ticked: Ticked[] = [];
  let clocks = engine.clocks;
  let ran: SimRun | undefined;
  let rolls: readonly RollDraft[] = [];
  const warnings: Warning[] = [];
  if (minutes > 0) {
    if (!world.knowledge)
      return refuse(
        "INTERNAL",
        "A round that moves the clock needs the witnesses' knowledge.",
      );
    const passed = passTime(
      engine,
      to,
      {
        config: world.config,
        entities: world.entities,
        where: routineWhere(world.entities, world.calendar ?? null),
        knowledge: world.knowledge,
        session: world.session ?? null,
        sim: world.sim ?? null,
      },
      ctx,
    );
    if (isRefusal(passed)) return passed;
    ({ changes, fired, schedule, ticked } = passed);
    clocks = passed.clocks ?? clocks;
    warnings.push(...passed.warnings);
    ran = passed.sim;
    rolls = passed.rolls;
  }
  // a routine that walks someone off in the round takes them, and what they carry, out of it
  const calendar = world.calendar ?? null;
  const roundEnded = endTimed(
    engine,
    dueOutOfFight(
      engine,
      { fight: f, entities: world.entities, calendar, clock: engine.clock },
      {
        fight: next,
        entities: entitiesAfter(world.entities, changes),
        calendar,
        clock: to,
      },
      endsBy(to, newRound ? next.round : undefined),
    ),
    world.entities,
    changes,
  );
  const ended = endedWitnessed(
    roundEnded.ended,
    world.entities,
    roundEnded.changes,
    world.calendar ?? null,
    to,
    world.config.party,
  );
  const met = minutes
    ? metOnArrival(
        world.entities,
        roundEnded.changes,
        world.calendar ?? null,
        engine.clock,
        to,
        world.config.party,
        roundEnded.masks,
      )
    : [];
  const who = current.id;
  const span = minutes
    ? ` (${formatDuration(minutes, minutesPerDay(world.calendar ?? null))} passed)`
    : "";
  const shown = `Round ${next.round}: ${nameOf(world, who)}'s turn${input.note ? ` (${input.note})` : ""}${span}`;
  return plan({
    command: "fight",
    summary: `${shown}${endedSummary(ended, (id) => nameOf(world, id))}`,
    data: {
      action: "turn",
      round: next.round,
      who,
      note: input.note,
      witnesses: fightWitnesses(
        world,
        next,
        to,
        inFight(next).map((c) => c.id),
      ),
      ...(minutes
        ? {
            minutes,
            ...passedData(minutes, to, world.calendar ?? null),
            fired: firedData(fired),
            ...(ticked.length ? { ticked } : {}),
          }
        : {}),
      ...(ended.length ? { ended: endedData(ended), shown } : {}),
      ...(met.length ? { met } : {}),
      ...simData(ran),
    },
    changes: roundEnded.changes,
    rolls,
    state: {
      ...engine,
      clock: to,
      schedule,
      ...(clocks ? { clocks } : {}),
      ...simStateOf(ran),
      fight: next,
      timers: roundEnded.timers,
      masks: roundEnded.masks,
      told: roundEnded.told,
    },
    output: {
      action: "turn",
      ...fightStatus(next),
      note: input.note,
      ...(minutes ? { minutes, fired } : {}),
      ...(ended.length ? { ended } : {}),
      ...(ran ? { sim: simRecord(ran) } : {}),
    },
    warnings: [...warnings, ...oneSideLeft(next)],
  });
}

export function decideFightJoin(
  input: {
    readonly id: string;
    readonly after: string | null;
    readonly side?: string | null;
    readonly force?: boolean;
    readonly reason?: string | null;
  },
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
  const out = notDefeated(world, p);
  if (out !== null) return out;
  const force = input.force === true;
  const reason = input.reason ?? null;
  if (force && reason === null)
    return refuse(
      "REASON_REQUIRED",
      'fight join --force skips the presence check, so it needs --reason "<why>".',
    );
  if (reason !== null && !validLine(reason, 200))
    return refuse(
      "BAD_TEXT",
      "--reason must be one line of up to 200 characters.",
    );
  // a join is an arrival: the newcomer stands where someone still in the fight stands, as
  // fight start asks of its combatants (review m10-fixes-8 P2-3)
  if (!force) {
    const standing = standingAt(
      world.entities,
      world.calendar ?? null,
      engine.clock,
    );
    const where = (id: string) => {
      const e = standing.get(id);
      return e ? placeOf(e, standing) : null;
    };
    const at = where(input.id);
    if (at === null || !inFight(f).some((c) => where(c.id) === at)) {
      const show =
        world.display ?? ((id: string) => ({ name: nameOf(world, id) }));
      return refuse(
        "NOT_HERE",
        `${show(input.id).name} is not here.`,
        'Move them first, or fight join --force --reason "<why>" for story fiat.',
      );
    }
  }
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
  const sides = new Set(f.order.flatMap((c) => (c.side ? [c.side] : [])));
  const was = f.order.find((c) => c.id === input.id)?.side;
  const side = input.side ?? was ?? null;
  if (side !== null && !SIDE.test(side))
    return refuse(
      "USAGE",
      "--side names a side: lowercase letters, digits, - or _.",
    );
  if (sides.size > 0 && side === null)
    return refuse(
      "USAGE",
      `This fight has sides (${[...sides].join(", ")}): give the newcomer one with --side.`,
    );
  if (sides.size === 0 && side !== null)
    return refuse("USAGE", "This fight has no sides; leave --side out.");
  const joined = joinFight(f, input.id, input.after);
  const next: Fight =
    side === null
      ? joined
      : {
          ...joined,
          order: joined.order.map((c) =>
            c.id === input.id ? { ...c, side } : c,
          ),
        };
  return plan({
    command: "fight",
    summary: `${force ? `[forced: ${reason}] ` : ""}${nameOf(world, input.id)} joined the fight${input.after ? ` after ${nameOf(world, input.after)}` : ""}${!force && reason !== null ? ` (${reason})` : ""}`,
    data: {
      action: "join",
      id: input.id,
      after: input.after,
      ...(force ? { forced: true } : {}),
      ...(reason !== null ? { reason } : {}),
      witnesses: fightWitnesses(
        world,
        next,
        engine.clock,
        inFight(next).map((c) => c.id),
      ),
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
  // the durations in rounds the leaver holds end with their part in the fight, and so do those
  // of a place no one in it stands at any more, or a thing no longer at the fight or carried in it
  const part = {
    entities: world.entities,
    calendar: world.calendar ?? null,
    clock: engine.clock,
  };
  const done = endTimed(
    engine,
    dueOutOfFight(engine, { ...part, fight: f }, { ...part, fight: next }),
    world.entities,
    [],
  );
  const ended = endedWitnessed(
    done.ended,
    world.entities,
    done.changes,
    world.calendar ?? null,
    engine.clock,
    world.config.party,
  );
  const shown = `${nameOf(world, input.id)} left the fight${input.reason ? ` (${input.reason})` : ""}`;
  return plan({
    command: "fight",
    summary: `${shown}${endedSummary(ended, (id) => nameOf(world, id))}`,
    data: {
      action: "leave",
      id: input.id,
      reason: input.reason,
      witnesses: fightWitnesses(
        world,
        f,
        engine.clock,
        inFight(f).map((c) => c.id),
      ),
      ...(ended.length ? { ended: endedData(ended), shown } : {}),
    },
    changes: done.changes,
    state: {
      ...engine,
      fight: next,
      timers: done.timers,
      masks: done.masks,
      told: done.told,
    },
    output: {
      action: "leave",
      id: input.id,
      reason: input.reason,
      ...fightStatus(next),
      ...(ended.length ? { ended } : {}),
    },
    warnings: oneSideLeft(next),
  });
}

/** A roll of the log, for a fight's tally: its check and band, and who may have seen it. */
export interface FightRoll {
  readonly seq: number;
  readonly check: string | null;
  readonly band?: string | null;
  readonly voided: boolean;
  /** A --gm roll: no player view counts it. Default false. */
  readonly gm?: boolean;
  /** Its event's who, vs and target: a check of the fight names a combatant. Absent: any. */
  readonly sides?: readonly string[];
  /** Whoever was where its sides were (its event's seen). */
  readonly seen?: readonly string[];
}

/** A check with effects made in the log: its event, whether GM-only, its self and what it applied, and who may have seen it. */
export interface FightEffects {
  readonly seq: number;
  readonly gm: boolean;
  readonly self: string | null;
  readonly applied: readonly AppliedEffect[];
  readonly sides: readonly string[];
  readonly seen?: readonly string[];
  /** Its event's data: who perceived its people as it was made (log/perceived.ts). */
  readonly data?: Readonly<Record<string, unknown>>;
}

/** An applied counter change as an event's data holds it; null when the line is not one. */
function appliedCounterOf(x: unknown): AppliedEffect | null {
  if (!isRecord(x) || x.kind !== "counter") return null;
  const { who, counter, amount } = x;
  if (
    typeof who !== "string" ||
    typeof counter !== "string" ||
    typeof amount !== "number" ||
    !Number.isSafeInteger(amount)
  )
    return null;
  return {
    kind: "counter",
    band: typeof x.band === "string" ? x.band : "",
    who,
    effect: typeof x.effect === "string" ? x.effect : "",
    counter,
    roll: null,
    amount,
    before: null,
    after: 0,
    secret: x.secret === true,
    party: x.party === true,
    setValue: x.setValue === true,
  };
}

const idsOf = (x: unknown): string[] =>
  Array.isArray(x) ? x.filter((v): v is string => typeof v === "string") : [];

/** The sides of a roll's event: its who, vs and target. */
export const sidesOf = (data: Readonly<Record<string, unknown>>): string[] =>
  [data.who, data.vs, data.target].filter(
    (x): x is string => typeof x === "string",
  );

/** Who saw a roll's event (its data's seen), when it says. */
export const seenOf = (data: Readonly<Record<string, unknown>>) =>
  Array.isArray(data.seen) ? { seen: idsOf(data.seen) } : {};

/** The checks with effects in the log that no undo took back, for the fight's tally. */
export const fightEffectsOf = (
  events: readonly EventLine[],
): FightEffects[] => {
  const undone = undoneSeqs(events);
  return events.flatMap((e) => {
    const fx = e.data.effects;
    if (e.command !== "roll" || undone.has(e.seq) || !isRecord(fx)) return [];
    const applied = Array.isArray(fx.applied) ? fx.applied : [];
    return [
      {
        seq: e.seq,
        gm: e.data.gm === true,
        self: typeof fx.self === "string" ? fx.self : null,
        applied: applied.flatMap((a) => {
          const c = appliedCounterOf(a);
          return c ? [c] : [];
        }),
        sides: sidesOf(e.data),
        ...seenOf(e.data),
        data: e.data,
      },
    ];
  });
};

/**
 * Who saw a hit: of those who saw its check, those who perceived both its dealer and its holder,
 * since the tally names them (log/perceived.ts).
 */
const seenHit = (e: FightEffects, to: string) => {
  const { data } = e;
  if (data === undefined) return e.seen ? { seen: e.seen } : {};
  const by = e.seen ?? e.sides;
  return {
    seen: by.filter(
      (w) =>
        rollPerceives(data, [w], to) &&
        rollPerceives(data, [w], e.self as string),
    ),
    holderSeen: by.filter((w) => rollPerceives(data, [w], to)),
  };
};

/**
 * The counter decreases checks' effects made in the fight, by their self on someone else, both of
 * them combatants of it. A counter set with =n is no amount dealt.
 */
export const hitsOf = (f: Fight, effects: readonly FightEffects[]): Hit[] => {
  const fighters = new Set(f.order.map((c) => c.id));
  return effects
    .filter((e) => e.seq > f.started && e.self !== null)
    .flatMap((e) =>
      e.applied.flatMap((a) =>
        a.kind === "counter" &&
        a.amount < 0 &&
        !a.setValue &&
        a.who !== e.self &&
        fighters.has(a.who) &&
        fighters.has(e.self as string)
          ? [
              {
                from: e.self as string,
                to: a.who,
                counter: a.counter,
                amount: -a.amount,
                gm: e.gm,
                secret: a.secret,
                sides: e.sides,
                ...seenHit(e, a.who),
              },
            ]
          : [],
      ),
    );
};

/**
 * Ends the fight with a tally of its checks and of what their effects did to each combatant: a
 * check of the fight names one of its combatants. The summary is the GM's; each view counts only
 * what it saw (fightEndText). The conditions that last rounds of it end with it.
 */
export function decideFightEnd(
  input: {
    readonly note: string | null;
    readonly rolls: readonly FightRoll[];
    /** The checks with effects in the log, not undone (none: no damage tally). */
    readonly effects?: readonly FightEffects[];
  },
  world: FightWorld,
  ctx: CommitContext,
): Plan<FightOutput> | Refusal {
  const engine = engineOf(ctx);
  const f = running(engine);
  if (isRefusal(f)) return f;
  const bad = noteRefusal(input.note);
  if (bad) return bad;
  const fighters = new Set(f.order.map((c) => c.id));
  const checks: FightCheck[] = input.rolls
    .filter(
      (r) =>
        r.seq > f.started &&
        r.check !== null &&
        !r.voided &&
        (r.sides === undefined || r.sides.some((id) => fighters.has(id))),
    )
    .map((r) => ({
      band: r.band ?? null,
      gm: r.gm === true,
      sides: r.sides ?? [],
      ...(r.seen ? { seen: r.seen } : {}),
    }));
  const t = tally(checks);
  const hits = hitsOf(f, input.effects ?? []);
  // every duration in rounds ends with the fight
  const done = endTimed(
    engine,
    (t) => endsBy(null, null)(t) && "end",
    world.entities,
    [],
  );
  const ended = endedWitnessed(
    done.ended,
    world.entities,
    done.changes,
    world.calendar ?? null,
    engine.clock,
    world.config.party,
  );
  const text = fightEndText(
    { rounds: f.round, turns: f.turns, note: input.note, checks, hits },
    null,
    (id) => nameOf(world, id),
  );
  return plan({
    command: "fight",
    summary: `${text}${endedSummary(ended, (id) => nameOf(world, id))}`,
    data: {
      action: "end",
      rounds: f.round,
      turns: f.turns,
      tally: t,
      checks,
      note: input.note,
      witnesses: fightWitnesses(
        world,
        f,
        engine.clock,
        f.order.map((c) => c.id),
      ),
      ...(hits.length ? { hits } : {}),
      ...(ended.length ? { ended: endedData(ended) } : {}),
    },
    changes: done.changes,
    state: {
      ...engine,
      fight: null,
      timers: done.timers,
      masks: done.masks,
      told: done.told,
    },
    output: {
      action: "end",
      ...fightStatus(f),
      tally: t,
      tallyText: tallyText(t),
      checks,
      note: input.note,
      ...(input.effects ? { hits } : {}),
      ...(ended.length ? { ended } : {}),
    },
  });
}

/** The combat settings as `bardo fight settings` shows them. */
export interface FightSettingsOutput {
  readonly rule: string | null;
  readonly round: string | null;
  readonly defeat: string | null;
}

export const fightSettings = (c: CampaignConfig): FightSettingsOutput => {
  const raw = c.combat ?? null;
  const o =
    typeof raw === "object" && raw !== null
      ? (raw as { rule?: unknown; round?: unknown; defeat?: unknown })
      : { rule: raw };
  return {
    rule: typeof o.rule === "string" ? o.rule : null,
    round: typeof o.round === "string" ? o.round : null,
    defeat: typeof o.defeat === "string" ? o.defeat : null,
  };
};

/**
 * `bardo fight settings`: sets the combat rule, how long a round lasts on the clock and the
 * defeat rule in bardo.json's "combat". "none" clears a round length or a defeat rule; a part
 * not given stays. A combat with only a rule is written as the plain rule, as before.
 */
export function decideFightSettings(
  input: {
    readonly rule: string | null;
    readonly round: string | null;
    readonly defeat: string | null;
  },
  config: CampaignConfig,
  _ctx: CommitContext,
): Plan<FightSettingsOutput> | Noop<FightSettingsOutput> | Refusal {
  const now = fightSettings(config);
  if (
    input.rule !== null &&
    !(input.rule === "none" || /^[a-z][a-z0-9_-]{0,63}$/.test(input.rule))
  )
    return refuse("USAGE", "--rule is a rule id or none.");
  if (
    input.round !== null &&
    input.round !== "none" &&
    roundSeconds(input.round) === null
  )
    return refuse(
      "USAGE",
      "--round is how long a round lasts on the clock: 6s, 30s, 1m (at most an hour), or none.",
    );
  if (
    input.defeat !== null &&
    input.defeat !== "none" &&
    parseDefeat(input.defeat) === null
  )
    return refuse(
      "USAGE",
      '--defeat is a counter and the value at or below which a combatant is defeated, such as "hp<=0", or none.',
    );
  const pick = (given: string | null, was: string | null) =>
    given === null ? was : given === "none" ? null : given;
  const next: FightSettingsOutput = {
    rule: input.rule === null ? now.rule : input.rule,
    round: pick(input.round, now.round),
    defeat: pick(input.defeat, now.defeat),
  };
  if (JSON.stringify(next) === JSON.stringify(now))
    return { noop: true, output: now };
  const combat =
    next.round === null && next.defeat === null
      ? next.rule
      : {
          rule: next.rule,
          ...(next.round === null ? {} : { round: next.round }),
          ...(next.defeat === null ? {} : { defeat: next.defeat }),
        };
  return plan({
    command: "fight",
    summary: `Combat settings: rule ${next.rule ?? "not decided"}, ${next.round ? `a round lasts ${next.round}` : "rounds do not move the clock"}, ${next.defeat ? `defeated at ${next.defeat}` : "no defeat rule"}`,
    data: { action: "settings", ...next },
    changes: [
      { path: "bardo.json", content: serializeConfig({ ...config, combat }) },
    ],
    output: next,
  });
}
