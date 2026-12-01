// M17: each people's lexicon, phrases rendered by concept, and who speaks what.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CONCEPTS,
  DEFAULT_PACK,
  hearingOf,
  knowsOfOf,
  languageFactIssue,
  languageSeed,
  languagesOf,
  lexiconOf,
  NEUTRAL_PACK,
  renderPhrase,
  sha256Hex,
  speaksOf,
  tonguesOf,
  validatePack,
  withLanguageSeed,
} from "../src/index.ts";

const lexiconHash = (id: string, seed: string) => {
  const l = languagesOf(DEFAULT_PACK).find((x) => x.id === id);
  if (!l) throw new Error(id);
  return sha256Hex(JSON.stringify(lexiconOf(l, seed))).slice(0, 16);
};

describe("lexicons", () => {
  it("are Bardo's own few hundred concepts, none twice", () => {
    expect(CONCEPTS.length).toBeGreaterThanOrEqual(300);
    expect(new Set(CONCEPTS).size).toBe(CONCEPTS.length);
    expect(CONCEPTS.every((c) => /^[a-z]+$/.test(c))).toBe(true);
  });

  it("are stable across versions: the built-in peoples' words for one seed are pinned", () => {
    const first = (pack: typeof DEFAULT_PACK, id: string) =>
      lexiconOf(
        languagesOf(pack).find((l) => l.id === id) ?? languagesOf(pack)[0]!,
        "5eed5eed",
      )
        .slice(0, 6)
        .map((e) => `${e.concept}=${e.word}`)
        .join(" ");
    expect(
      Object.fromEntries([
        ...languagesOf(DEFAULT_PACK).map((l) => [
          `default.${l.id}`,
          first(DEFAULT_PACK, l.id),
        ]),
        ...languagesOf(NEUTRAL_PACK).map((l) => [
          `neutral.${l.id}`,
          first(NEUTRAL_PACK, l.id),
        ]),
      ]),
    ).toMatchInlineSnapshot(`
      {
        "default.coast": "i=shis you=mae we=shin they=mi he=lel she=lia",
        "default.common": "i=nai you=gai we=gi they=rai he=thon she=kae",
        "default.hill": "i=ba you=buk we=bum they=dran he=bru she=thu",
        "default.lowland": "i=il you=lo we=ar they=ni he=the she=mel",
        "neutral.common": "i=ku you=du we=fe they=su he=re she=go",
        "neutral.locals": "i=lu you=vas we=sul they=po he=vis she=mu",
      }
    `);
    expect(
      ["lowland", "hill", "coast", "common"].map((id) =>
        lexiconHash(id, "5eed5eed"),
      ),
    ).toMatchInlineSnapshot(`
      [
        "12954d2227087987",
        "591271a5690410b2",
        "5f5d77a0a8e56051",
        "82163004c9e6b33b",
      ]
    `);
  });

  it("follow the seed and the people alone, and hold no word twice", () => {
    const langs = [...languagesOf(DEFAULT_PACK), ...languagesOf(NEUTRAL_PACK)];
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 40 }),
        fc.constantFrom(...langs),
        (seed, lang) => {
          const a = lexiconOf(lang, seed);
          const b = lexiconOf({ ...lang, sound: { ...lang.sound } }, seed);
          expect(b).toEqual(a);
          expect(a.map((e) => e.concept)).toEqual(CONCEPTS);
          expect(new Set(a.map((e) => e.word)).size).toBe(a.length);
          for (const e of a) expect(e.word).toMatch(/^\p{Ll}[\p{L}'-]*$/u);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("give two peoples, and two seeds, different words", () => {
    expect(lexiconHash("hill", "a1")).not.toBe(lexiconHash("coast", "a1"));
    expect(lexiconHash("hill", "a1")).not.toBe(lexiconHash("hill", "a2"));
  });

  it("grow from the world seed, or from the campaign's name before it is seeded", () => {
    const base = {
      bardo: 2 as const,
      name: "Millbrook",
      party: [],
      dice: null,
      style: { tone: null, narration: null },
    };
    expect(languageSeed(base)).toBe("name:Millbrook");
    expect(languageSeed({ ...base, world: { seed: "abcdef12" } })).toBe(
      "abcdef12",
    );
    // switching the module on froze it: a later world seed changes nothing
    const frozen = withLanguageSeed(base);
    expect(languageSeed({ ...frozen, world: { seed: "abcdef12" } })).toBe(
      "name:Millbrook",
    );
    expect(withLanguageSeed(frozen)).toEqual(frozen);
  });
});

describe("phrases", () => {
  const hill = languagesOf(DEFAULT_PACK).find((l) => l.id === "hill")!;
  const words = new Map(lexiconOf(hill, "s").map((e) => [e.concept, e.word]));

  it("take each concept's word, a plural or tense of it too, keep names and punctuation, and make up the rest", () => {
    const r = renderPhrase(
      hill,
      "s",
      "Welcome, strangers! Old Kessel guarded the bridge.",
    );
    const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
    expect(r.words.map((w) => [w.english, w.known])).toEqual([
      ["Welcome", true],
      ["strangers", true],
      ["Old", true],
      ["Kessel", false],
      ["guarded", true],
      ["the", false],
      ["bridge", true],
    ]);
    expect(r.text).toBe(
      `${cap(words.get("welcome")!)}, ${words.get("stranger")}! ${cap(words.get("old")!)} Kessel ${words.get("guard")} ${r.words[5]!.word} ${words.get("bridge")}.`,
    );
    expect(r.words[3]).toMatchObject({ word: "Kessel", name: true });
  });

  it("make up the same word for an unknown word every time, never one the lexicon holds", () => {
    const held = new Set(words.values());
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z]{1,12}$/), (w) => {
        const a = renderPhrase(hill, "s", w);
        expect(renderPhrase(hill, "s", `${w}!`).words).toEqual(a.words);
        const one = a.words[0]!;
        if (one.known) expect(held.has(one.word)).toBe(true);
        else expect(held.has(one.word)).toBe(false);
      }),
      { numRuns: 200 },
    );
  });
});

