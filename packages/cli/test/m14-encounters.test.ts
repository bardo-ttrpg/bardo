// M14 part 1: encounter tables, rolled by hand or checked as time passes and on each leg of
// travel. A check is the GM's alone: its dice are GM-only and no party view tells a hit from a miss.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  bardoIn,
  cleanup,
  copyExample,
  copyShippedExample,
  tempDir,
} from "./helpers.ts";

// the dice: `low` makes every die show its lowest face (a d100 of 1: a hit), else a fixed sequence
const dice = vi.hoisted(() => ({ n: 1, low: false }));
vi.mock("node:crypto", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:crypto")>();
  return {
    ...real,
    randomInt: (max: number) => {
      if (dice.low) return 0;
      dice.n = (dice.n * 48271) % 2147483647;
      return dice.n % max;
    },
  };
});

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
const code = async (dir: string, ...args: string[]) =>
  (
    (await bardoIn(dir, ...args, "--json")).json?.error as
      | { code?: string }
      | undefined
  )?.code;
const campaign = () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  return dir;
};
const withEncounters = async () => {
  const dir = campaign();
  await ok(dir, "module", "on", "encounters");
  return dir;
};
const sure = [
  "encounter",
  "add",
  "wolves",
  "--name",
  "Wolves",
  "--dice",
  "1d4",
  "--entry",
  "1-2: a wolf pack, {1d4+1} of them",
  "--entry",
  "3-4: one old wolf, watching",
  "--chance",
  "50",
  "--gm",
];
const PLAYER_VIEWS = [
  ["scene"],
  ["scene", "--as", "wren"],
  ["history", "-n", "100"],
  ["history", "-n", "100", "--rolls"],
  ["history", "-n", "100", "--as", "tamsin"],
  ["brief", "--long"],
  ["session", "draft"],
  ["check"],
  ["encounter"],
  ["table"],
];
const views = async (dir: string) => {
  const out: string[] = [];
  for (const v of PLAYER_VIEWS)
    for (const json of [[], ["--json"]])
      out.push(
        (await bardoIn(dir, ...v, ...json)).stdout
          .replace(/"revision":\d+/g, "")
          .replace(/"ts":"[^"]*"/g, "")
          // a GM-only event moves the numbers of the events after it, as any does (the
          // noninterference test names each event by its step instead)
          .replace(/\b(ev|r)-\d+/g, "$1-#")
          .replace(/"(seq|sinceEvent)":\d+/g, '"$1":#')
          .replace(/^(- )?\d+ /gm, "$1# ")
          .replace(/(events|rolls) \d+/g, "$1 #")
          .replace(/"(events|rolls)":\d+/g, '"$1":#'),
      );
  return out;
};

