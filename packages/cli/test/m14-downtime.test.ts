// M14 part 2: downtime. One event runs the clock for the span, rolls the activity's check each
// period, pays its cost and applies its results; undo takes all of it back.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  bardoIn,
  cleanup,
  copyExample,
  copyShippedExample,
} from "./helpers.ts";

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

const TRAINING = `---
bardo: activity
id: training
name: "Sword training"
check: notice
every: week
cost:
  - self supplies -2
results:
  - success: self skill +1
  - clue: self skill +1
  - nothing: self gains sore for 1d
---

A week with the old sergeant.
`;

const campaign = async () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  await ok(dir, "module", "on", "downtime");
  writeFileSync(join(dir, "rules/training.md"), TRAINING);
  await ok(dir, "check", "--accept");
  await ok(dir, "rules", "approve", "notice");
  await ok(dir, "counter", "wren", "supplies", "=5");
  await ok(dir, "counter", "wren", "skill", "=0");
  return dir;
};
const clockOf = async (dir: string) =>
  String(
    (
      (await ok(dir, "time", "--json")).json?.data as
        | { clock?: { text?: string } }
        | undefined
    )?.clock?.text,
  );
const wren = (dir: string) =>
  readFileSync(join(dir, "characters/wren.md"), "utf8");

describe("downtime", () => {
  it("is a module: off by default, MODULE_OFF", async () => {
    const dir = copyExample();
    made.push(join(dir, ".."));
    expect(await code(dir, "downtime", "wren", "training", "--for", "7d")).toBe(
      "MODULE_OFF",
    );
  });

  it("one event: the clock runs the span, each period rolls and pays, and undo takes it all back", async () => {
    const dir = await campaign();
    const before = await clockOf(dir);
    const file = wren(dir);
    const r = await ok(
      dir,
      "downtime",
      "wren",
      "training",
      "--for",
      "2w",
      "--reason",
      "with the sergeant",
      "--json",
    );
    expect(
      (r.json?.data as { downtimeLine?: string } | undefined)?.downtimeLine,
    ).toMatch(
      /^Wren spent the time on training \(with the sergeant\): notice \d+ \w+, \d+ \w+; supplies 5 to 1/,
    );
    expect(await clockOf(dir)).not.toBe(before);
    expect(wren(dir)).toContain("supplies: 1");
    const lines = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
      .trim()
      .split("\n");
    const e = JSON.parse(lines.at(-1) ?? "{}");
    expect(e.command).toBe("downtime");
    expect(e.data.minutes).toBe(14 * 24 * 60);
    expect(e.data.periods).toHaveLength(2);
    const dice = readFileSync(join(dir, ".bardo/dice.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(
      dice.filter((d) => d.seq === e.seq && d.check === "notice"),
    ).toHaveLength(2);
    const gm = await ok(dir, "history", "--gm", "-n", "1");
    expect(gm.stdout).toContain("Sword training");
    await ok(dir, "undo");
    expect(await clockOf(dir)).toBe(before);
    expect(wren(dir)).toBe(file);
  });

  it("refuses before any die: whole periods, a cost that cannot be paid, a draft check, a stray band", async () => {
    const dir = await campaign();
    expect(await code(dir, "downtime", "wren", "training", "--for", "3d")).toBe(
      "BAD_DURATION",
    );
    expect(
      await code(dir, "downtime", "wren", "training", "--for", "35w"),
    ).toBe("BAD_DURATION");
    // three weeks cost 6 supplies; Wren has 5
    expect(await code(dir, "downtime", "wren", "training", "--for", "3w")).toBe(
      "COST_UNPAID",
    );
    expect(await code(dir, "downtime", "wren", "nope", "--for", "1w")).toBe(
      "UNKNOWN_ACTIVITY",
    );
    expect(
      await code(dir, "downtime", "nobody", "training", "--for", "1w"),
    ).toBe("UNKNOWN_ENTITY");
    expect(
      await code(
        dir,
        "downtime",
        "wren",
        "training",
        "--for",
        "1w",
        "--with",
        "hollis",
      ),
    ).toBe("USAGE");
    writeFileSync(
      join(dir, "rules/training.md"),
      TRAINING.replace("success: self", "triumph: self"),
    );
    await ok(dir, "check", "--accept");
    expect(await code(dir, "downtime", "wren", "training", "--for", "1w")).toBe(
      "BAD_FILE",
    );
    writeFileSync(
      join(dir, "rules/training.md"),
      TRAINING.replace("check: notice", "check: struggle"),
    );
    const diceOf = () => {
      try {
        return readFileSync(join(dir, ".bardo/dice.jsonl"), "utf8");
      } catch {
        return "";
      }
    };
    const dice = diceOf();
    expect(
      await code(dir, "downtime", "wren", "training", "--for", "1w"),
    ).toMatch(/CHECK_|UNKNOWN_CHECK|BAD_FILE/);
    expect(diceOf()).toBe(dice);
  });

  it("several characters together are one event, the clock run once (--with)", async () => {
    const dir = await campaign();
    await ok(dir, "counter", "tamsin", "supplies", "=4");
    await ok(dir, "counter", "tamsin", "skill", "=0");
    await ok(
      dir,
      "downtime",
      "wren",
      "training",
      "--for",
      "1w",
      "--with",
      "tamsin",
    );
    const e = JSON.parse(
      readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
        .trim()
        .split("\n")
        .at(-1) ?? "{}",
    );
    expect(e.data.doers).toEqual(["wren", "tamsin"]);
    expect(e.data.minutes).toBe(7 * 24 * 60);
    expect(e.data.periods.map((p: { who: string }) => p.who)).toEqual([
      "wren",
      "tamsin",
    ]);
  });

  it("an NPC's downtime is the GM's: its dice GM-only, every party view reading time passing", async () => {
    const dir = await campaign();
    await ok(dir, "counter", "hollis", "supplies", "=9", "--gm-reply");
    await ok(dir, "counter", "hollis", "skill", "=0", "--gm-reply");
    await ok(dir, "set", "hollis", "wits=1", "--gm");
    const r = await ok(
      dir,
      "downtime",
      "hollis",
      "training",
      "--for",
      "1w",
      "--json",
    );
    expect(JSON.stringify(r.json)).not.toMatch(
      /training|notice|supplies|hollis/i,
    );
    const h = await ok(dir, "history", "-n", "1");
    expect(h.stdout).toMatch(/time: Time passed: 7d/);
    const gm = await ok(
      dir,
      "downtime",
      "hollis",
      "training",
      "--for",
      "1w",
      "--gm-reply",
    );
    expect(gm.stdout).toContain("Hollis spent 7d on Sword training");
    const e = JSON.parse(
      readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
        .trim()
        .split("\n")
        .at(-1) ?? "{}",
    );
    const dice = readFileSync(join(dir, ".bardo/dice.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(
      dice.filter((d) => d.seq === e.seq).every((d) => d.gm === true),
    ).toBe(true);
  });

  it("an NPC's downtime that rolls otherwise in the twins leaves every party view alike", async () => {
    const views = async (gm: boolean) => {
      const dir = await campaign();
      writeFileSync(
        join(dir, "rules/training.md"),
        TRAINING.replace(
          "nothing: self gains sore for 1d",
          "nothing: self gains sore for 1h",
        ),
      );
      await ok(dir, "check", "--accept");
      await ok(dir, "counter", "hollis", "supplies", "=9", "--gm-reply");
      await ok(dir, "counter", "hollis", "skill", "=0", "--gm-reply");
      await ok(dir, "set", "hollis", "wits=1", "--gm");
      // the second twin's Hollis is sharper, so his checks land otherwise
      if (gm) await ok(dir, "set", "hollis", "wits=9", "--gm");
      await ok(dir, "downtime", "hollis", "training", "--for", "1w");
      await ok(dir, "time", "advance", "2h");
      const out: string[] = [];
      for (const v of [
        ["scene"],
        ["scene", "--as", "wren"],
        ["history", "-n", "50"],
        ["history", "-n", "50", "--rolls"],
        ["brief", "--long"],
        ["session", "draft"],
        ["check"],
      ])
        for (const j of [[], ["--json"]])
          out.push(
            (await bardoIn(dir, ...v, ...j)).stdout
              .replace(/"revision":\d+/g, "")
              .replace(/"ts":"[^"]*"/g, "")
              .replace(/\b(ev|r)-\d+/g, "$1-#")
              .replace(/"(seq|sinceEvent)":\d+/g, '"$1":#')
              .replace(/^(- )?\d+ /gm, "$1# ")
              .replace(/(events|rolls) \d+/g, "$1 #")
              .replace(/"(events|rolls)":\d+/g, '"$1":#'),
          );
      return out;
    };
    expect(await views(true)).toEqual(await views(false));
  });

  it("an older campaign: a rules file of another kind reads as before, and check reads an activity", async () => {
    const dir = copyShippedExample();
    made.push(join(dir, ".."));
    writeFileSync(
      join(dir, "rules/training.md"),
      TRAINING.replace("every: week", "every: month"),
    );
    const c = await bardoIn(dir, "check", "--json");
    expect(JSON.stringify(c.json)).toContain("every: is day or week");
  });
});

describe("a far fight nobody of the party sees holds no party downtime (found at the M13 merge)", () => {
  it("downtime refuses a fight the party sees, and runs on through a far one, as time advance does", async () => {
    const dir = await campaign();
    await ok(
      dir,
      "add",
      "npc",
      "Orla",
      "--at",
      "old-mill",
      "--counter",
      "hp=9",
    );
    await ok(
      dir,
      "add",
      "npc",
      "Bram",
      "--at",
      "old-mill",
      "--counter",
      "hp=9",
    );
    await ok(dir, "fight", "start", "orla", "bram", "--order", "orla,bram");
    await ok(dir, "downtime", "wren", "training", "--for", "7d");
    await ok(dir, "fight", "end");
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    expect(await code(dir, "downtime", "wren", "training", "--for", "7d")).toBe(
      "FIGHT_ACTIVE",
    );
  });
});
