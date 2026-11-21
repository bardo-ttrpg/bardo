// bardo name: names from the campaign's peoples, by status, family and place (ADR 0001).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isRefusal } from "../src/errors.ts";
import type { Rng } from "../src/rng.ts";
import { rngFrom } from "../src/world/dna.ts";
import {
  type NameRequest,
  type People,
  pronounceable,
  silentForms,
  suggestNames,
} from "../src/world/naming.ts";
import type { WorldPack } from "../src/world/pack.ts";
import { DEFAULT_PACK, NEUTRAL_PACK } from "../src/world/packs.ts";

const rng = (seed: number): Rng => {
  const r = rngFrom(seed);
  return { int: (n) => r.int(n) };
};
const HILL: People = {
  name: "Hill folk",
  sound: {
    onsets: ["b", "d", "g", "k", "br", "dr", "th"],
    vowels: ["a", "o", "u"],
    codas: ["", "n", "r", "k"],
    endings: ["in", "or", "a"],
    syllables: [1, 2],
  },
  titles: ["Thane", "Lady"],
  trades: ["Smith", "Miner"],
  nicknames: ["Stoneface", "Old Grit"],
  parent: "{parent}son",
  forms: {
    commoner: ["{given} {family}", "{given} the {trade}"],
    noble: ["{title} {given} of House {family}"],
    outcast: ["{nickname}"],
    traveller: ["{given} of {place}"],
  },
};
const pack = { ...DEFAULT_PACK, peoples: { hill: HILL } };
const req = (over: Partial<NameRequest> = {}): NameRequest => ({
  people: "hill",
  status: null,
  family: null,
  parent: null,
  place: null,
  count: 5,
  ...over,
});
const names = (
  over: Partial<NameRequest> = {},
  used: string[] = [],
  seed = 1,
) => {
  const r = suggestNames(pack, req(over), new Set(used), rng(seed));
  if (isRefusal(r)) throw new Error(r.code);
  return r;
};

