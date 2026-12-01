// Random tables: the file format, its validation, rolling with inline dice and named tables,
// the starter tables, and the table commands decided in core.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Plan } from "../src/commands/plan.ts";
import {
  crossIssueText,
  decideTableAdd,
  decideTableRoll,
  gmLoggedTables,
  MAX_TABLE_COUNT,
  type TableFiles,
  tableCountLimit,
  tableList,
  tableShow,
} from "../src/commands/table.ts";
import { isRefusal, type Refusal } from "../src/errors.ts";
import { scriptedRng } from "../src/rng.ts";
import { entryFor, MAX_TABLE_ROLLS, rollTable } from "../src/tables/roll.ts";
import { STARTER_NAMES, starterTableText } from "../src/tables/starter.ts";
import {
  crossTableIssues,
  outcomes,
  parseTableFile,
  type Table,
  tableDiceOf,
} from "../src/tables/table.ts";
import type { CommitContext } from "../src/world.ts";
import { lcgRng, written } from "./helpers.ts";

const ctx: CommitContext = {
  seq: 7,
  ts: "2026-11-23T10:00:00.000Z",
  today: "2026-11-23",
  minute: 0,
};
const ok = (r: unknown): Plan => {
  if (isRefusal(r)) throw new Error(`${r.code}: ${r.message}`);
  return r as Plan;
};
const code = (r: unknown) => (isRefusal(r) ? (r as Refusal).code : "OK");

const file = (
  id: string,
  head: string,
  entries: readonly string[],
  body = "",
) =>
  `---\nbardo: table\nid: ${id}\nname: "${id} table"\n${head}---\n\n# ${id}\n\n${body}${entries.map((e) => `- ${e}`).join("\n")}\n`;
const table = (text: string): Table => {
  const p = parseTableFile(text);
  if (!p.ok) throw new Error(`${p.issue} ${p.line ?? ""}`);
  return p.table;
};
const issue = (text: string) => {
  const p = parseTableFile(text);
  return p.ok ? "OK" : p.issue;
};
const filesOf = (...texts: string[]): TableFiles =>
  new Map(
    texts.map((text) => {
      const parse = parseTableFile(text);
      const id = /\nid: ([^\n]+)\n/.exec(text)?.[1] ?? "";
      return [id, { text, parse }];
    }),
  );

