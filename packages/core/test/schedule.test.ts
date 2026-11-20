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
import { isRefusal, type Refusal } from "../src/errors.ts";
import { parseKnowledge } from "../src/knowledge/knowledge.ts";
import {
  type Consequence,
  defaultEngine,
  type EngineState,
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
    expect(code(decideCancel("c9", ctx(3, s)))).toBe("UNKNOWN_CONSEQUENCE");
    const c = ok(decideCancel("c1", ctx(3, s)));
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
    expect(after.schedule.pending.map((c) => c.id)).toEqual(["c4"]);
    const fired = (p.output as { fired: { id: string; witnesses: string[] }[] })
      .fired;
    expect(fired.map((f) => [f.id, f.witnesses])).toEqual([
      ["c2", ["miller"]],
      ["c3", []],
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
          { duration: "101d", reason: null },
          world,
          ctx(3, defaultEngine),
        ),
      ),
    ).toBe("BAD_DURATION");
  });
  it("fires in time order, at most 3 per advance, and loses none (property)", () => {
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
            const fired = (p.output as { fired: { id: string }[] }).fired;
            expect(fired.length).toBeLessThanOrEqual(MAX_FIRED_PER_ADVANCE);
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
          // let the rest come due: 7 more advances fire up to 21
          for (let i = 0; i < 7; i++) advance(600);
          expect(s.schedule.pending).toEqual([]);
          expect(order.map((c) => c.id).sort()).toEqual([...all.keys()].sort());
          for (let i = 1; i < order.length; i++) {
            const a = order[i - 1] as Consequence;
            const b = order[i] as Consequence;
            expect(
              a.due < b.due ||
                (a.due === b.due &&
                  Number(a.id.slice(1)) < Number(b.id.slice(1))),
            ).toBe(true);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