describe("encounter tables", () => {
  it("are a module: off by default, MODULE_OFF, and the table files stay", async () => {
    const dir = campaign();
    expect(await code(dir, "encounter")).toBe("MODULE_OFF");
    expect(await code(dir, "encounter", "roll")).toBe("MODULE_OFF");
    await ok(dir, "module", "on", "encounters");
    await ok(dir, ...sure);
    await ok(dir, "module", "off", "encounters");
    expect(
      await code(
        dir,
        "encounter",
        "add",
        "x",
        "--name",
        "X",
        "--entry",
        "a",
        "--entry",
        "b",
      ),
    ).toBe("MODULE_OFF");
    expect(readFileSync(join(dir, "tables/wolves.md"), "utf8")).toContain(
      "encounter: true",
    );
    // with the module off, time passing makes no check
    dice.low = true;
    const r = await ok(dir, "time", "advance", "8h", "--gm-reply", "--json");
    dice.low = false;
    expect(JSON.stringify(r.json)).not.toContain("encounters");
  });

  it("a table's header holds its conditions; encounter add writes them, and table show reads it as a table", async () => {
    const dir = await withEncounters();
    await ok(
      dir,
      "encounter",
      "add",
      "night-road",
      "--name",
      "The road at night",
      "--entry",
      "a lantern ahead",
      "--entry",
      "2: hoofbeats behind",
      "--time",
      "night,evening",
      "--terrain",
      "Road",
      "--chance",
      "20",
    );
    const text = readFileSync(join(dir, "tables/night-road.md"), "utf8");
    expect(text).toContain(
      "encounter: true\nterrain: road\ntime: night, evening\nchance: 20\n",
    );
    await ok(dir, "table", "show", "night-road");
    const list = await ok(dir, "encounter", "--json");
    expect(list.json?.data).toMatchObject({
      encounterList: [
        {
          tableId: "night-road",
          conditions: { terrain: ["road"], time: ["night", "evening"] },
          chance: 20,
        },
      ],
    });
    expect(
      await code(
        dir,
        "encounter",
        "add",
        "x",
        "--name",
        "X",
        "--entry",
        "a",
        "--entry",
        "b",
        "--time",
        "noon",
      ),
    ).toBe("USAGE");
    expect(
      await code(
        dir,
        "encounter",
        "add",
        "x",
        "--name",
        "X",
        "--entry",
        "a",
        "--entry",
        "b",
        "--chance",
        "60",
      ),
    ).toBe("USAGE");
    // a hand-written header with a bad condition is a table that does not read
    writeFileSync(
      join(dir, "tables/bad.md"),
      "---\nbardo: table\nid: bad\nname: Bad\nchance: 90\n---\n- a\n- b\n",
    );
    const check = await bardoIn(dir, "check", "--json");
    expect(JSON.stringify(check.json)).toContain("chance: is a whole percent");
  });

  it("encounter roll picks the table that fits the place now, the most specific first, and logs its dice", async () => {
    const dir = await withEncounters();
    await ok(
      dir,
      "encounter",
      "add",
      "anywhere",
      "--from",
      "starter:encounter-road",
    );
    // the inn has no terrain fact: a table that needs one never fits it
    await ok(
      dir,
      "encounter",
      "add",
      "woods",
      "--name",
      "Woods",
      "--entry",
      "a",
      "--entry",
      "b",
      "--terrain",
      "forest",
    );
    const r = await ok(dir, "encounter", "roll", "--json");
    expect(r.json?.data).toMatchObject({
      tableId: "anywhere",
      encounterAt: "lantern-inn",
    });
    await ok(dir, "set", "lantern-inn", "terrain=forest");
    const again = await ok(dir, "encounter", "roll", "--json");
    expect(again.json?.data).toMatchObject({ tableId: "woods" });
    const rolls = await ok(dir, "history", "--gm", "--rolls", "--json");
    expect(JSON.stringify(rolls.json)).toContain("encounter, ");
    // a GM-only table is weighed only with --gm, and a party view's refusal never names it
    const dir2 = await withEncounters();
    await ok(dir2, ...sure);
    expect(await code(dir2, "encounter", "roll")).toBe("NO_ENCOUNTER_TABLE");
    const refusal = await bardoIn(dir2, "encounter", "roll");
    expect(refusal.stdout + refusal.stderr).not.toContain("wolves");
    const gm = await ok(dir2, "encounter", "roll", "--gm", "--json");
    expect(gm.json?.data).toMatchObject({ tableId: "wolves", gm: true });
    // an off-world place is refused by the id the GM typed
    expect(
      await code(dir2, "encounter", "roll", "--at", "nowhere", "--gm"),
    ).toBe("UNKNOWN_ENTITY");
  });

  it("time passing checks at every mark of the hours; a hit is in the GM's reply alone, its dice GM-only", async () => {
    const dir = await withEncounters();
    await ok(dir, ...sure);
    dice.low = true;
    const party = await ok(dir, "time", "advance", "8h", "--json");
    dice.low = false;
    expect(JSON.stringify(party.json)).not.toMatch(/encounter|wolf/);
    const gm = await ok(dir, "history", "--gm", "-n", "1", "--json");
    expect(JSON.stringify(gm.json)).not.toMatch(/wolf/);
    const events = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
      .trim()
      .split("\n");
    const last = JSON.parse(events.at(-1) ?? "{}");
    expect(last.data.encounters).toHaveLength(2);
    expect(last.data.encounters[0]).toMatchObject({
      table: "wolves",
      hit: true,
      chance: 50,
      place: "lantern-inn",
    });
    expect(JSON.stringify(last.sights)).not.toMatch(/wolf|r-/);
    const dice2 = readFileSync(join(dir, ".bardo/dice.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(dice2.length).toBeGreaterThan(0);
    expect(dice2.every((d) => d.gm === true)).toBe(true);
    dice.low = true;
    const reply = await ok(dir, "time", "advance", "4h", "--gm-reply");
    dice.low = false;
    expect(reply.stdout).toContain("an encounter: a wolf pack");
    const recent = await ok(dir, "encounter", "--gm");
    expect(recent.stdout).toContain("Recent encounters:");
    // undo takes the checks back with the time
    await ok(dir, "undo");
    const after = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8");
    expect(after).toContain('"command":"undo"');
  });

  it("travel checks once at the end of each leg; with no party character on it, the check is off screen", async () => {
    const dir = await withEncounters();
    await ok(dir, ...sure);
    dice.low = true;
    const party = await ok(
      dir,
      "travel",
      "wren,tamsin",
      "--to",
      "ford",
      "--json",
    );
    dice.low = false;
    expect(JSON.stringify(party.json)).not.toMatch(/encounter|wolf/);
    const lines = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
      .trim()
      .split("\n");
    const travel = JSON.parse(lines.at(-1) ?? "{}");
    expect(travel.data.encounters.length).toBe(travel.data.legs.length);
    expect(
      travel.data.encounters.every((e: { offscreen: boolean }) => !e.offscreen),
    ).toBe(true);
    dice.low = true;
    const npc = await ok(dir, "travel", "hollis", "--to", "ford", "--gm-reply");
    dice.low = false;
    expect(npc.stdout).toContain("(off screen)");
  });

  it("a GM-only encounter table, its rolls and its checks leave every party view alike", async () => {
    const twin = async (gm: boolean) => {
      const dir = await withEncounters();
      await ok(
        dir,
        "encounter",
        "add",
        "anywhere",
        "--from",
        "starter:encounter-road",
      );
      if (gm) {
        await ok(dir, ...sure);
        dice.n = 77;
        await ok(dir, "encounter", "roll", "--gm");
      }
      dice.n = 5;
      await ok(dir, "encounter", "roll", "--reason", "on the road");
      dice.n = 9;
      dice.low = gm;
      await ok(dir, "time", "advance", "9h");
      dice.low = false;
      dice.n = 11;
      await ok(dir, "travel", "wren,tamsin", "--to", "ford");
      return views(dir);
    };
    const a = await twin(false);
    const b = await twin(true);
    expect(b).toEqual(a);
  });

  it("in setup, encounter add builds and encounter roll waits (they are table add and table roll)", async () => {
    const dir = join(tempDir(), "zero");
    made.push(join(dir, ".."));
    await ok(dir, "init", dir, "--name", "Zero");
    await ok(dir, "module", "on", "encounters");
    await ok(
      dir,
      "encounter",
      "add",
      "road",
      "--from",
      "starter:encounter-road",
    );
    expect(await code(dir, "encounter", "roll", "--at", "nowhere")).toBe(
      "SETUP_PENDING",
    );
    expect(await code(dir, "encounter", "roll", "--gm")).toBe("SETUP_PENDING");
  });

  it("an older campaign keeps working: no module, no checks, its tables plain tables", async () => {
    const dir = copyShippedExample();
    made.push(join(dir, ".."));
    expect(await code(dir, "encounter")).toBe("MODULE_OFF");
    await ok(dir, "time", "advance", "8h");
    const lines = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8");
    expect(lines).not.toContain("encounters");
  });
});