describe("a table file", () => {
  it("reads a dice table, a d66 table and a weighted one", () => {
    const t = table(
      file("weather", "dice: 2d6\n", ["2-4: rain", "5-9: cloud", "10-12: sun"]),
    );
    expect(t).toMatchObject({
      id: "weather",
      name: "weather table",
      gm: false,
    });
    expect(t.entries.map((e) => [e.min, e.max, e.text])).toEqual([
      [2, 4, "rain"],
      [5, 9, "cloud"],
      [10, 12, "sun"],
    ]);
    const d66 = table(file("d", "dice: d66\n", ["11-36: low", "41-66: high"]));
    expect(d66.dice).toEqual({ kind: "d66" });
    const w = table(
      file("w", "", ["3: wolves", "a lone rider", "2: {1d4} merchants"]),
    );
    expect(w.entries.map((e) => e.weight)).toEqual([3, 1, 2]);
    expect(w.entries[2]?.pieces).toMatchObject([
      { kind: "dice", notation: "1d4" },
      { kind: "text", text: " merchants" },
    ]);
  });
  it("is GM-only by its header flag, and keeps GM-only notes out of a player's body", () => {
    const t = table(
      file(
        "plot",
        "gm: true\n",
        ["a", "b"],
        "Notes.\n\n## GM only\n\nThe twist is near.\n\n# Entries\n\n",
      ),
    );
    expect(t.gm).toBe(true);
    expect(t.body).toContain("The twist is near.");
  });
  it.each([
    [file("x", "dice: 2d6\n", ["2-6: a", "8-12: b"]), "RANGE_GAP"],
    [file("x", "dice: 2d6\n", ["2-7: a", "7-12: b"]), "RANGE_OVERLAP"],
    [file("x", "dice: 2d6\n", ["1-6: a", "7-12: b"]), "RANGE_OUT_OF_DICE"],
    [file("x", "dice: 2d6\n", ["a", "b"]), "MISSING_RANGE"],
    [file("x", "dice: d66\n", ["11-36: a", "41-67: b"]), "RANGE_OUT_OF_DICE"],
    [file("x", "dice: d66\n", ["11-35: a", "41-66: b"]), "RANGE_GAP"],
    [file("x", "dice: 3d6!\n", ["3-18: a"]), "BAD_DICE"],
    [file("x", "dice: 2d6+STR\n", ["a"]), "BAD_DICE"],
    [file("x", "dice: 4dF\n", ["a"]), "BAD_DICE"],
    [file("x", "", ["0: a", "b"]), "BAD_WEIGHT"],
    [file("x", "", ["999: a", "2: b"]), "WEIGHT_TOO_LARGE"],
    [file("x", "", ["only"]), "ONE_ENTRY"],
    [file("x", "", []), "NO_ENTRIES"],
    [file("x", "", ["{2x6} a", "b"]), "BAD_PLACEHOLDER"],
    [file("x", "", ["{1d4+STR} a", "b"]), "BAD_PLACEHOLDER"],
    [file("x", "", ["a } b", "b"]), "BAD_PLACEHOLDER"],
    [file("x", "", ["{table:Bad} a", "b"]), "BAD_PLACEHOLDER"],
    [file("x", "", [`${"{1d4}".repeat(9)}`, "b"]), "TOO_MANY_PLACEHOLDERS"],
    [file("x", "", ["x".repeat(301), "b"]), "BAD_ENTRY"],
    [
      file(
        "x",
        "",
        Array.from({ length: 201 }, (_, i) => `e${i}`),
      ),
      "TOO_MANY_ENTRIES",
    ],
    [file("x", "colour: red\n", ["a", "b"]), "UNKNOWN_KEY"],
    [file("x", "gm: yes\n", ["a", "b"]), "BAD_GM"],
    [file("x", "", ["a"], "## GM only\n\n"), "ENTRY_IN_GM_SECTION"],
    ["---\nbardo: table\nid: x\n---\n- a\n- b\n", "MISSING_NAME"],
    ["no header", "NO_HEADER"],
    [`${file("x", "", ["a", "b"])}${"z".repeat(64 * 1024)}`, "TOO_LARGE"],
  ])("refuses %#", (text, want) => {
    expect(issue(text)).toBe(want);
  });
  it("ranges that tile the dice in any order read, and every total lands on one entry (property)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("1d6", "2d6", "1d20", "1d100", "3d6", "d66", "1d8+2"),
        fc.array(fc.nat(), { maxLength: 12 }),
        fc.nat(),
        (dice, cuts, shuffle) => {
          const d = tableDiceOf(dice);
          if (!d) throw new Error(dice);
          const all = outcomes(d);
          const at = [...new Set(cuts.map((c) => c % all.length))]
            .filter((c) => c > 0)
            .sort((a, b) => a - b);
          const bounds = [0, ...at, all.length];
          const entries = bounds.slice(0, -1).map((lo, i) => {
            const a = all[lo]!;
            const b = all[(bounds[i + 1] ?? all.length) - 1]!;
            return `${a === b ? a : `${a}-${b}`}: entry ${i}`;
          });
          const order = entries.map((_, i) => (i + shuffle) % entries.length);
          const t = table(
            file(
              "t",
              `dice: ${dice}\n`,
              order.map((i) => entries[i]!),
            ),
          );
          for (const n of all) expect(entryFor(t, n)).toBeGreaterThanOrEqual(0);
          if (entries.length > 1) {
            const dropped = order.slice(1).map((i) => entries[i]!);
            expect(issue(file("t", `dice: ${dice}\n`, dropped))).toBe(
              "RANGE_GAP",
            );
          }
        },
      ),
      { numRuns: 300 },
    );
  });
  it("a weighted table gives each entry exactly its weight's share of the die (property)", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 20 }), {
          minLength: 2,
          maxLength: 10,
        }),
        (weights) => {
          const t = table(
            file(
              "w",
              "",
              weights.map((w, i) => `${w}: e${i}`),
            ),
          );
          const total = weights.reduce((a, b) => a + b, 0);
          const counts = weights.map(() => 0);
          for (let n = 1; n <= total; n++) {
            const i = entryFor(t, n);
            counts[i] = (counts[i] ?? 0) + 1;
          }
          expect(counts).toEqual(weights);
        },
      ),
    );
  });
});

