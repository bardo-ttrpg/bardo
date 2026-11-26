// M11 part 4: progress clocks. A public clock's value is the party's, but a --gm tick; a GM clock
// is no player view's at all; --every runs a countdown through the schedule's caps.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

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
const PLAYER_VIEWS = [
  ["scene"],
  ["scene", "--as", "wren"],
  ["history", "-n", "100"],
  ["history", "-n", "100", "--as", "tamsin"],
  ["brief", "--long"],
  ["search", "cult"],
  ["search", "cult", "--kind", "clock"],
  ["clock"],
  ["clock", "--as", "wren"],
  ["quest", "show", "q0"],
  ["session", "draft"],
  ["check"],
];
const views = async (dir: string) => {
  const out: string[] = [];
  for (const v of PLAYER_VIEWS)
    for (const json of [[], ["--json"]])
      out.push(
        (await bardoIn(dir, ...v, ...json)).stdout
          .replace(/"revision":\d+/g, "")
          // check counts every event, as it does for any GM-only event
          .replace(/events \d+/g, "events #")
          .replace(/"events":\d+/g, '"events":#'),
      );
  return out;
};

describe("progress clocks", () => {
  it("a public clock: the party sees its ticks, but a --gm one, from the value it believed", async () => {
    const dir = campaign();
    await ok(
      dir,
      "clock",
      "add",
      "The ritual",
      "6",
      "--id",
      "ritual",
      "--quest",
      "q0",
    );
    expect((await ok(dir, "history")).stdout).toContain(
      "clock: Clock The ritual: 0/6",
    );
    expect((await ok(dir, "clock", "tick", "ritual")).stdout).toBe(
      "The ritual: 0/6 to 1/6\n",
    );
    const gm = await ok(dir, "clock", "tick", "ritual", "2", "--gm");
    expect(gm.stdout).toMatch(/^GM VIEW/);
    expect((await ok(dir, "clock")).stdout).toBe(
      "ritual: The ritual 1/6 (quest q0)\n",
    );
    expect((await ok(dir, "clock", "--gm")).stdout).toContain(
      "ritual: The ritual 3/6",
    );
    expect((await ok(dir, "quest", "show", "q0")).stdout).toContain(
      "Clock ritual: The ritual 1/6 (quest q0)",
    );
    // the next tick the party sees shows the truth, from what it believed
    expect((await ok(dir, "clock", "tick", "ritual")).stdout).toBe(
      "The ritual: 1/6 to 4/6\n",
    );
    expect(
      (await ok(dir, "search", "ritual", "--kind", "clock")).stdout,
    ).toContain("clock ritual");
    expect((await ok(dir, "brief")).stdout).toContain("ritual: The ritual 4/6");
    // learn passes the truth on
    await ok(dir, "clock", "tick", "ritual", "1", "--gm");
    await ok(
      dir,
      "learn",
      "wren",
      "The ritual is near.",
      "--secret",
      "ritual:progress",
    );
    expect((await ok(dir, "clock", "--as", "wren")).stdout).toContain(
      "The ritual 5/6",
    );
    expect((await ok(dir, "clock", "--as", "tamsin")).stdout).toContain(
      "The ritual 4/6",
    );
  }, 90_000);

  it("fills once: ticking a full clock refuses, a negative tick takes it back, undo works", async () => {
    const dir = campaign();
    await ok(dir, "clock", "add", "The flood", "3", "--id", "flood");
    expect((await ok(dir, "clock", "tick", "flood", "3")).stdout).toBe(
      "The flood: 0/3 to 3/3 (full)\n",
    );
    expect(await code(dir, "clock", "tick", "flood")).toBe("CLOCK_FULL");
    expect((await ok(dir, "clock", "tick", "flood", "-1")).stdout).toBe(
      "The flood: 3/3 to 2/3\n",
    );
    await ok(dir, "undo");
    expect((await ok(dir, "clock")).stdout).toContain("The flood 3/3 (full)");
    expect(await code(dir, "clock", "add", "X", "13")).toBe("BAD_CLOCK");
    expect(await code(dir, "clock", "add", "X", "1")).toBe("BAD_CLOCK");
    expect(await code(dir, "clock", "add", "X", "4", "--id", "flood")).toBe(
      "CLOCK_EXISTS",
    );
    expect(await code(dir, "clock", "tick", "nothing")).toBe("UNKNOWN_CLOCK");
    expect((await ok(dir, "clock", "remove", "flood")).stdout).toContain(
      "Clock removed: The flood.",
    );
    expect((await ok(dir, "clock")).stdout).toContain("No progress clock");
  }, 60_000);

  it("a GM clock is no player view's: made, ticked and run by time, nothing reads otherwise", async () => {
    const dir = campaign();
    await ok(dir, "setup", "done");
    const before = await views(dir);
    await ok(
      dir,
      "clock",
      "add",
      "The cult's plan",
      "4",
      "--gm",
      "--every",
      "1h",
      "--id",
      "plan",
      "--quest",
      "q0",
    );
    await ok(dir, "clock", "tick", "plan");
    expect(await views(dir)).toEqual(before);
    const advance = await ok(dir, "time", "advance", "2h");
    expect(advance.stdout).not.toContain("cult");
    expect(
      (await ok(dir, "time", "advance", "1h", "--gm-reply")).stdout,
    ).toContain("Clock The cult's plan: 3/4 to 4/4 (full) [GM only]");
    expect(await code(dir, "clock", "show", "plan")).toBe("UNKNOWN_CLOCK");
    expect(
      await code(dir, "learn", "wren", "x", "--secret", "plan:progress"),
    ).toBe("UNKNOWN_ENTITY");
    expect((await ok(dir, "history", "--gm")).stdout).toContain(
      "The cult's plan",
    );
    expect((await ok(dir, "history")).stdout).not.toContain("cult");
  }, 90_000);

  it("a countdown with --every fills during time advance, exactly once", async () => {
    const dir = campaign();
    await ok(
      dir,
      "clock",
      "add",
      "The ritual completes",
      "6",
      "--every",
      "1d",
      "--id",
      "ritual",
    );
    expect((await ok(dir, "time", "advance", "4d")).stdout).toContain(
      "Clock The ritual completes: 0/6 to 4/6",
    );
    expect((await ok(dir, "time", "advance", "3d")).stdout).toContain(
      "Clock The ritual completes: 4/6 to 6/6 (full)",
    );
    expect((await ok(dir, "time", "advance", "3d")).stdout).not.toContain(
      "ritual",
    );
    const filled = (await ok(dir, "history", "-n", "100")).stdout
      .split("\n")
      .filter((l) => l.includes("(full)"));
    expect(filled).toHaveLength(1);
    // a full clock waits, and check --gm asks about it after a week
    await ok(dir, "time", "advance", "7d");
    expect((await ok(dir, "check", "--gm")).stdout).toContain(
      "warning CLOCK_STALE",
    );
    expect((await ok(dir, "check")).stdout).not.toContain("CLOCK_STALE");
  }, 90_000);

  it("ticks go through the schedule's caps: the rest wait, and the party hears of its own alone", async () => {
    const dir = campaign();
    for (const n of [1, 2, 3, 4])
      await ok(
        dir,
        "clock",
        "add",
        `Omen ${n}`,
        "4",
        "--every",
        "1h",
        "--id",
        `omen${n}`,
      );
    await ok(
      dir,
      "clock",
      "add",
      "Hidden",
      "4",
      "--every",
      "1h",
      "--gm",
      "--id",
      "hidden",
    );
    const r = await ok(dir, "time", "advance", "1h", "--json");
    expect(
      ((r.json?.warnings ?? []) as { code: string }[]).map((w) => w.code),
    ).toContain("CONSEQUENCES_DEFERRED");
    expect((await ok(dir, "clock")).stdout.match(/1\/4/g)).toHaveLength(3);
    await ok(dir, "time", "advance", "1m");
    expect((await ok(dir, "clock")).stdout.match(/1\/4/g)).toHaveLength(4);
  }, 90_000);

  it("check --gm names a clock whose faction is gone", async () => {
    const dir = campaign();
    await ok(dir, "module", "on", "factions");
    await ok(dir, "add", "faction", "The Red Hand", "--id", "red-hand");
    await ok(
      dir,
      "clock",
      "add",
      "The heist",
      "4",
      "--faction",
      "red-hand",
      "--id",
      "heist",
    );
    expect((await ok(dir, "faction", "show", "red-hand")).stdout).toContain(
      "Clock heist: The heist 0/4 (faction red-hand)",
    );
    rmSync(join(dir, "factions/red-hand.md"));
    await ok(dir, "check", "--accept");
    expect((await bardoIn(dir, "check", "--gm")).stdout).toContain(
      "warning CLOCK_DETACHED",
    );
  }, 60_000);
});
