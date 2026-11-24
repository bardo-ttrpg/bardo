// Review m10-fixes-3 P1-1: no command writes a state.json that Bardo cannot read back. A state
// the reader refuses makes every later command fail, undo and check --fix included. Each limit
// the reader keeps (state.ts) is one the commands refuse to pass, before they write, and nothing
// they keep is dropped to stay under it.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type CampaignConfig, defaultConfig } from "../src/campaign/config.ts";
import { decideCondition } from "../src/commands/counter.ts";
import { decideLearn } from "../src/commands/learn.ts";
import type { Plan } from "../src/commands/plan.ts";
import { decideSchedule, decideTimeAdvance } from "../src/commands/time.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal } from "../src/errors.ts";
import {
  defaultEngine,
  type EngineState,
  MAX_TOLD,
  MAX_TOLD_LEARNERS,
  readableEngine,
} from "../src/state.ts";
import { settleTold } from "../src/views/held.ts";
import type { CommitContext, Entity, Knowledge } from "../src/world.ts";

const ent = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error("no header");
  return { path: `${header.kind}s/${header.id}.md`, header, body };
};
const LEARNERS = 70;
const HOLDERS = ["wren", "tam"] as const;
const CONDITIONS = ["dazed", "hexed"] as const;
const startWorld = () =>
  new Map(
    [
      ent(
        '---\nbardo: place\nid: inn\nname: "Inn"\nexits:\n  - yard: 5\n---\n',
      ),
      ent(
        '---\nbardo: place\nid: yard\nname: "Yard"\nexits:\n  - inn: 5\n---\n',
      ),
      ...HOLDERS.map((h) =>
        ent(
          `---\nbardo: character\nid: ${h}\nname: "${h.toUpperCase()}"\nat: inn\nconditions:\n  - dazed\n  - hexed\n---\n`,
        ),
      ),
      // most learners are away from the holders, so a change of theirs does not take them off
      ...Array.from({ length: LEARNERS }, (_, i) =>
        ent(
          `---\nbardo: npc\nid: n${i}\nname: "N ${i}"\nat: ${i % 10 === 0 ? "inn" : "yard"}\n---\n`,
        ),
      ),
    ].map((e) => [e.header.id, e]),
  );
const config: CampaignConfig = {
  ...defaultConfig("T"),
  party: ["wren", "tam"],
};
const knowledge = (holder: string): Knowledge => ({
  path: `knowledge/${holder}.md`,
  holder,
  text: null,
  claims: [],
});
const ctxOf = (state: EngineState, seq: number): CommitContext => ({
  seq,
  ts: "2026-11-24T10:00:00.000Z",
  today: "2026-11-24",
  minute: state.clock,
  state,
});
const startEngine: EngineState = {
  ...defaultEngine,
  timers: HOLDERS.flatMap((holder) =>
    CONDITIONS.map((condition) => ({ holder, condition, minute: 100_000 })),
  ),
};

const learnOf = (
  entities: ReadonlyMap<string, Entity>,
  state: EngineState,
  seq: number,
  who: string,
  holder: string,
  condition: string,
) =>
  decideLearn(
    {
      who,
      fact: `told at ${seq}`,
      from: null,
      name: null,
      forget: null,
      secret: null,
      condition: `${holder}:${condition}`,
    },
    { entities, knowledge: knowledge(who) },
    ctxOf(state, seq),
  );

/** The state a learn writes; a refusal or a noop throws. */
const told = (r: ReturnType<typeof learnOf>): Plan<unknown> => {
  if (isRefusal(r)) throw new Error(r.message);
  if ("noop" in r) throw new Error("noop");
  return r;
};

const step = fc.oneof(
  {
    // most often of one condition, so that a crowd of learners comes to share one told time
    weight: 60,
    arbitrary: fc.record({
      kind: fc.constant("learn" as const),
      who: fc.integer({ min: 0, max: LEARNERS - 1 }),
      holder: fc.oneof(
        { weight: 4, arbitrary: fc.constant("wren" as const) },
        fc.constant("tam" as const),
      ),
      condition: fc.oneof(
        { weight: 4, arbitrary: fc.constant("dazed" as const) },
        fc.constant("hexed" as const),
      ),
    }),
  },
  {
    weight: 1,
    // a --gm change sets the truth's end anew, unseen: the next learner is told another time
    arbitrary: fc.record({
      kind: fc.constant("retime" as const),
      holder: fc.constantFrom(...HOLDERS),
      condition: fc.constantFrom(...CONDITIONS),
      minute: fc.integer({ min: 1, max: 5000 }),
    }),
  },
  fc.record({
    kind: fc.constant("condition" as const),
    holder: fc.constantFrom(...HOLDERS),
    condition: fc.constantFrom(...CONDITIONS),
    op: fc.constantFrom("add" as const, "remove" as const),
    for: fc.constantFrom(null, "10m", "3h", "30d"),
  }),
  fc.record({
    kind: fc.constant("schedule" as const),
    gm: fc.boolean(),
    in: fc.constantFrom("5m", "2h"),
  }),
  fc.record({
    kind: fc.constant("advance" as const),
    by: fc.constantFrom("5m", "1h"),
  }),
);
type Step = typeof step extends fc.Arbitrary<infer S> ? S : never;

const tally = { full: 0 };

