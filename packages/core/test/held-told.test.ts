// Review m10-fixes-4 P2-2: a time learn --condition told counts in a view only while it is that
// view's latest news of the condition. In a view of several viewers (the party's), one viewer's
// later news outlasts another's older told time, and that time's end is no news there.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { EventLine } from "../src/log/events.ts";
import { conditionBelief, heldHistory, knewBefore } from "../src/views/held.ts";

const PARTY = ["wren", "tamsin"] as const;
type Who = (typeof PARTY)[number];
type Step =
  | { readonly kind: "told"; readonly who: Who }
  | {
      readonly kind: "change";
      readonly by: readonly Who[];
      readonly held: boolean;
    }
  | { readonly kind: "end"; readonly who: Who };

const line = (
  seq: number,
  command: string,
  data: EventLine["data"],
): EventLine => ({
  v: 1,
  seq,
  id: `ev-${seq}`,
  ts: "",
  minute: 0,
  command,
  summary: "",
  data,
  files: [],
  rolls: [],
  undoes: null,
  undoable: true,
});
const eventOf = (s: Step, seq: number): EventLine =>
  s.kind === "told"
    ? line(seq, "learn", {
        who: s.who,
        condition: { holder: "hollis", name: "dazed", held: true },
      })
    : s.kind === "change"
      ? line(seq, "condition", {
          id: "hollis",
          name: "dazed",
          op: s.held ? "add" : "remove",
          had: !s.held,
          witnesses: [...s.by],
        })
      : line(seq, "time", {
          action: "advance",
          ended: [
            {
              holder: "hollis",
              condition: "dazed",
              witnesses: [s.who],
              told: true,
            },
          ],
        });

/** The rule, folded: the latest news of the view's viewers, where a told end counts only after that told. */
const model = (steps: readonly Step[], viewers: readonly Who[]) => {
  let held = false;
  let toldBy: Who[] = [];
  for (const s of steps) {
    if (s.kind === "told") {
      if (!viewers.includes(s.who)) continue;
      held = true;
      toldBy = [s.who];
    } else if (s.kind === "change") {
      if (!s.by.some((b) => viewers.includes(b))) continue;
      held = s.held;
      toldBy = [];
    } else {
      if (!viewers.includes(s.who) || !toldBy.includes(s.who)) continue;
      held = false;
      toldBy = [];
    }
  }
  return { held, told: toldBy };
};

const step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({
    kind: fc.constant("told" as const),
    who: fc.constantFrom(...PARTY),
  }),
  fc.record({
    kind: fc.constant("change" as const),
    by: fc.subarray([...PARTY], { minLength: 1 }),
    held: fc.boolean(),
  }),
  fc.record({
    kind: fc.constant("end" as const),
    who: fc.constantFrom(...PARTY),
  }),
);

describe("a told time counts in a view only while it is its latest news", () => {
  it("Tamsin told, then Wren a later time: the party keeps Wren's when Tamsin's ends", () => {
    const steps: Step[] = [
      { kind: "told", who: "tamsin" },
      { kind: "told", who: "wren" },
      { kind: "end", who: "tamsin" },
    ];
    const h = heldHistory(steps.map((s, i) => eventOf(s, i + 1)));
    expect(conditionBelief(h, "hollis", "dazed", PARTY, false)).toMatchObject({
      held: true,
      told: ["wren"],
    });
    expect(conditionBelief(h, "hollis", "dazed", ["tamsin"], false).held).toBe(
      false,
    );
    // just before the end, the party did not hear of Tamsin's told time running out
    expect(knewBefore(h, PARTY, 3)("hollis", "dazed", ["tamsin"])).toBe(false);
    expect(knewBefore(h, ["tamsin"], 3)("hollis", "dazed", ["tamsin"])).toBe(
      true,
    );
  });
  it("Tamsin told, then a change Wren saw: Tamsin's end is no news to the party", () => {
    const steps: Step[] = [
      { kind: "told", who: "tamsin" },
      { kind: "change", by: ["wren"], held: true },
      { kind: "end", who: "tamsin" },
    ];
    const h = heldHistory(steps.map((s, i) => eventOf(s, i + 1)));
    expect(conditionBelief(h, "hollis", "dazed", PARTY, false)).toMatchObject({
      held: true,
      current: true,
      told: [],
    });
  });
  it("matches the rule for any play, in the party's view and each character's (property)", () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 12 }), (steps) => {
        const h = heldHistory(steps.map((s, i) => eventOf(s, i + 1)));
        for (const viewers of [[...PARTY], ["wren"], ["tamsin"]] as Who[][]) {
          const b = conditionBelief(h, "hollis", "dazed", viewers, false);
          const m = model(steps, viewers);
          expect({ held: b.held, told: b.told }, viewers.join()).toEqual(m);
        }
      }),
    );
  });
});
