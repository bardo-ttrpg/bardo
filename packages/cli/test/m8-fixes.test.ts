// The M8 review's findings, through the CLI.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, type Ran } from "./helpers.ts";

const made: string[] = [];
const fresh = async () => {
  const d = copyExample();
  made.push(join(d, ".."));
  expect((await bardoIn(d, "module", "on", "oracle")).code).toBe(0);
  expect(
    (
      await bardoIn(
        d,
        "table",
        "add",
        "loot",
        "--name",
        "Loot",
        "--entry",
        "a gold ring",
        "--entry",
        "a rusty nail",
      )
    ).code,
  ).toBe(0);
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});

interface Roll {
  id: string;
  seq: number;
  gm?: boolean;
  rerollOf: string | null;
}
/** A JSON run's data. */
const dataOf = <T>(r: Ran): T => {
  if (r.json?.data === undefined) throw new Error(r.stdout + r.stderr);
  return r.json.data as T;
};
const rollsOf = async (dir: string, ...view: string[]) =>
  dataOf<{ rolls: Roll[] }>(
    await bardoIn(dir, "history", "--rolls", ...view, "--json"),
  ).rolls;
/** The first roll of the latest event. */
const latest = async (dir: string) => {
  const all = await rollsOf(dir, "--gm");
  const seq = Math.max(...all.map((r) => r.seq));
  return all.find((r) => r.seq === seq) as Roll;
};

const KINDS = {
  roll: ["roll", "d20", "--who", "wren", "--reason", "spot the thief"],
  "table roll": [
    "table",
    "roll",
    "loot",
    "--who",
    "wren",
    "--reason",
    "search the chest",
  ],
  oracle: ["oracle", "Is the door locked?", "--odds", "even"],
} as const;

/** Every party view the review named: history (events and rolls) and check, text and JSON. */
const partyViews = async (dir: string) => {
  const out: string[] = [];
  for (const args of [
    ["history"],
    ["history", "--rolls"],
    ["history", "--as", "wren"],
    ["check"],
  ])
    for (const json of [false, true])
      out.push(
        (await bardoIn(dir, ...args, ...(json ? ["--json"] : []))).stdout,
      );
  return out.join("\n");
};
const mentions = (text: string, id: string) =>
  new RegExp(`\\b${id}(?![-\\d])`).test(text);

describe("P1-1: a GM roll and a party roll of the same thing", () => {
  for (const [kind, args] of Object.entries(KINDS)) {
    it(`${kind}: GM first, then the party — the GM views flag it, the party sees a first roll`, async () => {
      const dir = await fresh();
      const gm = await bardoIn(dir, ...args, "--gm", "--json");
      expect(gm.code, gm.stdout).toBe(0);
      const peek = await latest(dir);
      const party = await bardoIn(dir, ...args, "--json");
      expect(party.code, party.stdout).toBe(0);
      expect(JSON.stringify(party.json?.warnings)).not.toContain("REROLL");
      const again = await latest(dir);
      expect(again.rerollOf).toBe(peek.id);
      const check = await bardoIn(dir, "check", "--gm", "--json");
      expect(
        dataOf<{ warnings: { code: string; message: string }[] }>(check)
          .warnings,
      ).toEqual(
        // (two twists in a row also flag their table rolls, so the pair need not be alone)
        expect.arrayContaining([
          expect.objectContaining({
            code: "REROLL",
            message: expect.stringContaining(`${again.id} repeats ${peek.id}`),
          }),
        ]),
      );
      const events = dataOf<{
        events: { seq: number; rerollOf: string | null }[];
      }>(await bardoIn(dir, "history", "--gm", "--json"));
      expect(events.events.find((e) => e.seq === again.seq)?.rerollOf).toBe(
        peek.id,
      );
      const views = await partyViews(dir);
      expect(views).not.toContain("REROLL");
      expect(views).not.toMatch(/re-roll of/);
      expect(mentions(views, peek.id)).toBe(false);
    });
    it(`${kind}: the party first, then the GM — the GM's own output and views flag it, the party's do not`, async () => {
      const dir = await fresh();
      expect((await bardoIn(dir, ...args)).code).toBe(0);
      const first = await latest(dir);
      const gm = await bardoIn(dir, ...args, "--gm", "--json");
      expect(gm.code, gm.stdout).toBe(0);
      expect(gm.json?.warnings).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: "REROLL" })]),
      );
      const peek = await latest(dir);
      expect(peek.rerollOf).toBe(first.id);
      expect((await bardoIn(dir, "check", "--gm")).stdout).toContain(
        `${peek.id} repeats ${first.id}`,
      );
      expect((await bardoIn(dir, "history", "--gm")).stdout).toContain(
        `REROLL of ${first.id}`,
      );
      const views = await partyViews(dir);
      expect(views).not.toContain("REROLL");
      expect(mentions(views, peek.id)).toBe(false);
      // the party's own next roll repeats the party's first, as the party saw it
      const third = await bardoIn(dir, ...args, "--json");
      expect(
        ((third.json?.warnings ?? []) as { code: string }[]).filter(
          (w) => w.code === "REROLL",
        ),
      ).toMatchObject([
        { message: expect.stringMatching(new RegExp(`\\b${first.id}\\b`)) },
      ]);
      expect(mentions(JSON.stringify(third.json), peek.id)).toBe(false);
    });
  }
});

