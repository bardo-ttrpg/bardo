// The campaign format (ADR 0004): a campaign made before modules (format 1, the example as it
// ships) reads as if every module were on, and the first command that changes it, or check
// --fix, upgrades it to format 2 as its own event. Read-only commands never write.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  bardoBin,
  bardoIn,
  cleanup,
  copyShippedExample,
  hasBin,
  lines,
  snapshot,
} from "./helpers.ts";

const made: string[] = [];
const shipped = () => {
  const d = copyShippedExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});

const config = (dir: string) =>
  JSON.parse(readFileSync(join(dir, "bardo.json"), "utf8"));
const commands = (dir: string) =>
  lines(join(dir, ".bardo/events.jsonl")).map((e) => e.command);

describe("a campaign made before modules", () => {
  it("is format 1 as it ships, and reads with every module it had on (none added since)", async () => {
    const dir = shipped();
    expect(config(dir).bardo).toBe(1);
    const m = await bardoIn(dir, "module", "--json");
    const list = (
      m.json as unknown as {
        data: { moduleList: { moduleId: string; isOn: boolean }[] };
      }
    ).data.moduleList;
    expect(list.filter((x) => x.isOn).map((x) => x.moduleId)).toEqual([
      "world",
      "calendar",
      "combat",
    ]);
    expect(list.find((x) => x.moduleId === "oracle")?.isOn).toBe(false);
    expect((await bardoIn(dir, "time")).stdout).toMatch(/Sowing, year 412/);
  });

  it("read-only commands never write, not even the upgrade", async () => {
    const dir = shipped();
    const before = snapshot(dir, false);
    for (const args of [
      ["scene"],
      ["scene", "--gm"],
      ["history"],
      ["time"],
      ["check"],
      ["module"],
      ["setup"],
      ["quest", "list"],
      ["rules", "list"],
      ["fight"],
      ["world"],
      ["name", "--gm"],
      // M14: a route plan, and the exploration module's views (off here: MODULE_OFF)
      ["route", "wren", "--to", "old-mill"],
      ["route", "wren", "--to", "old-mill", "--gm"],
      ["weather"],
      ["map"],
    ])
      await bardoIn(dir, ...args);
    expect(snapshot(dir, false)).toEqual(before);
  });

  it("the first command that changes it upgrades it first, as its own event, keeping every key", async () => {
    const dir = shipped();
    const old = config(dir);
    const r = await bardoIn(dir, "add", "character", "Ash", "--json");
    expect(r.json).toMatchObject({ ok: true, command: "add", revision: 2 });
    expect(commands(dir)).toEqual(["upgrade", "add"]);
    const now = config(dir);
    expect(now).toEqual({
      ...old,
      bardo: 2,
      party: [...old.party, "ash"],
      modules: ["world", "calendar", "combat"],
    });
    const [up] = lines(join(dir, ".bardo/events.jsonl"));
    expect(up).toMatchObject({
      command: "upgrade",
      undoable: true,
      data: { from: 1, to: 2 },
    });
    // the player does not see Bardo's bookkeeping
    expect((await bardoIn(dir, "history")).stdout).not.toMatch(/format/i);
    expect((await bardoIn(dir, "history", "--gm")).stdout).toMatch(
      /Upgraded the campaign to format 2/,
    );
  });

  it("undo takes back the command, then the upgrade, byte for byte; the next change upgrades again", async () => {
    const dir = shipped();
    const original = readFileSync(join(dir, "bardo.json"), "utf8");
    await bardoIn(dir, "record", "The bell is silent.");
    expect(commands(dir)).toEqual(["upgrade", "record"]);
    expect((await bardoIn(dir, "undo", "--json")).json).toMatchObject({
      ok: true,
      data: { undid: 2 },
    });
    expect(config(dir).bardo).toBe(2);
    // the upgrade is Bardo's bookkeeping, not in the party's view: its undo names nothing
    expect((await bardoIn(dir, "undo", "--json")).json).toMatchObject({
      ok: true,
      data: { undid: 1, command: null, hidden: true },
    });
    expect(readFileSync(join(dir, "bardo.json"), "utf8")).toBe(original);
    await bardoIn(dir, "record", "Again.");
    expect(commands(dir).slice(-2)).toEqual(["upgrade", "record"]);
    expect(config(dir).bardo).toBe(2);
  });

  it("a refused command upgrades nothing", async () => {
    const dir = shipped();
    const before = snapshot(dir, false);
    const r = await bardoIn(dir, "move", "wren", "--to", "nowhere", "--json");
    expect(r.json?.ok).toBe(false);
    expect(snapshot(dir, false)).toEqual(before);
  });

  it("switching a module off upgrades first, then switches it off", async () => {
    const dir = shipped();
    expect((await bardoIn(dir, "module", "off", "combat")).code).toBe(0);
    expect(commands(dir)).toEqual(["upgrade", "module"]);
    expect(config(dir).modules).toEqual(["world", "calendar"]);
    expect((await bardoIn(dir, "fight", "--json")).json).toMatchObject({
      ok: false,
      error: { code: "MODULE_OFF" },
    });
  });

  it("check --fix upgrades it alone, once", async () => {
    const dir = shipped();
    const r = await bardoIn(dir, "check", "--fix", "--json");
    expect(r.json).toMatchObject({
      ok: true,
      revision: 1,
      data: { upgraded: true },
    });
    expect(commands(dir)).toEqual(["upgrade"]);
    const again = await bardoIn(dir, "check", "--fix");
    expect(again.stdout).not.toMatch(/Upgraded/);
    expect(commands(dir)).toEqual(["upgrade"]);
  });

  it("a newer format is refused clearly, and nothing is written", async () => {
    const dir = shipped();
    writeFileSync(
      join(dir, "bardo.json"),
      JSON.stringify({ ...config(dir), bardo: 3 }),
    );
    const before = snapshot(dir, false);
    for (const args of [["scene"], ["record", "x"], ["history"], ["module"]]) {
      const r = await bardoIn(dir, ...args, "--json");
      expect(r.code, args.join(" ")).toBe(4);
      expect(r.json).toMatchObject({
        ok: false,
        error: { code: "CAMPAIGN_TOO_NEW" },
      });
      // review m7 P3-14: the hint says to update Bardo too, not to fix the campaign
      const hint = (r.json?.error as { hint: string } | undefined)?.hint;
      expect(hint, args.join(" ")).toMatch(/Update Bardo/);
      expect(hint).not.toMatch(/fix what it reports/);
    }
    // check reports it, as it reports every file it cannot read, and --fix upgrades nothing
    const c = await bardoIn(dir, "check", "--fix", "--json");
    expect(c.code).toBe(2);
    expect(c.json).toMatchObject({
      data: { errors: [{ code: "CAMPAIGN_TOO_NEW" }], upgraded: false },
    });
    expect(snapshot(dir, false)).toEqual(before);
  });
});

