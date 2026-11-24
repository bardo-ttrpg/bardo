// fight, counter and condition end to end, and their spoiler safety.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, lines } from "./helpers.ts";

const made: string[] = [];
const campaign = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});
type Json = {
  ok: boolean;
  data: Record<string, unknown>;
  error?: { code: string; message: string };
  warnings: { code: string }[];
};
const json = async (dir: string, ...args: string[]) =>
  (await bardoIn(dir, ...args, "--json")).json as Json;
const fightState = (dir: string) =>
  JSON.parse(readFileSync(join(dir, ".bardo/state.json"), "utf8")).fight ??
  null;

describe("fight", () => {
  it("runs start (initiative), turns, join, leave and end, with a tally, and history shows it", async () => {
    const dir = campaign();
    expect((await json(dir, "fight")).error?.code).toBe("NO_FIGHT");
    expect((await json(dir, "fight", "turn")).error?.code).toBe("NO_FIGHT");
    const s = await json(
      dir,
      "fight",
      "start",
      "wren",
      "tamsin",
      "hollis",
      "--initiative",
      "2d6+GRIT",
    );
    expect(s.ok).toBe(true);
    const order = s.data.order as { id: string; init: number }[];
    expect(order.map((c) => c.init)).toEqual(
      [...order.map((c) => c.init)].sort((a, b) => b - a),
    );
    const dice = lines(join(dir, ".bardo/dice.jsonl"));
    expect(dice.map((d) => [d.who, d.reason])).toEqual([
      ["wren", "initiative"],
      ["tamsin", "initiative"],
      ["hollis", "initiative"],
    ]);
    expect((await json(dir, "fight", "start", "wren")).error?.code).toBe(
      "FIGHT_ACTIVE",
    );
    const t1 = await json(dir, "fight", "turn", "--note", "Wren feints");
    expect(t1.data).toMatchObject({ round: 1, turns: 1 });
    expect(
      (
        await json(
          dir,
          "counter",
          "hollis",
          "hp",
          "-3",
          "--reason",
          "struggle: falter",
        )
      ).data,
    ).toMatchObject({
      // an NPC's counter is the GM's: the party view shows the change, not the values
      before: "[hidden]",
      after: "[hidden]",
      delta: -3,
    });
    expect(readFileSync(join(dir, "npcs/hollis.md"), "utf8")).toContain(
      "hp: 3",
    );
    await json(dir, "fight", "turn");
    expect((await json(dir, "condition", "tamsin", "add", "winded")).ok).toBe(
      true,
    );
    expect(readFileSync(join(dir, "characters/tamsin.md"), "utf8")).toMatch(
      /conditions:\n {2}- winded/,
    );
    await json(dir, "fight", "turn");
    expect(
      (await json(dir, "fight", "leave", "hollis", "--reason", "fled")).ok,
    ).toBe(true);
    expect(
      (await json(dir, "fight", "join", "hooded-pilgrim", "--after", "wren"))
        .ok,
    ).toBe(true);
    const status = await json(dir, "fight");
    expect(
      (status.data.order as { in: boolean }[]).filter((c) => c.in),
    ).toHaveLength(3);
    const end = await json(
      dir,
      "fight",
      "end",
      "--note",
      "The pilgrim calls a truce",
    );
    expect(end.data).toMatchObject({ action: "end", turns: 3 });
    expect(fightState(dir)).toBeNull();
    const h = await bardoIn(dir, "history", "-n", "20");
    for (const re of [
      /fight: Fight started: /,
      /fight: Round \d: \w+'s turn \(Wren feints\)/,
      /condition: Tamsin is now winded/,
      /fight: Hollis left the fight \(fled\)/,
      /fight: Fight ended after \d round\(s\), 3 turn\(s\); no checks/,
    ])
      expect(h.stdout).toMatch(re);
    // an NPC's counters are the GM's: the party, there, sees by how much one changed, as the
    // reply showed it, never its value (review m10-fixes-5 P2-1)
    expect(h.stdout).toMatch(/counter: Hollis: hp -3 \(struggle: falter\)/);
    expect(h.stdout).not.toMatch(/hp 6 to 3/);
    expect((await bardoIn(dir, "history", "--gm")).stdout).toMatch(
      /counter: Hollis: hp 6 to 3 \(struggle: falter\)/,
    );
    expect((await json(dir, "check")).data.errors).toEqual([]);
  });

  it("tallies the approved checks rolled during the fight", async () => {
    const dir = campaign();
    await json(dir, "rules", "approve", "struggle");
    await json(dir, "fight", "start", "wren", "hollis");
    await json(
      dir,
      "roll",
      "--check",
      "struggle",
      "--who",
      "wren",
      "--reason",
      "Wren swings",
    );
    await json(
      dir,
      "roll",
      "--check",
      "struggle",
      "--who",
      "hollis",
      "--vs",
      "wren",
      "--reason",
      "Hollis shoves",
    );
    const end = await json(dir, "fight", "end");
    expect((end.data.tally as { checks: number }).checks).toBe(3);
  });

  it("warns NO_COMBAT_RULES when the campaign has none, and still starts", async () => {
    const dir = campaign();
    const p = join(dir, "bardo.json");
    const c = JSON.parse(readFileSync(p, "utf8"));
    c.combat = "none";
    const { writeFileSync } = await import("node:fs");
    writeFileSync(p, `${JSON.stringify(c, null, 2)}\n`);
    const s = await json(dir, "fight", "start", "wren", "tamsin");
    expect(s.ok).toBe(true);
    expect(s.warnings.map((w) => w.code)).toContain("NO_COMBAT_RULES");
  });

  it("names a hidden combatant as the party knows them, in text, JSON and history", async () => {
    const dir = campaign();
    const leaks = (s: string) => /sister ide/i.test(s);
    for (const args of [
      [
        "fight",
        "start",
        "wren",
        "hooded-pilgrim",
        "--order",
        "hooded-pilgrim,wren",
      ],
      ["fight", "--json"],
      ["fight", "turn", "--json"],
      ["counter", "hooded-pilgrim", "hp", "-2"],
      ["counter", "hooded-pilgrim", "hp", "-2", "--json"],
      ["condition", "hooded-pilgrim", "add", "prone", "--json"],
      ["fight", "leave", "hooded-pilgrim"],
      ["fight", "end", "--json"],
      ["history"],
      ["history", "--json"],
      ["history", "--as", "wren"],
    ]) {
      const r = await bardoIn(dir, ...args);
      expect(r.code, `${args.join(" ")}: ${r.stdout}`).toBe(0);
      expect(leaks(r.stdout), args.join(" ")).toBe(false);
    }
    expect(
      (await bardoIn(dir, "fight", "start", "wren", "hooded-pilgrim")).stdout,
    ).toMatch(/a hooded pilgrim/);
    expect((await bardoIn(dir, "history", "--gm")).stdout).toMatch(
      /Sister Ide/,
    );
  });
});

describe("counter and condition", () => {
  it("report a counter at 0 or below, refuse an unknown one, and undo restores the file", async () => {
    const dir = campaign();
    const before = readFileSync(join(dir, "characters/wren.md"), "utf8");
    const r = await json(
      dir,
      "counter",
      "wren",
      "hp",
      "-8",
      "--reason",
      "A bad fall",
    );
    expect(r.data).toMatchObject({ after: 0, atOrBelowZero: true });
    expect(r.warnings.map((w) => w.code)).toContain("COUNTER_AT_ZERO");
    expect((await json(dir, "counter", "wren", "ammo", "+1")).error?.code).toBe(
      "UNKNOWN_COUNTER",
    );
    expect(
      (await json(dir, "counter", "wren", "ammo", "=6")).data,
    ).toMatchObject({ after: 6 });
    await json(dir, "undo");
    await json(dir, "undo");
    expect(readFileSync(join(dir, "characters/wren.md"), "utf8")).toBe(before);
    expect(
      (await json(dir, "condition", "wren", "remove", "prone")).data,
    ).toMatchObject({
      conditions: [],
    });
  });
});