const diceText = (dir: string) => {
  const p = join(dir, ".bardo/dice.jsonl");
  return existsSync(p) ? readFileSync(p, "utf8") : "";
};

describe("P2-1: a table roll is refused or allowed before any die", () => {
  const add = async (dir: string, id: string, entries: string[]) =>
    bardoIn(
      dir,
      "table",
      "add",
      id,
      "--name",
      id,
      ...entries.flatMap((e) => ["--entry", e]),
      "--json",
    );
  const eight = (p: string) => Array.from({ length: 8 }, () => p).join("");
  it("a --count too large for the worst case is refused every time, leaving the dice log as it was, and check names the limit", async () => {
    const dir = await fresh();
    expect((await add(dir, "inner", [eight("{1d4}"), "calm"])).code).toBe(0);
    const outer = await add(dir, "outer", [eight("{table:inner}"), "plain"]);
    expect(outer.code, outer.stdout).toBe(0);
    expect(outer.json?.warnings).toMatchObject([
      { code: "TABLE_COUNT_LIMITED" },
    ]);
    const log = () => diceText(dir);
    const before = log();
    for (let i = 0; i < 6; i++) {
      const r = await bardoIn(
        dir,
        "table",
        "roll",
        "outer",
        "--count",
        "10",
        "--who",
        "wren",
        "--reason",
        `c10 ${i}`,
        "--json",
      );
      expect(r.json).toMatchObject({
        ok: false,
        error: {
          code: "BAD_TABLE",
          hint: expect.stringContaining("--count 2"),
        },
      });
    }
    expect(log()).toBe(before);
    const check = dataOf<{ warnings: { code: string; path?: string }[] }>(
      await bardoIn(dir, "check", "--json"),
    );
    expect(check.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "TABLE_COUNT_LIMITED",
          path: "tables/outer.md",
        }),
      ]),
    );
  });
  it("a hand-written table one roll of which can pass the cap is a check error", async () => {
    const dir = await fresh();
    mkdirSync(join(dir, "tables"), { recursive: true });
    const write = (id: string, entries: string[]) =>
      writeFileSync(
        join(dir, `tables/${id}.md`),
        `---\nbardo: table\nid: ${id}\nname: "${id}"\n---\n\n${entries.map((e) => `- ${e}`).join("\n")}\n`,
      );
    write("inner", [eight("{1d4}"), "calm"]);
    write("outer", [eight("{table:inner}"), "plain"]);
    write("heavy", ["{table:outer}{table:outer}{table:outer}", "plain"]);
    const check = await bardoIn(dir, "check", "--json");
    expect(check.code).toBe(2);
    expect(
      dataOf<{ errors: { code: string; path?: string; message: string }[] }>(
        check,
      ).errors,
    ).toEqual([
      expect.objectContaining({
        code: "BAD_TABLE",
        path: "tables/heavy.md",
        message: expect.stringContaining("up to 220 rolls"),
      }),
    ]);
  });
  it("a hand-written table naming a missing table is refused every time, whatever the dice", async () => {
    const dir = await fresh();
    writeFileSync(
      join(dir, "tables/unk.md"),
      '---\nbardo: table\nid: unk\nname: "unk"\n---\n\n- {table:nope}\n- x\n',
    );
    const before = diceText(dir);
    for (let i = 0; i < 5; i++) {
      const r = await bardoIn(
        dir,
        "table",
        "roll",
        "unk",
        "--who",
        "wren",
        "--reason",
        "same reason",
        "--json",
      );
      expect(r.json).toMatchObject({
        ok: false,
        error: { code: "UNKNOWN_TABLE" },
      });
    }
    expect(diceText(dir)).toBe(before);
  });
});

