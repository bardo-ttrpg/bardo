// Ported from bardo_old apps/web/tests/unit/knowledge-views.test.ts. The retrieval and
// exploration views were not ported (they belonged to the hosted Storyteller), so the
// property now checks the one view the CLI uses: visibleClaims.
import { describe, expect, it } from "vitest";
import {
  type Claim,
  type Mode,
  validateClaim,
  visibleClaims,
} from "../src/knowledge/knowledge.ts";

const holders = ["pia", "tomas", "mira"];
const modes: Mode[] = [
  "observed",
  "told",
  "inferred",
  "belief",
  "rumor",
  "historical",
];
let seed = 5;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)] as T;

function randomClaims(): Claim[] {
  return Array.from({ length: 30 }, (_, i) => {
    const aware = rnd() < 0.85;
    const secret = rnd() < 0.3;
    return {
      id: `c${i}`,
      holder: pick(holders),
      about:
        rnd() < 0.5
          ? { kind: "place" as const, id: `p${Math.floor(rnd() * 6)}` }
          : {
              kind: "fact" as const,
              id: `s${Math.floor(rnd() * 3)}#k` as const,
            },
      mode: pick(modes),
      aware,
      state: pick(["active", "active", "distrusted", "forgotten"] as const),
      ...(aware ? { asserts: secret ? `SECRET-${i}` : `text-${i}` } : {}),
      source: { kind: "event" as const, ref: "ev1" },
      sourceRevision: 1,
      at: 1 + Math.floor(rnd() * 5),
      secret,
    };
  }).filter((c) => validateClaim(c).length === 0);
}

describe("derived views agree on visibility", () => {
  it("200 random record sets: no view shows a character another character's claims", () => {
    for (let n = 0; n < 200; n++) {
      const claims = randomClaims();
      for (const h of holders) {
        for (const kind of ["player", "npc"] as const) {
          const seen = visibleClaims(claims, { kind, id: h });
          for (const v of seen) {
            expect(v.claim.holder).toBe(h);
            expect(v.exposure).toBe("own");
            expect(v.claim.state).not.toBe("forgotten");
          }
          expect(seen.length).toBe(
            claims.filter((c) => c.holder === h && c.state !== "forgotten")
              .length,
          );
        }
      }
      expect(
        visibleClaims(claims, { kind: "narrator" }).every(
          (v) => v.exposure === "private",
        ),
      ).toBe(true);
      expect(visibleClaims(claims, { kind: "owner" }, true)).toHaveLength(
        claims.length,
      );
    }
  });
  it("two holders' contradictory beliefs about one topic both survive, unmerged", () => {
    const mk = (id: string, holder: string, text: string): Claim => ({
      id,
      holder,
      about: { kind: "fact", id: "mill#owner" },
      mode: "belief",
      aware: true,
      state: "active",
      asserts: text,
      source: { kind: "event", ref: "ev1" },
      sourceRevision: 1,
      at: 1,
      secret: false,
    });
    const claims = [
      mk("a", "pia", "Dunn owns the mill"),
      mk("b", "tomas", "the duke owns the mill"),
    ];
    expect(
      visibleClaims(claims, { kind: "player", id: "pia" }).map(
        (v) => v.claim.asserts,
      ),
    ).toEqual(["Dunn owns the mill"]);
    expect(
      visibleClaims(claims, { kind: "player", id: "tomas" }).map(
        (v) => v.claim.asserts,
      ),
    ).toEqual(["the duke owns the mill"]);
  });
});