describe("every state the commands can write reads back (property)", () => {
  it("learn --condition, condition, time schedule and time advance never write a state the reader refuses, and never drop a told time", () => {
    fc.assert(
      fc.property(
        fc.array(step, { minLength: 1, maxLength: 400, size: "max" }),
        (steps: Step[]) => {
          const entities = startWorld();
          let state = startEngine;
          let seq = 1;
          for (const s of steps) {
            seq++;
            if (s.kind === "retime") {
              state = {
                ...state,
                timers: (state.timers ?? []).map((t) =>
                  t.holder === s.holder && t.condition === s.condition
                    ? {
                        holder: t.holder,
                        condition: t.condition,
                        minute: state.clock + s.minute,
                      }
                    : t,
                ),
              };
              continue;
            }
            const r =
              s.kind === "learn"
                ? learnOf(
                    entities,
                    state,
                    seq,
                    `n${s.who}`,
                    s.holder,
                    s.condition,
                  )
                : s.kind === "condition"
                  ? decideCondition(
                      {
                        id: s.holder,
                        op: s.op,
                        name: s.condition,
                        for: s.op === "add" ? s.for : null,
                      },
                      { entity: entities.get(s.holder) ?? null, entities },
                      ctxOf(state, seq),
                    )
                  : s.kind === "schedule"
                    ? decideSchedule(
                        {
                          text: "The bell tolls.",
                          in: s.in,
                          at: null,
                          gm: s.gm,
                        },
                        { entities, calendar: null },
                        ctxOf(state, seq),
                      )
                    : decideTimeAdvance(
                        { duration: s.by, reason: null },
                        {
                          config,
                          entities,
                          calendar: null,
                          knowledge,
                          session: null,
                        },
                        ctxOf(state, seq),
                      );
            if (isRefusal(r)) {
              expect(["TOO_LARGE", "TOO_MANY_PENDING"]).toContain(r.code);
              if (s.kind === "learn") tally.full++;
              continue;
            }
            // the store settles what a learner witnessed before it writes (store.ts writePlan)
            const p = settleTold(r as Plan<unknown>, state);
            if (p.state) {
              expect(readableEngine(p.state)).toBe(true);
              if (s.kind === "learn") {
                const timer = (p.state.timers ?? []).find(
                  (t) => t.holder === s.holder && t.condition === s.condition,
                );
                const holds = entities
                  .get(s.holder)
                  ?.header.conditions.includes(s.condition);
                // what was told is kept, never dropped to stay under a limit
                if (timer && holds)
                  expect(
                    (p.state.told ?? []).some(
                      (t) =>
                        t.holder === s.holder &&
                        t.condition === s.condition &&
                        t.minute === timer.minute &&
                        t.learners.includes(`n${s.who}`),
                    ),
                  ).toBe(true);
              }
              state = p.state;
            }
            for (const c of p.changes) {
              if (!("content" in c)) continue;
              const m = /^(?:characters|npcs)\/([a-z0-9-]+)\.md$/.exec(c.path);
              if (m?.[1]) entities.set(m[1], ent(c.content));
            }
          }
        },
      ),
      { numRuns: 60 },
    );
    // the runs reach the limits, not only stay under them
    expect(tally.full).toBeGreaterThan(0);
  });
});

describe("learn --condition at the told limits", () => {
  it(`refuses the learner past ${MAX_TOLD_LEARNERS} of one told time, and the told time past ${MAX_TOLD}, keeping the rest`, () => {
    const entities = startWorld();
    let state = startEngine;
    for (let i = 0; i < MAX_TOLD_LEARNERS; i++) {
      state =
        told(learnOf(entities, state, i + 2, `n${i}`, "wren", "dazed")).state ??
        state;
    }
    const full = learnOf(entities, state, 99, "n69", "wren", "dazed");
    expect(isRefusal(full) && full.code).toBe("TOO_LARGE");
    // the same learner told again moves within the list, which stays full
    const again = learnOf(entities, state, 100, "n0", "wren", "dazed");
    expect(isRefusal(again)).toBe(false);

    // a told time for each learner, each its own end
    state = startEngine;
    for (let i = 0; i < MAX_TOLD; i++) {
      const holder = HOLDERS[i % 2] as string;
      state = {
        ...state,
        timers: (state.timers ?? []).map((t) =>
          t.holder === holder && t.condition === "dazed"
            ? { holder, condition: "dazed", minute: 100 + i }
            : t,
        ),
      };
      state =
        told(learnOf(entities, state, i + 2, `n${i}`, holder, "dazed")).state ??
        state;
    }
    expect(state.told).toHaveLength(MAX_TOLD);
    state = {
      ...state,
      timers: (state.timers ?? []).map((t) =>
        t.holder === "wren" && t.condition === "dazed"
          ? { holder: "wren", condition: "dazed", minute: 999 }
          : t,
      ),
    };
    const past = learnOf(entities, state, 200, "n69", "wren", "dazed");
    expect(isRefusal(past) && past.code).toBe("TOO_LARGE");
    expect(isRefusal(past) && past.message).toContain(String(MAX_TOLD));
    // one who holds a told time already may be told the new one: theirs moves
    const moved = told(learnOf(entities, state, 201, "n0", "wren", "dazed"));
    expect(moved.state?.told).toHaveLength(MAX_TOLD);
  });

  it("a state past a limit the reader keeps is not readable", () => {
    const learners = Array.from(
      { length: MAX_TOLD_LEARNERS + 1 },
      (_, i) => `n${i}`,
    );
    expect(
      readableEngine({
        ...startEngine,
        told: [{ holder: "wren", condition: "dazed", learners, minute: 5 }],
      }),
    ).toBe(false);
    expect(
      readableEngine({
        ...startEngine,
        told: [
          {
            holder: "wren",
            condition: "dazed",
            learners: learners.slice(1),
            minute: 5,
          },
        ],
      }),
    ).toBe(true);
    expect(
      readableEngine({
        ...defaultEngine,
        schedule: {
          next: 1,
          pending: [
            {
              id: "c1000000000",
              text: "x",
              due: 1,
              at: null,
              gm: false,
              made: 1,
            },
          ],
        },
      }),
    ).toBe(false);
  });
});