describe("P3-1: a question asked again differing only in case, spacing or final punctuation", () => {
  it("is flagged by the oracle, history and check", async () => {
    const dir = await fresh();
    const ask = (q: string) =>
      bardoIn(dir, "oracle", q, "--odds", "likely", "--json");
    expect((await ask("Is the bridge out?")).code).toBe(0);
    const again = await ask("is the  bridge out");
    expect(again.json?.warnings).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "REROLL" })]),
    );
    expect((await bardoIn(dir, "history")).stdout).toMatch(/REROLL of r-\d+/);
    expect((await bardoIn(dir, "check")).stdout).toContain("REROLL");
  });
});

describe("P3-2: party views do not show that GM activity happened", () => {
  it("party check counts only the rolls the party can see; check --gm counts them all", async () => {
    const dir = await fresh();
    for (let i = 0; i < 2; i++)
      expect(
        (
          await bardoIn(
            dir,
            "table",
            "roll",
            "loot",
            "--gm",
            "--reason",
            "chest",
          )
        ).code,
      ).toBe(0);
    expect(
      (await bardoIn(dir, "roll", "d6", "--gm", "--reason", "x")).code,
    ).toBe(0);
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    type Counts = {
      counts: { rolls: number; rerolls: number; voided: number };
    };
    const party = dataOf<Counts>(await bardoIn(dir, "check", "--json"));
    expect(party.counts).toMatchObject({ rolls: 0, rerolls: 0, voided: 0 });
    const text = (await bardoIn(dir, "check")).stdout;
    expect(text).not.toMatch(/rerolls [1-9]|voided [1-9]|rolls [1-9]/);
    const gm = dataOf<Counts>(await bardoIn(dir, "check", "--gm", "--json"));
    expect(gm.counts).toMatchObject({ rolls: 3, rerolls: 1, voided: 1 });
  });
  const inspiration = ["inspiration-action", "inspiration-subject"];
  const has = (dir: string, id: string) =>
    existsSync(join(dir, `tables/${id}.md`));
  it("module on oracle copies the starter inspiration tables in that same event, and undo takes them back", async () => {
    const dir = copyExample();
    made.push(join(dir, ".."));
    const on = await bardoIn(dir, "module", "on", "oracle", "--json");
    expect(on.code, on.stdout).toBe(0);
    for (const id of inspiration) expect(has(dir, id), id).toBe(true);
    expect((await bardoIn(dir, "module", "on", "oracle", "--json")).code).toBe(
      0,
    );
    expect((await bardoIn(dir, "check")).code).toBe(0);
    const events = dataOf<{ events: { command: string; seq: number }[] }>(
      await bardoIn(dir, "history", "--gm", "--json"),
    ).events;
    expect(events.at(-1)?.command).toBe("module");
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    for (const id of inspiration) expect(has(dir, id), id).toBe(false);
  });
  it("keeps a campaign's own inspiration table when the oracle is switched on", async () => {
    const dir = copyExample();
    made.push(join(dir, ".."));
    expect(
      (
        await bardoIn(
          dir,
          "table",
          "add",
          "inspiration-action",
          "--name",
          "Deeds",
          "--entry",
          "zqsing",
          "--entry",
          "zqwait",
        )
      ).code,
    ).toBe(0);
    expect((await bardoIn(dir, "module", "on", "oracle")).code).toBe(0);
    expect(
      readFileSync(join(dir, "tables/inspiration-action.md"), "utf8"),
    ).toContain("zqsing");
    expect(has(dir, "inspiration-subject")).toBe(true);
  });
  it("setup answer modules copies them too, when it switches the oracle on", async () => {
    const root = mkdtempSync(join(tmpdir(), "bardo-m8f-"));
    made.push(root);
    const dir = join(root, "camp");
    expect((await bardoIn(dir, "init", dir, "--name", "Zero")).code).toBe(0);
    for (const id of inspiration) expect(has(dir, id)).toBe(false);
    const r = await bardoIn(dir, "setup", "answer", "modules", "oracle");
    expect(r.code, r.stdout).toBe(0);
    for (const id of inspiration) expect(has(dir, id), id).toBe(true);
  });
  it("no question copies them: when they are missing the oracle refuses, names the fix, and check warns", async () => {
    const dir = await fresh();
    for (const id of inspiration) rmSync(join(dir, `tables/${id}.md`));
    for (const gm of [[], ["--gm"]]) {
      const r = await bardoIn(
        dir,
        "oracle",
        "Is the door locked?",
        "--odds",
        "even",
        ...gm,
        "--json",
      );
      expect(r.json).toMatchObject({
        ok: false,
        error: {
          code: "UNKNOWN_TABLE",
          hint: expect.stringContaining(
            "bardo table add inspiration-action --from starter:inspiration-action",
          ),
        },
      });
    }
    for (const id of inspiration) expect(has(dir, id)).toBe(false);
    const check = dataOf<{ warnings: { code: string; message: string }[] }>(
      await bardoIn(dir, "check", "--json"),
    );
    expect(check.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "ORACLE_TABLE_MISSING",
          message: expect.stringContaining("inspiration-subject"),
        }),
      ]),
    );
    expect(
      (
        await bardoIn(
          dir,
          "table",
          "add",
          "inspiration-action",
          "--from",
          "starter:inspiration-action",
        )
      ).code,
    ).toBe(0);
  });
  it("a party undo of a GM event names no file and no roll", async () => {
    const dir = await fresh();
    for (const args of [
      ["oracle", "Is the door locked?", "--odds", "even", "--gm"],
      ["table", "roll", "loot", "--gm", "--count", "3", "--reason", "chest"],
      ["roll", "4d6", "--gm", "--reason", "ambush"],
      ["record", "zqthe mayor hides the key", "--gm"],
    ]) {
      expect((await bardoIn(dir, ...args)).code).toBe(0);
      const u = await bardoIn(dir, "undo", "--json");
      expect(u.code).toBe(0);
      expect(u.json?.data).toMatchObject({ files: [], voided: [] });
      const text = (
        await bardoIn(dir, ...args).then(() => bardoIn(dir, "undo"))
      ).stdout;
      expect(text).toMatch(
        /^Undid event \d+ \(an event hidden from the party\)\.\n?$/,
      );
    }
  });
});

