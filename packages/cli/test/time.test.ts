// bardo time, time advance and time schedule end to end, and undo restoring state.json.
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_PENDING } from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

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
  error?: { code: string };
  warnings: { code: string }[];
};
const json = async (dir: string, ...args: string[]) =>
  (await bardoIn(dir, ...args, "--json")).json as Json;
const state = (dir: string) => {
  try {
    return readFileSync(join(dir, ".bardo/state.json"), "utf8");
  } catch {
    return null;
  }
};
/** state.json without its revision, which counts events and always moves on. */
const engineText = (dir: string) =>
  (state(dir) ?? '{"bardo":1,"revision":0,"clock":0}\n').replace(
    /"revision":\d+,/,
    "",
  );

describe("time", () => {
  it("shows the time, advances it, and undo restores the clock", async () => {
    const dir = campaign();
    unlinkSync(join(dir, "rules/world/calendar.md"));
    expect((await bardoIn(dir, "time")).stdout).toMatch(/Day 1, 00:00/);
    const before = engineText(dir);
    const a = await json(dir, "time", "advance", "1d4h", "--reason", "Rest");
    expect(a).toMatchObject({
      ok: true,
      data: { minutes: 1680, to: { text: "Day 2, 04:00" } },
    });
    expect(JSON.parse(state(dir) as string).clock).toBe(1680);
    expect((await json(dir, "undo")).ok).toBe(true);
    expect(engineText(dir)).toBe(before);
    expect(await json(dir, "time", "advance", "soon")).toMatchObject({
      error: { code: "BAD_DURATION" },
    });
  });

  it("reads the calendar in rules/world/calendar.md", async () => {
    const dir = campaign();
    expect((await bardoIn(dir, "time")).stdout).toMatch(
      /It is Restday 14 Sowing, year 412, 00:00 \(Spring\)/,
    );
    writeFileSync(
      join(dir, "rules/world/calendar.md"),
      "# Calendar\n<!-- bardo:calendar v1 -->\nhours per day: 24\nstart: 1 | 1 | 1\n\n## Months\n- Thaw | 30\n\n## Weekdays\n- Oneday\n- Twoday\n",
    );
    await json(dir, "time", "advance", "1d2h");
    expect((await bardoIn(dir, "time")).stdout).toMatch(
      /Twoday 2 Thaw, year 1, 02:00/,
    );
    writeFileSync(
      join(dir, "rules/world/calendar.md"),
      "# Calendar\nnonsense\n",
    );
    const t = await json(dir, "time");
    expect(t.warnings.map((w) => w.code)).toContain("BAD_CALENDAR");
    const check = await json(dir, "check");
    expect(
      (check.data.errors as { code: string }[]).map((e) => e.code),
    ).toContain("BAD_CALENDAR");
  });

  it("schedules, lists, fires and cancels consequences; GM-only ones stay out of player views", async () => {
    const dir = campaign();
    const s = await json(
      dir,
      "time",
      "schedule",
      "The chapel bell rings once.",
      "--in",
      "1h",
    );
    expect(s).toMatchObject({ ok: true, data: { id: "c1", gm: false } });
    const g = await bardoIn(
      dir,
      "time",
      "schedule",
      "GMMARK-SCHED the thief slips out of town.",
      "--in",
      "30m",
      "--gm",
    );
    expect(g.code).toBe(0);
    expect(g.stdout).not.toContain("GMMARK-SCHED");
    await json(dir, "time", "schedule", "Rain starts.", "--in", "5h");
    const list = await bardoIn(dir, "time", "schedule", "--list");
    expect(list.stdout).toMatch(/c1 in 1h/);
    expect(list.stdout).not.toContain("GMMARK-SCHED");
    const gmList = await bardoIn(dir, "time", "schedule", "--list", "--gm");
    expect(gmList.stdout).toMatch(/^GM VIEW \(spoilers\)/);
    expect(gmList.stdout).toContain("GMMARK-SCHED");
    expect((await json(dir, "time", "schedule", "--cancel", "c2")).ok).toBe(
      true,
    );
    expect(await json(dir, "time", "schedule", "--cancel", "c9")).toMatchObject(
      { error: { code: "UNKNOWN_CONSEQUENCE" } },
    );
    const adv = await bardoIn(dir, "time", "advance", "2h");
    expect(adv.code).toBe(0);
    // where the party stands (one far off is the GM's: m10b-fixes-1.test.ts P2-2)
    expect(adv.stdout).toMatch(/Fired c1 at The Lantern Inn: The chapel bell/);
    // the party's reply says nothing of the GM-only one that fired (review m10-fixes P1-1)
    expect(adv.stdout).not.toMatch(/GM-only|gmFired/);
    expect(adv.stdout).not.toContain("GMMARK-SCHED");
    const advJson = JSON.stringify(
      (await bardoIn(dir, "history", "--json")).json,
    );
    expect(advJson).not.toContain("GMMARK-SCHED");
    const gmHistory = await bardoIn(dir, "history", "--gm");
    expect(gmHistory.stdout).toContain("GMMARK-SCHED");
    expect((await json(dir, "check")).data.errors).toEqual([]);
  });

  it("refuses one past MAX_PENDING pending consequences", async () => {
    const dir = campaign();
    expect(
      (await json(dir, "time", "schedule", "First.", "--in", "1d")).ok,
    ).toBe(true);
    // fill the schedule by hand: a thousand commands would take minutes
    const p = join(dir, ".bardo/state.json");
    const st = JSON.parse(readFileSync(p, "utf8"));
    const pending = st.schedule.pending;
    for (let i = 2; i < MAX_PENDING; i++)
      pending.push({ ...pending[0], id: `c${i}`, text: `Thing ${i}.` });
    st.schedule.next = MAX_PENDING;
    writeFileSync(p, JSON.stringify(st));
    expect(
      (await json(dir, "time", "schedule", "The last.", "--in", "1d")).ok,
    ).toBe(true);
    expect(
      await json(dir, "time", "schedule", "One more.", "--in", "1d"),
    ).toMatchObject({ error: { code: "TOO_MANY_PENDING" } });
  });

  it("undo of a schedule and of an advance that fired restores state.json byte for byte", async () => {
    const dir = campaign();
    await json(dir, "time", "advance", "30m");
    const s0 = engineText(dir);
    await json(dir, "time", "schedule", "A crow lands.", "--in", "10m");
    const s1 = engineText(dir);
    await json(dir, "time", "advance", "1h");
    expect(engineText(dir)).not.toBe(s1);
    await json(dir, "undo");
    expect(engineText(dir)).toBe(s1);
    await json(dir, "undo");
    expect(engineText(dir)).toBe(s0);
  });

  it("undo refuses when state.json was edited since (UNDO_CONFLICT)", async () => {
    const dir = campaign();
    await json(dir, "time", "advance", "30m");
    const p = join(dir, ".bardo/state.json");
    writeFileSync(
      p,
      readFileSync(p, "utf8").replace('"clock":30', '"clock":31'),
    );
    expect(await json(dir, "undo")).toMatchObject({
      error: { code: "UNDO_CONFLICT" },
    });
  });
});