describe("tables together", () => {
  const a = table(file("a", "", ["x {table:b}", "y"]));
  const b = table(file("b", "", ["z {table:c}", "w"]));
  const c = table(file("c", "", ["v", "u"]));
  it("name tables that exist, without a loop, at most 4 deep, and a player table names no GM-only table", () => {
    expect(
      crossTableIssues(
        new Map([
          ["a", a],
          ["b", b],
          ["c", c],
        ]),
      ),
    ).toEqual([]);
    expect(crossTableIssues(new Map([["a", a]]))).toEqual([
      ["a", "UNKNOWN_TABLE", "b"],
    ]);
    const loop = table(file("c", "", ["{table:a}", "u"]));
    expect(
      crossTableIssues(
        new Map([
          ["a", a],
          ["b", b],
          ["c", loop],
        ]),
      ).map((x) => x[1]),
    ).toEqual(["TABLE_CYCLE", "TABLE_CYCLE", "TABLE_CYCLE"]);
    const gmC = table(file("c", "gm: true\n", ["v", "u"]));
    expect(
      crossTableIssues(
        new Map([
          ["a", a],
          ["b", b],
          ["c", gmC],
        ]),
      ),
    ).toEqual([["b", "GM_TABLE_REF", "c"]]);
    const chain = ["t1", "t2", "t3", "t4", "t5"].map((id, i, ids) =>
      table(
        file(id, "", [ids[i + 1] ? `{table:${ids[i + 1]}}` : "end", "stop"]),
      ),
    );
    expect(
      crossTableIssues(new Map(chain.map((t) => [t.id, t]))).map((x) => x[0]),
    ).toEqual(["t1"]);
  });
});

describe("rolling on a table", () => {
  const files = filesOf(
    file("road", "dice: 1d6\n", [
      "1-3: {1d4} wolves near {table:place}",
      "4-6: nothing",
    ]),
    file("place", "", ["the ford", "the mill"]),
  );
  const tables = new Map(
    [...files.entries()].map(([id, f]) => [
      id,
      (f.parse as { table: Table }).table,
    ]),
  );
  it("fills in inline dice and named tables, and logs every die with the chosen entry", () => {
    const r = rollTable(scriptedRng([1, 2, 1]), "road", 1, {
      lookup: (id) => tables.get(id) ?? null,
      who: null,
      reason: "the road",
      gm: false,
      rollId: (n) => (n === 0 ? "r-7" : `r-7-${n + 1}`),
    });
    if (!r.ok) throw new Error(r.issue);
    expect(r.picks[0]).toMatchObject({
      total: 2,
      text: "3 wolves near the mill",
    });
    expect(
      r.rolls.map((x) => [x.id, x.expr, x.total, x.table, x.entry]),
    ).toEqual([
      ["r-7", "1d6", 2, "road", "3 wolves near the mill"],
      ["r-7-2", "1d4", 3, "road", undefined],
      ["r-7-3", "1d2", 2, "place", "the mill"],
    ]);
  });
  it("decides a roll: GM-only tables need --gm, the count and reason are checked", () => {
    const roll = (
      input: Partial<Parameters<typeof decideTableRoll>[0]>,
      f = files,
    ) =>
      decideTableRoll(
        { id: "road", count: 1, who: null, reason: "x", gm: false, ...input },
        { files: f },
        ctx,
        lcgRng(1),
      );
    const p = ok(roll({ count: 3 }));
    expect(p.data).toMatchObject({ action: "roll", table: "road", count: 3 });
    expect(p.rolls[0]?.id).toBe("r-7");
    expect(code(roll({ count: 0 }))).toBe("USAGE");
    expect(code(roll({ count: 21 }))).toBe("USAGE");
    expect(code(roll({ id: "nope" }))).toBe("UNKNOWN_TABLE");
    expect(ok(roll({ reason: null })).warnings.map((w) => w.code)).toEqual([
      "ROLL_WITHOUT_REASON",
    ]);
    const gmPlace = filesOf(
      file("road", "dice: 1d6\n", ["1-3: near {table:place}", "4-6: nothing"]),
      file("place", "gm: true\n", ["the ford", "the mill"]),
    );
    expect(code(roll({}, gmPlace))).toBe("TABLE_GM_ONLY");
    expect(code(roll({ id: "place" }, gmPlace))).toBe("TABLE_GM_ONLY");
    const gm = ok(roll({ id: "place", gm: true }, gmPlace));
    expect(gm.rolls.every((x) => x.gm === true)).toBe(true);
    expect(gm.data).toMatchObject({ gm: true });
    expect(code(roll({ gm: true }, gmPlace))).toBe("OK");
  });
});

