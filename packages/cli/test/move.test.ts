// move and travel end to end, and their spoiler safety.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
  error?: { code: string; message: string; hint: string | null };
  warnings: { code: string }[];
};
const json = async (dir: string, ...args: string[]) =>
  (await bardoIn(dir, ...args, "--json")).json as Json;
const clock = (dir: string) =>
  JSON.parse(readFileSync(join(dir, ".bardo/state.json"), "utf8")).clock;
const atOf = (dir: string, file: string) =>
  /^at: (.*)$/m.exec(readFileSync(join(dir, file), "utf8"))?.[1];

/** Adds a hidden shortcut: the inn's trapdoor leads to the ford through the smugglers' cellar. */
async function withCellar(dir: string) {
  expect(
    (
      await json(
        dir,
        "add",
        "place",
        "The Smugglers' Cellar",
        "--shown-as",
        "a dark cellar",
        "--exit",
        "ford:3",
        "--exit",
        "lantern-inn:3",
      )
    ).ok,
  ).toBe(true);
  const inn = join(dir, "places/lantern-inn.md");
  writeFileSync(
    inn,
    readFileSync(inn, "utf8").replace(
      "  - square: 4",
      "  - dark-cellar: 3\n  - square: 4",
    ),
  );
  expect((await json(dir, "check", "--accept")).ok).toBe(true);
}

describe("move", () => {
  it("moves along an exit, advances the clock by the leg, and shows in history and scene", async () => {
    const dir = campaign();
    const r = await json(dir, "move", "wren", "tamsin", "--to", "square");
    expect(r).toMatchObject({ ok: true, data: { minutes: 4, forced: false } });
    expect(atOf(dir, "characters/wren.md")).toBe("square");
    expect(atOf(dir, "characters/tamsin.md")).toBe("square");
    expect(clock(dir)).toBe(4);
    const h = await bardoIn(dir, "history");
    expect(h.stdout).toMatch(
      /move: Wren, Tamsin moved from The Lantern Inn to Millbrook Square/,
    );
    expect((await bardoIn(dir, "scene")).stdout).toMatch(/== Millbrook Square/);
    expect((await json(dir, "check")).data.errors).toEqual([]);
  });

  it("refuses a place with no exit there (NO_EXIT), listing the exits", async () => {
    const dir = campaign();
    const r = await json(dir, "move", "wren", "--to", "old-mill");
    expect(r.error?.code).toBe("NO_EXIT");
    expect(r.error?.hint).toMatch(
      /Exits: Millbrook Square \[square\] \(4 min\)/,
    );
  });

  it("--force needs a reason; with one it moves anywhere, takes no time, and history flags it", async () => {
    const dir = campaign();
    expect(
      (await json(dir, "move", "wren", "--to", "ford", "--force")).error?.code,
    ).toBe("REASON_REQUIRED");
    const r = await json(
      dir,
      "move",
      "wren",
      "--to",
      "ford",
      "--force",
      "--reason",
      "The river spirit carries her",
    );
    expect(r).toMatchObject({ ok: true, data: { forced: true, minutes: 0 } });
    expect(atOf(dir, "characters/wren.md")).toBe("ford");
    const h = await bardoIn(dir, "history");
    expect(h.stdout).toMatch(/\[forced: The river spirit carries her\]/);
  });

  it("names a hidden NPC and a hidden place as the party knows them", async () => {
    const dir = campaign();
    await withCellar(dir);
    const r = await bardoIn(
      dir,
      "move",
      "hooded-pilgrim",
      "--to",
      "dark-cellar",
    );
    expect(r.code).toBe(0);
    // the party saw her leave, not where to (docs/perception.md, "Replies")
    expect(r.stdout).toMatch(/a hooded pilgrim leaves\./);
    expect(r.stdout).not.toMatch(/cellar/i);
    const leaks = (s: string) => /sister ide|smugglers/i.test(s);
    for (const args of [
      ["move", "hooded-pilgrim", "--to", "lantern-inn", "--json"],
      ["move", "wren", "--to", "old-mill"],
      ["move", "wren", "--to", "old-mill", "--json"],
      ["history"],
      ["history", "--json"],
      ["history", "--as", "wren", "--json"],
    ]) {
      const out = await bardoIn(dir, ...args);
      expect(leaks(out.stdout + out.stderr), args.join(" ")).toBe(false);
    }
    // the GM view still names them
    expect((await bardoIn(dir, "history", "--gm")).stdout).toMatch(
      /Sister Ide moved from The Lantern Inn to The Smugglers' Cellar/,
    );
  });
});

