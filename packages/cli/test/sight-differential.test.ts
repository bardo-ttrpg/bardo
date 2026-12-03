// While the player views move onto sights (ADR 0007), the view each builds from the viewer's
// sights must print what the old view, built from the GM's events, printed. This plays random
// plays and the transcripts' kinds of event, and after every step compares, for the party and
// each character, each moved view built the new way (from the stored sights) and the old way
// (from the same log with no sights): history and history --rolls, how undo's reply and
// refusals name each event, what the events the view saw name, the brief's and search's
// history, check's stall counts, and the counters the view believes. A difference must follow docs/perception.md and be
// listed in the report.
import { cpSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  believedConditions,
  believedCounter,
  believedCounters,
  CALENDAR_PATH,
  type Claim,
  type DiceLine,
  defaultEngine,
  type Entity,
  type EventLine,
  eventContext,
  eventFor,
  factHistory,
  fightLog,
  fightSeenBy,
  fightStatus,
  fightView,
  heldHistory,
  historyView,
  isModuleOn,
  lastTouches,
  legacyPerceiver,
  lineNames,
  makeLens,
  minutesPerDay,
  namedInLog,
  parseConfig,
  parseDiceLine,
  parseEngine,
  parseEntityFile,
  parseEventLine,
  parseKnowledge,
  perceivedBy,
  perceiveFight,
  perceivePresent,
  placeOf,
  playerFight,
  playerNow,
  playerScene,
  readCalendar,
  redactStrings,
  sawGoOut,
  sceneView,
  seenConditions,
  seenCounters,
  seenHistory,
  seenSince,
  seenSinceLines,
  seenStalls,
  seenViewCount,
  seesEvent,
  shownConditions,
  shownEvent,
  sightLogOf,
  standingAt,
  undoneAsSeen,
  undoneSeqs,
  viewCount,
  viewerOfLens,
} from "@bardo/core";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bardoIn, cleanup, copyExample, tempDir } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const dice = vi.hoisted(() => ({ n: 1 }));
vi.mock("node:crypto", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:crypto")>();
  return {
    ...real,
    randomInt: (max: number) => {
      dice.n = (dice.n * 48271) % 2147483647;
      return dice.n % max;
    },
  };
});

const RUNS = Number(process.env.SIGHT_DIFF_RUNS ?? 6);

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});

const lines = <T>(text: string, parse: (l: string) => T | null) =>
  text
    .split("\n")
    .filter((l) => l.trim())
    .flatMap((l) => {
      const x = parse(l);
      return x === null ? [] : [x];
    });

/** The campaign as the views read it: its log, dice, config, entities and the party's knowledge. */
function load(dir: string) {
  const read = (rel: string) => {
    try {
      return readFileSync(join(dir, rel), "utf8");
    } catch {
      return "";
    }
  };
  const events = lines(read(".bardo/events.jsonl"), parseEventLine);
  const rolls = lines(read(".bardo/dice.jsonl"), parseDiceLine);
  const c = parseConfig(read("bardo.json"));
  if (!c.ok) throw new Error("bardo.json");
  const entities = new Map<string, Entity>();
  for (const folder of ["characters", "npcs", "places", "things"]) {
    let names: string[] = [];
    try {
      names = readdirSync(join(dir, folder)).filter((n) => n.endsWith(".md"));
    } catch {}
    for (const n of names) {
      const { header, body } = parseEntityFile(read(`${folder}/${n}`));
      if (header)
        entities.set(header.id, { path: `${folder}/${n}`, header, body });
    }
  }
  const claimsOf = (id: string): Claim[] => {
    const k = parseKnowledge(read(`knowledge/${id}.md`));
    return k.ok ? [...k.claims] : [];
  };
  const calendar = readCalendar(
    isModuleOn(c.config, "calendar") ? read(CALENDAR_PATH) || null : null,
  ).calendar;
  let engine: ReturnType<typeof parseEngine> = null;
  try {
    engine = parseEngine(JSON.parse(read(".bardo/state.json")));
  } catch {}
  return {
    events,
    dice: rolls,
    config: c.config,
    entities,
    claimsOf,
    engine,
    calendar,
  };
}

/** How many believed conditions the comparison read: a play that met none proves nothing of them. */
const conditionChecks = { n: 0 };
/** How many running fights a view saw: a play with none proves nothing of the fight view. */
const fightChecks = { n: 0 };

const strip = (events: readonly EventLine[]): EventLine[] =>
  events.map(({ sights: _, ...e }) => e);