describe("table add", () => {
  const add = (
    input: Partial<Parameters<typeof decideTableAdd>[0]>,
    files: TableFiles = new Map(),
  ) =>
    decideTableAdd(
      {
        id: "loot",
        name: "Loot",
        entries: ["2: a copper", "a ring"],
        dice: null,
        gm: false,
        text: null,
        from: null,
        ...input,
      },
      { exists: false, files },
      ctx,
    );
  it("writes a file that reads back, and refuses what would not", () => {
    const p = ok(add({}));
    expect(p.changes[0]?.path).toBe("tables/loot.md");
    expect(parseTableFile(written(p.changes[0])).ok).toBe(true);
    expect(code(add({ entries: [] }))).toBe("USAGE");
    expect(code(add({ dice: "1d6", entries: ["1-3: a", "5-6: b"] }))).toBe(
      "BAD_TABLE",
    );
    expect(code(add({ entries: ["{table:gone} a", "b"] }))).toBe("BAD_TABLE");
    expect(code(add({ id: "AGENTS" }))).toBe("BAD_ID");
    expect(
      code(
        decideTableAdd(
          {
            id: "loot",
            name: "L",
            entries: ["a", "b"],
            dice: null,
            gm: false,
            text: null,
            from: null,
          },
          { exists: true, files: new Map() },
          ctx,
        ),
      ),
    ).toBe("TABLE_EXISTS");
  });
  it("copies a starter table under the id given", () => {
    const p = ok(
      add({ id: "traits", name: null, entries: [], from: "starter:npc-trait" }),
    );
    const t = table(written(p.changes[0]));
    expect(t.id).toBe("traits");
    expect(t.entries).toHaveLength(20);
    expect(p.data).toMatchObject({
      action: "add",
      table: "traits",
      from: "npc-trait",
    });
    expect(code(add({ from: "starter:nope" }))).toBe("USAGE");
    expect(code(add({ from: "starter:npc-trait" }))).toBe("USAGE");
  });
});

describe("the starter tables", () => {
  it("each read, cover their dice, and name no other table", () => {
    expect(STARTER_NAMES).toEqual([
      "inspiration-action",
      "inspiration-subject",
      "npc-trait",
      "complication",
      "place-detail",
      // M13: the items module's, whose entries each describe an item
      "items-trinkets",
      "items-gear",
      // M14: Bardo's own starter encounter tables
      "encounter-road",
      "encounter-night",
    ]);
    for (const name of STARTER_NAMES) {
      const t = table(starterTableText(name) ?? "");
      expect(t.id).toBe(name);
      expect(crossTableIssues(new Map([[t.id, t]]))).toEqual([]);
      expect(new Set(t.entries.map((e) => e.text)).size).toBe(t.entries.length);
    }
    expect(starterTableText("nope")).toBeNull();
  });
});

describe("list and show", () => {
  const files = filesOf(
    file(
      "open",
      "",
      ["a {1d4}", "b"],
      "For anyone.\n\n## GM only\n\nZQSECRET note.\n\n# Entries\n\n",
    ),
    file("hidden", "gm: true\n", ["ZQHIDDEN", "b"]),
  );
  it("a player view lists and shows no GM-only table or note", () => {
    expect(tableList(files, false).tableList.map((t) => t.tableId)).toEqual([
      "open",
    ]);
    expect(tableList(files, true).tableList.map((t) => t.tableId)).toEqual([
      "open",
      "hidden",
    ]);
    const shown = tableShow("open", files, false);
    expect(JSON.stringify(shown)).not.toContain("ZQSECRET");
    expect(JSON.stringify(tableShow("open", files, true))).toContain(
      "ZQSECRET",
    );
    expect(code(tableShow("hidden", files, false))).toBe("TABLE_GM_ONLY");
    expect(JSON.stringify(tableShow("hidden", files, true))).toContain(
      "ZQHIDDEN",
    );
  });
});

