// Scripted playtest world-10: a GM driving `bardo` as real processes against a temp copy of the
// example campaign, through the world engine: a pack, a seeded world joined to the hand-made
// square, an NPC routine, the world line, the world views, and an undo of the seed. No model is
// involved; the script plays the GM, and the assertions are structural.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NEUTRAL_PACK, serializePack } from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import {
  bardoBin,
  cleanup,
  copyExample,
  type Ran,
  snapshot,
} from "./helpers.ts";
import { SLOW } from "./slow.ts";

const dir = copyExample();
afterAll(() => cleanup(join(dir, "..")));

type Out = {
  ok: boolean;
  data: Record<string, unknown>;
  warnings: { code: string }[];
  error?: { code: string; message: string };
};
const run = (...args: string[]): Ran => bardoBin(dir, [...args, "--json"]);
const ok = (...args: string[]) => {
  const r = run(...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r.json as unknown as Out;
};
const text = (...args: string[]) => {
  const r = bardoBin(dir, args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r.stdout;
};
const read = (rel: string) => readFileSync(join(dir, rel), "utf8");
/** Every file but .bardo/, byte for byte. */
const files = () => snapshot(dir);
type Scene = {
  scenes: { place: { id?: string } | null; present: { id?: string }[] }[];
  world?: { weather: { text: string } | null; festival: string | null }[];
};
const presentAt = (gm: Out) =>
  ((gm.data as Scene).scenes[0]?.present ?? []).map((p) => p.id);
const LEAKS = [/Sister Ide/, /cellar key/, /clapper/, /barred from the inside/];

describe("world-10", () => {
  it(
    "packs, seeds, joins, follows a routine, shows the world and undoes the seed",
    () => {
      // 1. A pack, then used: the campaign takes the neutral pack.
      ok("world", "pack", "use", "neutral");
      expect(read("rules/world/pack.json")).toBe(serializePack(NEUTRAL_PACK));

      // 2. A seed of two regions: undo restores every file byte for byte, and the same seed
      //    makes the same files again.
      const before = files();
      const seeded = ok(
        "world",
        "seed",
        "--regions",
        "2",
        "--seed",
        "7f3e9c21",
      );
      expect(seeded.data).toMatchObject({ action: "seed", regions: 2 });
      expect(seeded.data.places as number).toBeGreaterThan(3);
      const first = files();
      expect(Object.keys(first).length).toBeGreaterThan(
        Object.keys(before).length,
      );
      // the seed is not in the party's view, so undo names nothing of it (review m10-fixes-4 P2-1)
      expect(ok("undo").data).toMatchObject({ command: null, hidden: true });
      expect(files()).toEqual(before);
      ok("world", "seed", "--regions", "2", "--seed", "7f3e9c21");
      expect(files()).toEqual(first);
      // the neutral pack's words: no default-pack place endings in the generated names
      expect(read("rules/world/geography.md")).not.toMatch(
        /(ford|wick|haven|holt|mouth|fell) \|/,
      );
      // a second run creates nothing
      expect(ok("world", "seed").data).toMatchObject({ files: 0 });

      // 3. Joined to the hand-made square: a road both ways, and travel takes it.
      ok("world", "seed", "--join", "square");
      const road = /- ([a-z]+-[0-9a-f]{6}): (\d+)/.exec(
        read("places/square.md"),
      );
      expect(road).not.toBeNull();
      const [, town, minutes] = road as RegExpExecArray;
      expect(Number(minutes)).toBeGreaterThanOrEqual(240);
      expect(read(`places/${town}.md`)).toMatch(/- square: \d+/);

      // 4. A routine: Hollis keeps the square from 08:00 to 18:00, else the inn.
      ok(
        "world",
        "routine",
        "hollis",
        "--home",
        "lantern-inn",
        "--slot",
        "08:00-18:00 square",
      );
      ok("time", "advance", "7h56m");
      ok("move", "wren", "tamsin", "--to", "square"); // 4 minutes: it is 08:00
      expect(ok("time").data).toMatchObject({ clock: { minute: 8 * 60 } });
      expect(presentAt(ok("scene", "--gm"))).toContain("hollis");
      const rec = ok("record", "The well rope snaps.");
      expect(
        (rec.data.witnesses as { id?: string }[]).map((w) => w.id),
      ).toContain("hollis");
      const scene = text("scene");
      expect(scene).toMatch(/Here: Hollis \[hollis\]/);
      // without the exploration module, travel ignores the weather: no travel percent (#77)
      expect(scene).toMatch(/^World at Millbrook Square: /m);
      expect(scene).not.toMatch(/\(travel \d+%\)/);
      expect(scene).toMatch(/here by routine: Hollis/);
      ok("time", "advance", "12h"); // 20:00
      expect(presentAt(ok("scene", "--gm"))).not.toContain("hollis");
      const night = ok("record", "An owl calls.");
      expect(
        (night.data.witnesses as { id?: string }[]).map((w) => w.id),
      ).not.toContain("hollis");
      // the routine moves nobody's file
      expect(read("npcs/hollis.md")).toMatch(/^at: lantern-inn$/m);

      // 5. The weather and festival line: on a festival day, the scene says so.
      const next = (
        ok("world").data.date as {
          nextFestival: { name: string; daysUntil: number };
        }
      ).nextFestival;
      ok("time", "advance", `${next.daysUntil}d`);
      const festive = ok("scene").data as Scene;
      expect(festive.world?.[0]?.festival).toBe(next.name);
      expect(festive.world?.[0]?.weather?.text).toBeTruthy();
      expect(text("scene")).toContain(`${next.name} today`);

      // 6. world and world --gm: the party's view leaks nothing; the GM's is marked.
      const party = [text("world"), JSON.stringify(ok("world"))].join("\n");
      expect(LEAKS.filter((re) => re.test(party)).map(String)).toEqual([]);
      expect(party).toMatch(/World at Millbrook Square/);
      const gm = text("world", "--gm");
      expect(gm).toMatch(/^GM VIEW \(spoilers\)/);
      expect(gm).toMatch(/Regions:/);
      expect(gm).toMatch(/Sister Ide \[hooded-pilgrim\]/);
      expect(gm).toMatch(/Hollis \[hollis\]: The Lantern Inn \(by routine\)/);

      // 7. A move pins Hollis; --resume sends him back to his day.
      ok("move", "hollis", "--to", "square");
      expect(read("npcs/hollis.md")).toMatch(/^pinned: true$/m);
      ok("world", "routine", "hollis", "--resume");
      expect(read("npcs/hollis.md")).not.toMatch(/pinned/);

      // 8. check is clean.
      const check = ok("check");
      expect((check.data as { errors: unknown[] }).errors).toEqual([]);
      expect(check.warnings.map((w) => w.code)).not.toContain("HAND_EDIT");
    },
    120_000 * SLOW,
  );
});
