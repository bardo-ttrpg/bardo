// M14 part 4: the map (bardo map), as text and as an SVG picture, from what the view knows.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  type MapView,
  mapLayout,
  mapSvg,
} from "../../core/src/playerView/map.ts";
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
const code = async (dir: string, ...args: string[]) =>
  (
    (await bardoIn(dir, ...args, "--json")).json?.error as
      | { code?: string }
      | undefined
  )?.code;
const campaign = async () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  await ok(dir, "module", "on", "exploration");
  await ok(dir, "setup", "done");
  return dir;
};

/** A map of n places in a ring with a few chords, as a view would hold it. */
const ring = (n: number): MapView => {
  const places = Array.from({ length: n }, (_, i) => ({
    id: `p${i}`,
    name: `Place ${i}`,
    mapHere: i === 0,
    mapVisited: i < 3,
  }));
  const ways = places.flatMap((p, i) => [
    {
      from: { id: p.id, name: p.name },
      to: { id: `p${(i + 1) % n}`, name: `Place ${(i + 1) % n}` },
      minutes: 10 + i,
    },
    ...(i % 7 === 0
      ? [
          {
            from: { id: p.id, name: p.name },
            to: { id: `p${(i + n / 2) % n}`, name: "far" },
            minutes: 30,
          },
        ]
      : []),
  ]);
  return { view: "party", mapPlaces: places, mapWays: ways };
};

describe("the map", () => {
  it(
    "shows the places the party knows and the ways it has seen; it grows as they explore",
    async () => {
      const dir = await campaign();
      const first = (await ok(dir, "map")).stdout;
      expect(first).toContain(
        "The Lantern Inn [lantern-inn] (here): to Millbrook Square (4 min)",
      );
      expect(first).not.toContain("Old Mill");
      await ok(dir, "travel", "wren", "tamsin", "--to", "old-mill");
      const later = (await ok(dir, "map")).stdout;
      expect(later).toContain("The Old Mill [old-mill] (here)");
      expect(later).toContain("to Millbrook Ford (20 min)");
      expect(later).toContain("Millbrook Ford [ford] (not visited)");
      const gm = (await ok(dir, "map", "--gm")).stdout;
      expect(gm).toContain("GM VIEW");
    },
    60_000 * SLOW,
  );

  it(
    "--svg writes the same map as a picture inside the campaign, and records nothing",
    async () => {
      const dir = await campaign();
      const before = readFileSync(join(dir, ".bardo/state.json"), "utf8");
      const r = await ok(dir, "map", "--svg", "maps/party.svg");
      expect(r.stdout).toContain("Wrote the map as a picture: maps/party.svg");
      const svg = readFileSync(join(dir, "maps/party.svg"), "utf8");
      expect(svg).toMatch(/^<svg /);
      expect(svg).toContain("The Lantern Inn");
      expect(svg).not.toContain("Old Mill");
      expect(readFileSync(join(dir, ".bardo/state.json"), "utf8")).toBe(before);
      // again over its own picture is fine; the same campaign draws the same picture
      await ok(dir, "map", "--svg", "maps/party.svg");
      expect(readFileSync(join(dir, "maps/party.svg"), "utf8")).toBe(svg);
      expect((await ok(dir, "check")).stdout).toContain("0 error(s)");
    },
    60_000 * SLOW,
  );

  it(
    "refuses a path outside the campaign, in .bardo/, not .svg, or over a file that is not an SVG",
    async () => {
      const dir = await campaign();
      expect(await code(dir, "map", "--svg", "../out.svg")).toBe("NOT_SVG");
      expect(await code(dir, "map", "--svg", "/tmp/out.svg")).toBe("NOT_SVG");
      expect(await code(dir, "map", "--svg", ".bardo/map.svg")).toBe("NOT_SVG");
      expect(await code(dir, "map", "--svg", "map.txt")).toBe("NOT_SVG");
      writeFileSync(join(dir, "notes.svg"), "my notes\n");
      expect(await code(dir, "map", "--svg", "notes.svg")).toBe("NOT_SVG");
      expect(readFileSync(join(dir, "notes.svg"), "utf8")).toBe("my notes\n");
      expect(existsSync(join(dir, "map.txt"))).toBe(false);
    },
    60_000 * SLOW,
  );

  it(
    "refuses .bardo/ in any case, and a name some systems read as another file",
    async () => {
      const dir = await campaign();
      // a case-insensitive file system reads .BARDO/ as .bardo/; Windows drops a name's last dot
      // or space, and reads CON or NUL as a device
      for (const svg of [
        ".BARDO/map.svg",
        ".Bardo/map.svg",
        ".bardo./map.svg",
        ".bardo /map.svg",
        "maps./party.svg",
        "maps/con.svg",
        "maps/NUL.svg",
      ])
        expect(await code(dir, "map", "--svg", svg), svg).toBe("NOT_SVG");
      expect(
        readdirSync(dir).filter((n) => /^(\.bardo|maps)/i.test(n)),
      ).toEqual([".bardo"]);
      expect(
        readdirSync(join(dir, ".bardo")).some((n) => n.endsWith(".svg")),
      ).toBe(false);
    },
    60_000 * SLOW,
  );

  it("the layout is deterministic, seeded, and keeps 60 places apart and inside the picture", () => {
    const m = ring(60);
    expect(mapSvg(m, "seed-a")).toBe(mapSvg(m, "seed-a"));
    expect(mapSvg(m, "seed-a")).not.toBe(mapSvg(m, "seed-b"));
    const at = [...mapLayout(m, "seed-a").values()];
    expect(at).toHaveLength(60);
    for (const p of at) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(960);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(720);
    }
    let nearest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < at.length; i++)
      for (let j = i + 1; j < at.length; j++) {
        const a = at[i];
        const b = at[j];
        if (a && b)
          nearest = Math.min(nearest, Math.hypot(a.x - b.x, a.y - b.y));
      }
    expect(nearest).toBeGreaterThan(20);
  });

  it("escapes names in the picture", () => {
    const svg = mapSvg(
      {
        view: "party",
        mapPlaces: [
          { name: `<b>"Inn" & Co</b>`, mapHere: true, mapVisited: true },
        ],
        mapWays: [],
      },
      "s",
    );
    expect(svg).toContain("&lt;b&gt;&quot;Inn&quot; &amp; Co&lt;/b&gt;");
    expect(svg).not.toContain("<b>");
  });

  it(
    "is the exploration module's: MODULE_OFF when it is off",
    async () => {
      const dir = copyExample();
      made.push(join(dir, ".."));
      expect(await code(dir, "map")).toBe("MODULE_OFF");
    },
    60_000 * SLOW,
  );
});