describe("who speaks what", () => {
  const tongues = tonguesOf(DEFAULT_PACK);

  it("is the languages fact, else the people's tongue and the common one", () => {
    expect(speaksOf({}, tongues)).toEqual(["common"]);
    expect(speaksOf({ people: "hill" }, tongues)).toEqual(["hill", "common"]);
    expect(speaksOf({ people: "elves" }, tongues)).toEqual(["common"]);
    expect(speaksOf({ languages: "coast, Hill" }, tongues)).toEqual([
      "coast",
      "hill",
    ]);
    expect(
      speaksOf({ people: "hill" }, { names: tongues.names, common: false }),
    ).toEqual(["hill"]);
    // a value that is not a list of the world's ids adds what it names to the defaults
    expect(speaksOf({ languages: "Elvish" }, tongues)).toEqual(["common"]);
    expect(speaksOf({ languages: 3, people: "hill" }, tongues)).toEqual([
      "hill",
      "common",
    ]);
    expect(speaksOf({ languages: "hill, elvish" }, tongues)).toEqual([
      "common",
      "hill",
    ]);
    expect(
      knowsOfOf({ languages: "hill", "languages.heard": "coast" }, tongues),
    ).toEqual(["hill", "coast", "common"]);
  });

  it("decides who among those hearing follows, and who can name the tongue", () => {
    const e = (id: string, facts: Record<string, string>) =>
      [
        id,
        {
          path: `npcs/${id}.md`,
          body: "",
          header: { id, kind: "npc", name: id, facts, secret: {} },
        },
      ] as const;
    const entities = new Map([
      e("a", { languages: "hill" }),
      e("b", { "languages.heard": "hill" }),
      e("c", {}),
    ]) as never;
    expect(hearingOf(["a", "b", "c"], entities, "hill", tongues)).toEqual({
      language: "hill",
      languageName: "the tongue of the Hill folk",
      understood: ["a"],
      recognised: ["a", "b"],
    });
  });

  it("refuses a languages fact that names no language of the world", () => {
    expect(languageFactIssue("languages", "hill, common", tongues)).toBeNull();
    expect(languageFactIssue("languages", "elvish", tongues)).toMatch(
      /no language “elvish”/,
    );
    expect(languageFactIssue("languages", 3, tongues)).toMatch(/lists/);
  });
});

describe("the pack's languages", () => {
  it("are one per people and the common tongue, named by tongue or by the people", () => {
    const pack = {
      ...DEFAULT_PACK,
      peoples: {
        ...DEFAULT_PACK.peoples,
        hill: { ...DEFAULT_PACK.peoples!.hill!, tongue: "Hillspeech" },
      },
    };
    expect(validatePack(JSON.parse(JSON.stringify(pack))).ok).toBe(true);
    expect(languagesOf(pack).map((l) => [l.id, l.name])).toEqual([
      ["lowland", "the tongue of the Lowland folk"],
      ["hill", "Hillspeech"],
      ["coast", "the tongue of the Coast folk"],
      ["common", "Common"],
    ]);
  });

  it("an older pack, with no common tongue and no tongue names, still reads, and its peoples speak their own", () => {
    const { common: _, ...old } = DEFAULT_PACK;
    expect(validatePack(JSON.parse(JSON.stringify(old))).ok).toBe(true);
    expect(languagesOf(old).map((l) => l.id)).toEqual([
      "lowland",
      "hill",
      "coast",
    ]);
    expect(speaksOf({ people: "hill" }, tonguesOf(old))).toEqual(["hill"]);
    const { peoples: __, ...bare } = old;
    expect(languagesOf(bare).map((l) => l.id)).toEqual(["folk"]);
  });

  it("refuses a bad common tongue or tongue name, and a people with the common tongue's id", () => {
    const bad = (extra: object) =>
      validatePack({ ...JSON.parse(JSON.stringify(DEFAULT_PACK)), ...extra });
    expect(bad({ common: "" }).ok).toBe(false);
    expect(
      bad({
        peoples: {
          common: DEFAULT_PACK.peoples!.hill,
        },
      }).ok,
    ).toBe(false);
    expect(
      bad({
        peoples: { hill: { ...DEFAULT_PACK.peoples!.hill, tongue: "a|b" } },
      }).ok,
    ).toBe(false);
  });
});
