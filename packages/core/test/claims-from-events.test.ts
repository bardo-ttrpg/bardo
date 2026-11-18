// Ported from bardo_old apps/web/tests/unit/claims-from-events.test.ts (import paths rewritten;
// the determineAwareness cross-check was dropped with the awareness module).
import { describe, expect, it } from "vitest";
import {
  type CanonicalEvent,
  claimId,
  deriveClaims,
  type EventOperation,
  mergeClaims,
} from "../src/knowledge/claimsFromEvents.ts";
import { resolveTopics, validateClaim } from "../src/knowledge/knowledge.ts";

const ctx = {
  characters: new Set(["pia", "tomas", "mira"]),
  places: new Set(["oakford", "mill"]),
};
const ev = (
  operations: EventOperation[],
  over: Partial<CanonicalEvent> = {},
): CanonicalEvent => ({
  id: "ev1",
  revision: 12,
  operations,
  ...over,
});
const holders = (e: CanonicalEvent) =>
  deriveClaims(e, ctx)
    .claims.map((c) => c.holder)
    .sort();

describe("what an event teaches", () => {
  it("a move teaches only the mover, firsthand, nothing about anyone present", () => {
    const d = deriveClaims(
      ev([{ kind: "move", actor: "pia", destination: "oakford" }]),
      ctx,
    );
    expect(d.claims).toHaveLength(1);
    expect(d.claims[0]).toMatchObject({
      holder: "pia",
      about: { kind: "place", id: "oakford" },
      mode: "observed",
      aware: true,
      secret: false,
      at: 12,
      source: { kind: "event", ref: "ev1" },
    });
    expect(d.claims[0]!.asserts).toBeUndefined();
    expect(validateClaim(d.claims[0]!)).toEqual([]);
  });
  it("a move to something that is not a known place, or by a non-character, teaches nothing", () => {
    expect(
      deriveClaims(
        ev([{ kind: "move", actor: "pia", destination: "ghost" }]),
        ctx,
      ),
    ).toMatchObject({
      claims: [],
      skipped: [{ op: 0, reason: "NOT_A_PLACE" }],
    });
    expect(
      deriveClaims(
        ev([{ kind: "move", actor: "the-narrator", destination: "oakford" }]),
        ctx,
      ).claims,
    ).toEqual([]);
  });
  it("transfer teaches exactly its two parties; acquire and drop only the actor", () => {
    expect(
      holders(
        ev([
          { kind: "transfer", actor: "pia", item: "key", recipient: "tomas" },
        ]),
      ),
    ).toEqual(["pia", "tomas"]);
    expect(
      holders(
        ev([
          { kind: "acquire", actor: "pia", item: "key" },
          { kind: "drop", actor: "pia", item: "key" },
        ]),
      ),
    ).toEqual(["pia"]);
  });
  it("a world fact teaches nobody", () => {
    const d = deriveClaims(
      ev([{ kind: "fact", subject: "mill", key: "owner", value: "Dunn" }]),
      ctx,
    );
    expect(d.claims).toEqual([]);
    expect(d.skipped).toEqual([{ op: 0, reason: "FACT_TEACHES_NOBODY" }]);
  });
  it("an explicit awareness op teaches exactly that NPC, aware or explicitly unaware", () => {
    const topic = {
      kind: "fact" as const,
      subject: "mill",
      key: "owner",
      revision: 5,
    };
    const d = deriveClaims(
      ev([
        { kind: "awareness", npc: "tomas", topic, state: "aware" },
        { kind: "awareness", npc: "mira", topic, state: "unaware" },
      ]),
      ctx,
    );
    expect(
      d.claims.map((c) => [c.holder, c.aware, c.sourceRevision, c.about.id]),
    ).toEqual([
      ["tomas", true, 5, "mill#owner"],
      ["mira", false, 5, "mill#owner"],
    ]);
  });
  it("a turn topic is not representable and is reported, not guessed", () => {
    const d = deriveClaims(
      ev([
        {
          kind: "awareness",
          npc: "tomas",
          topic: { kind: "turn", resultId: "r1" },
          state: "aware",
        },
      ]),
      ctx,
    );
    expect(d).toMatchObject({
      claims: [],
      skipped: [{ op: 0, reason: "TOPIC_UNSUPPORTED" }],
    });
  });
  it("a GM-only event teaches nobody, whatever its operations", () => {
    const d = deriveClaims(
      ev(
        [
          { kind: "move", actor: "pia", destination: "oakford" },
          {
            kind: "awareness",
            npc: "tomas",
            topic: { kind: "event", eventId: "x" },
            state: "aware",
          },
        ],
        { visibility: "gm" },
      ),
      ctx,
    );
    expect(d.claims).toEqual([]);
    expect(d.skipped.every((s) => s.reason === "GM_ONLY_EVENT")).toBe(true);
  });
  it("malformed events are refused whole", () => {
    expect(deriveClaims(ev([], { id: "bad id" }), ctx).skipped).toEqual([
      { op: -1, reason: "INVALID_EVENT" },
    ]);
    expect(deriveClaims(ev([], { revision: -1 }), ctx).claims).toEqual([]);
  });
});