/** Every player view's history, new and old, for each viewer, events and rolls. */
function compare(dir: string, step: string) {
  const w = load(dir);
  const specs: (
    | { readonly kind: "party" }
    | { readonly kind: "character"; readonly id: string }
  )[] = [
    { kind: "party" },
    ...w.config.party.map((id) => ({ kind: "character" as const, id })),
  ];
  for (const spec of specs) {
    const viewers = spec.kind === "party" ? w.config.party : [spec.id];
    const claims = viewers.flatMap((id) => w.claimsOf(id));
    const lens = makeLens(spec, {
      config: w.config,
      entities: w.entities,
      claims,
    });
    const who = `${spec.kind === "party" ? "party" : spec.id}`;
    // undo's reply and refusals: how the view names each event it could undo
    const old = eventContext(strip(w.events), claims);
    const log = sightLogOf(lens, { events: w.events, dice: w.dice, claims });
    const sees = seesEvent(log);
    for (const e of w.events) {
      const was = shownEvent(lens, strip([e])[0] ?? e, old);
      expect(
        undoneAsSeen(log, e.seq, lens),
        `${step}: ${who} undo of ${e.seq}`,
      ).toEqual(
        was === null ? null : { command: was.command, summary: was.summary },
      );
      expect(sees(e.seq), `${step}: ${who} sees ${e.seq}`).toBe(
        eventFor(lens, strip([e])[0] ?? e, old) !== null,
      );
    }
    // what the events the view saw name (scene, the sheets, search, the recap's check), and the
    // brief's and search's history
    const bare = strip(w.events);
    const undone = undoneSeqs(bare);
    const named = new Set<string>();
    const since: string[] = [];
    const found: { id: string; text: string }[] = [];
    for (const e of bare) {
      const line = shownEvent(lens, e, old);
      if (line !== null && !undone.has(e.seq))
        found.push({ id: `ev-${e.seq}`, text: line.summary });
      if (e.undoes !== null || undone.has(e.seq) || line === null) continue;
      for (const id of lineNames(e, line, lens.viewers)) named.add(id);
      since.push(`ev-${e.seq} ${line.command}: ${line.summary}`);
    }
    expect([...namedInLog(log)].sort(), `${step}: ${who} named`).toEqual(
      [...named].sort(),
    );
    expect(seenSinceLines(log, 0, lens), `${step}: ${who} brief`).toEqual(
      since.reverse().slice(0, 40),
    );
    expect(seenHistory(log, lens), `${step}: ${who} search`).toEqual(found);
    // the counters the view believes (item 3: proven equal to the old store, views/held.ts): every
    // party character's, and every thing's one of them carries, that the view saw change
    const believed = seenCounters(log);
    const held = heldHistory(bare);
    for (const [k, v] of believed) {
      const [holder = "", key = ""] = k.split("#");
      const h = w.entities.get(holder)?.header;
      if (h === undefined) continue;
      const ours =
        w.config.party.includes(holder) ||
        (typeof h.at === "string" && w.config.party.includes(h.at));
      if (!ours) continue;
      const truth = Object.hasOwn(h.counters, key)
        ? (h.counters[key] ?? null)
        : null;
      expect(v, `${step}: ${who} believes ${k}`).toBe(
        believedCounter(held, holder, key, truth),
      );
    }
    // the conditions the view believes (proven equal to views/held.ts believedConditions): of
    // every entity, those it believes it has, and the told times that are its latest news
    const masks = w.engine?.masks;
    const conditionsOf = seenConditions(log, viewers);
    for (const e of w.entities.values()) {
      const id = e.header.id;
      const was = believedConditions(e, viewers, held, masks);
      const now = conditionsOf(
        id,
        shownConditions(id, e.header.conditions, masks),
      );
      expect(now.conditions, `${step}: ${who} conditions of ${id}`).toEqual(
        was.conditions,
      );
      expect(
        [...now.told].sort(),
        `${step}: ${who} told conditions of ${id}`,
      ).toEqual([...was.told].sort());
      conditionChecks.n += now.conditions.length;
    }
    // scene, scene --as and the sheet: from the sight of the present and the sight log, against
    // the old scene from the GM's world
    const sceneWorld = {
      config: w.config,
      entities: standingAt(w.entities, w.calendar, w.engine?.clock ?? 0),
      claims,
      facts: factHistory(bare),
      held,
      timing: {
        engine: w.engine ?? defaultEngine,
        minutesPerDay: minutesPerDay(w.calendar),
      },
    };
    expect(
      JSON.stringify(
        playerScene(
          perceivePresent(sceneWorld, lens),
          log,
          { view: lens.view, members: lens.viewers },
          { ...lens, redactView: (x) => redactStrings(lens, x) },
        ),
      ),
      `${step}: ${who} scene`,
    ).toBe(JSON.stringify(sceneView(sceneWorld, lens)));
    // the brief's Now (review m10b P3-4): each of the view's characters, where they stand, their
    // counters and conditions as the view believes them, and the people here, from the sight of
    // the present and the sight log, against the old reading of the GM's world
    const standing = sceneWorld.entities;
    const hidden = (id: string, counters: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(counters).map(([k, c]) => [
          k,
          lens.hides(id, k) ? "[hidden]" : c,
        ]),
      );
    expect(
      playerNow(perceivePresent(sceneWorld, lens), log, viewers),
      `${step}: ${who} brief now`,
    ).toEqual({
      party: viewers.flatMap((id) => {
        const e = standing.get(id);
        return e
          ? [
              {
                id,
                at: placeOf(e, standing),
                counters: hidden(id, believedCounters(e, held)),
                conditions: believedConditions(e, viewers, held, masks)
                  .conditions,
              },
            ]
          : [];
      }),
      here: [...standing.values()]
        .filter(
          (e) =>
            e.header.kind === "npc" &&
            perceivedBy(viewers, e, standing, w.config.party),
        )
        .sort((a, b) => (a.header.id < b.header.id ? -1 : 1))
        .map((e) => ({
          id: e.header.id,
          conditions: believedConditions(e, viewers, held, masks).conditions,
        })),
    });
    // the fight: each fight line's count as the view was shown it, as the log stood then; and
    // bardo fight (and the brief's fight) from the sight of the present, against the old view
    const fights = fightLog(bare);
    for (const s of log)
      if (s.sight.fight !== undefined)
        expect(s.sight.fight, `${step}: ${who} count at ${s.seq}`).toEqual(
          viewCount(fights, viewers, s.seq),
        );
    const engine = w.engine ?? defaultEngine;
    const f = engine.fight;
    const present = perceiveFight(
      {
        config: w.config,
        entities: sceneWorld.entities,
        engine,
        events: w.events,
      },
      lens,
    );
    const seesFight =
      f !== null &&
      fightSeenBy(viewers, f, sceneWorld.entities, w.config.party);
    expect(present !== null, `${step}: ${who} sees the fight`).toBe(seesFight);
    if (f !== null && present !== null) {
      fightChecks.n++;
      const old = fightView(
        lens,
        w.entities,
        { action: "status", ...fightStatus(f) },
        undefined,
        seenViewCount(w.events, viewers),
        sawGoOut(
          w.events,
          f.started,
          viewerOfLens(lens),
          lens.party,
          legacyPerceiver(lens, () => eventContext(w.events, []), {
            events: w.events,
            dice: [],
          }),
        ),
      );
      expect(
        JSON.stringify(playerFight(present, lens)),
        `${step}: ${who} fight`,
      ).toBe(JSON.stringify(old));
    }
    // check's stall counts
    const stalls = seenStalls(log);
    const shows = (e: EventLine) => eventFor(lens, e, old) !== null;
    const counted = seenSince(bare, shows);
    const touches = lastTouches(bare, shows);
    for (const e of bare) {
      expect(stalls.eventsSince(e.seq), `${step}: ${who} since ${e.seq}`).toBe(
        counted(e.seq),
      );
      const { quest, thread } = e.data;
      if (typeof quest === "string")
        expect(stalls.quest(quest), `${step}: ${who} ${quest}`).toEqual(
          touches.quest(quest),
        );
      if (typeof thread === "string")
        expect(stalls.thread(thread), `${step}: ${who} ${thread}`).toEqual(
          touches.thread(thread),
        );
    }
    for (const rolls of [false, true]) {
      const opts = { limit: 1000, rolls, lens, claims };
      const now = historyView(w.events, w.dice as DiceLine[], opts);
      // old-log against new-log: the same log with no sights reads each event as an old one
      const was = historyView(strip(w.events), w.dice as DiceLine[], opts);
      expect(
        JSON.stringify(now),
        `${step}: ${who} ${rolls ? "--rolls" : ""}`,
      ).toBe(JSON.stringify(was));
    }
  }
}

