// The world files under rules/world/, ported from the old geography-file, history-file and
// economy-file tests. The old files were one per region, sharded by id; the new ones hold the
// whole world in one file each and name places by campaign id, so the cases about shards, held
// files and cross-file duplicates have no counterpart. Round trips, strictness and damage do.
import { describe, expect, it } from "vitest";
import {
  generateWorld,
  goodNames,
  MAX_WORLD_FILE_BYTES,
  DEFAULT_PACK as P,
  parseGeography,
  parseHistory,
  parseMarkets,
  serializeGeography,
  serializeHistory,
  serializeMarkets,
  validateHistory,
} from "../src/index.ts";

const world = (seed: string, regions = 2) => generateWorld(seed, regions, P);
const geoText = (seed: string) => {
  const w = world(seed);
  return serializeGeography({ places: w.places, routes: w.routes });
};
const issues = <D>(
  r: { ok: true; doc: D } | { ok: false; issues: readonly string[] },
) => (r.ok ? [] : r.issues);
// A small deterministic generator for the fuzz cases.
const lcg = (seed: number) => {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
};

describe("geography file", () => {
  it("round-trips exactly and ignores record order", () => {
    for (let i = 0; i < 20; i++) {
      const w = world(`abcdef${String(i).padStart(2, "0")}`);
      const text = serializeGeography({ places: w.places, routes: w.routes });
      const r = parseGeography(text);
      if (!r.ok) throw new Error(r.issues.join());
      expect(serializeGeography(r.doc)).toBe(text);
      expect(
        serializeGeography({
          places: [...w.places].reverse(),
          routes: [...w.routes].reverse(),
        }),
      ).toBe(text);
    }
  });

  it("tolerates hand edits of spacing, blank lines and CRLF", () => {
    const text = geoText("aaaa0001");
    const messy = text.replace(/\n/g, "\r\n\r\n").replace(/ \| /g, "  |  ");
    expect(parseGeography(messy)).toEqual(parseGeography(text));
  });

  const cases: [string, (t: string) => string, string][] = [
    ["missing header", (t) => t.replace(/<!-- .* -->\n/, ""), "BAD_HEADER"],
    [
      "future version",
      (t) => t.replace("geography v1", "geography v2"),
      "UNSUPPORTED_VERSION",
    ],
    ["unknown line", (t) => `${t}\nrandom prose\n`, "UNKNOWN_LINE"],
    [
      "bad terrain",
      (t) =>
        t.replace(
          /\| (plains|forest|hills|marsh|coast|mountain) \|/,
          "| La va |",
        ),
      "BAD_PLACE",
    ],
    [
      "pipe in name",
      (t) => t.replace(/(settlement \| [^|]+ \| [a-z-]+ \| )\w+/, "$1A|B"),
      "BAD_PLACE",
    ],
    [
      "a region with a parent",
      (t) => t.replace(/\| region \| - \|/, "| region | x |"),
      "BAD_PLACE",
    ],
    ["zero stages", (t) => t.replace(/\| \d+\n/, "| 0\n"), "BAD_ROUTE"],
    ["fractional stages", (t) => t.replace(/\| \d+\n/, "| 1.5\n"), "BAD_ROUTE"],
    ["too large", (t) => t + "x".repeat(MAX_WORLD_FILE_BYTES), "TOO_LARGE"],
  ];
  for (const [name, mutate, code] of cases)
    it(`rejects: ${name}`, () => {
      expect(issues(parseGeography(mutate(geoText("bbbb0002"))))).toContain(
        code,
      );
    });

  it("rejects a duplicate id and an unordered or repeated route", () => {
    const text = geoText("cccc0003");
    const place = text
      .split("\n")
      .find((l) => l.includes("| settlement |")) as string;
    expect(
      issues(parseGeography(text.replace(place, `${place}\n${place}`))),
    ).toContain("DUPLICATE_ID");
    const route = text
      .split("\n")
      .find((l) => /\| (trail|road|river) \|/.test(l)) as string;
    const [a, b, ...rest] = route.slice(2).split(" | ");
    expect(
      issues(
        parseGeography(
          text.replace(route, `- ${b} | ${a} | ${rest.join(" | ")}`),
        ),
      ),
    ).toContain("BAD_ROUTE");
    expect(
      issues(parseGeography(text.replace(route, `${route}\n${route}`))),
    ).toContain("DUPLICATE_ID");
  });
});