describe("determinism and replay", () => {
  const e = ev([
    { kind: "move", actor: "pia", destination: "oakford" },
    { kind: "transfer", actor: "pia", item: "k", recipient: "tomas" },
  ]);
  it("same event, same claims and ids; ids differ per event, holder and topic", () => {
    expect(deriveClaims(e, ctx)).toEqual(deriveClaims(e, ctx));
    const a = { kind: "place" as const, id: "oakford" };
    expect(claimId("ev1", "pia", a)).not.toBe(claimId("ev2", "pia", a));
    expect(claimId("ev1", "pia", a)).not.toBe(claimId("ev1", "tomas", a));
  });
  it("merging is idempotent and never changes an existing claim", () => {
    const first = deriveClaims(e, ctx).claims;
    const edited = first.map((c, i) =>
      i === 0 ? { ...c, state: "forgotten" as const } : c,
    );
    const merged = mergeClaims(edited, first);
    expect(merged).toEqual(edited); // the forgotten state survives a replay of the same event
    expect(mergeClaims(mergeClaims([], first), first)).toEqual(first);
  });
  it("duplicate operations in one event do not stack claims", () => {
    const d = deriveClaims(
      ev([
        { kind: "move", actor: "pia", destination: "oakford" },
        { kind: "move", actor: "pia", destination: "oakford" },
      ]),
      ctx,
    );
    expect(d.claims).toHaveLength(1);
  });
});

describe("property: events never teach anyone they do not name", () => {
  it("500 random events: holders are a subset of named characters; none is secret; none has content", () => {
    let seed = 3;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const names = ["pia", "tomas", "mira", "stranger", "narrator"];
    const pick = () => names[Math.floor(rnd() * names.length)]!;
    for (let i = 0; i < 500; i++) {
      const ops: EventOperation[] = Array.from(
        { length: 1 + Math.floor(rnd() * 5) },
        () => {
          const r = rnd();
          if (r < 0.25)
            return {
              kind: "move",
              actor: pick(),
              destination: rnd() < 0.5 ? "oakford" : "nowhere",
            };
          if (r < 0.45)
            return {
              kind: "transfer",
              actor: pick(),
              item: "i",
              recipient: pick(),
            };
          if (r < 0.6)
            return { kind: "fact", subject: "s", key: "k", value: 1 };
          if (r < 0.8)
            return {
              kind: "awareness",
              npc: pick(),
              topic: { kind: "fact", subject: "s", key: "k", revision: 1 },
              state: rnd() < 0.5 ? "aware" : "unaware",
            };
          return { kind: "acquire", actor: pick(), item: "i" };
        },
      );
      const named = new Set<string>();
      for (const o of ops)
        for (const k of ["actor", "npc", "recipient"] as const)
          if (k in o) named.add((o as unknown as Record<string, string>)[k]!);
      const gm = rnd() < 0.2;
      const d = deriveClaims(
        ev(ops, { visibility: gm ? "gm" : "player", id: `e${i}` }),
        ctx,
      );
      if (gm) expect(d.claims).toEqual([]);
      for (const c of d.claims) {
        expect(named.has(c.holder)).toBe(true);
        expect(ctx.characters.has(c.holder)).toBe(true);
        expect(c.secret).toBe(false);
        expect(c.asserts).toBeUndefined();
        expect(validateClaim(c)).toEqual([]);
      }
    }
  });
});

describe("replayed history", () => {
  // The old awareness judgment (decisions/awareness.ts) was not ported; what remains is that
  // replayed claims resolve to one effective topic.
  it("resolves to one effective topic per place", () => {
    const cs = deriveClaims(
      ev([{ kind: "move", actor: "pia", destination: "oakford" }]),
      ctx,
    ).claims;
    expect(resolveTopics(cs, {})).toHaveLength(1);
  });
});
