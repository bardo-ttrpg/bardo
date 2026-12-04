// M9 parts 2 and 3 through the CLI: conditions with a duration, rounds that run the clock,
// sides, defeat by the campaign's rule and the fight's damage tally. Each change is in the
// event that makes it, so undo takes it back.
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
const fresh = (shipped = false) => {
  const d = shipped ? copyShippedExample() : copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});
const read = (dir: string, f: string) => readFileSync(join(dir, f), "utf8");
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
const setCombat = (dir: string, combat: unknown) => {
  const f = join(dir, "bardo.json");
  const c = JSON.parse(readFileSync(f, "utf8"));
  writeFileSync(f, `${JSON.stringify({ ...c, combat }, null, 2)}\n`);
};

describe("a condition with a duration", () => {
  it("shows its time left and ends when the clock passes it; undo brings it back", async () => {
    const dir = fresh();
    const add = await ok(
      dir,
      "condition",
      "wren",
      "add",
      "dazed",
      "--for",
      "30m",
    );
    expect(add.stdout).toContain("Wren is now dazed for 30m.");
    const scene = await ok(dir, "scene", "--as", "wren");
    expect(scene.stdout).toContain("Conditions: dazed (30m left)");
    const party = await ok(dir, "scene");
    expect(party.stdout).toContain("Here: Tamsin [tamsin]");
    await ok(dir, "time", "advance", "20m");
    expect((await ok(dir, "scene", "--as", "wren")).stdout).toContain(
      "dazed (10m left)",
    );
    const t = await ok(dir, "time", "advance", "10m");
    expect(t.stdout).toContain("Wren is no longer dazed (its time ran out).");
    expect(read(dir, "characters/wren.md")).not.toContain("dazed");
    const h = await ok(dir, "history");
    expect(h.stdout).toContain("Wren is no longer dazed");
    await ok(dir, "undo");
    expect(read(dir, "characters/wren.md")).toContain("- dazed");
    expect(read(dir, ".bardo/state.json")).toContain('"condition":"dazed"');
  });
  it("can still be removed by hand, and one without a duration never ends", async () => {
    const dir = fresh();
    await ok(dir, "condition", "wren", "add", "dazed", "--for", "30m");
    await ok(dir, "condition", "tamsin", "add", "tired");
    await ok(dir, "condition", "wren", "remove", "dazed");
    expect(read(dir, ".bardo/state.json")).not.toContain("timers");
    await ok(dir, "time", "advance", "3d");
    expect(read(dir, "characters/tamsin.md")).toContain("- tired");
  });
  it("in rounds needs a running fight and the combat module", async () => {
    const dir = fresh();
    const r = await bardoIn(
      dir,
      "condition",
      "wren",
      "add",
      "stunned",
      "--for",
      "2r",
      "--json",
    );
    expect(r.json).toMatchObject({ ok: false, error: { code: "NO_FIGHT" } });
    await ok(dir, "module", "off", "combat");
    const off = await bardoIn(
      dir,
      "condition",
      "wren",
      "add",
      "stunned",
      "--for",
      "2r",
      "--json",
    );
    expect(off.json).toMatchObject({
      ok: false,
      error: { code: "MODULE_OFF" },
    });
  });
});

describe("a fight with sides, a round length and a defeat rule", () => {
  it("runs the clock each round, ends round conditions, defeats by the rule and tallies the damage", async () => {
    const dir = fresh();
    setCombat(dir, { rule: "struggle", round: "30s", defeat: "hp<=0" });
    await ok(dir, "check", "--accept");
    const start = await ok(
      dir,
      "fight",
      "start",
      "--side",
      "party:wren,tamsin",
      "--side",
      "house:hollis",
      "--order",
      "wren,tamsin,hollis",
    );
    expect(start.stdout).toContain("Sides: party: Wren, Tamsin; house: Hollis");
    await ok(dir, "condition", "hollis", "add", "stunned", "--for", "1r");
    expect((await ok(dir, "scene")).stdout).toContain("stunned (1 round left)");
    await ok(dir, "fight", "turn");
    await ok(dir, "fight", "turn");
    const r2 = await ok(dir, "fight", "turn");
    expect(r2.stdout).toContain(
      "Hollis is no longer stunned (its time ran out).",
    );
    expect((await ok(dir, "time")).stdout).toContain("00:00");
    await ok(dir, "fight", "turn");
    await ok(dir, "fight", "turn");
    const r3 = await ok(dir, "fight", "turn", "--json");
    expect(r3.json?.data).toMatchObject({ round: 3, minutes: 1 });
    // undo of a round takes the clock back too
    await ok(dir, "undo");
    expect(JSON.parse(read(dir, ".bardo/state.json")).fight.carry).toBe(30);
    // the defeat rule, through counter
    const c = await ok(dir, "counter", "hollis", "hp", "-6", "--json");
    // the party sees the defeat, not the counter (docs/perception.md, "Replies")
    expect(c.json?.data).toMatchObject({
      seen: false,
      line: "Hollis is defeated and out of the fight",
    });
    expect(JSON.stringify(c.json?.warnings)).toContain("ONE_SIDE_LEFT");
    expect(read(dir, "npcs/hollis.md")).toContain("- defeated");
    const f = await ok(dir, "fight");
    expect(f.stdout).toContain("Hollis [out: defeated]");
    expect(f.stdout).toContain("Only party is still standing");
    await ok(dir, "undo");
    expect(read(dir, "npcs/hollis.md")).not.toContain("defeated");
    expect((await ok(dir, "fight")).stdout).not.toContain("[out");
  });
  it("tallies what checks' effects dealt and took, and leaves GM-only checks out of the party's tally", async () => {
    const dir = fresh();
    await ok(
      dir,
      "rules",
      "add",
      "jab",
      "--roll",
      "1d6",
      "--band",
      "2+:hit",
      "--band=-1:miss",
      "--effect",
      "hit: target hp -1",
    );
    await ok(dir, "rules", "approve", "jab");
    await ok(dir, "counter", "hollis", "hp", "=40");
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    let party = 0;
    let gm = 0;
    for (let i = 0; i < 6; i++) {
      const gmOnly = i % 2 === 1;
      const r = await ok(
        dir,
        "roll",
        "--check",
        "jab",
        "--who",
        "wren",
        "--target",
        "hollis",
        ...(gmOnly ? ["--gm"] : []),
        "--json",
      );
      if (((r.json?.data ?? {}) as { band?: string }).band === "hit") {
        if (gmOnly) gm++;
        else party++;
      }
    }
    const end = await ok(dir, "fight", "end", "--json");
    // no damage the party saw (all three of its rolls a 1, 1 in 216) leaves damage out
    const damage =
      (
        (end.json?.data ?? {}) as {
          damage?: {
            who: { id: string };
            dealt: Record<string, number>;
            taken: Record<string, number>;
          }[];
        }
      ).damage ?? [];
    const taken = damage.find((d) => d.who.id === "hollis")?.taken.hp ?? 0;
    expect(taken).toBe(party);
    expect(damage.find((d) => d.who.id === "wren")?.dealt.hp ?? 0).toBe(party);
    const ev = JSON.parse(
      read(dir, ".bardo/events.jsonl").trim().split("\n").at(-1) ?? "{}",
    );
    expect(ev.data.hits ?? []).toHaveLength(party + gm);
    // the summary is the GM's; the party's history counts what the party saw
    if (party + gm)
      expect(ev.summary).toContain(`Hollis took ${party + gm} hp`);
    expect(ev.summary).toMatch(/; 6 checks/);
    const tally = ((end.json?.data ?? {}) as { tallyText?: string }).tallyText;
    expect(tally).toMatch(/^3 checks/);
    const h = (await ok(dir, "history", "-n", "1")).stdout;
    expect(h).toContain("3 checks");
    if (party) expect(h).toContain(`Hollis took ${party} hp`);
    else expect(h).not.toContain("Hollis took");
  });
});