describe("a roll is refused or allowed before any die is rolled (review m8 P2-1)", () => {
  /** A seeded Rng that counts its draws. */
  const counting = (seed: number) => {
    const inner = lcgRng(seed);
    const rng = {
      draws: 0,
      int: (n: number) => {
        rng.draws++;
        return inner.int(n);
      },
    };
    return rng;
  };
  const inner = file("inner", "", [
    "{1d4}{1d4}{1d4}{1d4}{1d4}{1d4}{1d4}{1d4}",
    "calm",
  ]);
  const outer = file("outer", "", [
    "{table:inner}{table:inner}{table:inner}{table:inner}{table:inner}{table:inner}{table:inner}{table:inner}",
    "plain",
  ]);
  const rollOn = (
    files: TableFiles,
    id: string,
    count: number,
    rng: Parameters<typeof decideTableRoll>[3],
  ) =>
    decideTableRoll(
      { id, count, who: null, reason: "x", gm: true },
      { files },
      ctx,
      rng,
    );
  it("a count whose worst case passes the cap is refused whatever the dice, before the first die", () => {
    const files = filesOf(inner, outer);
    // one pick on outer makes at most 1 + 8 × (1 + 8) = 73 rolls
    for (let seed = 0; seed < 20; seed++) {
      const r = rollOn(files, "outer", 10, scriptedRng([]));
      expect(isRefusal(r) && r.code).toBe("BAD_TABLE");
      expect(isRefusal(r) && r.hint).toContain("at most 2 at once");
      expect(code(rollOn(files, "outer", 2, counting(seed)))).toBe("OK");
    }
  });
  it("a missing table or a chain too deep anywhere it can reach is refused whatever the dice", () => {
    const unk = filesOf(file("unk", "", ["{table:nope}", "x"]));
    expect(code(rollOn(unk, "unk", 1, scriptedRng([])))).toBe("UNKNOWN_TABLE");
    const chain = filesOf(
      ...["t1", "t2", "t3", "t4", "t5"].map((id, i, ids) =>
        file(id, "", [ids[i + 1] ? `{table:${ids[i + 1]}}` : "end", "stop"]),
      ),
    );
    expect(code(rollOn(chain, "t1", 1, scriptedRng([])))).toBe("BAD_TABLE");
    expect(code(rollOn(chain, "t2", 1, counting(1)))).toBe("OK");
    const loop = filesOf(file("self", "", ["{table:self}", "stop"]));
    expect(code(rollOn(loop, "self", 1, scriptedRng([])))).toBe("BAD_TABLE");
  });
  it("check and table add report a table one roll of which can pass the cap, and say how many --count takes", () => {
    const heavy = file("heavy", "", [
      "{table:outer}{table:outer}{table:outer}",
      "plain",
    ]);
    const tables = new Map(
      [inner, outer, heavy].map((t) => [table(t).id, table(t)]),
    );
    expect(crossTableIssues(tables)).toEqual([
      ["heavy", "TABLE_TOO_MANY_ROLLS", "220"],
    ]);
    const add = decideTableAdd(
      {
        id: "heavy",
        name: "Heavy",
        entries: ["{table:outer}{table:outer}{table:outer}", "plain"],
        dice: null,
        gm: false,
        text: null,
        from: null,
      },
      { exists: false, files: filesOf(inner, outer) },
      ctx,
    );
    expect(isRefusal(add) && [add.code, add.message]).toEqual([
      "BAD_TABLE",
      "One roll on it can make up to 220 rolls, its inline dice and the tables it names included; at most 200.",
    ]);
    expect(tableCountLimit(table(outer), tables)).toBe(2);
    expect(tableCountLimit(table(inner), tables)).toBe(MAX_TABLE_COUNT);
  });
  it("table add refuses a table that makes another table it is named by pass the cap", () => {
    const named = file("named", "", [
      "{table:big}{table:big}{table:big}",
      "plain",
    ]);
    // big alone: 1 + 73 = 74 rolls at most; named, which names it three times: 1 + 3 × 74 = 223
    const r = decideTableAdd(
      {
        id: "big",
        name: "Big",
        entries: ["{table:outer}", "plain"],
        dice: null,
        gm: false,
        text: null,
        from: null,
      },
      { exists: false, files: filesOf(inner, outer, named) },
      ctx,
    );
    expect(isRefusal(r) && [r.code, r.message]).toEqual([
      "BAD_TABLE",
      "With it, named could make up to 223 rolls in one roll; at most 200.",
    ]);
  });
  /** d66 ranges that tile the dice, for 2, 3 or 4 entries. */
  const D66_ROWS: Record<number, readonly string[]> = {
    2: ["11-36", "41-66"],
    3: ["11-26", "31-46", "51-66"],
    4: ["11-26", "31-46", "51-56", "61-66"],
  };
  const tableSets = fc
    .array(
      fc.array(
        fc.array(
          fc.oneof(
            fc.constant("{1d4}"),
            fc.constant("{2d6!}"),
            fc.constant("{1d6r1}"),
            fc.constant("{4dF}"),
            fc.integer({ min: 0, max: 5 }).map((k) => `{table:t${k}}`),
          ),
          { maxLength: 8 },
        ),
        { minLength: 2, maxLength: 4 },
      ),
      { minLength: 1, maxLength: 5 },
    )
    .map((ts) =>
      ts.map((entries, i) =>
        file(
          `t${i}`,
          i % 2 ? "dice: d66\n" : "",
          entries.map((pieces, j) => {
            const text = `e${j} ${pieces.join(" ")}`.trim();
            const range = D66_ROWS[entries.length]?.[j];
            return i % 2 && range ? `${range}: ${text}` : text;
          }),
        ),
      ),
    );
  it("for any tables and count, a roll is refused with no die drawn, or completes and logs every face (property)", () => {
    fc.assert(
      fc.property(
        tableSets,
        fc.integer({ min: 1, max: MAX_TABLE_COUNT }),
        fc.array(fc.nat(), { minLength: 4, maxLength: 4 }),
        (texts, count, seeds) => {
          const files = filesOf(...texts);
          const outcomes = seeds.map((seed) => {
            const rng = counting(seed);
            const r = rollOn(files, "t0", count, rng);
            if (isRefusal(r)) {
              expect(rng.draws).toBe(0);
              return r.code;
            }
            const faces = r.rolls
              .flatMap((d) => d.terms)
              .reduce((n, t) => n + (t.kind === "dice" ? t.dice.length : 0), 0);
            expect(faces).toBe(rng.draws);
            expect(r.rolls.length).toBeLessThanOrEqual(MAX_TABLE_ROLLS);
            expect(r.rolls.every((d) => d.reason === "x")).toBe(true);
            return "OK";
          });
          expect(new Set(outcomes).size).toBe(1);
        },
      ),
      { numRuns: 400 },
    );
  });
});