const STEPS: readonly (readonly string[])[] = [
  ["roll", "1d20", "--who", "wren", "--reason", "pick the lock"],
  ["roll", "1d20", "--who", "wren", "--reason", "pick the lock"],
  ["roll", "2d6", "--who", "hollis", "--reason", "a secret grudge"],
  ["roll", "1d6", "--reason", "the GM's open dice"],
  ["roll", "1d6", "--who", "tamsin", "--gm", "--reason", "a peek"],
  ["roll", "--check", "notice", "--who", "tamsin", "--reason", "the cellar"],
  [
    "roll",
    "--check",
    "struggle",
    "--who",
    "hollis",
    "--vs",
    "hooded-pilgrim",
    "--reason",
    "an old feud",
  ],
  [
    "roll",
    "1d20",
    "--who",
    "hollis",
    "--target",
    "wren",
    "--label",
    "second swing",
  ],
  ["condition", "wren", "add", "dazed", "--for", "10m"],
  ["condition", "hollis", "add", "drunk"],
  ["condition", "wren", "remove", "dazed"],
  ["counter", "wren", "hp", "-1", "--reason", "a cut"],
  ["counter", "tamsin", "hp", "+1"],
  ["roll", "--check", "struggle", "--who", "wren", "--vs", "hollis", "--gm"],
  ["counter", "hollis", "hp", "-1", "--reason", "a cut"],
  ["set", "hollis", "mood=grim", "--reason", "news"],
  ["time", "advance", "15m", "--reason", "they wait"],
  ["move", "hollis", "--to", "square", "--reason", "an errand"],
  ["move", "hollis", "--to", "lantern-inn"],
  ["move", "wren", "--to", "square"],
  ["move", "wren", "--to", "lantern-inn"],
  ["record", "Hollis wipes the bar.", "--who", "hollis"],
  [
    "learn",
    "hollis",
    "The pilgrim hides a key.",
    "--believes",
    "hooded-pilgrim:key=hidden",
  ],
  ["tell", "hollis", "wren", "--about", "hooded-pilgrim", "--reason", "drink"],
  ["condition", "hollis", "add", "cursed", "--for", "10m"],
  ["move", "wren", "tamsin", "--to", "square"],
  ["condition", "hollis", "remove", "drunk"],
  ["condition", "hollis", "add", "weary"],
  ["learn", "wren", "Hollis looks drunk.", "--condition", "hollis:drunk"],
  ["time", "advance", "20m"],
  ["move", "wren", "tamsin", "--to", "lantern-inn"],
  ["move", "hollis", "--to", "square"],
  ["condition", "hollis", "add", "wary", "--for", "5m"],
  ["condition", "wren", "add", "hidden", "--for", "5m"],
  ["add", "npc", "Orla", "--id", "orla", "--at", "old-mill"],
  ["add", "npc", "Vask", "--id", "vask", "--at", "old-mill"],
  ["fight", "start", "orla", "vask", "--order", "orla,vask"],
  ["fight", "turn", "--note", "far"],
  ["fight", "leave", "vask", "--reason", "fled"],
  ["fight", "end"],
  ["move", "hollis", "--to", "lantern-inn"],
  ["fight", "start", "wren", "hollis", "--order", "wren,hollis"],
  ["fight", "turn"],
  ["move", "wren", "--to", "square"],
  ["fight", "turn"],
  ["fight", "leave", "hollis", "--reason", "a secret wound"],
  ["move", "wren", "--to", "lantern-inn"],
  ["fight", "join", "hollis"],
  ["fight", "turn"],
  ["fight", "end"],
  ["thread", "add", "The bell was stolen."],
  ["thread", "add", "Hollis waters the ale.", "--gm"],
  ["quest", "step", "q0", "Ask the miller"],
  ["undo"],
];

