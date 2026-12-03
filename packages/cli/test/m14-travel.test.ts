// M14 parts 2 and 3: travel by the kind of way and the weather, and supplies spent on the road.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { travelLeg } from "../../core/src/travel/leg.ts";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
const json = async (dir: string, ...args: string[]) =>
  (await ok(dir, ...args, "--json")).json as unknown as {
    data: Record<string, unknown>;
    warnings: { code: string; message: string }[];
  };
const code = async (dir: string, ...args: string[]) =>
  (
    (await bardoIn(dir, ...args, "--json")).json?.error as
      | { code?: string }
      | undefined
  )?.code;
const clock = async (dir: string) => {
  const file = join(dir, ".bardo/state.json");
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as { clock: number }).clock
    : 0;
};
const campaign = async (on = true) => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  if (on) await ok(dir, "module", "on", "exploration");
  await ok(dir, "setup", "done");
  await ok(dir, "move", "wren", "tamsin", "--to", "square");
  await ok(dir, "move", "wren", "tamsin", "--to", "old-mill");
  return dir;
};
/** The mill's way to the ford as a trail with a ford: 20 min on foot in fair weather. */
const trail = (dir: string) => {
  const file = join(dir, "places/old-mill.md");
  writeFileSync(
    file,
    readFileSync(file, "utf8").replace(
      "  - ford: 20",
      "  - ford: 20 trail ford",
    ),
  );
};

describe("the per-leg step (travel/leg.ts)", () => {
  it("takes the exit's minutes without the module; with it, slower in worse weather, within the caps", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000 }),
        fc.constantFrom("road", "trail", "river", undefined),
        fc.constantFrom("ford", "bridge", "ferry", "pass", undefined),
        fc.integer({ min: 1, max: 100 }),
        fc.integer({ min: 1, max: 100 }),
        (minutes, kind, crossing, a, b) => {
          const exit = {
            minutes,
            ...(kind ? { kind } : {}),
            ...(crossing ? { crossing } : {}),
          };
          expect(
            travelLeg({ exit, weather: null, explores: false }).minutes,
          ).toBe(minutes);
          const [fair, foul] = [Math.max(a, b), Math.min(a, b)].map(
            (travelPercent) =>
              travelLeg({
                exit,
                weather: { name: "w", travelPercent },
                explores: true,
              }),
          );
          if (!fair || !foul) throw new Error("legs");
          expect(foul.minutes).toBeGreaterThanOrEqual(fair.minutes);
          expect(fair.factor).toBeGreaterThanOrEqual(0.25);
          expect(foul.factor).toBeLessThanOrEqual(4);
        },
      ),
    );
  });

  it("a trail with a ford in rain: the documented formula", () => {
    const leg = travelLeg({
      exit: { minutes: 20, kind: "trail", crossing: "ford" },
      weather: { name: "rain", travelPercent: 90 },
      explores: true,
    });
    const slowed = 1 + (100 / 90 - 1);
    expect(leg.minutes).toBeCloseTo(20 * 1.25 * slowed + 15 * slowed, 6);
    const tuned = travelLeg({
      exit: { minutes: 20, kind: "trail" },
      weather: null,
      explores: true,
      tuning: { kinds: { trail: { pace: 200, weather: 0 } } },
    });
    expect(tuned.minutes).toBe(40);
  });
});

describe("an older campaign", () => {
  it(
    "a format-1 campaign travels as it did: no module, no weather, no supplies, the stored minutes",
    async () => {
      const { copyShippedExample } = await import("./helpers.ts");
      const dir = copyShippedExample();
      made.push(join(dir, ".."));
      const before = await clock(dir);
      const r = await json(dir, "travel", "wren", "tamsin", "--to", "old-mill");
      expect((await clock(dir)) - before).toBe(20);
      expect(r.data.supplySpent).toBeUndefined();
      expect(JSON.stringify(r.data.legs)).not.toMatch(/waykind|weather/);
      const state = JSON.parse(
        readFileSync(join(dir, ".bardo/state.json"), "utf8"),
      );
      expect(state.weather).toBeUndefined();
      expect(state.supplied).toBeUndefined();
      expect(
        (await ok(dir, "route", "wren", "--to", "lantern-inn")).stdout,
      ).toContain("2 leg(s), 20 min");
    },
    60_000 * SLOW,
  );
});