describe("history file", () => {
  it("round-trips exactly and ignores input order", () => {
    for (let i = 0; i < 20; i++) {
      const w = world(`dddd${String(i).padStart(4, "0")}`);
      const text = serializeHistory(w.history);
      const r = parseHistory(text);
      if (!r.ok) throw new Error(r.issues.join());
      expect(serializeHistory(r.doc)).toBe(text);
      expect(serializeHistory([...w.history].reverse())).toBe(text);
      // and the timeline the seed made is consistent with its geography
      const settlements = new Set(
        w.places.filter((p) => p.kind === "settlement").map((p) => p.id),
      );
      expect(validateHistory(settlements, r.doc)).toEqual([]);
    }
  });

  it("reports damage and never repairs", () => {
    const text = serializeHistory(world("eeee0001").history);
    const line = text.split("\n").find((l) => l.startsWith("- ")) as string;
    expect(issues(parseHistory("x".repeat(MAX_WORLD_FILE_BYTES + 1)))).toEqual([
      "TOO_LARGE",
    ]);
    expect(issues(parseHistory(text.replace(line, "- junk")))).toContain(
      "BAD_EVENT",
    );
    expect(
      issues(
        parseHistory(text.replace(line, line.replace("founded", "exploded"))),
      ),
    ).toContain("BAD_EVENT");
    expect(
      issues(
        parseHistory(text.replace(line, line.replace(/\| \d+ \|/, "| -3 |"))),
      ),
    ).toContain("BAD_EVENT");
    expect(issues(parseHistory(text.replace(/v1/, "v3")))).toContain(
      "UNSUPPORTED_VERSION",
    );
    expect(issues(parseHistory(text.replace(/<!--.*-->\n/, "")))).toContain(
      "BAD_HEADER",
    );
    expect(issues(parseHistory(`${text}\nwandering text`))).toContain(
      "UNKNOWN_LINE",
    );
    expect(
      issues(parseHistory(text.replace(line, `${line}\n${line}`))),
    ).toContain("DUPLICATE_ID");
  });

  it("survives 500 random corruptions", () => {
    const text = serializeHistory(world("ffff0001").history);
    const rnd = lcg(3);
    for (let i = 0; i < 500; i++) {
      const at = Math.floor(rnd() * text.length);
      const r = parseHistory(
        text.slice(0, at) +
          String.fromCharCode(32 + Math.floor(rnd() * 90)) +
          text.slice(at + 1),
      );
      if (r.ok) expect(parseHistory(serializeHistory(r.doc))).toEqual(r);
    }
  });
});

describe("markets file", () => {
  const goods = goodNames(P);
  it("round-trips exactly, for many seeds, and is order independent", () => {
    for (let i = 0; i < 20; i++) {
      const w = world(`0000ef${String(i).padStart(2, "0")}`);
      const text = serializeMarkets(w.markets);
      const parsed = parseMarkets(text, goods);
      if (!parsed.ok) throw new Error(parsed.issues.join());
      expect(serializeMarkets(parsed.doc)).toBe(text);
      expect(serializeMarkets([...w.markets].reverse())).toBe(text);
    }
  });

  it("reports damage instead of repairing it", () => {
    const text = serializeMarkets(world("aaaa1111").markets);
    const line = text.split("\n").find((l) => l.startsWith("- ")) as string;
    const bad = (t: string) => issues(parseMarkets(t, goods));
    expect(bad(text.replace(line, "- nonsense"))).toContain("BAD_PROFILE");
    expect(bad(text.replace(line, `${line} | extra`))).toContain("BAD_PROFILE");
    expect(bad(text.replace(/v1/, "v2"))).toContain("UNSUPPORTED_VERSION");
    expect(bad(text.replace(/<!--.*-->\n/, ""))).toContain("BAD_HEADER");
    expect(bad(`${text}\nstray words`)).toContain("UNKNOWN_LINE");
    expect(bad(`${text}\n${line}`)).toContain("DUPLICATE_SETTLEMENT");
    expect(bad("x".repeat(MAX_WORLD_FILE_BYTES + 1))).toEqual(["TOO_LARGE"]);
    const id = line.slice(2).split(" | ")[0];
    expect(bad(text.replace(line, `- ${id} | 3 | grain | grain`))).toContain(
      "BAD_PROFILE",
    );
    // a good the pack does not hold
    expect(bad(text.replace(line, `- ${id} | 3 | spice | grain`))).toContain(
      "BAD_PROFILE",
    );
    expect(
      issues(parseMarkets(text.replace(line, `- ${id} | 3 | spice | grain`))),
    ).toEqual([]);
  });

  it("survives 500 random corruptions without accepting bad data", () => {
    const text = serializeMarkets(world("bbbb1111").markets);
    const rnd = lcg(7);
    for (let i = 0; i < 500; i++) {
      const at = Math.floor(rnd() * text.length);
      const junk = String.fromCharCode(32 + Math.floor(rnd() * 90));
      const r = parseMarkets(
        text.slice(0, at) + junk + text.slice(at + 1),
        goods,
      );
      if (r.ok)
        for (const pr of r.doc) {
          expect(pr.size).toBeGreaterThanOrEqual(1);
          expect(pr.size).toBeLessThanOrEqual(5);
          expect(pr.needs.some((g) => pr.produces.includes(g))).toBe(false);
          expect(pr.produces.every((g) => goods.includes(g))).toBe(true);
        }
    }
  });
});