beforeAll(() => {
  dice.n = 1;
});

describe("the player views from sights print what the old views printed", () => {
  it(
    "on the transcripts' kinds of event, step by step",
    async () => {
      const dir = join(tempDir(), "campaign");
      made.push(join(dir, ".."));
      cpSync(copyExample(), dir, { recursive: true });
      await bardoIn(dir, "setup", "done");
      conditionChecks.n = 0;
      fightChecks.n = 0;
      for (const args of STEPS) {
        await bardoIn(dir, ...args);
        compare(dir, args.join(" "));
      }
      expect(conditionChecks.n).toBeGreaterThan(0);
      expect(fightChecks.n).toBeGreaterThan(0);
    },
    300_000 * SLOW,
  );

  it(
    "on random plays",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.integer({ min: 0, max: STEPS.length - 1 }), {
            minLength: 4,
            maxLength: 14,
          }),
          fc.integer({ min: 1, max: 1_000_000 }),
          async (picks, seed) => {
            dice.n = seed;
            const dir = join(tempDir(), "campaign");
            made.push(join(dir, ".."));
            cpSync(copyExample(), dir, { recursive: true });
            await bardoIn(dir, "setup", "done");
            for (const [i, k] of picks.entries()) {
              const args = STEPS[k] ?? [];
              await bardoIn(dir, ...args);
              compare(dir, `step ${i}: ${args.join(" ")}`);
            }
          },
        ),
        { numRuns: RUNS },
      );
    },
    600_000 * SLOW,
  );
});