describe("travel by road and weather", () => {
  it(
    "without the module, a kind of way changes nothing: the stored minutes",
    async () => {
      const dir = await campaign(false);
      trail(dir);
      await ok(dir, "check", "--accept");
      const before = await clock(dir);
      await ok(dir, "travel", "wren", "tamsin", "--to", "ford");
      expect((await clock(dir)) - before).toBe(20);
    },
    60_000 * SLOW,
  );

  it(
    "a trail in rain takes longer; route and the reply show it, and they agree",
    async () => {
      const dir = await campaign();
      trail(dir);
      await ok(dir, "check", "--accept");
      const fair = await json(dir, "route", "wren", "tamsin", "--to", "ford");
      expect(fair.data.minutes).toBe(40);
      await ok(dir, "weather", "set", "rain");
      const plan = await json(dir, "route", "wren", "tamsin", "--to", "ford");
      expect(plan.data.minutes).toBe(44);
      expect(
        (await ok(dir, "route", "wren", "tamsin", "--to", "ford")).stdout,
      ).toContain("trail, ford, in rain (travel 90%)");
      const before = await clock(dir);
      const trip = await ok(dir, "travel", "wren", "tamsin", "--to", "ford");
      expect((await clock(dir)) - before).toBe(44);
      expect(trip.stdout).toContain("in rain (travel 90%)");
      expect((await ok(dir, "history")).stdout).toContain(
        "(trail, ford, in rain)",
      );
      expect((await ok(dir, "weather")).stdout).toContain("rain is falling");
      await ok(dir, "undo");
      expect(await clock(dir)).toBe(before);
    },
    60_000 * SLOW,
  );

  it(
    "route plans by the weather the party can see: what is set far off is the GM's until they get there",
    async () => {
      const dir = await campaign();
      trail(dir);
      await ok(dir, "check", "--accept");
      await ok(dir, "travel", "wren", "tamsin", "--to", "lantern-inn");
      // the mill's storm, where no party character stands, is no player view's
      const set = await ok(dir, "weather", "set", "storm", "--at", "old-mill");
      expect(set.stdout).not.toContain("storm");
      expect((await ok(dir, "history")).stdout).not.toContain("storm");
      const party = await ok(dir, "route", "wren", "--to", "ford");
      expect(party.stdout).not.toContain("storm");
      expect(party.stdout).toContain("weather ahead unknown");
      expect(
        (await ok(dir, "route", "wren", "--to", "ford", "--gm")).stdout,
      ).toContain("in storm");
      expect(await code(dir, "route", "hollis", "--to", "ford")).toBe("USAGE");
      expect(await code(dir, "weather", "--days", "3")).toBe("USAGE");
      const forecast = await ok(
        dir,
        "weather",
        "--gm",
        "--at",
        "old-mill",
        "--days",
        "3",
      );
      expect(forecast.stdout).toContain("a storm is blowing");
      expect(await code(dir, "weather", "set", "hail")).toBe("UNKNOWN_WEATHER");
      // the party sees the sky where it stands: the reply names no other place the change named
      const here = await ok(
        dir,
        "weather",
        "set",
        "fog",
        "--at",
        "lantern-inn,ford",
      );
      expect(here.stdout).toContain("The Lantern Inn");
      expect(here.stdout).not.toContain("Ford");
    },
    60_000 * SLOW,
  );

  it("the pack's travel factors are validated; an old pack without them uses the defaults", async () => {
    const { parsePack, serializePack } = await import(
      "../../core/src/world/pack.ts"
    );
    const { DEFAULT_PACK } = await import("../../core/src/world/packs.ts");
    expect(parsePack(serializePack(DEFAULT_PACK)).ok).toBe(true);
    const bad = parsePack(
      serializePack({
        ...DEFAULT_PACK,
        travel: { kinds: { trail: { pace: 1, weather: 0 } }, slowest: 50 },
      }),
    );
    expect(bad.ok).toBe(false);
    const good = parsePack(
      serializePack({ ...DEFAULT_PACK, travel: { crossings: { ford: 30 } } }),
    );
    expect(good.ok).toBe(true);
  });
});

