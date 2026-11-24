// The oracle: its odds table, its answers given the dice, the twist and its inspiration words.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decideOracle, questionWorstRolls } from "../src/commands/oracle.ts";
import type { Plan } from "../src/commands/plan.ts";
import { readTables, type TableFiles } from "../src/commands/table.ts";
import { isRefusal, type Refusal } from "../src/errors.ts";
import {
  findRerolls,
  type RollLine,
  reasonKey,
  sameReason,
} from "../src/log/events.ts";
import {
  ANSWERS,
  answerBands,
  answerFor,
  ODDS,
  YES_CHANCE,
} from "../src/oracle/oracle.ts";
import { type Rng, scriptedRng } from "../src/rng.ts";
import { starterTableText } from "../src/tables/starter.ts";
import { MAX_TABLE_ROLLS, parseTableFile } from "../src/tables/table.ts";
import type { CommitContext } from "../src/world.ts";
import { lcgRng } from "./helpers.ts";

const ctx: CommitContext = {
  seq: 9,
  ts: "2026-11-23T10:00:00.000Z",
  today: "2026-11-23",
  minute: 0,
};
const ok = (r: unknown): Plan => {
  if (isRefusal(r)) throw new Error(`${r.code}: ${r.message}`);
  return r as Plan;
};
const code = (r: unknown) => (isRefusal(r) ? (r as Refusal).code : "OK");
/** The starter inspiration tables, as switching the oracle on copies them in. */
const starterFile = (id: string) => {
  const text = starterTableText(id) ?? "";
  return [id, { text, parse: parseTableFile(text) }] as const;
};
const STARTERS: TableFiles = new Map([
  starterFile("inspiration-action"),
  starterFile("inspiration-subject"),
]);
const ask = (
  dice: number[],
  input: Partial<Parameters<typeof decideOracle>[0]> = {},
  files: TableFiles = STARTERS,
) =>
  decideOracle(
    { question: "Is the bridge guarded?", odds: "likely", gm: false, ...input },
    { files },
    ctx,
    scriptedRng(dice),
  );

describe("the oracle's odds", () => {
  it("are pinned: the d100 totals of each answer at each odds", () => {
    const table = Object.fromEntries(
      ODDS.map((o) => [
        o,
        answerBands(o).map(([a, lo, hi]) => `${a} ${lo}-${hi}`),
      ]),
    );
    expect(table).toEqual({
      certain: [
        "yes, and 1-18",
        "yes 19-72",
        "yes, but 73-90",
        "no, but 91-92",
        "no 93-98",
        "no, and 99-100",
      ],
      likely: [
        "yes, and 1-14",
        "yes 15-56",
        "yes, but 57-70",
        "no, but 71-76",
        "no 77-94",
        "no, and 95-100",
      ],
      even: [
        "yes, and 1-10",
        "yes 11-40",
        "yes, but 41-50",
        "no, but 51-60",
        "no 61-90",
        "no, and 91-100",
      ],
      unlikely: [
        "yes, and 1-6",
        "yes 7-24",
        "yes, but 25-30",
        "no, but 31-44",
        "no 45-86",
        "no, and 87-100",
      ],
      impossible: [
        "yes, and 1-2",
        "yes 3-8",
        "yes, but 9-10",
        "no, but 11-28",
        "no 29-82",
        "no, and 83-100",
      ],
    });
  });
  it("every d100 total gives exactly one answer, a yes exactly as often as the odds say, and better odds never a worse answer (property)", () => {
    for (const o of ODDS) {
      const answers = Array.from({ length: 100 }, (_, i) =>
        answerFor(i + 1, o),
      );
      expect(answers.filter((a) => a.startsWith("yes"))).toHaveLength(
        YES_CHANCE[o],
      );
      for (const a of ANSWERS) expect(answers).toContain(a);
    }
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 100 }), (n) => {
        const rank = ODDS.map((o) => ANSWERS.indexOf(answerFor(n, o)));
        for (let i = 1; i < rank.length; i++)
          expect(rank[i]).toBeGreaterThanOrEqual(rank[i - 1] ?? 0);
      }),
    );
  });
});

