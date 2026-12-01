// World packs: both built-in packs validate, the neutral pack holds no fantasy word, and a pack
// with schema errors is refused with field paths (never its values).
import { describe, expect, it } from "vitest";
import {
  BUILT_IN_PACKS,
  DEFAULT_PACK,
  NEUTRAL_PACK,
  packIssueText,
  parsePack,
  serializePack,
  validatePack,
  type WorldPack,
} from "../src/index.ts";

/** Every string value a pack holds. */
const strings = (x: unknown): string[] =>
  typeof x === "string"
    ? [x]
    : Array.isArray(x)
      ? x.flatMap(strings)
      : typeof x === "object" && x !== null
        ? Object.values(x).flatMap(strings)
        : [];
/** Its words: string values, and the names of its terrains and weather kinds. */
const wordsOf = (p: WorldPack) => {
  const { name: _name, ...rest } = p;
  return new Set(
    [
      ...strings(rest),
      ...Object.keys(p.terrains),
      ...Object.keys(p.weather.kinds),
    ]
      .flatMap((s) => s.toLowerCase().split(/[^\p{L}]+/u))
      // single letters and letter pairs are syllables, not words
      .filter((w) => w.length > 2)
      .map((w) => (w.length > 3 ? w.replace(/s$/, "") : w)),
  );
};

// Fantasy terms, plus (below) every word of the default pack that is not plain English shared
// by any setting.
const FANTASY = [
  "dragon",
  "elf",
  "elve",
  "dwarf",
  "orc",
  "goblin",
  "troll",
  "wizard",
  "witch",
  "mage",
  "magic",
  "sorcer",
  "spell",
  "rune",
  "castle",
  "knight",
  "king",
  "queen",
  "lord",
  "sword",
  "quest",
  "dungeon",
  "fairy",
  "faerie",
  "unicorn",
  "potion",
  "enchant",
  "realm",
  "kingdom",
  "shire",
  "caravan",
  "lantern",
  "ember",
  "hearth",
  "wolf",
];
// Plain words both packs may use: weather, terrain, seasons, the moon and plain English.
const GENERIC = new Set(
  [
    "plain mild hot cold forest hill mountain marsh desert water coast ferry pas ford",
    "clear rain fog storm snow heatwave weather falling hang over everything blowing heat oppressive",
    "winter summer spring autumn recent",
    // M17: the common tongue's name
    "common",
    "new moon waxing crescent first quarter gibbou full waning last",
    "scarce plentiful brought changing good the",
    "fish salt tool cloth",
    // the placeholders of name forms (ADR 0001)
    "given family title trade nickname place",
    // M17: the structure's levels and roles, the {name} and {god} placeholders, plain English
    "region local day open continent island sea name strait god way old",
  ]
    .join(" ")
    .split(" "),
);

