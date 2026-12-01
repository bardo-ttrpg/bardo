// Scheduled consequences, decided in core: caps, firing order, witnesses.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import type { Plan } from "../src/commands/plan.ts";
import {
  decideCancel,
  decideSchedule,
  decideTimeAdvance,
} from "../src/commands/time.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal, type Refusal, warningsSeen } from "../src/errors.ts";
import { parseKnowledge } from "../src/knowledge/knowledge.ts";
import {
  type Consequence,
  defaultEngine,
  type EngineState,
  engineFields,
  parseEngine,
} from "../src/state.ts";
import { MAX_FIRED_PER_ADVANCE, MAX_PENDING } from "../src/time/schedule.ts";
import type { CommitContext, Entity, Knowledge } from "../src/world.ts";
import { written } from "./helpers.ts";

const ok = (r: unknown): Plan => {
  if (isRefusal(r)) throw new Error(`${r.code}: ${r.message}`);
  return r as Plan;
};
const code = (r: unknown) => (isRefusal(r) ? (r as Refusal).code : "OK");
const ent = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  return { path: `${header!.kind}s/${header!.id}.md`, header: header!, body };
};
const entities = new Map(
  [
    ent('---\nbardo: place\nid: inn\nname: "Inn"\n---\n'),
    ent('---\nbardo: place\nid: mill\nname: "Mill"\n---\n'),
    ent('---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\n---\n'),
    ent('---\nbardo: npc\nid: hollis\nname: "Hollis"\nat: inn\n---\n'),
    ent('---\nbardo: npc\nid: miller\nname: "Miller"\nat: mill\n---\n'),
  ].map((e) => [e.header.id, e]),
);
const config = { ...defaultConfig("T"), party: ["wren"] };
const noKnowledge = (holder: string): Knowledge => ({
  path: `knowledge/${holder}.md`,
  holder,
  text: null,
  claims: [],
});
const world = {
  config,
  entities,
  calendar: null,
  knowledge: noKnowledge,
  session: null,
};
const ctx = (seq: number, state: EngineState): CommitContext => ({
  seq,
  ts: "2026-11-19T10:00:00.000Z",
  today: "2026-11-19",
  minute: state.clock,
  state,
});
const scheduled = (
  state: EngineState,
  text: string,
  inn: string,
  extra: { at?: string; gm?: boolean } = {},
) =>
  ok(
    decideSchedule(
      { text, in: inn, at: extra.at ?? null, gm: extra.gm ?? false },
      world,
      ctx(2, state),
    ),
  ).state as EngineState;

describe("time schedule", () => {
  it("stores a consequence with its due time, and refuses more than 20", () => {
    let s = defaultEngine;
    s = scheduled(s, "The bell rings.", "2h", { at: "inn" });
    expect(s.schedule.pending).toEqual([
      expect.objectContaining({ id: "c1", due: 120, at: "inn", gm: false }),
    ]);
    for (let i = 1; i < MAX_PENDING; i++) s = scheduled(s, `Thing ${i}.`, "1d");
    expect(s.schedule.pending).toHaveLength(MAX_PENDING);
    expect(
      code(
        decideSchedule(
          { text: "One more.", in: "1h", at: null, gm: false },
          world,
          ctx(3, s),
        ),
      ),
    ).toBe("TOO_MANY_PENDING");
  });
  it("refuses a bad duration, text or place, and cancels by id", () => {
    const s = scheduled(defaultEngine, "Rain.", "30m");
    const bad = (input: Partial<Parameters<typeof decideSchedule>[0]>) =>
      code(
        decideSchedule(
          { text: "x", in: "1h", at: null, gm: false, ...input },
          world,
          ctx(3, s),
        ),
      );
    expect(bad({ in: "soon" })).toBe("BAD_DURATION");
    expect(bad({ text: "two\nlines" })).toBe("BAD_TEXT");
    expect(bad({ at: "wren" })).toBe("NOT_A_PLACE");
    expect(bad({ at: "nowhere" })).toBe("UNKNOWN_ENTITY");
    expect(code(decideCancel("c9", ctx(3, s), [], false))).toBe(
      "UNKNOWN_CONSEQUENCE",
    );
    const c = ok(decideCancel("c1", ctx(3, s), [], false));
    expect((c.state as EngineState).schedule.pending).toEqual([]);
  });
  it("a GM-only schedule is not echoed", () => {
    const p = ok(
      decideSchedule(
        { text: "GMSECRET the thief flees.", in: "1h", at: null, gm: true },
        world,
        ctx(2, defaultEngine),
      ),
    );
    expect(JSON.stringify(p.output)).not.toContain("GMSECRET");
  });
});