describe("P3-3: party outputs never name a GM-only table by its id", () => {
  const ID = "zqcause";
  const gmTable = async (dir: string) => {
    const r = await bardoIn(
      dir,
      "table",
      "add",
      ID,
      "--gm",
      "--name",
      "Why",
      "--entry",
      "the mayor",
      "--entry",
      "the miller",
    );
    expect(r.code, r.stdout).toBe(0);
    return r;
  };
  it("table add --gm answers in the GM view, which names it", async () => {
    const dir = await fresh();
    const r = await gmTable(dir);
    expect(r.stdout).toMatch(/^GM VIEW/);
    expect(r.stdout).toContain(ID);
    expect(r.stdout).toContain("Why");
  });
  it("refusals without --gm say a GM-only table; with --gm they name it", async () => {
    const dir = await fresh();
    await gmTable(dir);
    const party: string[] = [];
    for (const args of [
      ["table", "roll", ID, "--reason", "why"],
      ["table", "show", ID],
      [
        "table",
        "add",
        "open",
        "--name",
        "Open",
        "--entry",
        `{table:${ID}}`,
        "--entry",
        "x",
      ],
      ["table", "add", ID, "--name", "Again", "--entry", "a", "--entry", "b"],
    ])
      for (const json of [[], ["--json"]]) {
        const r = await bardoIn(dir, ...args, ...json);
        expect(r.code, r.stdout).not.toBe(0);
        party.push(r.stdout + r.stderr);
      }
    for (const out of party) {
      expect(out).not.toContain(ID);
      expect(out).toContain("GM-only table");
    }
    writeFileSync(
      join(dir, `tables/${ID}.md`),
      `---\nbardo: table\nid: ${ID}\nname: "Why"\ngm: true\n---\n\n- {table:nope}\n- the miller\n`,
    );
    const gm = await bardoIn(dir, "table", "roll", ID, "--gm", "--json");
    expect(gm.json).toMatchObject({
      ok: false,
      error: { code: "UNKNOWN_TABLE" },
    });
    expect(gm.stdout).toContain(ID);
  });
  it("party check names no GM-only table, hand-edited, broken, deleted or named by a player table; check --gm does", async () => {
    const dir = await fresh();
    await gmTable(dir);
    const second = "zqplot";
    expect(
      (
        await bardoIn(
          dir,
          "table",
          "add",
          second,
          "--gm",
          "--name",
          "Plot",
          "--entry",
          "a",
          "--entry",
          "b",
        )
      ).code,
    ).toBe(0);
    writeFileSync(
      join(dir, `tables/${ID}.md`),
      `---\nbardo: table\nid: ${ID}\nname: "Why"\ngm: true\n---\n\n- {table:nope}\n- the miller\n`,
    );
    rmSync(join(dir, `tables/${second}.md`));
    writeFileSync(
      join(dir, "tables/open.md"),
      `---\nbardo: table\nid: open\nname: "Open"\n---\n\n- {table:${ID}}\n- x\n`,
    );
    writeFileSync(
      join(dir, "tables/zqbroken.md"),
      `---\nbardo: table\nid: zqbroken\nname: "Broken"\ngm: true\ndice: 1d6\n---\n\n- 1-2: a\n`,
    );
    const outs = [
      (await bardoIn(dir, "check")).stdout,
      (await bardoIn(dir, "check", "--json")).stdout,
      (await bardoIn(dir, "table")).stdout,
      (await bardoIn(dir, "table", "--json")).stdout,
    ];
    for (const out of outs)
      for (const id of [ID, second, "zqbroken"]) expect(out).not.toContain(id);
    expect(outs[0]).toContain("a GM-only table");
    const gm = (await bardoIn(dir, "check", "--gm")).stdout;
    for (const id of [ID, second, "zqbroken"]) expect(gm).toContain(id);
  });
});

