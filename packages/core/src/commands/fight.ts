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
import { type Tally, tally, tallyText } from "../fight/tally.ts";
import {
  currentOf,
  inFight,
  joinFight,
  leaveFight,
  MAX_COMBATANTS,
  nextTurn,
  oneSideLeft,
  standingSide,
} from "../fight/tracker.ts";
import { elementAt, isRecord } from "../guards.ts";
import { type EventLine, undoneSeqs } from "../log/events.ts";
import type { Rng } from "../rng.ts";
import {
  type Combatant,
  type EngineState,
  type Fight,
  MAX_CLOCK_MINUTES,
} from "../state.ts";
import { type CalendarDef, minutesPerDay } from "../time/calendar.ts";
import { formatDuration } from "../time/duration.ts";
import { type Fired, passTime } from "../time/schedule.ts";
import {
  type Ended,
  endConditions,
  endedData,
  endedSummary,
  endedView,
  passTimers,
  roundEnding,
} from "../time/timers.ts";
import { HIDDEN, type Lens, redactKeys } from "../views/lens.ts";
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
import { firedData, firedView } from "./time.ts";

export interface FightWorld {
  readonly config: CampaignConfig;
  readonly entities: ReadonlyMap<string, Entity>;
  readonly calendar?: CalendarDef | null;
  readonly display?: (id: string) => { readonly name: string };
  /** For a round that moves the clock: what fires on the way is learned and written down. */
  readonly knowledge?: (holder: string) => Knowledge;
  readonly session?: string | null;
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
        readonly ended?: readonly Ended[];
      }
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
        /** Each counter decrease a check's effects made in the fight, by whom on whom. */
        readonly hits?: readonly Hit[];
        readonly ended?: readonly Ended[];
      }
  );

/** One counter decrease a check's effect made: by `from` (its self) on `to`. */
export interface Hit {
  readonly from: string;
  readonly to: string;
  readonly counter: string;
  readonly amount: number;
  /** A GM-only check: no player view counts it. */
  readonly gm: boolean;
  /** A secret counter: no player view counts it. */
  readonly secret: boolean;
}

/** The damage a fight's end shows the view, only when there is some it may see. */
const damageField = (o: FightOutput, lens: Lens) => {
  const d = "hits" in o && o.hits ? damageOf(o.hits, lens) : [];
  return d.length ? { damage: d } : {};
};

/** Per combatant, what the checks' effects took from others and what they lost, by counter. */
export function damageOf(hits: readonly Hit[], lens: Lens) {
  return aggregateDamage(
    hits.filter((h) => lens.kind === "gm" || (!h.gm && !h.secret)),
    (id) => lens.display(id),
  ).map((d) => ({
    ...d,
    dealt: redactKeys(lens, d.dealt),
    taken: redactKeys(lens, d.taken),
  }));
}

function aggregateDamage(
  shown: readonly Hit[],
  display: (id: string) => { readonly id?: string; readonly name: string },
) {
  const ids = [...new Set(shown.flatMap((h) => [h.from, h.to]))];
  const add = (m: Record<string, number>, k: string, n: number) => {
    m[k] = (m[k] ?? 0) + n;
  };
  return ids.map((id) => {
    const dealt: Record<string, number> = {};
    const taken: Record<string, number> = {};
    for (const h of shown) {
      if (h.from === id) add(dealt, h.counter, h.amount);
      if (h.to === id) add(taken, h.counter, h.amount);
    }
    return { who: display(id), dealt, taken };
  });
}
export type Damage = ReturnType<typeof damageOf>;

const mapText = (m: Readonly<Record<string, number>>) =>
  Object.entries(m)
    .map(([k, n]) => `${n} ${k}`)
    .join(", ");

