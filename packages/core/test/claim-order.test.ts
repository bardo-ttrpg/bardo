import { describe, expect, it } from "vitest";
import { playerClaimOrder } from "../src/commands/scene.ts";
import {
  type Claim,
  perceivedClaimOrder,
  visibleClaims,
} from "../src/knowledge/knowledge.ts";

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

  it("never by the event's number: twins whose hidden event shifts it list the same order (NI40 seed -1529414676)", () => {
    const at = (n: number, about: string, text: string) => ({
      claim: {
        ...claim(`k_${n}${about}`, `ev-${n}.${about}`).claim,
        at: n,
        time: 1,
        asserts: text,
      } as Claim,
    });
    const twin = (n: number) =>
      visibleClaims(
        [
          at(n, "c2.t1", "The bell tolls again."),
          at(n, "c1", "The bell tolls."),
        ].map((x) => x.claim),
        { kind: "player", id: "wren" },
      ).map((x) => x.claim.asserts);
    expect(twin(5)).toEqual(twin(6));
    expect(twin(9)).toEqual(twin(10));
    // an occurrence's key without its event's number orders ties of one text
    expect(
      [at(9, "c1", "x"), at(10, "c2", "x")]
        .sort((x, y) => perceivedClaimOrder(y.claim, x.claim))
        .map((x) => x.claim.about.id),
    ).toEqual(["ev-10.c2", "ev-9.c1"]);
  });
});
