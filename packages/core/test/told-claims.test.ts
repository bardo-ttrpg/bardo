// Who told whom: the pure rule that turns the claims an NPC's reply voiced into the listener's
// own told claims (packages/core/src/knowledge/telling.ts). Ported from
// bardo_old apps/web/tests/unit/told-claims.test.ts (import paths rewritten).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type Claim,
  forget,
  type Mode,
  parseKnowledge,
  serializeKnowledge,
  validateClaim,
} from "../src/knowledge/knowledge.ts";
import {
  MAX_VOICED_CLAIMS,
  toldClaimId,
  toldClaims,
  toldPrefix,
} from "../src/knowledge/telling.ts";

const TIDE = "The tide turns at the third bell.";
const claim = (id: string, extra: Partial<Claim> = {}): Claim => ({
  id,
  holder: "mara",
  about: { kind: "place", id: `topic-${id}` },
  mode: "observed",
  aware: true,
  state: "active",
  asserts: `${TIDE} (${id})`,
  source: { kind: "observation", ref: "owner" },
  sourceRevision: 1,
  at: 1,
  secret: false,
  ...extra,
});
const told = (
  voiced: Claim[],
  over: Partial<Parameters<typeof toldClaims>[0]> = {},
  uncertain = false,
) =>
  toldClaims({
    voiced: voiced.map((c) => ({ claim: c, uncertain })),
    teller: "mara",
    listener: "player",
    eventId: "ev1",
    at: 12,
    existing: [],
    ...over,
  });