describe("a table the log made with --gm is GM-only whatever its file says now (review m8 fixes P3-A)", () => {
  it("a party view neither lists nor names it, nor a broken table a roll reaches", () => {
    const broken = "---\nbardo: table\nid: zqplot\ngm: true\nname: S\n- a\n";
    const files: TableFiles = new Map([
      [
        "zqplot",
        { text: broken, parse: parseTableFile(broken), gmLogged: true },
      ],
      ...filesOf(file("open", "", ["{table:zqplot}", "x"])),
    ]);
    expect(gmLoggedTables([])).toEqual(new Set());
    expect(tableList(files, false).unreadable).toEqual([]);
    expect(tableList(files, true).unreadable).toEqual(["tables/zqplot.md"]);
    const shown = tableShow("zqplot", files, false);
    expect(isRefusal(shown) && shown.message).toBe(
      "a GM-only table does not read: it has no --- header (line 1).",
    );
    const roll = (gm: boolean) =>
      decideTableRoll(
        { id: "open", count: 1, who: null, reason: "x", gm },
        { files },
        ctx,
        scriptedRng([]),
      );
    const party = roll(false);
    expect(isRefusal(party) && party.message).toBe(
      "The table open can reach a GM-only table, which is not a table that reads.",
    );
    const gm = roll(true);
    expect(isRefusal(gm) && gm.message).toContain("{table:zqplot}");
    expect(crossIssueText("UNKNOWN_TABLE", "zqplot", false, true)).toBe(
      "It names a table that does not read.",
    );
    expect(crossIssueText("UNKNOWN_TABLE", "zqplot", true, true)).toContain(
      "{table:zqplot}",
    );
  });
});
