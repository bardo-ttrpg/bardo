// Invariants of several core modules that used to live in comments (m5 no-comments):
// error messages that quote nothing, stable dice ties, the canonical state file and the
// session file's GM-only section.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { appendSessionLine } from "../src/commands/session.ts";
import { type DiceSpec, roll } from "../src/dice/dice.ts";
import { EntityFileError, parseEntityFile } from "../src/entity/entityFile.ts";
import type { Rng } from "../src/rng.ts";
import { stripForPlayer } from "../src/secrets.ts";
import {
  defaultEngine,
  type EngineState,
  parseEngine,
  stateText,
} from "../src/state.ts";

describe("entity file errors quote nothing the file holds", () => {
  const SENT = "SENT0001";
  const heads = [
    `name: ${SENT}`,
    `name: "ok"\nshown_as: ${SENT}`,
    `name: "ok"\nsecret:\n  ${SENT}: "${SENT}"\n  ${SENT}: "${SENT}"`,
    `name: "ok"\nsecret:\n  key: ${SENT}`,
    `name: "ok"\nsecret:\n  ${SENT} key: "${SENT}"`,
    `name: "ok"\nfacts:\n  mood: [${SENT}`,
    `name: "ok"\ncounters:\n  hp: ${SENT}`,
    `name: "ok"\nat: ${SENT} here!`,
    `name: "ok"\nexits:\n  - ${SENT}!!`,
    `name: "ok"\nconditions:\n  - ${SENT} X`,
    `name: "ok"\naliases: [${SENT}`,
    `name: "${"x".repeat(600)}${SENT}"`,
  ];
  it("gives a code and a line, never a key, a value or a name", () => {
    let refused = 0;
    for (const h of heads) {
      const text = `---\nbardo: npc\nid: ok\n${h}\n---\nbody\n`;
      try {
        parseEntityFile(text);
      } catch (e) {
        if (!(e instanceof EntityFileError)) throw e;
        refused++;
        expect(e.message, h).not.toContain(SENT);
        expect(e.message, h).not.toContain("SENT");
      }
    }
    expect(refused).toBeGreaterThan(heads.length / 2);
  });
  it("an unterminated header is refused by code alone", () => {
    expect(() =>
      parseEntityFile(`---\nbardo: npc\nid: ok\nsecret:\n  k: "${SENT}"\n`),
    ).toThrow(/closing/);
  });
});

describe("a roll keeps the earlier die on a tie, so the result never depends on sort internals", () => {
  const rngOf = (faces: number[]): Rng => {
    let i = 0;
    return { int: () => (faces[i++] as number) - 1 };
  };
  const spec = (mode: "high" | "low", n: number, count: number): DiceSpec => ({
    count,
    sides: 6,
    keep: { mode, n },
    modifier: 0,
  });
  it("kh and kl over equal dice keep the first ones", () => {
    expect(roll(rngOf([3, 3, 3]), spec("high", 1, 3)).kept).toEqual([0]);
    expect(roll(rngOf([3, 3, 3]), spec("low", 2, 3)).kept).toEqual([0, 1]);
    expect(roll(rngOf([2, 5, 5, 1]), spec("high", 2, 4)).kept).toEqual([1, 2]);
    expect(roll(rngOf([4, 1, 4, 1]), spec("low", 2, 4)).kept).toEqual([1, 3]);
  });
  it("whatever the dice, the kept indexes are the first of the best (property)", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 6 }), {
          minLength: 1,
          maxLength: 12,
        }),
        fc.constantFrom("high", "low" as const),
        fc.integer({ min: 1, max: 12 }),
        (faces, mode, n) => {
          const keepN = Math.min(n, faces.length);
          const r = roll(
            rngOf(faces),
            spec(mode as "high" | "low", keepN, faces.length),
          );
          const best = faces
            .map((v, i) => [v, i] as const)
            .sort(
              (a, b) =>
                (mode === "high" ? b[0] - a[0] : a[0] - b[0]) || a[1] - b[1],
            )
            .slice(0, keepN)
            .map(([, i]) => i)
            .sort((a, b) => a - b);
          expect(r.kept).toEqual(best);
        },
      ),
    );
  });
});

describe("state.json has one canonical form", () => {
  const busy: EngineState = {
    clock: 485,
    fight: {
      started: 3,
      startedAt: 100,
      round: 2,
      current: 1,
      turns: 4,
      order: [
        { id: "wren", init: 7, left: null, secretInit: true },
        { id: "ide", init: null, left: { reason: "fled" } },
      ],
    },
    schedule: {
      next: 3,
      pending: [
        { id: "c2", text: "the bell", due: 500, at: null, gm: true, made: 480 },
      ],
    },
  };
  it("keys come in this order, and the fight and schedule are left out while empty", () => {
    expect(stateText(12, defaultEngine)).toBe(
      '{"bardo":1,"revision":12,"clock":0}\n',
    );
    expect(Object.keys(JSON.parse(stateText(12, busy)))).toEqual([
      "bardo",
      "revision",
      "clock",
      "fight",
      "schedule",
    ]);
  });
  it("what it writes it reads back, byte for byte apart from the revision", () => {
    for (const e of [defaultEngine, busy]) {
      const text = stateText(5, e);
      const back = parseEngine(JSON.parse(text));
      expect(back).toEqual(e);
      expect(stateText(6, back as EngineState)).toBe(
        text.replace('"revision":5', '"revision":6'),
      );
    }
  });
  it("keeps keys a later Bardo added, after its own, in their order", () => {
    const text = stateText(1, defaultEngine, { later: 1, clock: 99, bardo: 7 });
    expect(text).toBe('{"bardo":1,"revision":1,"clock":0,"later":1}\n');
  });
  it("the secret-initiative mark is written only when true, and read back as true", () => {
    const text = stateText(1, busy);
    expect(text.match(/"secretInit"/g)).toHaveLength(1);
    expect(text).toContain('"secretInit":true');
  });
});

describe("the session file keeps GM-only lines under its final heading", () => {
  const step = fc.record({
    gm: fc.boolean(),
    n: fc.integer({ min: 0, max: 999 }),
  });
  it("whatever the order of appends, a player's view holds every public line and no GM line (property)", () => {
    fc.assert(
      fc.property(fc.array(step, { minLength: 1, maxLength: 12 }), (steps) => {
        let file: string | null = null;
        for (const [i, s] of steps.entries())
          file = appendSessionLine(
            file,
            "2026-11-20",
            `- ${s.gm ? "GMLINE" : "PUBLIC"}-${i}-${s.n}`,
            s.gm,
          );
        const shown = stripForPlayer(file as string);
        for (const [i, s] of steps.entries()) {
          const line = `- ${s.gm ? "GMLINE" : "PUBLIC"}-${i}-${s.n}`;
          if (s.gm) expect(shown).not.toContain(line);
          else expect(shown).toContain(line);
        }
        expect(
          (file as string).match(/^## GM only$/gm)?.length ?? 0,
        ).toBeLessThanOrEqual(1);
      }),
    );
  });
  it("a public line goes in before the GM heading, after the last public line", () => {
    const a = appendSessionLine(null, "d", "- one", false);
    const b = appendSessionLine(a, "d", "- secret", true);
    const c = appendSessionLine(b, "d", "- two", false);
    expect(c.indexOf("- two")).toBeLessThan(c.indexOf("## GM only"));
    expect(c.indexOf("- one")).toBeLessThan(c.indexOf("- two"));
  });
});