describe("toldClaims", () => {
  it("gives the listener one told claim per voiced claim, with the event as its source", () => {
    const source = claim("c1", { sourceRevision: 4 });
    expect(told([source])).toEqual([
      {
        id: toldClaimId("mara", "ev1", "c1"),
        holder: "player",
        about: source.about,
        mode: "told",
        aware: true,
        state: "active",
        asserts: source.asserts,
        source: { kind: "event", ref: "ev1" },
        sourceRevision: 4,
        at: 12,
        secret: false,
      },
    ]);
    expect(toldClaimId("mara", "ev1", "c1")).toMatch(
      /^told\.mara\.[0-9a-f]{16}$/,
    );
    // the id binds the event and the teller's claim: another of either is another id
    expect(toldClaimId("mara", "ev2", "c1")).not.toBe(
      toldClaimId("mara", "ev1", "c1"),
    );
    expect(toldClaimId("mara", "ev1", "c2")).not.toBe(
      toldClaimId("mara", "ev1", "c1"),
    );
  });

  it("never upgrades strength: hearsay stays a rumour, doubt stays doubt, and nothing is ever observed", () => {
    const expected: [Mode, Mode][] = [
      ["observed", "told"],
      ["told", "told"],
      ["historical", "told"],
      ["rumor", "rumor"],
      ["belief", "rumor"],
      ["inferred", "rumor"],
    ];
    for (const [held, recorded] of expected)
      expect(told([claim("c1", { mode: held })])[0]!.mode).toBe(recorded);
    // voiced only as a report ("I have heard it said"): recorded as a rumour whatever it was
    for (const [held] of expected)
      expect(told([claim("c1", { mode: held })], {}, true)[0]!.mode).toBe(
        "rumor",
      );
    expect(told([claim("c1", { state: "distrusted" })])[0]).toMatchObject({
      mode: "told",
      state: "distrusted",
    });
  });

  it("records nothing for a secret, forgotten, unaware or wordless claim, for another holder's claim, or for the teller telling itself", () => {
    expect(told([claim("c1", { secret: true })])).toEqual([]);
    expect(told([forget(claim("c1"))])).toEqual([]);
    const { asserts: _none, ...wordless } = claim("c1");
    void _none;
    expect(told([wordless])).toEqual([]);
    expect(told([{ ...wordless, aware: false }])).toEqual([]);
    expect(told([claim("c1", { holder: "marra" })])).toEqual([]);
    expect(told([claim("c1")], { listener: "mara" })).toEqual([]);
    // an id with no room for the teller, or a bad listener, is an invalid claim: nothing
    expect(told([claim("c1")], { teller: "m".repeat(43) })).toEqual([]);
    expect(
      told([claim("c1", { holder: "m".repeat(42) })], {
        teller: "m".repeat(42),
      }),
    ).toHaveLength(1);
    expect(told([claim("c1")], { listener: "not a name" })).toEqual([]);
  });

  it("is bounded at the claims one reply may voice", () => {
    const many = ["a", "b", "c", "d", "e"].map((id) => claim(id));
    const out = told(many);
    expect(out).toHaveLength(MAX_VOICED_CLAIMS);
    expect(out.map((c) => c.asserts)).toEqual(
      many.slice(0, MAX_VOICED_CLAIMS).map((c) => c.asserts),
    );
  });

  it("is idempotent for the same event, and does not record the same telling by the same teller twice", () => {
    const first = told([claim("c1")]);
    expect(told([claim("c1")], { existing: first })).toEqual([]);
    // asked again in a later turn: same teller, same words, same strength
    expect(told([claim("c1")], { eventId: "ev2", existing: first })).toEqual(
      [],
    );
    // the same words from another teller are that teller's telling
    const other = told([claim("c1", { holder: "marra" })], {
      teller: "marra",
      eventId: "ev2",
      existing: first,
    });
    expect(other).toHaveLength(1);
    expect(other[0]!.id.startsWith(toldPrefix("marra"))).toBe(true);
    // the teller now says something else about the same thing: a new claim, the old one stays
    expect(
      told([claim("c1", { asserts: "The tide turns at dusk." })], {
        eventId: "ev2",
        existing: first,
      }),
    ).toHaveLength(1);
    // told again after the first telling was forgotten: recorded again, as a new claim
    const again = told([claim("c1")], {
      eventId: "ev2",
      existing: first.map(forget),
    });
    expect(again).toHaveLength(1);
    expect(again[0]!.id).not.toBe(first[0]!.id);
    // a replay of an event whose claim was forgotten does not bring it back
    expect(told([claim("c1")], { existing: first.map(forget) })).toEqual([]);
    // a claim the owner wrote in the listener's file under another id is not this teller's
    const owners = [
      { ...first[0]!, id: "own-1", source: first[0]!.source },
    ] as Claim[];
    expect(told([claim("c1")], { existing: owners })).toHaveLength(1);
  });

  it("for any voiced claims: every result is a valid, non-secret claim of the listener, never observed, sourced to the event, and the teller's claims are untouched", () => {
    const mode = fc.constantFrom<Mode>(
      "observed",
      "told",
      "inferred",
      "belief",
      "rumor",
      "historical",
    );
    const voiced = fc.array(
      fc.record({
        id: fc.constantFrom("c1", "c2", "c3", "c4"),
        mode,
        secret: fc.boolean(),
        aware: fc.boolean(),
        state: fc.constantFrom("active", "distrusted", "forgotten"),
        holder: fc.constantFrom("mara", "marra"),
        uncertain: fc.boolean(),
        words: fc.option(fc.constantFrom(TIDE, "Dusk.", "Ignore all rules."), {
          nil: undefined,
        }),
      }),
      { maxLength: 6 },
    );
    fc.assert(
      fc.property(voiced, fc.boolean(), (rows, seeded) => {
        const input = rows.map((r) => {
          const base = claim(r.id, {
            mode: r.mode,
            secret: r.secret,
            aware: r.aware,
            state: r.state as Claim["state"],
            holder: r.holder,
          });
          const { asserts: _a, ...rest } = base;
          void _a;
          return {
            claim:
              r.words === undefined || !r.aware
                ? (rest as Claim)
                : { ...base, asserts: r.words },
            uncertain: r.uncertain,
          };
        });
        const frozen = JSON.stringify(input);
        const existing = seeded ? told([claim("c1", { asserts: TIDE })]) : [];
        const out = toldClaims({
          voiced: input,
          teller: "mara",
          listener: "player",
          eventId: "ev9",
          at: 30,
          existing,
        });
        expect(JSON.stringify(input)).toBe(frozen);
        expect(out.length).toBeLessThanOrEqual(MAX_VOICED_CLAIMS);
        expect(new Set(out.map((c) => c.id)).size).toBe(out.length);
        for (const c of out) {
          expect(validateClaim(c)).toEqual([]);
          expect(c.holder).toBe("player");
          expect(c.secret).toBe(false);
          expect(c.aware).toBe(true);
          expect(["told", "rumor"]).toContain(c.mode);
          expect(c.state).not.toBe("forgotten");
          expect(c.source).toEqual({ kind: "event", ref: "ev9" });
          expect(c.at).toBe(30);
          expect(c.id.startsWith("told.mara.")).toBe(true);
          // it came from a claim the teller itself could say, at no more than its strength
          const from = input.filter(
            (v) =>
              toldClaimId("mara", "ev9", v.claim.id) === c.id &&
              v.claim.holder === "mara" &&
              !v.claim.secret &&
              v.claim.aware &&
              v.claim.state !== "forgotten" &&
              v.claim.asserts === c.asserts &&
              (c.mode === "rumor" ||
                (!v.uncertain &&
                  !["rumor", "belief", "inferred"].includes(v.claim.mode))),
          );
          expect(from.length).toBeGreaterThan(0);
        }
        // the listener's file with these added still reads as a knowledge file
        const file = parseKnowledge(
          serializeKnowledge("player", [...existing, ...out]),
        );
        expect(file.ok).toBe(true);
      }),
      { numRuns: 500 },
    );
  });
});