describe("P3-4: a guide an older Bardo wrote is stale, and check --fix or guide --write brings it up to date", () => {
  // The example campaign's AGENTS.md as main (4b9eae1, before M8) wrote it: the same modules, no Tables section.
  const M7_GUIDE = readFileSync(
    new URL("./fixtures/agents-m7.md", import.meta.url),
    "utf8",
  );
  const NOTES = "zqmine: the player likes long rests.";
  const madeWithMain = () => {
    const dir = copyExample();
    made.push(join(dir, ".."));
    writeFileSync(join(dir, "AGENTS.md"), `${M7_GUIDE}\n${NOTES}\n`);
    return dir;
  };
  const stale = async (dir: string) =>
    dataOf<{ warnings: { code: string; message: string }[] }>(
      await bardoIn(dir, "check", "--json"),
    ).warnings.filter((w) => w.code === "GUIDE_STALE");
  for (const repair of [
    ["check", "--fix"],
    ["guide", "--write"],
  ])
    it(`${repair.join(" ")} repairs it, keeping Your notes`, async () => {
      const dir = madeWithMain();
      expect(M7_GUIDE).not.toContain("## More on each subject");
      expect(await stale(dir)).toMatchObject([
        { message: expect.stringContaining("older Bardo") },
      ]);
      const r = await bardoIn(dir, ...repair);
      expect(r.code, r.stdout).toBe(0);
      const now = readFileSync(join(dir, "AGENTS.md"), "utf8");
      expect(now).toContain("## More on each subject");
      expect(now).toContain(NOTES);
      expect(await stale(dir)).toEqual([]);
    });
  it("a command that writes bardo.json brings an intact old guide up to date too", async () => {
    const dir = madeWithMain();
    expect((await bardoIn(dir, "module", "on", "oracle")).code).toBe(0);
    const now = readFileSync(join(dir, "AGENTS.md"), "utf8");
    expect(now).toContain("## More on each subject");
    // the oracle's topic, in the topic table
    expect(now).toContain("| `oracle` |");
    expect(now).toContain(NOTES);
  });
  it("the guide this Bardo wrote is not stale", async () => {
    const dir = copyExample();
    made.push(join(dir, ".."));
    expect(await stale(dir)).toEqual([]);
    expect((await bardoIn(dir, "module", "on", "oracle")).code).toBe(0);
    expect(await stale(dir)).toEqual([]);
  });
});