describe("suggestNames", () => {
  it("gives distinct names in one of the people's forms for the status", () => {
    const r = names({ status: "noble" });
    expect(r).toMatchObject({ people: "hill", status: "noble" });
    expect(r.names).toHaveLength(5);
    expect(new Set(r.names).size).toBe(5);
    for (const n of r.names)
      expect(n).toMatch(/^(Thane|Lady) \S+ of House \S+$/);
  });

  it("uses the first status when none is asked for", () => {
    expect(names().status).toBe("commoner");
  });

  it("shares a family name, or names the child after the parent", () => {
    for (const n of names({ family: "Varro" }).names)
      if (/ /.test(n) && !/ the /.test(n)) expect(n).toMatch(/ Varro$/);
    for (const n of names({ parent: "Durin", status: "commoner" }).names)
      if (!/ the /.test(n)) expect(n).toMatch(/ Durinson$/);
  });

  it("with a family or a parent, picks only forms that use the family", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      for (const n of names({ parent: "Durin" }, [], seed).names)
        expect(n).toMatch(/ Durinson$/);
      for (const n of names({ family: "Varro", status: "noble" }, [], seed)
        .names)
        expect(n).toMatch(/ of House Varro$/);
    }
  });

  it("uses a place form only when a place is given", () => {
    expect(names({ status: "traveller" }).names).toEqual([]);
    for (const n of names({ status: "traveller", place: "Millbrook" }).names)
      expect(n).toMatch(/ of Millbrook$/);
  });

  it("never offers a name or a given name the campaign already uses", () => {
    const first = names({ status: "commoner", count: 10 });
    const given = first.names.map((n) => n.split(" ")[0] ?? "");
    const again = names({ status: "commoner", count: 10 }, given, 1);
    for (const n of again.names) expect(given).not.toContain(n.split(" ")[0]);
    const nick = names({ status: "outcast", count: 5 }, ["Stoneface"]);
    expect(nick.names).toEqual(["Old Grit"]);
  });

  it("refuses an unknown people or status, naming the ones there are", () => {
    const r = suggestNames(pack, req({ people: "elves" }), new Set(), rng(1));
    expect(isRefusal(r) && r.code).toBe("UNKNOWN_PEOPLE");
    expect(isRefusal(r) && r.message).toMatch(/hill/);
    const s = suggestNames(pack, req({ status: "king" }), new Set(), rng(1));
    expect(isRefusal(s) && s.code).toBe("UNKNOWN_STATUS");
    expect(isRefusal(s) && s.message).toMatch(/commoner, noble, outcast/);
  });

  it("names from the pack's own syllables when it has no peoples", () => {
    const r = suggestNames(
      DEFAULT_PACK,
      req({ people: null }),
      new Set(),
      rng(3),
    );
    if (isRefusal(r)) throw new Error(r.code);
    expect(r.names.length).toBeGreaterThan(0);
    for (const n of r.names)
      expect(pronounceable(n.split(" ")[0] ?? "")).toBe(true);
  });

  it("every built-in pack names every people and status (property)", () => {
    for (const p of [DEFAULT_PACK, NEUTRAL_PACK])
      for (const [id, people] of Object.entries(p.peoples ?? {}))
        for (const status of Object.keys(people.forms))
          fc.assert(
            fc.property(fc.integer({ min: 1, max: 2 ** 30 }), (seed) => {
              const r = suggestNames(
                p,
                req({ people: id, status, place: "Millbrook", count: 3 }),
                new Set(),
                rng(seed),
              );
              if (isRefusal(r)) throw new Error(r.code);
              expect(r.names.length).toBeGreaterThan(0);
            }),
            { numRuns: 25 },
          );
  });

  it("generated given names are pronounceable and use only the people's sounds (property)", () => {
    const letters = new Set(
      [
        ...HILL.sound!.onsets,
        ...HILL.sound!.vowels,
        ...HILL.sound!.codas,
        ...HILL.sound!.endings,
      ].join(""),
    );
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 30 }), (seed) => {
        for (const n of names({ status: "commoner", family: "X" }, [], seed)
          .names) {
          const given = n.split(" ")[0] ?? "";
          if (n.includes(" the ")) continue;
          expect(pronounceable(given)).toBe(true);
          for (const ch of given.toLowerCase())
            expect(letters.has(ch)).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });
});

describe("pronounceable", () => {
  it("refuses three consonants or three of one letter in a row, and odd lengths", () => {
    expect(pronounceable("Brandor")).toBe(true);
    expect(pronounceable("Jirjedhiridge")).toBe(false);
    expect(pronounceable("Clordhabend")).toBe(false);
    expect(pronounceable("Booon")).toBe(false);
    expect(pronounceable("Al")).toBe(false);
    // samples of the first draft: a vowel doubled where syllables meet, an odd doubled consonant
    for (const n of ["Bansaa", "Menaa", "Buum", "Kakkuur", "Yinsiaa"])
      expect(pronounceable(n), n).toBe(false);
    for (const n of ["Reed", "Brookes", "Ashby", "Marrin", "Tessel"])
      expect(pronounceable(n), n).toBe(true);
  });
});

