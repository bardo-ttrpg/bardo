// The recap leak check's method (commands/recap.ts): a word is the GM's by where it comes from,
// never by its length. GM fact values and the names of unmet entities count whole; GM prose only
// through runs of RUN_WORDS words copied from it with a GM word in them; nothing the party may
// see, and no function word, ever counts.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { RUN_WORDS, recapChecker, STOP } from "../src/commands/recap.ts";

// GM notes in ordinary GM style (review m10-fixes P2-1), and the shipped example's
const NOTES = [
  "Mira is the lookout for a band of smugglers. Every evening she carefully signals their boats with a green lantern from the mill loft. She is suspicious of strangers and dangerous when cornered. Yesterday afternoon she quarrelled with Hollis about the money she owes him; eventually she promised to pay after the next delivery.",
  "Bram saw everything that night, but he is frightened and will only talk for a warm meal.",
  "The cellar door is barred from the inside. Behind it, wrapped in sacking, lies the bronze clapper of the chapel bell.",
  "Fresh footprints lead from the loft ladder to the brook: someone hid here last night.",
  "She took the bell's clapper so the bell could not ring the alarm.",
  "The smugglers will melt the bell metal at the coast on the new moon.",
  "A green lantern hidden under the loft floorboards.",
];
const PARTY = [
  "A low, warm common room. Lanterns of every size hang from the beams, and the floorboards creak by the cellar door.",
  "Find out why the chapel bell of Millbrook has gone silent, and ring it again.",
  "Mira, the miller, a thin woman with flour on her sleeves.",
];

describe("recapChecker", () => {
  const check = recapChecker(
    {
      terms: [
        "treacherous",
        "yes",
        "necromancer",
        "Lord Vesper",
        "Sunken Crypt",
      ],
      prose: NOTES,
      party: [...PARTY, "Lord Hollis of the inn"],
    },
    null,
  );
  it("lets ordinary prose through, whatever words the GM's notes share with it", () => {
    for (const recap of [
      "The party grew suspicious of Mira, who seemed nervous when they asked about the bell.",
      "Mira carefully avoided their questions about the night the bell went quiet.",
      "Old Bram looked frightened and would not say much.",
      "Yesterday afternoon the party reached the mill and met Mira, the miller.",
      "They decided the mill was dangerous after dark and went back to the inn.",
      "Eventually Tamsin bought Bram a warm meal and they talked.",
      "They walked to the old mill and climbed the ladder to the loft.",
      "Tamsin noticed the cellar door was barred.",
      "Yes, they said, the bell will ring again.",
    ])
      expect(check(recap), recap).toBeNull();
  });
  it("names a GM fact value, an unmet entity's name and a run copied from GM prose", () => {
    expect(check("Vask turned out to be treacherous.")?.words).toEqual([
      "treacherous",
    ]);
    expect(check("Rumour says Lord Vesper is a necromancer.")?.words).toEqual([
      "lord vesper",
      "necromancer",
    ]);
    expect(check("They met Lord Vesper.")?.words).toEqual(["lord vesper"]);
    // a whole name: the crypt they passed is not the Sunken Crypt
    expect(check("They walked past the crypt.")).toBeNull();
    expect(check("They found the Sunken Crypt.")?.words).toEqual([
      "sunken crypt",
    ]);
    expect(check("The cellar door is barred from the inside.")?.words).toEqual(
      expect.arrayContaining(["cellar door is barred"]),
    );
    expect(check("Mira is the lookout for the thieves.")?.words).toEqual(
      expect.arrayContaining(["is the lookout for"]),
    );
    expect(check("A green lantern is hidden under the loft.")?.words).toEqual([
      "hidden under the loft",
    ]);
    expect(
      check("Someone will melt the bell metal at the coast on the new moon.")
        ?.words,
    ).toEqual(expect.arrayContaining(["will melt the bell"]));
    // look-alike letters are read as the letters they look like
    expect(check("Vask turned out to be trеacherous.")?.words).toEqual([
      "treacherous",
    ]);
  });
  it("never counts a word or run the party may see", () => {
    const seen = recapChecker(
      {
        terms: ["treacherous"],
        prose: ["Vask plans to poison the well with nightshade."],
        party: [
          "Hollis says Vask is treacherous; he plans to poison the well with nightshade.",
        ],
      },
      null,
    );
    expect(
      seen(
        "Vask is treacherous, and plans to poison the well with nightshade.",
      ),
    ).toBeNull();
  });
  it("counts no GM word alone, whatever its length, only a copied run (property)", () => {
    const word = fc.stringMatching(/^[a-z]{1,16}$/);
    fc.assert(
      fc.property(fc.array(word, { minLength: 1, maxLength: 8 }), (ws) => {
        const c = recapChecker(
          { terms: [], prose: [ws.join(" ")], party: [] },
          null,
        );
        for (const w of ws) expect(c(`They saw ${w} there.`)).toBeNull();
        // a whole run copied counts, when it holds a content word
        const run = ws.slice(0, RUN_WORDS);
        if (run.length === RUN_WORDS && run.some((w) => !STOP.has(w)))
          expect(c(run.join(" "))).not.toBeNull();
      }),
    );
  });
  it("a run of function words alone never counts (property)", () => {
    const fn = fc.constantFrom(...STOP);
    fc.assert(
      fc.property(
        fc.array(fn, { minLength: RUN_WORDS, maxLength: 8 }),
        (ws) => {
          const c = recapChecker(
            { terms: [], prose: [ws.join(" ")], party: [] },
            null,
          );
          expect(c(ws.join(" "))).toBeNull();
        },
      ),
    );
  });
});