describe("a campaign made before M9", () => {
  it("the shipped example (format 1) fights, passes time and changes counters with no edits by hand", async () => {
    const dir = fresh(true);
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    await ok(dir, "fight", "turn");
    await ok(dir, "fight", "turn");
    await ok(dir, "counter", "hollis", "hp", "-6");
    expect((await ok(dir, "fight")).stdout).not.toContain("[out");
    await ok(dir, "fight", "end");
    await ok(dir, "time", "advance", "1h");
    expect(JSON.parse(read(dir, ".bardo/state.json")).clock).toBe(60);
  });
});

describe("fight settings", () => {
  it("shows and sets the combat rule, the round length and the defeat rule in bardo.json, as an event", async () => {
    const dir = fresh();
    expect((await ok(dir, "fight", "settings")).stdout).toBe(
      "Combat rule: struggle. Rounds do not move the clock. No defeat rule: nobody is taken out by a counter.\n",
    );
    await ok(dir, "fight", "settings", "--round", "6s", "--defeat", "hp<=0");
    expect(JSON.parse(read(dir, "bardo.json")).combat).toEqual({
      rule: "struggle",
      round: "6s",
      defeat: "hp<=0",
    });
    const same = await ok(dir, "fight", "settings", "--round", "6s");
    expect(same.stdout).toContain("Nothing changed.");
    await ok(dir, "fight", "settings", "--round", "none", "--defeat", "none");
    expect(JSON.parse(read(dir, "bardo.json")).combat).toBe("struggle");
    for (const bad of [
      ["--round", "7x"],
      ["--defeat", "hp<0"],
      ["--rule", "Bad Rule"],
    ]) {
      const r = await bardoIn(dir, "fight", "settings", ...bad, "--json");
      expect(r.json, bad.join(" ")).toMatchObject({
        ok: false,
        error: { code: "USAGE" },
      });
    }
    await ok(dir, "undo");
    expect(JSON.parse(read(dir, "bardo.json")).combat).toMatchObject({
      round: "6s",
    });
    expect((await ok(dir, "check")).stdout).not.toContain("HAND_EDIT");
    await ok(dir, "module", "off", "combat");
    const off = await bardoIn(
      dir,
      "fight",
      "settings",
      "--round",
      "6s",
      "--json",
    );
    expect(off.json).toMatchObject({
      ok: false,
      error: { code: "MODULE_OFF" },
    });
  });
  it("history --rolls labels the dice of an effect and shows a modifier", async () => {
    const dir = fresh();
    await ok(
      dir,
      "rules",
      "add",
      "jab",
      "--roll",
      "1d6",
      "--band",
      "2+:hit",
      "--band=-1:miss",
      "--modifiers=-1..+1",
      "--effect",
      "hit: target hp -1d4",
    );
    await ok(dir, "rules", "approve", "jab");
    let hit = false;
    for (let i = 0; i < 20 && !hit; i++) {
      const r = await ok(
        dir,
        "roll",
        "--check",
        "jab",
        "--who",
        "wren",
        "--target",
        "hollis",
        "--mod=+1",
        "--mod-reason",
        "a good angle",
        "--reason",
        `jab ${i}`,
        "--json",
      );
      hit = ((r.json?.data ?? {}) as { band?: string }).band === "hit";
    }
    expect(hit).toBe(true);
    const h = await ok(dir, "history", "--rolls", "--as", "wren");
    expect(h.stdout).toContain("[effect of jab: hit: target hp -1d4]");
    expect(h.stdout).toContain("1d6 about Hollis +1 (a good angle) =");
  });
});