describe("world packs", () => {
  it("every built-in pack validates and round-trips", () => {
    for (const [name, p] of Object.entries(BUILT_IN_PACKS)) {
      const r = parsePack(serializePack(p));
      expect(r.ok, name).toBe(true);
      if (r.ok) expect(r.pack).toEqual(p);
      expect(p.name).toBe(name);
    }
  });

  it("the neutral pack holds no fantasy term and no word unique to the default pack", () => {
    const neutral = wordsOf(NEUTRAL_PACK);
    const deny = new Set([
      ...FANTASY,
      ...[...wordsOf(DEFAULT_PACK)].filter((w) => !GENERIC.has(w)),
    ]);
    // the deny-list does hold every word unique to the default pack
    for (const w of wordsOf(DEFAULT_PACK))
      if (!neutral.has(w)) expect(deny.has(w) || GENERIC.has(w)).toBe(true);
    const hits = [...neutral].filter(
      (w) =>
        deny.has(w) ||
        FANTASY.some((f) => (f.length >= 5 ? w.includes(f) : w === f)),
    );
    expect(hits).toEqual([]);
  });

  it("the default pack holds the old fixed vocabularies", () => {
    expect(DEFAULT_PACK.goods.map((g) => g.name)).toEqual([
      "grain",
      "timber",
      "ore",
      "fish",
      "wool",
      "salt",
      "tools",
      "cloth",
    ]);
    expect(DEFAULT_PACK.eras.map((e) => e.name)).toEqual([
      "Dawn",
      "Rise",
      "Strife",
      "Recent",
    ]);
    expect(Object.keys(DEFAULT_PACK.terrains)).toEqual([
      "plains",
      "forest",
      "hills",
      "mountain",
      "marsh",
      "desert",
      "water",
      "coast",
    ]);
  });

  it("refuses schema errors with field paths and without quoting values", () => {
    const bad = JSON.parse(serializePack(DEFAULT_PACK));
    bad.goods[1].price = -3;
    bad.terrains.plains.goods = ["grain", "SECRETGOOD"];
    bad.weather.tables.mild[0][1] = 49;
    bad.moon = bad.moon.slice(0, 7);
    bad.festivals.push("Fest​ival");
    bad.extra = 1;
    const r = validatePack(bad);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const at = r.issues.map((i) => i.at);
    expect(at).toEqual(
      expect.arrayContaining([
        "extra",
        "goods[1].price",
        "terrains.plains.goods[1]",
        "weather.tables.mild",
        "moon",
        "festivals[10]",
      ]),
    );
    const text = packIssueText(r.issues);
    expect(text).not.toMatch(/SECRETGOOD/);
    expect(text.length).toBeLessThan(600);
  });

  it("refuses text that is not a pack", () => {
    expect(parsePack("{").ok).toBe(false);
    expect(parsePack("[]").ok).toBe(false);
    expect(parsePack(JSON.stringify({ bardo: 2 })).ok).toBe(false);
    expect(parsePack(" ".repeat(40_000)).ok).toBe(false);
  });

  it("refuses words that would break the world files or the entity parser", () => {
    for (const word of ["a|b", "tab\there", "<!-- x", " lead", "x\u202e"]) {
      const p = JSON.parse(serializePack(DEFAULT_PACK));
      p.festivals[0] = word;
      expect(validatePack(p).ok, JSON.stringify(word)).toBe(false);
    }
    // a good or a weekday holds no comma (the markets file and routine slots split on it);
    // narration words may
    const g = JSON.parse(serializePack(DEFAULT_PACK));
    g.goods[0].name = "a,b";
    expect(validatePack(g).ok).toBe(false);
    const w = JSON.parse(serializePack(DEFAULT_PACK));
    w.calendar.weekdays[0] = "Moon,day";
    expect(validatePack(w).ok).toBe(false);
    const n = JSON.parse(serializePack(DEFAULT_PACK));
    n.signs.shortage = "{good} is scarce, they say";
    n.festivals[0] = "Lanterns, Bells";
    expect(validatePack(n).ok).toBe(true);
    const s = JSON.parse(serializePack(DEFAULT_PACK));
    s.names.vowels = ["a​"];
    expect(validatePack(s).ok).toBe(false);
  });
});

describe("peoples (ADR 0001)", () => {
  const withPeoples = (peoples: unknown) => ({
    ...JSON.parse(serializePack(DEFAULT_PACK)),
    peoples,
  });
  const good = {
    hill: {
      name: "Hill folk",
      sound: {
        onsets: ["b", "dr"],
        vowels: ["a", "o"],
        codas: ["", "n"],
        endings: ["in"],
        syllables: [1, 2],
      },
      titles: ["Thane"],
      parent: "{parent}son",
      forms: { commoner: ["{given} {family}"], noble: ["{title} {given}"] },
    },
    coast: {
      name: "Coast folk",
      given: ["Mira", "Tamsin"],
      family: ["Reed"],
      forms: { commoner: ["{given} {family}", "{given} of {place}"] },
    },
  };
  it("accepts peoples, and a pack without them", () => {
    expect(validatePack(withPeoples(good)).ok).toBe(true);
    const none = JSON.parse(serializePack(DEFAULT_PACK));
    delete none.peoples;
    expect(validatePack(none).ok).toBe(true);
  });
  it("refuses a form with an unknown placeholder, a placeholder with nothing to fill it, and a bad shape", () => {
    const at = (peoples: unknown) => {
      const r = validatePack(withPeoples(peoples));
      return r.ok ? [] : r.issues.map((i) => i.at);
    };
    expect(
      at({ hill: { ...good.hill, forms: { commoner: ["{given} {colour}"] } } }),
    ).toEqual(["peoples.hill.forms.commoner[0]"]);
    expect(
      at({ hill: { ...good.hill, forms: { commoner: ["{trade} {given}"] } } }),
    ).toEqual(["peoples.hill.forms.commoner[0]"]);
    expect(
      at({ coast: { name: "Coast folk", forms: { commoner: ["{given}"] } } }),
    ).toEqual(["peoples.coast.forms.commoner[0]"]);
    expect(at({ hill: { ...good.hill, forms: {} } })).toEqual([
      "peoples.hill.forms",
    ]);
    expect(at({ "Bad Id": good.hill })).toEqual(["peoples.Bad Id"]);
    expect(at({ hill: { ...good.hill, parent: "son" } })).toEqual([
      "peoples.hill.parent",
    ]);
    expect(
      at({
        hill: {
          ...good.hill,
          sound: { ...good.hill.sound, syllables: [3, 1] },
        },
      }),
    ).toEqual(["peoples.hill.sound.syllables"]);
    expect(at([])).toEqual(["peoples"]);
  });
});