describe("recapChecker: unmet names and dense GM sources (review m10-fixes-2 P3-3, P3-4)", () => {
  const DENSE = [
    "The smugglers will melt the bell metal at the coast on the new moon.",
    "A green lantern hidden under the loft floorboards.",
    "Under the chapel bell lies the cache.",
  ];
  const check = recapChecker(
    {
      terms: ["necromancer"],
      unmet: ["Lord Vesper"],
      prose: [...NOTES, ...DENSE],
      dense: DENSE,
      party: [...PARTY, "Lord Hollis of the inn", "The chapel bell rang."],
    },
    null,
  );
  it("names an unmet entity apart from what only the GM knows", () => {
    expect(check("Rumour says Lord Vesper is a necromancer.")).toEqual({
      words: ["necromancer"],
      unmet: ["lord vesper"],
      hidden: false,
    });
    expect(check("They met Lord Vesper.")).toEqual({
      words: [],
      unmet: ["lord vesper"],
      hidden: false,
    });
  });
  it("counts a copied pair of adjacent content words from a dense GM source, one the party never saw as a pair", () => {
    expect(
      check("They never found the green lantern under the floorboards.")?.words,
    ).toEqual(["green lantern"]);
    expect(
      check("The bell metal is worth a fortune on the coast.")?.words,
    ).toEqual(["bell metal"]);
    // the party saw the pair: it does not count
    expect(check("The chapel bell rang at noon.")).toBeNull();
    // the party saw both words, but never together
    const apart = recapChecker(
      {
        terms: [],
        prose: DENSE,
        dense: DENSE,
        party: ["A key, green with age.", "The Lantern Inn."],
      },
      null,
    );
    expect(apart("They found a green lantern.")?.words).toEqual([
      "green lantern",
    ]);
    // GM notes and records are not dense: their pairs count only in a run
    const notes = recapChecker({ terms: [], prose: NOTES, party: PARTY }, null);
    expect(notes("They saw a green lantern in the dark.")).toBeNull();
    // the pair must be adjacent in the recap too
    expect(check("The lantern was green.")).toBeNull();
  });
  it("counts no single word of a dense source alone (property)", () => {
    const word = fc.stringMatching(/^[a-z]{1,16}$/);
    fc.assert(
      fc.property(fc.array(word, { minLength: 1, maxLength: 8 }), (ws) => {
        const c = recapChecker(
          {
            terms: [],
            prose: [ws.join(" ")],
            dense: [ws.join(" ")],
            party: [],
          },
          null,
        );
        for (const w of ws) expect(c(`${w}.`)).toBeNull();
      }),
    );
  });
});