describe("travel", () => {
  it("a 3-leg trip advances the clock by the sum of the legs times the mode, and a consequence fires on the way", async () => {
    const dir = campaign();
    await json(
      dir,
      "time",
      "schedule",
      "The mill wheel shudders to a stop.",
      "--in",
      "8m",
      "--at",
      "old-mill",
    );
    const r = await json(
      dir,
      "travel",
      "wren",
      "tamsin",
      "--to",
      "ford",
      "--by",
      "horse",
    );
    expect(r.ok).toBe(true);
    expect(r.data.minutes).toBe((4 + 16 + 20) / 2);
    expect(clock(dir)).toBe(20);
    expect(
      (
        r.data.legs as {
          from: { name: string };
          to: { name: string };
          minutes: number;
        }[]
      ).map((l) => [l.from.name, l.to.name, l.minutes]),
    ).toEqual([
      ["The Lantern Inn", "Millbrook Square", 2],
      ["Millbrook Square", "The Old Mill", 8],
      ["The Old Mill", "Millbrook Ford", 10],
    ]);
    // they reach the mill at minute 10, so at 8 they were on the road: only who was there saw it,
    // and the party's reply shows nothing of it (review m10b P2-2); the GM's shows it fired
    expect(r.data.fired).toEqual([]);
    expect(atOf(dir, "characters/wren.md")).toBe("ford");
    await json(dir, "undo");
    const gm = await json(
      dir,
      "travel",
      "wren",
      "tamsin",
      "--to",
      "ford",
      "--by",
      "horse",
      "--gm-reply",
    );
    expect(gm.data.fired).toEqual([
      expect.objectContaining({ id: "c1", witnesses: [] }),
    ]);
    expect(atOf(dir, "characters/wren.md")).toBe("ford");
    expect(
      (await json(dir, "travel", "wren", "--to", "square", "--by", "boat"))
        .error?.code,
    ).toBe("BAD_INPUT");
    expect((await json(dir, "check")).data.errors).toEqual([]);
  });

  it("refuses travellers who start apart, and a leg without a time, naming it", async () => {
    const dir = campaign();
    await json(dir, "move", "wren", "--to", "square");
    expect(
      (await json(dir, "travel", "wren", "tamsin", "--to", "ford")).error?.code,
    ).toBe("NOT_TOGETHER");
    const mill = join(dir, "places/old-mill.md");
    writeFileSync(
      mill,
      readFileSync(mill, "utf8").replace("  - ford: 20", "  - ford"),
    );
    await json(dir, "check", "--accept");
    const r = await json(dir, "travel", "wren", "--to", "ford");
    expect(r.error?.code).toBe("LEG_TIME_UNKNOWN");
    expect(r.error?.message).toMatch(/from The Old Mill to Millbrook Ford/);
  });

  it("never names an unlearned place on the route, in text, JSON or history", async () => {
    const dir = campaign();
    await withCellar(dir);
    const t = await bardoIn(dir, "travel", "wren", "tamsin", "--to", "ford");
    expect(t.code, t.stdout).toBe(0);
    expect(t.stdout).toMatch(/a dark cellar/);
    const leaks = (s: string) => /smugglers/i.test(s);
    expect(leaks(t.stdout)).toBe(false);
    await bardoIn(dir, "undo");
    const j = await bardoIn(
      dir,
      "travel",
      "wren",
      "tamsin",
      "--to",
      "ford",
      "--json",
    );
    expect(leaks(j.stdout)).toBe(false);
    for (const args of [
      ["history"],
      ["history", "--json"],
      ["history", "--as", "tamsin"],
    ]) {
      const h = await bardoIn(dir, ...args);
      expect(leaks(h.stdout), args.join(" ")).toBe(false);
    }
    expect((await bardoIn(dir, "history", "--gm")).stdout).toMatch(/Smugglers/);
  });
});
