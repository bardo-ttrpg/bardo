// The recap leak check's method (commands/recap.ts): GM fact values count whole, GM prose only
// through rare words and copied three-word runs, and nothing the party may see, nor a common
// word, ever counts.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { RARE_LETTERS, recapChecker } from "../src/commands/recap.ts";

// The shipped example's GM notes, as the review found them refusing ordinary prose.
const NOTES = [
  "The thief's cart crossed here at dawn; one wheel left a deep rut in the far bank.",
  "The cellar door is barred from the inside. Behind it, wrapped in sacking, lies the bronze clapper of the chapel bell.",
  "Fresh footprints lead from the loft ladder to the brook: someone hid here last night.",
  "She took the bell's clapper so the bell could not ring the alarm.",
];
const PARTY = [
  "A low, warm common room. Lanterns of every size hang from the beams, and the floorboards creak by the cellar door.",
  "Find out why the chapel bell of Millbrook has gone silent, and ring it again.",
];

describe("recapChecker", () => {
  const check = recapChecker(
    {
      terms: ["treacherous", "yes", "occupied"],
      prose: [...NOTES, "Vask plans to poison the well with nightshade."],
      party: PARTY,
    },
    null,
  );
  it("lets ordinary prose through, whatever words the GM's notes share with it", () => {
    for (const recap of [
      "Someone had told them the bell went quiet a week ago.",
      "The party crossed the ford at first light.",
      "They walked to the old mill and climbed the ladder to the loft.",
      "Tamsin wrapped her hands against the cold and hummed by the fire.",
      "Wren swore to find the thief who silenced the bell.",
      "Tamsin noticed the cellar door was barred.",
      "Yes, they said, the bell will ring again.",
    ])
      expect(check(recap), recap).toBeNull();
  });
  it("names a GM fact value, a rare GM word and a run copied from GM prose", () => {
    expect(check("Vask turned out to be treacherous.")?.words).toEqual([
      "treacherous",
    ]);
    expect(check("The well smelled of nightshade.")?.words).toEqual([
      "nightshade",
    ]);
    expect(check("The old mill was occupied")?.words).toEqual(["occupied"]);
    expect(
      check("Behind the door, wrapped in sacking, they hid.")?.words,
    ).toEqual(["wrapped in sacking"]);
    // look-alike letters are read as the letters they look like
    expect(check("The well smelled of nіghtshade.")?.words).toEqual([
      "nightshade",
    ]);
  });
  it("never counts a word or run the party may see", () => {
    const seen = recapChecker(
      {
        terms: ["treacherous"],
        prose: ["Vask plans to poison the well with nightshade."],
        party: [
          "Hollis says Vask is treacherous; nightshade grows by the well.",
        ],
      },
      null,
    );
    expect(seen("Vask is treacherous, and nightshade grows there.")).toBeNull();
  });
  it("counts no common or short word on its own (property)", () => {
    const word = fc.stringMatching(
      new RegExp(`^[a-z]{1,${RARE_LETTERS - 1}}$`),
    );
    fc.assert(
      fc.property(fc.array(word, { minLength: 1, maxLength: 6 }), (ws) => {
        const c = recapChecker(
          { terms: [], prose: [ws.join(" ")], party: [] },
          null,
        );
        // single short words never count: only a run of three, two of them content words
        for (const w of ws) expect(c(`They saw ${w} there.`)).toBeNull();
      }),
    );
  });
});