describe("asking the oracle", () => {
  it("answers from the d100 and logs both dice with the question as their reason", () => {
    const p = ok(ask([56, 3]));
    expect(p.output).toMatchObject({
      oracleTotal: 57,
      oracleAnswer: "yes, but",
      oracleTwist: false,
      twistWords: null,
    });
    expect(p.rolls.map((r) => [r.id, r.expr, r.reason])).toEqual([
      ["r-9", "1d100", "Is the bridge guarded?"],
      ["r-9-2", "1d20", "Is the bridge guarded?"],
    ]);
    expect(p.changes).toEqual([]);
    expect(p.summary).toBe(
      "Asked the oracle (likely): Is the bridge guarded? yes, but (57)",
    );
  });
  it("a twist rolls one word from each inspiration table, and writes no file", () => {
    const p = ok(ask([0, 19, 0, 0, 5, 5]));
    expect(p.output).toMatchObject({
      oracleAnswer: "yes, and",
      oracleTwist: true,
      twistWords: ["abandon", "the weather"],
    });
    expect(p.changes).toEqual([]);
    expect(p.warnings).toEqual([]);
    expect(p.rolls.map((r) => r.table ?? null)).toEqual([
      null,
      null,
      "inspiration-action",
      "inspiration-subject",
    ]);
  });
  it("refuses before any die when a twist table is missing, twist or not, naming the starter to copy back (review m8 P3-2)", () => {
    for (const missing of ["inspiration-action", "inspiration-subject"])
      for (const gm of [false, true]) {
        const files = new Map(STARTERS);
        files.delete(missing);
        const r = ask([], { gm }, files);
        expect(isRefusal(r) && [r.code, r.hint]).toEqual([
          "UNKNOWN_TABLE",
          `Copy the starter one back with bardo table add ${missing} --from starter:${missing}, edit it to fit the setting if you like, then ask again.`,
        ]);
      }
  });
  it("a twist rolls the campaign's own tables when it has them", () => {
    const own = (id: string, word: string) => {
      const text = `---\nbardo: table\nid: ${id}\nname: "${id}"\n---\n\n- 2: ${word}\n`;
      return [id, { text, parse: parseTableFile(text) }] as const;
    };
    const files = new Map([
      own("inspiration-action", "zqsing"),
      own("inspiration-subject", "zqmoon"),
    ]);
    const p = ok(ask([99, 19, 0, 1], {}, files));
    expect(p.output).toMatchObject({
      oracleAnswer: "no, and",
      twistWords: ["zqsing", "zqmoon"],
    });
    expect(p.changes).toEqual([]);
  });
  it("refuses bad odds, a bad question, and a player-visible question whose twist could show a GM-only table", () => {
    expect(code(ask([0, 0], { odds: "maybe" }))).toBe("USAGE");
    expect(code(ask([0, 0], { question: "two\nlines" }))).toBe("BAD_TEXT");
    const text = (starterTableText("inspiration-action") ?? "").replace(
      "bardo: table\n",
      "bardo: table\ngm: true\n",
    );
    const files = new Map([
      ...STARTERS,
      ["inspiration-action", { text, parse: parseTableFile(text) }],
    ]);
    expect(code(ask([0, 0], {}, files))).toBe("TABLE_GM_ONLY");
    const gm = ok(ask([0, 19, 0, 0, 0, 0], { gm: true }, files));
    expect(gm.rolls.every((r) => r.gm === true)).toBe(true);
    expect(gm.summary).toMatch(/^GM-only: /);
  });
  it("a twist table that some dice could not roll refuses the question before any die, twist or not (review m8 P2-1)", () => {
    const own = (id: string, entries: string[]) => {
      const text = `---\nbardo: table\nid: ${id}\nname: "${id}"\n---\n\n${entries.map((e) => `- ${e}`).join("\n")}\n`;
      return [id, { text, parse: parseTableFile(text) }] as const;
    };
    const subject = own("inspiration-subject", ["a moon", "a key"]);
    const missing = new Map([
      own("inspiration-action", ["sing {table:nope}", "wait"]),
      subject,
    ]);
    const many = new Map([
      own("inspiration-action", [
        "{table:dice}{table:dice}{table:dice}{table:dice}{table:dice}{table:dice}{table:dice}{table:dice}",
        "wait",
      ]),
      own("dice", [
        "{table:d8}{table:d8}{table:d8}{table:d8}{table:d8}{table:d8}{table:d8}{table:d8}",
        "none",
      ]),
      own("d8", ["{1d4}{1d4}{1d4}{1d4}{1d4}{1d4}{1d4}{1d4}", "calm"]),
      subject,
    ]);
    for (const files of [missing, many])
      for (const gm of [false, true]) {
        const r = ask([], { gm }, files);
        expect(isRefusal(r), JSON.stringify(r)).toBe(true);
        expect(["UNKNOWN_TABLE", "BAD_TABLE"]).toContain(code(r));
        expect(isRefusal(r) && r.message).toContain("inspiration-action");
      }
  });
  it("is deterministic given the dice (property)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ODDS),
        fc.integer({ min: 0, max: 99 }),
        fc.integer({ min: 0, max: 19 }),
        (odds, d100, d20) => {
          const dice = [d100, d20, 0, 0, 0, 0];
          const a = ok(ask(dice, { odds }));
          const b = ok(ask(dice, { odds }));
          expect(a.output).toEqual(b.output);
          expect(a.output).toMatchObject({
            oracleAnswer: answerFor(d100 + 1, odds),
            oracleTwist: d20 === 19,
          });
        },
      ),
    );
  });
  it("asking the same question again with nothing in between is a re-ask, flagged like a re-roll", () => {
    const line = (seq: number, reason: string): RollLine => ({
      v: 1,
      type: "roll",
      id: `r-${seq}`,
      seq,
      ts: "",
      minute: 0,
      expr: "1d100",
      who: null,
      reason,
      check: null,
      terms: [],
      total: 1,
    });
    const event = (seq: number, command: string) => ({
      v: 1 as const,
      seq,
      id: `ev-${seq}`,
      ts: "",
      minute: 0,
      command,
      summary: "",
      data: {},
      files: [],
      rolls: [],
      undoes: null,
      undoable: true,
    });
    const rerolls = findRerolls(
      [
        line(1, "Is it locked?"),
        line(2, "is it  LOCKED?"),
        line(4, "Is it locked?"),
      ],
      [
        event(1, "oracle"),
        event(2, "oracle"),
        event(3, "record"),
        event(4, "oracle"),
      ],
      { gm: true },
    );
    expect([...rerolls]).toEqual([["r-2", "r-1"]]);
  });
});

