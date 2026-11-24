// Leak tests for the M2 commands: GM-only text (a rule's GM-only section, a --gm schedule) and
// names the party has not learned (a hidden place on a route, a hidden NPC in a fight or a
// move) never appear in the party view or an --as view, in text or JSON, or in history. The
// GM view still shows them, marked.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const dir = copyExample();
afterAll(() => cleanup(join(dir, "..")));

const SECRETS = [
  /GMLEAK-RULE/i,
  /GMLEAK-SCHED/i,
  /Gmleakplace/i,
  /Sister Ide/i,
  /cellar key/i,
];
const leaked = (s: string) => SECRETS.filter((re) => re.test(s)).map(String);
const outputs: { args: string[]; out: string }[] = [];
const run = async (...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  outputs.push({ args, out: r.stdout + r.stderr });
  return r;
};
/**
 * Runs a command in text and in JSON from the same world: a change made by the text run is
 * undone before the JSON run, whose change is kept. Both must succeed (unless `fails`).
 */
const both = async (args: string[], fails?: string) => {
  for (const a of [args, [...args, "--json"]]) {
    const r = await run(...a);
    if (fails) {
      expect(r.code, a.join(" ")).not.toBe(0);
      if (a.includes("--json"))
        expect(r.json?.error).toMatchObject({ code: fails });
      continue;
    }
    expect(r.code, `${a.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
    if (!a.includes("--json") && mutating(args))
      expect((await bardoIn(dir, "undo")).code).toBe(0);
  }
};
const mutating = (args: string[]) =>
  !["rules list", "rules show", "time", "history", "scene", "fight"].includes(
    args.slice(0, 2).join(" "),
  ) &&
  !(args[0] === "fight" && args.length === 1) &&
  !(args[0] === "time" && args.length === 1) &&
  !args.includes("--list");

beforeAll(async () => {
  // Plant GM-only text in both rules, a hidden place on the shortest way to the ford, then
  // adopt the copy as Bardo's own.
  for (const f of ["rules/notice.md", "rules/struggle.md"]) {
    const p = join(dir, f);
    writeFileSync(
      p,
      `${readFileSync(p, "utf8")}\n## GM only\n\nGMLEAK-RULE: the GM may lower a band.\n`,
    );
  }
  expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
  expect(
    (
      await bardoIn(
        dir,
        "add",
        "place",
        "Gmleakplace",
        "--shown-as",
        "a dark cellar",
        "--exit",
        "ford:3",
        "--exit",
        "lantern-inn:3",
      )
    ).code,
  ).toBe(0);
  const inn = join(dir, "places/lantern-inn.md");
  writeFileSync(
    inn,
    readFileSync(inn, "utf8").replace(
      "  - square: 4",
      "  - dark-cellar: 3\n  - square: 4",
    ),
  );
  expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
  expect(
    (
      await bardoIn(
        dir,
        "time",
        "schedule",
        "GMLEAK-SCHED the thief slips away.",
        "--in",
        "5m",
        "--gm",
      )
    ).code,
  ).toBe(0);
  expect(
    (
      await bardoIn(
        dir,
        "time",
        "schedule",
        "The pilgrim's staff clatters to the floor.",
        "--in",
        "4h",
        "--at",
        "lantern-inn",
      )
    ).code,
  ).toBe(0);
});

describe("M2 leak tests", () => {
  it("rules", async () => {
    await both(["rules", "list"]);
    await both(["rules", "show", "notice"]);
    await both(["rules", "show", "struggle"]);
    await both(["rules", "approve", "notice"]);
    await run("rules", "approve", "struggle");
    await both([
      "roll",
      "--check",
      "notice",
      "--who",
      "wren",
      "--reason",
      "Look",
    ]);
    await both([
      "roll",
      "--check",
      "struggle",
      "--who",
      "tamsin",
      "--vs",
      "hooded-pilgrim",
      "--reason",
      "Grab the staff",
    ]);
  });
  it("time", async () => {
    await both(["time"]);
    await both(["time", "schedule", "--list"]);
    await both(["time", "advance", "10m"]); // fires the GM-only schedule
  });
  it("move and travel", async () => {
    await both(["move", "hooded-pilgrim", "--to", "dark-cellar"]);
    await both(["move", "wren", "--to", "old-mill"], "NO_EXIT");
    await both(["travel", "wren", "tamsin", "--to", "ford"]);
    await both([
      "move",
      "wren",
      "tamsin",
      "--to",
      "dark-cellar",
      "--force",
      "--reason",
      "A trapdoor",
    ]);
  });
  it("fight, counter and condition", async () => {
    // M3: a fight starts only with everyone at one place. The pilgrim is elsewhere first
    // (a refusal that names it as the party knows it), then follows the party.
    await run(
      "move",
      "hooded-pilgrim",
      "--to",
      "ford",
      "--force",
      "--reason",
      "Wanders",
    );
    await both(
      [
        "fight",
        "start",
        "wren",
        "tamsin",
        "hooded-pilgrim",
        "--order",
        "wren,tamsin,hooded-pilgrim",
      ],
      "NOT_HERE",
    );
    await run(
      "move",
      "hooded-pilgrim",
      "--to",
      "dark-cellar",
      "--force",
      "--reason",
      "Follows",
    );
    await both([
      "fight",
      "start",
      "wren",
      "tamsin",
      "hooded-pilgrim",
      "--initiative",
      "2d6+GRIT",
    ]);
    await both(["fight"]);
    await both(["fight", "turn", "--note", "Steel rings"]);
    await both([
      "counter",
      "hooded-pilgrim",
      "hp",
      "-3",
      "--reason",
      "struggle: trade",
    ]);
    await both(["condition", "hooded-pilgrim", "add", "prone"]);
    await both(["fight", "leave", "hooded-pilgrim", "--reason", "yields"]);
    await both(["fight", "join", "hooded-pilgrim", "--after", "wren"]);
    await both(["fight", "end", "--note", "A truce"]);
  });
  it("history and scene, party and --as", async () => {
    for (const args of [
      ["history", "-n", "200"],
      ["history", "-n", "200", "--rolls"],
      ["history", "-n", "200", "--as", "wren"],
      ["history", "-n", "200", "--as", "tamsin"],
      ["scene"],
      ["scene", "--as", "wren"],
    ])
      await both(args);
  });
  it("nothing above leaked; the GM view still shows what was hidden", async () => {
    const found = outputs.flatMap((o) =>
      leaked(o.out).map((re) => `${o.args.join(" ")} -> ${re}`),
    );
    expect(found).toEqual([]);
    // the hidden things were really exercised, shown as the party knows them
    const all = outputs.map((o) => o.out).join("\n");
    expect(all).toMatch(/a dark cellar/);
    expect(all).toMatch(/a hooded pilgrim/);
    // a GM-only consequence fired, and no party reply says so (review m10-fixes P1-1)
    expect(all).not.toMatch(/GM-only consequence|gmFired/);
    const gm = await bardoIn(dir, "history", "-n", "200", "--gm");
    expect(gm.stdout).toMatch(/\[GM\]: GMLEAK-SCHED/);
    expect(gm.stdout).toMatch(/^GM VIEW \(spoilers\)/);
    for (const re of [/GMLEAK-SCHED/, /Gmleakplace/, /Sister Ide/])
      expect(gm.stdout).toMatch(re);
    expect(
      (await bardoIn(dir, "rules", "show", "notice", "--gm")).stdout,
    ).toMatch(/GMLEAK-RULE/);
    expect((await bardoIn(dir, "check", "--json")).json).toMatchObject({
      data: { errors: [] },
    });
  });
});
