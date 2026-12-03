// M16 review round 2 through the CLI: polities on a real deep seed, and the money loop of a
// pack's tuning.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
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
const campaign = async (...seed: string[]) => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  await ok(dir, "setup", "done");
  await ok(dir, "module", "on", "simulation", "economy", "factions");
  await ok(dir, "world", "seed", "--seed", "5eed5eed5eed5eed", ...seed);
  return dir;
};
const setbacksOn = async (dir: string, clock: string) => {
  const log = JSON.parse(
    (await ok(dir, "world", "log", "--gm", "--json")).stdout,
  );
  return (
    log.data.worldlog as {
      worldlog: { kind: string; changes?: unknown; text: string }[];
    }[]
  )
    .flatMap((d) => d.worldlog)
    .filter((r) => r.kind === "setback" && r.text.includes(clock)).length;
};

describe("P2-A: a deep world's polities tick by the atlas, with its faction files", () => {
  // the seed's atlas: polity-cb98cb (the Duchy of Saengogard) is hostile to polity-3882cc
  const play = async (bond: boolean) => {
    const dir = await campaign("--regions", "12");
    expect(
      readFileSync(join(dir, "factions/polity-cb98cb.md"), "utf8"),
    ).toMatch(/bardo: faction/);
    expect(readFileSync(join(dir, "rules/world/atlas.md"), "utf8")).toMatch(
      /polity-3882cc \| polity-cb98cb \| hostile/,
    );
    if (bond)
      await ok(
        dir,
        "bond",
        "polity-cb98cb",
        "polity-3882cc",
        "friendly",
        "--gm",
      );
    await ok(
      dir,
      "clock",
      "add",
      "Crown plan",
      "12",
      "--id",
      "plan-a",
      "--faction",
      "polity-3882cc",
      "--gm",
    );
    await ok(
      dir,
      "clock",
      "add",
      "Rival plan",
      "12",
      "--id",
      "plan-b",
      "--faction",
      "polity-cb98cb",
      "--gm",
    );
    await ok(dir, "time", "advance", "120d");
    return {
      onA: await setbacksOn(dir, "Crown plan"),
      onB: await setbacksOn(dir, "Rival plan"),
    };
  };
  it("the atlas's hostility sets a rival back; a GM bond overrides only the relation it names", async () => {
    const atlas = await play(false);
    expect(atlas.onA).toBeGreaterThan(0);
    const bonded = await play(true);
    // the Duchy is friendly now, by the bond: it sets the March back no more
    expect(bonded.onA).toBe(0);
  });
});

describe("P2-B: a pack's tuning brings back no money loop", () => {
  it(
    "priceMax 1000: a lot bought, sold back a unit at a time, loses money",
    async () => {
      const dir = await campaign();
      const packPath = join(dir, "rules/world/pack.json");
      const pack = JSON.parse(readFileSync(packPath, "utf8"));
      writeFileSync(
        packPath,
        `${JSON.stringify({ ...pack, simulation: { priceMax: 1000, sellMargin: 0 } }, null, 2)}\n`,
      );
      await ok(dir, "check", "--accept");
      await ok(
        dir,
        "move",
        "wren,tamsin",
        "--to",
        "konkewick-36be9d",
        "--force",
        "--reason",
        "a ride",
      );
      await ok(dir, "counter", "wren", "purse.mark", "=100000");
      await ok(dir, "buy", "wren", "cloth", "--qty", "72");
      for (let i = 0; i < 72; i++)
        await ok(dir, "sell", "wren", "cloth", "--qty", "1");
      const purse = readFileSync(join(dir, "characters/wren.md"), "utf8").match(
        /purse\.mark: (\d+)/,
      )?.[1];
      expect(Number(purse)).toBeLessThanOrEqual(100000);
    },
    120_000 * SLOW,
  );
});
