// M15 part 3 through the CLI: a long jump is one event that fires what is scheduled on the way
// in order, and one undo (a checkpoint of every file it wrote) takes it back; recurring
// consequences; the reply's summary when many fire.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, snapshot } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
const campaign = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
const events = (dir: string) =>
  readFileSync(join(dir, ".bardo/events.jsonl"), "utf8").trim().split("\n");

describe("long jumps and recurring consequences", () => {
  it(
    "a jump of years is one event; what recurs fires each time in order; one undo takes it all back",
    async () => {
      const dir = campaign();
      await ok(dir, "setup", "done");
      await ok(
        dir,
        "time",
        "schedule",
        "The bell tolls.",
        "--in",
        "1h",
        "--every",
        "1d",
        "--count",
        "40",
      );
      await ok(
        dir,
        "time",
        "schedule",
        "Market day.",
        "--in",
        "2d",
        "--every",
        "7d",
        "--until",
        "day 60",
      );
      await ok(
        dir,
        "time",
        "schedule",
        "A hidden tide.",
        "--in",
        "3h",
        "--every",
        "30d",
        "--gm",
      );
      const before = snapshot(dir);
      const n = events(dir).length;
      const jump = await ok(dir, "time", "advance", "1000d", "--json");
      expect(events(dir)).toHaveLength(n + 1);
      const data = jump.json?.data as {
        fired: { id: string; summedtimes?: number }[];
      };
      // the party's reply: every public time, none of the GM's
      const bells = data.fired.filter((f) => f.id === "c1");
      expect(bells).toHaveLength(40);
      expect(data.fired.filter((f) => f.id === "c2")).toHaveLength(9);
      expect(data.fired.some((f) => f.id.startsWith("g"))).toBe(false);
      // the text reply lists the first ten and counts the rest
      await ok(dir, "undo");
      const back = snapshot(dir);
      expect(Object.keys(back).sort()).toEqual(Object.keys(before).sort());
      expect(back).toEqual(before);
      const text = (await ok(dir, "time", "advance", "1000d")).stdout;
      expect(text.match(/^Fired /gm)).toHaveLength(10);
      expect(text).toMatch(/\.\.\.and 39 more fired \(49 in all\)/);
      expect(text).not.toMatch(/tide/);
      // the GM's reply has the GM-only one each time it came
      await ok(dir, "undo");
      const gm = await ok(
        dir,
        "time",
        "advance",
        "1000d",
        "--gm-reply",
        "--json",
      );
      const gmFired = (gm.json?.data as { fired: { id: string }[] } | undefined)
        ?.fired;
      expect((gmFired ?? []).filter((f) => f.id === "g1")).toHaveLength(34);
      // each occurrence taught the witnesses on its own
      const wren = readFileSync(join(dir, "knowledge/wren.md"), "utf8");
      expect(wren.match(/The bell tolls\./g)).toHaveLength(40);
      expect(wren).not.toMatch(/hidden tide/);
      // one undo is the checkpoint of every file the jump wrote
      await ok(dir, "undo");
      expect(snapshot(dir)).toEqual(before);
      const undoBlobs = readdirSync(join(dir, ".bardo/undo"));
      expect(undoBlobs.length).toBeGreaterThan(0);
    },
    120_000 * SLOW,
  );

  it(
    "--until a date or a consequence; a long jump is refused past ten years",
    async () => {
      const dir = campaign();
      await ok(dir, "setup", "done");
      await ok(dir, "time", "schedule", "The ferry comes.", "--in", "3d4h");
      const r = await ok(dir, "time", "advance", "--until", "c1", "--json");
      expect((r.json?.data as { minutes: number } | undefined)?.minutes).toBe(
        3 * 1440 + 240,
      );
      const t = await ok(dir, "time", "--json");
      const clock =
        (t.json?.data as { clock: { text: string } } | undefined)?.clock.text ??
        "";
      // a date as the clock prints it
      const later = await ok(
        dir,
        "time",
        "advance",
        "--until",
        clock.replace(/ \d\d:\d\d/, " 23:00"),
        "--json",
      );
      expect(
        (later.json?.data as { minutes: number } | undefined)?.minutes,
      ).toBe(23 * 60 - 4 * 60);
      for (const [args, want] of [
        [["time", "advance", "3651d"], "BAD_DURATION"],
        [["time", "advance", "--until", "someday"], "BAD_DATE"],
        [["time", "advance", "--until", "c9"], "UNKNOWN_CONSEQUENCE"],
        [["time", "advance", "1d", "--until", "c1"], "USAGE"],
        [["time", "schedule", "x", "--in", "1h", "--count", "3"], "USAGE"],
        [["time", "schedule", "--list", "--every", "1d"], "USAGE"],
      ] as const) {
        const e = await bardoIn(dir, ...args, "--json");
        expect(
          (e.json?.error as { code: string } | undefined)?.code,
          args.join(" "),
        ).toBe(want);
      }
    },
    60_000 * SLOW,
  );

  it(
    "review m15 P2-1: --until a GM-only consequence reads to the party as an unknown id; the GM's reply runs to it",
    async () => {
      const dir = campaign();
      await ok(dir, "setup", "done");
      const refusal = async (id: string) => {
        const r = await bardoIn(
          dir,
          "time",
          "advance",
          "--until",
          id,
          "--json",
        );
        return JSON.stringify(r.json).replaceAll(id, "<id>");
      };
      const none = await refusal("g1");
      expect(none).toContain("UNKNOWN_CONSEQUENCE");
      await ok(
        dir,
        "time",
        "schedule",
        "The cult moves the relic.",
        "--in",
        "3d",
        "--gm",
      );
      // pending, overdue or far: the same words as no such id
      expect(await refusal("g1")).toBe(none);
      expect(await refusal("g2")).toBe(none);
      const gm = await ok(
        dir,
        "time",
        "advance",
        "--until",
        "g1",
        "--gm-reply",
        "--json",
      );
      expect((gm.json?.data as { minutes: number } | undefined)?.minutes).toBe(
        3 * 1440,
      );
    },
    60_000 * SLOW,
  );

  it(
    "a recurring one fires each day of a downtime (M14), and an undo of a jump that summed its times restores every file and tells the party only what it saw",
    async () => {
      const dir = campaign();
      await ok(dir, "setup", "done");
      await ok(dir, "module", "on", "downtime");
      writeFileSync(
        join(dir, "rules/rest.md"),
        '---\nbardo: activity\nid: rest\nname: "Rest"\ncheck: notice\nevery: day\nresults:\n  - success: self skill +1\n---\n\nA quiet day.\n',
      );
      await ok(dir, "check", "--accept");
      await ok(dir, "rules", "approve", "notice");
      await ok(dir, "counter", "wren", "skill", "=0");
      await ok(
        dir,
        "time",
        "schedule",
        "The bell tolls.",
        "--in",
        "1h",
        "--every",
        "1d",
      );
      const d = await ok(
        dir,
        "downtime",
        "wren",
        "rest",
        "--for",
        "5d",
        "--json",
      );
      const line = String(
        (d.json?.data as { downtimeLine?: string } | undefined)?.downtimeLine,
      );
      expect(line.match(/c1: The bell tolls\./g)).toHaveLength(5);
      await ok(dir, "undo");
      // a jump long enough to sum: 100 one by one, the rest in one firing at the last of them
      const before = snapshot(dir);
      await ok(
        dir,
        "time",
        "schedule",
        "A crow calls.",
        "--in",
        "1m",
        "--every",
        "1h",
        "--gm",
      );
      const mid = snapshot(dir);
      const jump = await ok(dir, "time", "advance", "400d", "--json");
      const party =
        (
          jump.json?.data as
            | { fired: { id: string; summedtimes?: number }[] }
            | undefined
        )?.fired ?? [];
      expect(
        party.filter((f) => f.id === "c1" && f.summedtimes === undefined),
      ).toHaveLength(100);
      expect(
        party.find((f) => f.id === "c1" && f.summedtimes)?.summedtimes,
      ).toBe(300);
      expect(JSON.stringify(party)).not.toMatch(/crow|"g1"/);
      expect(readFileSync(join(dir, "knowledge/wren.md"), "utf8")).toContain(
        "The bell tolls. (300 times)",
      );
      const u = await ok(dir, "undo");
      expect(u.stdout).not.toMatch(/crow|g1/);
      expect(snapshot(dir)).toEqual(mid);
      await ok(dir, "undo");
      expect(snapshot(dir)).toEqual(before);
    },
    120_000 * SLOW,
  );

  it(
    "NI40 seeds 1381677030, 1062572756, 931897107: a downtime reads alike whether or not a fight runs far from the party; a fight the party sees, or one a doer is in, is refused",
    async () => {
      const play = async (far: boolean) => {
        const dir = campaign();
        await ok(dir, "setup", "done");
        await ok(dir, "module", "on", "downtime");
        writeFileSync(
          join(dir, "rules/rest.md"),
          '---\nbardo: activity\nid: rest\nname: "Rest"\ncheck: notice\nevery: day\nresults:\n  - success: self skill +1\n---\n\nA quiet day.\n',
        );
        await ok(dir, "check", "--accept");
        await ok(dir, "rules", "approve", "notice");
        await ok(dir, "counter", "wren", "skill", "=0");
        await ok(dir, "add", "npc", "Orla", "--id", "orla", "--at", "old-mill");
        await ok(dir, "add", "npc", "Bram", "--id", "bram", "--at", "old-mill");
        if (far) await ok(dir, "fight", "start", "orla", "bram");
        return dir;
      };
      const norm = (t: string) =>
        t
          .replace(/"revision":\d+/g, "")
          .replace(/\b(ev|r)-\d+/g, "#")
          // the dice are their own: the rolls and what they gave
          .replace(/notice [^"]*?\. Time passed/, "notice #. Time passed");
      const reply = async (dir: string) =>
        norm(
          (
            await bardoIn(
              dir,
              "downtime",
              "wren",
              "rest",
              "--for",
              "2d",
              "--json",
            )
          ).stdout,
        );
      const a = await play(false);
      const b = await play(true);
      const ra = await reply(a);
      expect(ra).toContain('"ok":true');
      expect(await reply(b)).toBe(ra);
      const inFight = await bardoIn(
        b,
        "downtime",
        "orla",
        "rest",
        "--for",
        "1d",
        "--json",
      );
      expect((inFight.json?.error as { code?: string } | undefined)?.code).toBe(
        "FIGHT_ACTIVE",
      );
      // a fight at the party's place, among NPCs alone: the party sees it
      const c = await play(false);
      await ok(c, "fight", "start", "hollis", "hooded-pilgrim");
      const seen = await bardoIn(
        c,
        "downtime",
        "wren",
        "rest",
        "--for",
        "1d",
        "--json",
      );
      expect((seen.json?.error as { code?: string } | undefined)?.code).toBe(
        "FIGHT_ACTIVE",
      );
    },
    90_000 * SLOW,
  );

  it(
    "a recurring schedule lists how it repeats; cancelling it ends every time to come",
    async () => {
      const dir = campaign();
      await ok(dir, "setup", "done");
      const s = await ok(
        dir,
        "time",
        "schedule",
        "Rain.",
        "--in",
        "1h",
        "--every",
        "1d",
        "--count",
        "3",
      );
      expect(s.stdout).toMatch(/then every 1d, 3 times left/);
      await ok(dir, "time", "advance", "2h");
      expect((await ok(dir, "time", "schedule", "--list")).stdout).toMatch(
        /c1 in 23h .*then every 1d, 2 times left: Rain\./,
      );
      await ok(dir, "time", "schedule", "--cancel", "c1");
      const after = await ok(dir, "time", "advance", "5d", "--json");
      expect(
        (after.json?.data as { fired: unknown[] } | undefined)?.fired,
      ).toEqual([]);
    },
    60_000 * SLOW,
  );
});