describe.skipIf(!hasBin())(
  "a command stopped while it upgrades the campaign (review m7 P3-9)",
  () => {
    const FAULT = (step: string) => ({
      BARDO_TESTING: "1",
      BARDO_TEST_FAULT: `upgrade-${step}`,
    });
    for (const step of [
      "journal",
      "undo",
      "files",
      "state",
      "events",
      "dice",
      "clear",
    ])
      it(`after the upgrade's "${step}" step, the next command finishes it once and then runs`, async () => {
        const dir = shipped();
        const stopped = bardoBin(
          dir,
          ["time", "advance", "10m", "--reason", "x"],
          FAULT(step),
        );
        expect(stopped.code).toBe(86);
        // the command's own event never started
        expect(commands(dir).filter((c) => c === "time")).toEqual([]);
        const again = await bardoIn(
          dir,
          "time",
          "advance",
          "10m",
          "--reason",
          "x",
          "--json",
        );
        expect(again.json?.ok).toBe(true);
        expect(commands(dir)).toEqual(["upgrade", "time"]);
        expect(config(dir)).toMatchObject({
          bardo: 2,
          modules: ["world", "calendar", "combat"],
        });
        const c = await bardoIn(dir, "check", "--json");
        expect(c.json).toMatchObject({ data: { errors: [] } });
        // and undo takes both back, byte for byte
        await bardoIn(dir, "undo");
        await bardoIn(dir, "undo");
        expect(config(dir).bardo).toBe(1);
      });
  },
);