/** "Ana dealt 7 hp and took 3 hp; Gob took 7 hp" from per-combatant damage. */
export const damageText = (
  d: readonly {
    readonly who: { readonly name: string };
    readonly dealt: Readonly<Record<string, number>>;
    readonly taken: Readonly<Record<string, number>>;
  }[],
) =>
  d
    .map((x) =>
      [
        Object.keys(x.dealt).length ? `dealt ${mapText(x.dealt)}` : "",
        Object.keys(x.taken).length ? `took ${mapText(x.taken)}` : "",
      ]
        .filter(Boolean)
        .join(" and "),
    )
    .map((t, i) => `${d[i]?.who.name ?? "?"} ${t}`)
    .join("; ");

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
    ...(o.standing === undefined ? {} : { standing: o.standing }),
    ...("minutes" in o && o.minutes !== undefined
      ? { minutes: o.minutes }
      : {}),
    ...("fired" in o && o.fired?.length ? firedView(lens, o.fired) : {}),
    ...("ended" in o && o.ended?.length
      ? { ended: endedView(o.ended, lens) }
      : {}),
    ...damageField(o, lens),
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
      `A fight started at event ${engine.fight.started} is still running.`,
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
    const placeOf = (id: string) => standing.get(id)?.header.at ?? null;
    const party = partyPlace(world.config, standing);
    const here =
      party !== null && ids.some((id) => world.config.party.includes(id))
        ? party
        : placeOf(elementAt(ids, 0));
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
    }Round 1: ${nameOf(world, first)}'s turn`,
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
      witnesses: ordered.map((c) => c.id),
      ...(force ? { forced: true, reason } : {}),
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
      },
      ctx,
    );
    if (isRefusal(passed)) return passed;
    ({ changes, fired, schedule } = passed);
    warnings.push(...passed.warnings);
  }
  const clockTimers = passTimers(engine, to, world.entities, changes);
  const rounds = newRound
    ? roundEnding(clockTimers.timers, next.round)
    : { ending: [], keep: clockTimers.timers };
  const roundEnded = endConditions(
    rounds.ending,
    world.entities,
    clockTimers.changes,
  );
  const ended = [...clockTimers.ended, ...roundEnded.ended];
  const who = current.id;
  const span = minutes
    ? ` (${formatDuration(minutes, minutesPerDay(world.calendar ?? null))} passed)`
    : "";
  return plan({
    command: "fight",
    summary: `Round ${next.round}: ${nameOf(world, who)}'s turn${input.note ? ` (${input.note})` : ""}${span}${endedSummary(ended, (id) => nameOf(world, id))}`,
    data: {
      action: "turn",
      round: next.round,
      who,
      note: input.note,
      witnesses: inFight(next).map((c) => c.id),
      ...(minutes ? { minutes, fired: firedData(fired) } : {}),
      ...(ended.length ? { ended: endedData(ended) } : {}),
    },
    changes: roundEnded.changes,
    state: {
      ...engine,
      clock: to,
      schedule,
      fight: next,
      timers: rounds.keep,
    },
    output: {
      action: "turn",
      ...fightStatus(next),
      note: input.note,
      ...(minutes ? { minutes, fired } : {}),
      ...(ended.length ? { ended } : {}),
    },
    warnings: [...warnings, ...oneSideLeft(next)],
  });
}

export function decideFightJoin(
  input: {
    readonly id: string;
    readonly after: string | null;
    readonly side?: string | null;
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
    warnings: oneSideLeft(next),
  });
}

export interface FightRoll {
  readonly seq: number;
  readonly check: string | null;
  readonly band?: string | null;
  readonly voided: boolean;
}

/** A check with effects made in the log: its event, whether GM-only, its self and what it applied. */
export interface FightEffects {
  readonly seq: number;
  readonly gm: boolean;
  readonly self: string | null;
  readonly applied: readonly AppliedEffect[];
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
  };
}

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
      },
    ];
  });
};

/** The counter decreases checks' effects made since the fight began, by their self on someone else. */
export const hitsOf = (f: Fight, effects: readonly FightEffects[]): Hit[] =>
  effects
    .filter((e) => e.seq > f.started && e.self !== null)
    .flatMap((e) =>
      e.applied.flatMap((a) =>
        a.kind === "counter" && a.amount < 0 && a.who !== e.self
          ? [
              {
                from: e.self as string,
                to: a.who,
                counter: a.counter,
                amount: -a.amount,
                gm: e.gm,
                secret: a.secret,
              },
            ]
          : [],
      ),
    );

/**
 * Ends the fight with a tally of its checks and of what their effects did to each combatant. The
 * conditions that last rounds of it end with it.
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
  const t = tally(
    input.rolls.filter(
      (r) => r.seq > f.started && r.check !== null && !r.voided,
    ),
  );
  const hits = hitsOf(f, input.effects ?? []);
  const rounds = roundEnding(engine.timers, null);
  const done = endConditions(rounds.ending, world.entities, []);
  const open = aggregateDamage(
    hits.filter((h) => !h.gm && !h.secret),
    (id) => ({ id, name: nameOf(world, id) }),
  );
  return plan({
    command: "fight",
    summary: `Fight ended after ${f.round} round(s), ${f.turns} turn(s); ${tallyText(t)}${open.length ? `; ${damageText(open)}` : ""}${input.note ? ` (${input.note})` : ""}${endedSummary(done.ended, (id) => nameOf(world, id))}`,
    data: {
      action: "end",
      rounds: f.round,
      turns: f.turns,
      tally: t,
      note: input.note,
      witnesses: f.order.map((c) => c.id),
      ...(hits.length ? { hits } : {}),
      ...(done.ended.length ? { ended: endedData(done.ended) } : {}),
    },
    changes: done.changes,
    state: { ...engine, fight: null, timers: rounds.keep },
    output: {
      action: "end",
      ...fightStatus(f),
      tally: t,
      tallyText: tallyText(t),
      note: input.note,
      ...(input.effects ? { hits } : {}),
      ...(done.ended.length ? { ended: done.ended } : {}),
    },
  });
}

/** The combat settings as `bardo fight settings` shows them. */
export interface FightSettingsOutput {
  readonly rule: string | null;
  readonly round: string | null;
  readonly defeat: string | null;
}

const settingsOut = (c: CampaignConfig): FightSettingsOutput => {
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

export const fightSettings = settingsOut;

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
  const now = settingsOut(config);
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
