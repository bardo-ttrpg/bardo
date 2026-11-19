// Ported from bardo_old apps/web/tests/unit/travel-route: the route over the location graph.
// Changes from the old planner: places are named by id (the agent passes ids; names are shown
// through the view lens), the route is the shortest by minutes over exits rather than by hops,
// legs take their minutes from the exits, and an unknown leg time is refused, naming the leg.
// The old free-text destination matching and travel-sentence parsing are not ported.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Exit } from "../src/entity/entityFile.ts";
import { MAX_TRAVEL_LEGS, planRoute } from "../src/travel/route.ts";

const g = (edges: Record<string, [string, number | null][]>) =>
  new Map<string, readonly Exit[]>(
    Object.entries(edges).map(([k, v]) => [
      k,
      v.map(([to, minutes]) => ({ to, minutes })),
    ]),
  );
const graph = g({
  inn: [["lane", 5]],
  lane: [
    ["inn", 5],
    ["ford", 10],
  ],
  ford: [
    ["lane", 10],
    ["vault", 30],
  ],
  vault: [["ford", 30]],
  mill: [],
});

describe("planRoute", () => {
  it("finds the route and totals the leg minutes", () => {
    expect(planRoute({ from: "inn", to: "ford", graph })).toEqual({
      ok: true,
      legs: [
        { from: "inn", to: "lane", minutes: 5 },
        { from: "lane", to: "ford", minutes: 10 },
      ],
      minutes: 15,
    });
  });
  it("takes the shortest route by minutes, not by legs", () => {
    const loop = g({
      a: [
        ["d", 100],
        ["b", 10],
      ],
      b: [["c", 10]],
      c: [["d", 10]],
      d: [],
    });
    const r = planRoute({ from: "a", to: "d", graph: loop });
    expect(r).toMatchObject({ ok: true, minutes: 30 });
    expect(r.ok && r.legs.map((l) => l.to)).toEqual(["b", "c", "d"]);
  });
  it("says already there for the current place", () => {
    expect(planRoute({ from: "inn", to: "inn", graph })).toEqual({
      ok: false,
      code: "ALREADY_THERE",
    });
  });
  it("refuses an unreachable place", () => {
    expect(planRoute({ from: "inn", to: "mill", graph })).toEqual({
      ok: false,
      code: "NO_ROUTE",
    });
    expect(planRoute({ from: "inn", to: "nowhere", graph })).toEqual({
      ok: false,
      code: "NO_ROUTE",
    });
  });
  it("refuses a route whose only way has a leg without a time, naming the leg", () => {
    const unknown = g({ a: [["b", 5]], b: [["c", null]], c: [] });
    expect(planRoute({ from: "a", to: "c", graph: unknown })).toEqual({
      ok: false,
      code: "LEG_TIME_UNKNOWN",
      leg: { from: "b", to: "c", minutes: null },
    });
    // a timed way round is taken instead
    const around = g({
      a: [
        ["b", 5],
        ["x", 50],
      ],
      b: [["c", null]],
      x: [["c", 50]],
      c: [],
    });
    expect(planRoute({ from: "a", to: "c", graph: around })).toMatchObject({
      ok: true,
      minutes: 100,
    });
  });
  it("exits are one-way", () => {
    const oneWay = g({ a: [["b", 5]], b: [] });
    expect(planRoute({ from: "b", to: "a", graph: oneWay }).ok).toBe(false);
  });
  it("is bounded in path length", () => {
    const edges: Record<string, [string, number][]> = {};
    for (let i = 0; i < 20; i++)
      edges[`p${i}`] = i < 19 ? [[`p${i + 1}`, 1]] : [];
    expect(
      planRoute({ from: "p0", to: `p${MAX_TRAVEL_LEGS}`, graph: g(edges) }).ok,
    ).toBe(true);
    expect(planRoute({ from: "p0", to: "p19", graph: g(edges) })).toMatchObject(
      {
        ok: false,
        code: "NO_ROUTE",
      },
    );
  });
  // Review m2 F8: the cheapest route overall is too long, but a dearer one fits the cap.
  it("finds the cheapest route within the leg cap when a cheaper one is too long", () => {
    const edges: Record<string, [string, number][]> = {
      start: [
        ["c1", 1],
        ["a", 10],
        ["end", 50],
      ],
      a: [["b", 10]],
      b: [["end", 20]],
    };
    for (let i = 1; i <= 12; i++)
      edges[`c${i}`] = [[i < 12 ? `c${i + 1}` : "end", 1]];
    const r = planRoute({ from: "start", to: "end", graph: g(edges) });
    expect(r).toMatchObject({ ok: true, minutes: 40 });
    if (r.ok) expect(r.legs.map((l) => l.to)).toEqual(["a", "b", "end"]);
    // with no dearer way, the 13-leg route is still refused
    delete edges.a;
    (edges.start as [string, number][]).splice(1, 2);
    expect(
      planRoute({ from: "start", to: "end", graph: g(edges) }),
    ).toMatchObject({ ok: false, code: "NO_ROUTE" });
  });
  it("is the cheapest route of at most MAX_TRAVEL_LEGS legs (property)", () => {
    // Brute force over every simple path of small random graphs.
    const node = fc.integer({ min: 0, max: 5 });
    const edge = fc.tuple(node, node, fc.integer({ min: 1, max: 9 }));
    fc.assert(
      fc.property(fc.array(edge, { maxLength: 18 }), node, (es, to) => {
        const edges: Record<string, [string, number][]> = {};
        for (const [a, b, m] of es) {
          const out = edges[`n${a}`] ?? [];
          if (a !== b && !out.some(([t]) => t === `n${b}`))
            edges[`n${a}`] = [...out, [`n${b}`, m]];
        }
        const graph = g(edges);
        let best: number | null = null;
        const walk = (
          at: string,
          seen: Set<string>,
          cost: number,
          legs: number,
        ) => {
          if (at === `n${to}`) {
            if (best === null || cost < best) best = cost;
            return;
          }
          if (legs === MAX_TRAVEL_LEGS) return;
          for (const e of graph.get(at) ?? [])
            if (!seen.has(e.to))
              walk(
                e.to,
                new Set([...seen, e.to]),
                cost + (e.minutes as number),
                legs + 1,
              );
        };
        if (to === 0) return;
        walk("n0", new Set(["n0"]), 0, 0);
        const r = planRoute({ from: "n0", to: `n${to}`, graph });
        if (best === null) expect(r.ok).toBe(false);
        else expect(r).toMatchObject({ ok: true, minutes: best });
      }),
      { numRuns: 300 },
    );
  });
  it("the route's length is the sum of its leg times (property)", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(
            fc.integer({ min: 0, max: 7 }),
            fc.integer({ min: 0, max: 7 }),
            fc.integer({ min: 0, max: 500 }),
          ),
          { maxLength: 30 },
        ),
        fc.integer({ min: 0, max: 7 }),
        (edges, target) => {
          const m = new Map<string, Exit[]>();
          for (const [a, b, min] of edges) {
            if (a === b) continue;
            const list = m.get(`n${a}`) ?? [];
            if (!list.some((e) => e.to === `n${b}`))
              list.push({ to: `n${b}`, minutes: min });
            m.set(`n${a}`, list);
          }
          const r = planRoute({ from: "n0", to: `n${target}`, graph: m });
          if (!r.ok) return;
          expect(r.minutes).toBe(
            r.legs.reduce((s, l) => s + (l.minutes as number), 0),
          );
          // legs chain from the start to the destination along real exits
          expect(r.legs[0]?.from).toBe("n0");
          expect(r.legs.at(-1)?.to).toBe(`n${target}`);
          for (const [i, l] of r.legs.entries()) {
            if (i > 0) expect(l.from).toBe(r.legs[i - 1]?.to);
            expect(
              m
                .get(l.from)
                ?.some((e) => e.to === l.to && e.minutes === l.minutes),
            ).toBe(true);
          }
          // no route is shorter: every single exit from the start to the target is not faster
          const direct = m.get("n0")?.find((e) => e.to === `n${target}`);
          if (direct)
            expect(r.minutes).toBeLessThanOrEqual(direct.minutes as number);
        },
      ),
      { numRuns: 500 },
    );
  });
});