describe("time advance", () => {
  it("fires what comes due; the witnesses at its place learn it", () => {
    let s = scheduled(defaultEngine, "The bell rings.", "2h", { at: "inn" });
    s = scheduled(s, "The wheel stops.", "1h", { at: "mill" });
    s = scheduled(s, "GMSECRET the thief flees.", "90m", { gm: true });
    s = scheduled(s, "Snow falls.", "5h");
    const p = ok(
      decideTimeAdvance({ duration: "3h", reason: "Wait" }, world, ctx(5, s)),
    );
    const after = p.state as EngineState;
    expect(after.clock).toBe(180);
    expect(after.schedule.pending.map((c) => c.id)).toEqual(["c3"]);
    const fired = (p.output as { fired: { id: string; witnesses: string[] }[] })
      .fired;
    expect(fired.map((f) => [f.id, f.witnesses])).toEqual([
      ["c2", ["miller"]],
      ["g1", []],
      ["c1", ["hollis", "wren"]],
    ]);
    const wren = p.changes.find((c) => c.path === "knowledge/wren.md");
    const k = parseKnowledge(written(wren));
    expect(k.ok && k.claims.map((c) => c.asserts)).toEqual(["The bell rings."]);
    const session = p.changes.find((c) => c.path.startsWith("sessions/"));
    // the GM-only one goes under ## GM only
    expect(written(session)).toMatch(/## GM only[\s\S]*GMSECRET/);
  });
  it("without --at, it happens where the party stands", () => {
    const s = scheduled(defaultEngine, "A crow lands.", "10m");
    const p = ok(
      decideTimeAdvance({ duration: "1h", reason: null }, world, ctx(3, s)),
    );
    expect(
      (p.output as { fired: { place: string; witnesses: string[] }[] })
        .fired[0],
    ).toMatchObject({ place: "inn", witnesses: ["hollis", "wren"] });
  });
  it("refuses a bad duration", () => {
    expect(
      code(
        decideTimeAdvance(
          { duration: "0m", reason: null },
          world,
          ctx(3, defaultEngine),
        ),
      ),
    ).toBe("BAD_DURATION");
    expect(
      code(
        decideTimeAdvance(
          { duration: "3651d", reason: null },
          world,
          ctx(3, defaultEngine),
        ),
      ),
    ).toBe("BAD_DURATION");
  });
  it("fires each schedule in time order, at most MAX_FIRED_PER_ADVANCE of each per advance, and loses none (property)", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 600 }), {
          minLength: 0,
          maxLength: MAX_PENDING,
        }),
        fc.array(fc.integer({ min: 1, max: 300 }), {
          minLength: 1,
          maxLength: 8,
        }),
        (dues, steps) => {
          let s: EngineState = defaultEngine;
          for (const [i, due] of dues.entries())
            s = scheduled(s, `Event ${i}.`, `${due}m`, {
              at: i % 2 ? "inn" : "mill",
              gm: i % 3 === 0,
            });
          const all = new Map(
            s.schedule.pending.map((c) => [c.id, c] as const),
          );
          const order: Consequence[] = [];
          let seq = 10;
          const advance = (minutes: number) => {
            const p = ok(
              decideTimeAdvance(
                { duration: `${minutes}m`, reason: null },
                world,
                ctx(seq++, s),
              ),
            );
            const fired = (p.output as { fired: { id: string; gm: boolean }[] })
              .fired;
            for (const gm of [false, true])
              expect(
                fired.filter((f) => f.gm === gm).length,
              ).toBeLessThanOrEqual(MAX_FIRED_PER_ADVANCE);
            const next = p.state as EngineState;
            for (const f of fired) {
              const c = all.get(f.id) as Consequence;
              expect(c.due).toBeLessThanOrEqual(next.clock);
              order.push(c);
            }
            // nothing due is dropped: it fired now or is still pending
            for (const c of s.schedule.pending)
              expect(
                fired.some((f) => f.id === c.id) ||
                  next.schedule.pending.some((p) => p.id === c.id),
              ).toBe(true);
            s = next;
          };
          for (const m of steps) advance(m);
          // let the rest come due: 7 more advances fire up to 21 of each
          for (let i = 0; i < 7; i++) advance(600);
          expect(s.schedule.pending).toEqual([]);
          expect(order.map((c) => c.id).sort()).toEqual([...all.keys()].sort());
          for (const gm of [false, true]) {
            const own = order.filter((c) => c.gm === gm);
            for (let i = 1; i < own.length; i++) {
              const a = own[i - 1] as Consequence;
              const b = own[i] as Consequence;
              expect(
                a.due < b.due ||
                  (a.due === b.due &&
                    Number(a.id.slice(1)) < Number(b.id.slice(1))),
              ).toBe(true);
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

/** The party's warnings: the ones a player view shows. */
const seen = (p: Plan, gm: boolean) => warningsSeen(p.warnings, gm);

describe("the public schedule and the GM's (review m10-fixes-2 P1-1, P2-1, P3-1)", () => {
  it("the public schedule behaves exactly as if no GM-only consequence existed (property)", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            gm: fc.boolean(),
            due: fc.integer({ min: 1, max: 240 }),
          }),
          { maxLength: 30 },
        ),
        fc.array(fc.integer({ min: 1, max: 200 }), {
          minLength: 1,
          maxLength: 6,
        }),
        (made, steps) => {
          // the full world, and the party's: the same play with no GM-only consequence in it
          let full: EngineState = defaultEngine;
          let party: EngineState = defaultEngine;
          let seq = 2;
          for (const [i, c] of made.entries()) {
            const input = {
              text: `Event ${i}.`,
              in: `${c.due}m`,
              at: i % 2 ? "inn" : null,
              gm: c.gm,
            };
            const f = decideSchedule(input, world, ctx(seq, full));
            if (!isRefusal(f)) full = f.state as EngineState;
            if (!c.gm) {
              const p = decideSchedule(input, world, ctx(seq, party));
              expect(code(p)).toBe(code(f));
              if (!isRefusal(p) && !isRefusal(f)) {
                expect(p.output.id).toBe(f.output.id);
                expect(seen(p, false)).toEqual(seen(f, false));
                party = p.state as EngineState;
              }
            }
            seq++;
          }
          for (const m of steps) {
            const f = ok(
              decideTimeAdvance(
                { duration: `${m}m`, reason: null },
                world,
                ctx(seq, full),
              ),
            );
            const p = ok(
              decideTimeAdvance(
                { duration: `${m}m`, reason: null },
                world,
                ctx(seq, party),
              ),
            );
            seq++;
            const fired = (x: Plan) =>
              (x.output as { fired: { gm: boolean }[] }).fired.filter(
                (y) => !y.gm,
              );
            expect(fired(f)).toEqual(fired(p));
            expect(seen(f, false)).toEqual(seen(p, false));
            full = f.state as EngineState;
            party = p.state as EngineState;
            expect(full.schedule.pending.filter((c) => !c.gm)).toEqual(
              party.schedule.pending,
            );
            expect(full.schedule.next).toBe(party.schedule.next);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it("numbers GM-only consequences g1, g2 apart from the public c1, c2", () => {
    let s = scheduled(defaultEngine, "Hidden.", "1h", { gm: true });
    s = scheduled(s, "Public.", "1h");
    s = scheduled(s, "Hidden again.", "1h", { gm: true });
    expect(s.schedule.pending.map((c) => c.id)).toEqual(["g1", "c1", "g2"]);
    expect(code(decideCancel("g2", ctx(5, s), [], true))).toBe("OK");
    // without --gm, a GM-only one is refused as an unknown id is
    const refusal = (id: string) =>
      JSON.stringify(decideCancel(id, ctx(5, s), [], false)).replaceAll(
        id,
        "<id>",
      );
    expect(refusal("g2")).toBe(refusal("g9"));
    // the state reads back as it was written
    const back = parseEngine(JSON.parse(JSON.stringify(engineFields(s))));
    expect(back).toEqual(s);
  });

  it("keeps an older campaign's mixed c ids, and numbers new ones by the rule", () => {
    const old = parseEngine({
      clock: 0,
      schedule: {
        next: 4,
        pending: [
          {
            id: "c1",
            text: "Old hidden.",
            due: 60,
            at: null,
            gm: true,
            made: 2,
          },
          {
            id: "c3",
            text: "Old public.",
            due: 60,
            at: null,
            gm: false,
            made: 4,
          },
        ],
      },
    });
    expect(old).not.toBeNull();
    let s = old as EngineState;
    s = scheduled(s, "New hidden.", "1h", { gm: true });
    s = scheduled(s, "New public.", "1h");
    expect(s.schedule.pending.map((c) => [c.id, c.gm])).toEqual([
      ["c1", true],
      ["c3", false],
      ["g1", true],
      ["c4", false],
    ]);
    expect(code(decideCancel("c1", ctx(5, s), [], true))).toBe("OK");
    expect(code(decideCancel("c1", ctx(5, s), [], false))).toBe(
      "UNKNOWN_CONSEQUENCE",
    );
    // a g id is GM-only by its name
    expect(
      parseEngine({
        clock: 0,
        schedule: {
          next: 1,
          nextGm: 2,
          pending: [
            { id: "g1", text: "X.", due: 60, at: null, gm: false, made: 2 },
          ],
        },
      }),
    ).toBeNull();
  });

  it("caps each schedule's fires per advance on its own, and warns each view of its own", () => {
    let s: EngineState = defaultEngine;
    for (let i = 1; i <= MAX_FIRED_PER_ADVANCE + 1; i++)
      s = scheduled(s, `Hidden ${i}.`, "1m", { gm: true });
    s = scheduled(s, "The bell tolls.", "2m");
    const p = ok(
      decideTimeAdvance({ duration: "5m", reason: null }, world, ctx(9, s)),
    );
    const fired = (p.output as { fired: { id: string }[] }).fired;
    expect(fired.map((f) => f.id)).toEqual([
      ...Array.from({ length: MAX_FIRED_PER_ADVANCE }, (_, i) => `g${i + 1}`),
      "c1",
    ]);
    expect(seen(p, false)).toEqual([]);
    expect(seen(p, true)).toEqual([
      expect.objectContaining({
        code: "CONSEQUENCES_DEFERRED",
        message: expect.stringContaining("1 more GM-only"),
      }),
    ]);
    // one public one more than fire: the party hears of the one deferred
    let q: EngineState = defaultEngine;
    for (let i = 1; i <= MAX_FIRED_PER_ADVANCE + 1; i++)
      q = scheduled(q, `Bell ${i}.`, "1m");
    const r = ok(
      decideTimeAdvance({ duration: "5m", reason: null }, world, ctx(9, q)),
    );
    expect(seen(r, false)).toEqual([
      {
        code: "CONSEQUENCES_DEFERRED",
        message: `1 more scheduled consequence(s) or clock tick(s) came due; at most ${MAX_FIRED_PER_ADVANCE} fire per advance, so the rest fire first on the next one.`,
      },
    ]);
    expect(seen(r, true).map((w) => w.code)).toEqual(["CONSEQUENCES_DEFERRED"]);
  });

  it("counts each schedule's pending limit on its own, and the party's refusal counts only its own", () => {
    let s: EngineState = defaultEngine;
    for (let i = 0; i < MAX_PENDING; i++)
      s = scheduled(s, `Hidden ${i}.`, "3d", { gm: true });
    const gmMore = decideSchedule(
      { text: "One more.", in: "1h", at: null, gm: true },
      world,
      ctx(3, s),
    );
    expect(code(gmMore)).toBe("TOO_MANY_PENDING");
    expect(isRefusal(gmMore) && gmMore.message).toContain("GM-only");
    for (let i = 0; i < MAX_PENDING; i++) s = scheduled(s, `Bell ${i}.`, "3d");
    const more = decideSchedule(
      { text: "One more.", in: "1h", at: null, gm: false },
      world,
      ctx(3, s),
    );
    expect(code(more)).toBe("TOO_MANY_PENDING");
    expect(isRefusal(more) && more.message).toBe(
      `${MAX_PENDING} consequences are already pending (at most ${MAX_PENDING}).`,
    );
  });
});
