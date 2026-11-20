// Invariants of knowledge/knowledge.ts that used to live in comments (m5 no-comments).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type Claim,
  claimedStamp,
  forget,
  knowsName,
  MODES,
  misconceptions,
  nameStamp,
  tell,
  visibleClaims,
} from "../src/knowledge/knowledge.ts";

type Override = { [K in keyof Claim]?: Claim[K] | undefined };
const claim = (o: Override = {}): Claim =>
  ({
    id: "c1",
    holder: "mara",
    about: { kind: "fact", id: "mill#owner" },
    mode: "observed",
    aware: true,
    state: "active",
    asserts: "Dunn owns the mill",
    source: { kind: "event", ref: "ev-1" },
    sourceRevision: 1,
    at: 1,
    secret: false,
    ...o,
  }) as Claim;

describe("tell: the listener gets a new claim of their own", () => {
  it("never upgrades: hearsay stays hearsay, nothing is ever observed", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...MODES),
        fc.constantFrom("active", "distrusted"),
        (mode, state) => {
          const r = tell(claim({ mode, state }), "tomas", "ev-9", 9, "t1");
          if (!r.ok) return;
          expect(r.claim.mode).not.toBe("observed");
          const hearsay = ["rumor", "belief", "inferred"].includes(mode);
          expect(r.claim.mode).toBe(hearsay ? "rumor" : "told");
          expect(r.claim.state).toBe(state);
        },
      ),
    );
  });
  it("is a new claim held by the listener, sourced to the telling event, never secret", () => {
    const r = tell(claim(), "tomas", "ev-9", 9, "t1");
    expect(r).toMatchObject({
      ok: true,
      claim: {
        id: "t1",
        holder: "tomas",
        source: { kind: "event", ref: "ev-9" },
        at: 9,
        secret: false,
        aware: true,
      },
    });
    expect(r.ok && r.claim).not.toHaveProperty("gmOnly");
  });
  it("leaves the teller's record untouched", () => {
    const teller = Object.freeze(claim());
    const before = JSON.stringify(teller);
    tell(teller, "tomas", "ev-9", 9, "t1");
    expect(JSON.stringify(teller)).toBe(before);
  });
  it("refuses a secret or GM-only claim, a forgotten one, ignorance, and telling oneself", () => {
    const code = (c: Claim, to = "tomas") => {
      const r = tell(c, to, "ev-9", 9, "t1");
      return r.ok ? "OK" : r.code;
    };
    expect(code(claim({ secret: true }))).toBe("SECRET");
    expect(code(claim({ gmOnly: true }))).toBe("SECRET");
    expect(code(forget(claim()))).toBe("FORGOTTEN");
    expect(code(claim({ aware: false, asserts: undefined }))).toBe(
      "TELLER_DOES_NOT_KNOW",
    );
    expect(code(claim(), "mara")).toBe("SELF");
  });
});

describe("visibleClaims: claims are private to their holder", () => {
  const all = [
    claim({ id: "a", holder: "mara" }),
    claim({ id: "b", holder: "tomas" }),
    claim({ id: "g", holder: "mara", gmOnly: true }),
    forget(claim({ id: "f", holder: "mara" })),
  ];
  const ids = (v: ReturnType<typeof visibleClaims>) => v.map((x) => x.claim.id);
  it("a player or NPC sees only their own live claims, never a GM-only note", () => {
    for (const kind of ["player", "npc"] as const)
      expect(ids(visibleClaims(all, { kind, id: "mara" }))).toEqual(["a"]);
  });
  it("the narrator and the owner see GM-only notes; a forgotten claim only as history", () => {
    expect(ids(visibleClaims(all, { kind: "narrator" }))).toEqual([
      "a",
      "b",
      "g",
    ]);
    expect(ids(visibleClaims(all, { kind: "owner" }))).toEqual(["a", "b", "g"]);
    expect(ids(visibleClaims(all, { kind: "owner" }, true))).toEqual([
      "a",
      "b",
      "g",
      "f",
    ]);
  });
});

describe("misconceptions: where a claim differs from the established value", () => {
  const canon = (v: string | undefined) => () => v;
  it("lists a live, aware claim that asserts something else", () => {
    expect(
      misconceptions([claim()], canon("the duke owns the mill")),
    ).toHaveLength(1);
  });
  it("skips agreement, forgotten claims, ignorance, bare claims and unknown topics", () => {
    expect(misconceptions([claim()], canon("Dunn owns the mill"))).toEqual([]);
    expect(misconceptions([forget(claim())], canon("x"))).toEqual([]);
    expect(
      misconceptions([claim({ aware: false, asserts: undefined })], canon("x")),
    ).toEqual([]);
    expect(misconceptions([claim({ asserts: undefined })], canon("x"))).toEqual(
      [],
    );
    expect(misconceptions([claim()], canon(undefined))).toEqual([]);
  });
  it("is derived on demand: it never changes a claim", () => {
    const c = Object.freeze(claim());
    expect(misconceptions([c], canon("other"))[0]).toBe(c);
  });
});

describe("name claims unlock one name, never another identity", () => {
  const name = (o: Override = {}) =>
    claim({
      about: { kind: "name", id: "ide" },
      asserts: undefined,
      ...o,
    });
  it("a claim with a stamp unlocks exactly the name it learned", () => {
    const c = name({ named: nameStamp("Sister Ide") });
    expect(knowsName([c], "mara", "ide", "Sister Ide", "Mother Ide")).toBe(
      true,
    );
    expect(knowsName([c], "mara", "ide", "Mother Ide", "Mother Ide")).toBe(
      false,
    );
  });
  it("a claim without a stamp stands for the current name only, and for none once the entity is gone", () => {
    const c = name();
    expect(claimedStamp(c, "Mother Ide")).toBe(nameStamp("Mother Ide"));
    expect(claimedStamp(c, undefined)).toBeUndefined();
    expect(knowsName([c], "mara", "ide", "Mother Ide", "Mother Ide")).toBe(
      true,
    );
    expect(knowsName([c], "mara", "ide", "Sister Ide", "Mother Ide")).toBe(
      false,
    );
    expect(knowsName([c], "mara", "ide", "Mother Ide", undefined)).toBe(false);
  });
  it("another holder's, forgotten, unaware or GM-only claims unlock nothing", () => {
    const stamp = nameStamp("Sister Ide");
    const unlocks = (c: Claim) =>
      knowsName([c], "mara", "ide", "Sister Ide", "Sister Ide");
    expect(unlocks(name({ named: stamp }))).toBe(true);
    expect(unlocks(name({ named: stamp, holder: "tomas" }))).toBe(false);
    expect(unlocks(forget(name({ named: stamp })))).toBe(false);
    expect(unlocks(name({ named: stamp, aware: false }))).toBe(false);
    expect(unlocks(name({ named: stamp, gmOnly: true }))).toBe(false);
  });
});