describe("a question asked again is the same question whatever its case, spacing or final punctuation (review m8 P3-1)", () => {
  it("compares the question normalized", () => {
    for (const again of [
      "is the bridge out",
      "  IS the   bridge\tout?!  ",
      "Is the bridge out ?",
      "is the bridge out...",
      "Is the bridge out?»",
    ])
      expect(sameReason("Is the bridge out?", again), again).toBe(true);
    for (const other of [
      "Is the bridge out, really?",
      "Is the bridge gone?",
      "Is the bridge-out?",
      "¿Is the bridge out?",
    ])
      expect(sameReason("Is the bridge out?", other), other).toBe(false);
  });
  it("case, surrounding and inner whitespace and trailing punctuation never change the key (property)", () => {
    const word = fc.stringMatching(/^[A-Za-z][a-z]{0,7}$/);
    fc.assert(
      fc.property(
        fc.array(word, { minLength: 1, maxLength: 6 }),
        fc.array(fc.constantFrom(" ", "  ", "\t"), {
          minLength: 6,
          maxLength: 6,
        }),
        fc.stringMatching(/^[ ?!.…,;:"')»]{0,4}$/),
        fc.boolean(),
        (words, gaps, tail, upper) => {
          const plain = `${words.join(" ")}?`;
          const varied = `${gaps[0]}${words
            .map((w) => (upper ? w.toUpperCase() : w.toLowerCase()))
            .reduce((s, w, i) => `${s}${i ? gaps[i] : ""}${w}`, "")}${tail}`;
          expect(reasonKey(varied)).toBe(reasonKey(plain));
        },
      ),
    );
  });
});

describe("one question makes at most MAX_TABLE_ROLLS rolls, its twist included (review m8 fixes P3-B)", () => {
  const own = (id: string, entries: string[]) => {
    const text = `---\nbardo: table\nid: ${id}\nname: "${id}"\n---\n\n${entries.map((e) => `- ${e}`).join("\n")}\n`;
    return [id, { text, parse: parseTableFile(text) }] as const;
  };
  /** An Rng that rolls a twist (its second draw, the d20, is a 20) and counts its draws. */
  const twisting = (seed: number) => {
    const inner = lcgRng(seed);
    const rng = {
      draws: 0,
      int: (n: number) => {
        rng.draws++;
        return rng.draws === 2 && n === 20 ? 19 : inner.int(n);
      },
    };
    return rng;
  };
  const askWith = (files: TableFiles, rng: Rng, gm = false) =>
    decideOracle(
      { question: "Is the bridge guarded?", odds: "even", gm },
      { files },
      ctx,
      rng,
    );
  it("refuses before any die when the two twist tables together could pass the cap, though each alone is under it", () => {
    const files = new Map([
      own("inner", ["{1d4}{1d4}{1d4}{1d4}{1d4}{1d4}{1d4}{1d4}", "calm"]),
      own("mid", [
        "{table:inner}{table:inner}{table:inner}{table:inner}{table:inner}{table:inner}{table:inner}{table:inner}",
        "plain",
      ]),
      own("inspiration-action", ["{table:mid}{table:mid}", "wait"]),
      own("inspiration-subject", ["{table:mid}{table:mid}", "a key"]),
    ]);
    for (const gm of [false, true]) {
      const rng = twisting(1);
      const r = askWith(files, rng, gm);
      expect(code(r)).toBe("BAD_TABLE");
      expect(isRefusal(r) && r.message).toContain("296");
      expect(isRefusal(r) && r.message).toContain(String(MAX_TABLE_ROLLS));
      expect(rng.draws).toBe(0);
    }
    expect(questionWorstRolls(readTables(files))).toBe(296);
    expect(questionWorstRolls(readTables(STARTERS))).toBe(4);
  });
  it("either refuses before any die or makes at most MAX_TABLE_ROLLS rolls, twist and all (property)", () => {
    const refs = (id: string, n: number) => `{table:${id}}`.repeat(n);
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 8 }),
        fc.integer({ min: 0, max: 8 }),
        fc.integer({ min: 0, max: 8 }),
        fc.integer({ min: 0, max: 8 }),
        fc.integer({ min: 0, max: 8 }),
        fc.integer({ min: 0, max: 1000 }),
        (dice, mid, action, subject, actionDice, seed) => {
          const files = new Map([
            own("inner", [`${"{1d4}".repeat(dice)}x`, "calm"]),
            own("mid", [`${refs("inner", mid)}y`, "plain"]),
            own("inspiration-action", [
              `${refs("mid", action)}${"{1d6}".repeat(actionDice)}z`,
              "wait",
            ]),
            own("inspiration-subject", [`${refs("mid", subject)}w`, "a key"]),
          ]);
          const rng = twisting(seed);
          const r = askWith(files, rng, true);
          const worst = questionWorstRolls(readTables(files));
          if (isRefusal(r)) {
            expect(rng.draws).toBe(0);
            expect(worst === null || worst > MAX_TABLE_ROLLS).toBe(true);
          } else {
            expect(r.output).toMatchObject({ oracleTwist: true });
            expect(r.rolls.length).toBeLessThanOrEqual(MAX_TABLE_ROLLS);
            expect(worst).not.toBeNull();
            expect(worst as number).toBeLessThanOrEqual(MAX_TABLE_ROLLS);
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});
