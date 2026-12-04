// The conditions block of an entity file, and the counter and condition commands in core.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { validateWrite } from "../src/campaign/fileKinds.ts";
import { decideCondition, decideCounter } from "../src/commands/counter.ts";
import type { Plan } from "../src/commands/plan.ts";
import {
  parseEntityFile,
  serializeEntityFile,
} from "../src/entity/entityFile.ts";
import { isRefusal, type Refusal } from "../src/errors.ts";
import type { CommitContext, Entity } from "../src/world.ts";
import { written } from "./helpers.ts";

const ok = (r: unknown): Plan => {
  if (isRefusal(r)) throw new Error(`${r.code}: ${r.message}`);
  return r as Plan;
};
const code = (r: unknown) => (isRefusal(r) ? (r as Refusal).code : "OK");
const ctx: CommitContext = {
  seq: 4,
  ts: "2026-11-19T10:00:00.000Z",
  today: "2026-11-19",
  minute: 0,
};

const WREN = `---
bardo: character
id: wren
name: "Wren"
at: inn
counters:
  hp: 8
  torches: 2
conditions:
  - tired
---

A scout.
`;
const wren = (): Entity => {
  const { header, body } = parseEntityFile(WREN);
  return { path: "characters/wren.md", header: header!, body };
};

describe("the conditions block", () => {
  it("reads, writes back byte for byte, and refuses bad names", () => {
    const { header, body } = parseEntityFile(WREN);
    expect(header?.conditions).toEqual(["tired"]);
    expect(serializeEntityFile(header!, body)).toBe(WREN);
    const bad = (line: string) => {
      try {
        parseEntityFile(WREN.replace("  - tired", line));
        return "OK";
      } catch (e) {
        return (e as { code: string }).code;
      }
    };
    expect(bad("  - Tired!")).toBe("BAD_CONDITIONS");
    expect(bad("  - tired\n  - tired")).toBe("DUPLICATE_KEY");
  });
  it("a file without conditions has none, and round-trips (property)", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.stringMatching(/^[a-z][a-z0-9_-]{0,39}$/), {
          maxLength: 32,
        }),
        (conditions) => {
          const { header, body } = parseEntityFile(WREN);
          const text = serializeEntityFile({ ...header!, conditions }, body);
          const back = parseEntityFile(text);
          expect(back.header?.conditions).toEqual(conditions);
          expect(serializeEntityFile(back.header!, back.body)).toBe(text);
        },
      ),
    );
  });
});

describe("counter", () => {
  const run = (change: string, name = "hp", reason: string | null = "hit") =>
    decideCounter(
      { id: "wren", name, change, reason },
      { entity: wren() },
      ctx,
    );
  it("adds, subtracts and sets, writing a file that reads back", () => {
    const p = ok(run("-3"));
    expect(p.output).toMatchObject({ before: 8, after: 5, delta: -3 });
    const file = p.changes[0]!;
    expect(validateWrite(file.path, written(file))).toBeNull();
    expect(parseEntityFile(written(file)).header?.counters.hp).toBe(5);
    expect(ok(run("+2")).output).toMatchObject({ after: 10 });
    expect(ok(run("=0", "stress")).output).toMatchObject({
      before: null,
      after: 0,
    });
  });
  it("reports a value at 0 or below, and gives it no other meaning", () => {
    const p = ok(run("-8"));
    expect((p.output as { atOrBelowZero: boolean }).atOrBelowZero).toBe(true);
    // the warning follows the view (counterWarnings): an NPC's counter is the GM's
    expect(p.warnings).toEqual([]);
    expect(ok(run("-10")).output).toMatchObject({
      after: -2,
      atOrBelowZero: true,
    });
    expect(ok(run("-1")).warnings).toEqual([]);
  });
  it("refuses a missing counter for +/-, a bad change or name, an unknown entity", () => {
    expect(code(run("+1", "ammo"))).toBe("UNKNOWN_COUNTER");
    expect(code(run("3"))).toBe("USAGE");
    expect(code(run("+x"))).toBe("USAGE");
    expect(code(run("+1", "HP!"))).toBe("USAGE");
    expect(code(run("+1", "status"))).toBe("USAGE"); // a key Bardo manages
    expect(code(run("+9999999999"))).toBe("USAGE");
    expect(
      code(
        decideCounter(
          { id: "x", name: "hp", change: "+1", reason: null },
          { entity: null },
          ctx,
        ),
      ),
    ).toBe("UNKNOWN_ENTITY");
  });
});

describe("condition", () => {
  const run = (op: "add" | "remove", name: string) =>
    decideCondition({ id: "wren", op, name }, { entity: wren() }, ctx);
  it("adds and removes a condition", () => {
    const p = run("add", "prone");
    const plan = ok(p);
    expect(
      parseEntityFile(written(plan.changes[0])).header?.conditions,
    ).toEqual(["tired", "prone"]);
    expect(
      parseEntityFile(written(ok(run("remove", "tired")).changes[0])).header
        ?.conditions,
    ).toEqual([]);
  });
  // review m9-fixes-2 P2-1, P2-2: the same event and the same file, whatever the truth was
  it("adding one it has, or removing one it lacks, is still an event that writes the file", () => {
    for (const [op, name] of [
      ["add", "tired"],
      ["remove", "prone"],
    ] as const) {
      const p = ok(run(op, name));
      expect(p.changes).toHaveLength(1);
      expect(parseEntityFile(written(p.changes[0])).header?.conditions).toEqual(
        ["tired"],
      );
    }
    expect(code(run("add", "Not Valid"))).toBe("USAGE");
  });
});
