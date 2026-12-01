import { describe, expect, it } from "vitest";
import { playerClaimOrder } from "../src/commands/scene.ts";
import type { Claim } from "../src/knowledge/knowledge.ts";

const claim = (id: string, about: string): { claim: Claim } => ({
  claim: {
    id,
    holder: "wren",
    about: { kind: "event", id: about },
    mode: "observed",
    aware: true,
    state: "active",
    source: { kind: "event", ref: "ev-1" },
    sourceRevision: 1,
    at: 5,
    secret: false,
  } as Claim,
});

describe("a player view's claim order", () => {
  it("ties at the same moment order by what they are about, never by id or input order", () => {
    const a = claim("k_ffff", "c1.t1");
    const b = claim("k_0000", "c2.t1");
    const c = claim("k_8888", "c2.t2");
    const order = (l: { claim: Claim }[]) =>
      playerClaimOrder(l, true).map((x) => x.claim.about.id);
    expect(order([a, b, c])).toEqual(["c1.t1", "c2.t1", "c2.t2"]);
    expect(order([c, b, a])).toEqual(["c1.t1", "c2.t1", "c2.t2"]);
    expect(order([b, c, a])).toEqual(["c1.t1", "c2.t1", "c2.t2"]);
  });
});