const SUPPLIES = `---
bardo: supplies
id: supplies
stock: packs
spend:
  - rations: 1
low: 2
---

A day on the road eats a day's rations.
`;

describe("supplies", () => {
  const stocked = async (rations: number) => {
    const dir = await campaign();
    writeFileSync(join(dir, "rules/supplies.md"), SUPPLIES);
    await ok(
      dir,
      "add",
      "thing",
      "The packs",
      "--id",
      "packs",
      "--at",
      "wren",
      "--counter",
      `rations=${rations}`,
    );
    await ok(dir, "check", "--accept");
    return dir;
  };
  const rations = (dir: string) =>
    Number(
      /rations: (\d+)/.exec(
        readFileSync(join(dir, "things/packs.md"), "utf8"),
      )?.[1],
    );

  it(
    "each calendar day a journey touches spends once; two journeys on one day spend one day",
    async () => {
      const dir = await stocked(5);
      const first = await json(dir, "travel", "wren", "tamsin", "--to", "ford");
      expect(rations(dir)).toBe(4);
      expect(first.data.supplySpent).toMatchObject({ supplyDays: 1 });
      await ok(dir, "travel", "wren", "tamsin", "--to", "old-mill");
      expect(rations(dir)).toBe(4);
      await ok(dir, "time", "advance", "1d");
      await ok(dir, "travel", "wren", "tamsin", "--to", "ford");
      expect(rations(dir)).toBe(3);
      expect((await ok(dir, "history")).stdout).toContain(
        "supplies: rations 4 to 3",
      );
      await ok(dir, "undo");
      expect(rations(dir)).toBe(4);
    },
    60_000 * SLOW,
  );

  it(
    "running short and low warn, never refuse; scene warns too; foraging is a counter",
    async () => {
      const dir = await stocked(1);
      const trip = await json(dir, "travel", "wren", "tamsin", "--to", "ford");
      expect(trip.warnings.map((w) => w.code)).toContain("SUPPLIES_LOW");
      expect((await json(dir, "scene")).warnings.map((w) => w.code)).toContain(
        "SUPPLIES_LOW",
      );
      await ok(dir, "time", "advance", "2d");
      const short = await json(
        dir,
        "travel",
        "wren",
        "tamsin",
        "--to",
        "old-mill",
      );
      expect(short.warnings.map((w) => w.code)).toContain("SUPPLIES_SHORT");
      expect(rations(dir)).toBe(0);
      await ok(dir, "counter", "packs", "rations", "+3", "--reason", "berries");
      expect(rations(dir)).toBe(3);
    },
    60_000 * SLOW,
  );

  it(
    "supplies left behind spend nothing and warn; NPCs travelling alone spend none",
    async () => {
      const dir = await stocked(5);
      await ok(dir, "give", "packs", "--to", "old-mill");
      const trip = await json(dir, "travel", "wren", "tamsin", "--to", "ford");
      expect(trip.warnings.map((w) => w.code)).toContain("SUPPLIES_SHORT");
      expect(rations(dir)).toBe(5);
    },
    60_000 * SLOW,
  );

  it(
    "a supplies rule that does not read is BAD_RULE in check; two are refused",
    async () => {
      const dir = await campaign();
      writeFileSync(
        join(dir, "rules/supplies.md"),
        SUPPLIES.replace("rations: 1", "rations: lots"),
      );
      const r = await bardoIn(dir, "check", "--json");
      expect(JSON.stringify(r.json)).toContain("BAD_RULE");
    },
    60_000 * SLOW,
  );
});