describe("review m5-names", () => {
  const run = (
    p: WorldPack,
    over: Partial<NameRequest>,
    used: string[] = [],
    seed = 1,
  ) => {
    const r = suggestNames(p, req(over), new Set(used), rng(seed));
    if (isRefusal(r)) throw new Error(r.code);
    return r;
  };
  const neutral = NEUTRAL_PACK;
  it("F1: never offers a given name that any name in use holds, whatever its case or accents", () => {
    const used = ["Alex Moreno", "Doc Holliday", "INÉS Petrov", "Zoé Ray"];
    const zoe: People = {
      name: "Z",
      given: ["Zoé", "Mira"],
      family: ["Hale"],
      forms: { commoner: ["{given} {family}"] },
    };
    for (let seed = 1; seed <= 30; seed++) {
      for (const status of ["civilian", "street"])
        for (const n of run(
          neutral,
          { people: "locals", status, count: 10 },
          used,
          seed,
        ).names)
          expect(n).not.toMatch(/^(Alex|Doc|Ines)\b/);
      for (const n of run(
        { ...pack, peoples: { z: zoe } },
        { people: "z", count: 2 },
        used,
        seed,
      ).names)
        expect(n).toBe("Mira Hale");
    }
  });
  it("F6: never repeats a full name or a nickname, in use or in one call", () => {
    const nick: People = {
      name: "N",
      nicknames: ["Crow", "Patches"],
      forms: { outcast: ["{nickname}"] },
    };
    const p = { ...pack, peoples: { n: nick } };
    expect(run(p, { people: "n", count: 5 }, ["CROW"]).names).toEqual([
      "Patches",
    ]);
    expect(run(p, { people: "n", count: 5 }).names.toSorted()).toEqual([
      "Crow",
      "Patches",
    ]);
  });
  it("F3: generated names have no vowel pair where syllables meet, no doubled syllable, and a family unlike the given name", () => {
    for (const [people, status] of [
      ["hill", "commoner"],
      ["hill", "noble"],
      ["lowland", "commoner"],
      ["lowland", "noble"],
    ] as const)
      for (let seed = 1; seed <= 60; seed++)
        for (const n of run(
          DEFAULT_PACK,
          { people, status, count: 10 },
          [],
          seed,
        ).names) {
          const words = n.split(" ").filter((w) => /^[A-Z][a-z]+$/.test(w));
          for (const w of words.filter((x) => {
            const p = DEFAULT_PACK.peoples?.[people];
            return ![
              ...(p?.family ?? []),
              ...(p?.titles ?? []),
              ...(p?.trades ?? []),
              "House",
              "Clan",
            ].includes(x);
          })) {
            expect(w, n).not.toMatch(/[aiu][aeiou]|[eo][aiu]/);
            expect(w, n).not.toMatch(/^(.{2,3})\1/i);
          }
          const [given, family] = n.split(" ");
          if (status === "commoner" && family && !n.includes(" the "))
            expect(given).not.toBe(family);
        }
  });
  it("F4, F5: a parent's name is kept as typed, and an unused --parent or --family warns", () => {
    expect(run(pack, { parent: "Dur$&" }).names[0]).toMatch(/ Dur\$&son$/);
    const lowland = run(DEFAULT_PACK, {
      people: "lowland",
      status: "outcast",
      parent: "Durin",
      family: "Reed",
    });
    expect(lowland.warnings.map((w) => w.code)).toEqual([
      "PARENT_UNUSED",
      "FAMILY_UNUSED",
    ]);
    expect(run(pack, { parent: "Durin" }).warnings).toEqual([]);
  });
  it("names a place that starts with The as 'of the …'", () => {
    for (const n of run(pack, { status: "traveller", place: "The Lantern Inn" })
      .names)
      expect(n).toMatch(/ of the Lantern Inn$/);
  });
});

describe("silentForms: what check warns about (review m5-names F7)", () => {
  it("finds a status no request can name, and passes every built-in people", () => {
    const one: People = {
      name: "One",
      sound: {
        onsets: [""],
        vowels: ["a"],
        codas: [""],
        endings: [""],
        syllables: [1, 1],
      },
      forms: { commoner: ["{given}"], traveller: ["{given} of {place}"] },
    };
    expect(silentForms({ ...pack, peoples: { one } })).toEqual([
      "one.commoner",
      "one.traveller",
    ]);
    expect(silentForms(DEFAULT_PACK)).toEqual([]);
    expect(silentForms(NEUTRAL_PACK)).toEqual([]);
    expect(silentForms(pack)).toEqual([]);
  });
});
