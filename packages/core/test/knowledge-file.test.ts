import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { sha256Hex } from "../src/hash.ts";
import {
  type Claim,
  claimId,
  MAX_CLAIMS_PER_HOLDER,
  MODES,
  nameStamp,
  parseKnowledge,
  serializeClaimLine,
  serializeKnowledge,
  tell,
  validateClaim,
  visibleClaims,
} from "../src/knowledge/knowledge.ts";
import { stripControl } from "../src/text.ts";
import type { Entity } from "../src/world.ts";
import { sceneAs } from "./helpers.ts";

const base: Claim = {
  id: "k_1",
  holder: "wren",
  about: { kind: "event", id: "ev-12" },
  mode: "observed",
  aware: true,
  state: "active",
  asserts: "The bell hangs in the mill loft.",
  source: { kind: "event", ref: "ev-12" },
  sourceRevision: 12,
  at: 12,
  time: 480,
  secret: false,
};

describe("knowledge file format", () => {
  it("writes one readable line per claim, defaults left out", () => {
    expect(serializeClaimLine(base)).toBe(
      "- The bell hangs in the mill loft. <!-- k:k_1 observed ev:12 t:480 -->",
    );
    const { asserts: _a, ...noWords } = base;
    expect(
      serializeClaimLine({
        ...noWords,
        about: { kind: "place", id: "old-mill" },
      }),
    ).toBe(
      "- Knows the place old-mill. <!-- k:k_1 observed ev:12 t:480 about:place:old-mill auto -->",
    );
    expect(
      serializeClaimLine({
        ...base,
        mode: "told",
        about: { kind: "name", id: "ide" },
        source: { kind: "character", ref: "hollis" },
        sourceRevision: 3,
        state: "distrusted",
        secret: true,
      }),
    ).toBe(
      "- The bell hangs in the mill loft. <!-- k:k_1 told ev:12 t:480 about:name:ide src:character:hollis rev:3 distrusted secret -->",
    );
    const file = serializeKnowledge("wren", [base]);
    expect(file).toBe(
      "# What wren knows\n<!-- bardo:knowledge v1 holder:wren -->\n\n- The bell hangs in the mill loft. <!-- k:k_1 observed ev:12 t:480 -->\n",
    );
    expect(parseKnowledge(file)).toEqual({
      ok: true,
      holder: "wren",
      claims: [base],
    });
  });
  // Review r5 P1: a name claim keeps the name it learned, as a stamp; old lines still read.
  it("keeps the stamp of the learned name on a name claim, and reads lines without one", () => {
    const named: Claim = {
      ...base,
      about: { kind: "name", id: "stranger" },
      named: nameStamp("Duchess Umbra"),
    };
    expect(nameStamp(" duchess UMBRA ")).toBe(nameStamp("Duchess Umbra"));
    expect(nameStamp("A Public Visitor")).not.toBe(nameStamp("Duchess Umbra"));
    const line = serializeClaimLine(named);
    expect(line).toBe(
      `- The bell hangs in the mill loft. <!-- k:k_1 observed ev:12 t:480 about:name:stranger nm:${nameStamp("Duchess Umbra")} -->`,
    );
    const file = serializeKnowledge("wren", [named]);
    expect(parseKnowledge(file)).toEqual({
      ok: true,
      holder: "wren",
      claims: [named],
    });
    const { named: _n, ...legacy } = named;
    expect(parseKnowledge(serializeKnowledge("wren", [legacy]))).toEqual({
      ok: true,
      holder: "wren",
      claims: [legacy],
    });
    // a stamp belongs on a name claim only, and is 16 hex
    expect(validateClaim({ ...base, named: nameStamp("x") })).toContain(
      "BAD_ABOUT",
    );
    expect(validateClaim({ ...named, named: "Duchess" })).toContain(
      "BAD_ABOUT",
    );
    expect(parseKnowledge(file.replace(/nm:[0-9a-f]+/, "nm:zz")).ok).toBe(
      false,
    );
    // telling passes the stamp on
    const told = tell(named, "tamsin", "ev-13", 13, "k_2");
    expect(told.ok && told.claim.named).toBe(nameStamp("Duchess Umbra"));
  });
  it("accepts a hand edit of a sentence and refuses broken lines", () => {
    const file = serializeKnowledge("wren", [base]).replace(
      "mill loft",
      "bell tower",
    );
    const p = parseKnowledge(file);
    expect(p.ok && p.claims[0]?.asserts).toBe(
      "The bell hangs in the bell tower.",
    );
    const bad = (line: string) =>
      parseKnowledge(`<!-- bardo:knowledge v1 holder:wren -->\n${line}\n`);
    expect(bad("- text <!-- k:a observed -->")).toEqual({
      ok: false,
      issues: ["BAD_CLAIM"],
    });
    expect(bad("- text <!-- k:a guessed ev:1 -->")).toEqual({
      ok: false,
      issues: ["BAD_CLAIM"],
    });
    expect(bad("- text <!-- k:a observed ev:1 t:1 t:2 -->")).toEqual({
      ok: false,
      issues: ["BAD_CLAIM"],
    });
    expect(
      bad("- text <!-- k:a observed ev:1 forgotten distrusted -->"),
    ).toEqual({
      ok: false,
      issues: ["BAD_CLAIM"],
    });
    expect(bad("- text <!-- k:a observed ev:1 unaware -->")).toEqual({
      ok: false,
      issues: ["BAD_CLAIM"],
    });
    expect(bad("loose prose")).toEqual({ ok: false, issues: ["UNKNOWN_LINE"] });
    expect(parseKnowledge("- a <!-- k:a observed ev:1 -->")).toEqual({
      ok: false,
      issues: ["BAD_HEADER", "UNKNOWN_LINE"],
    });
    const twice = serializeKnowledge("wren", [base, { ...base }]);
    expect(parseKnowledge(twice)).toEqual({
      ok: false,
      issues: ["DUPLICATE_ID"],
    });
    const many = serializeKnowledge(
      "wren",
      Array.from({ length: MAX_CLAIMS_PER_HOLDER + 1 }, (_, i) => ({
        ...base,
        id: `k${i}`,
        asserts: "x",
      })),
    );
    expect(parseKnowledge(many)).toEqual({
      ok: false,
      issues: ["TOO_MANY_CLAIMS"],
    });
    expect(parseKnowledge("x".repeat(48 * 1024 + 1))).toEqual({
      ok: false,
      issues: ["TOO_LARGE"],
    });
  });
  it("round-trips any valid claims (property)", () => {
    const name = fc.stringMatching(/^[A-Za-z0-9_.-]{1,12}$/);
    const sentence = fc
      .string({ minLength: 1, maxLength: 80 })
      .map((s) => s.trim())
      .filter(
        (s) =>
          s.length > 0 &&
          // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
          !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]|<!--|-->/.test(s),
      );
    const claim = fc
      .record({
        id: name,
        about: fc.oneof(
          fc.record({
            kind: fc.constantFrom("place", "link", "event", "name"),
            id: name,
          }),
          fc
            .tuple(name, name)
            .map(([a, b]) => ({ kind: "fact" as const, id: `${a}#${b}` })),
        ),
        mode: fc.constantFrom(...MODES),
        aware: fc.boolean(),
        state: fc.constantFrom("active", "distrusted", "forgotten"),
        asserts: fc.option(sentence, { nil: undefined }),
        source: fc.record({
          kind: fc.constantFrom(
            "event",
            "character",
            "file",
            "observation",
            "handout",
          ),
          ref: name,
        }),
        sourceRevision: fc.nat({ max: 10_000 }),
        at: fc.nat({ max: 10_000 }),
        time: fc.option(fc.nat({ max: 1_000_000 }), { nil: undefined }),
        secret: fc.boolean(),
        gmOnly: fc.boolean(),
      })
      .map((r) => {
        const { asserts, time, gmOnly, ...rest } = r;
        const c: Claim = {
          ...rest,
          holder: "wren",
          ...(r.aware && asserts !== undefined ? { asserts } : {}),
          ...(time !== undefined ? { time } : {}),
          ...(gmOnly ? { gmOnly: true } : {}),
        } as Claim;
        return c;
      })
      .filter((c) => validateClaim(c).length === 0);
    fc.assert(
      fc.property(
        fc.uniqueArray(claim, { selector: (c) => c.id, maxLength: 25 }),
        (claims) => {
          const text = serializeKnowledge("wren", claims);
          const parsed = parseKnowledge(text);
          expect(parsed.ok).toBe(true);
          if (!parsed.ok) return;
          const sorted = [...claims].sort(
            (a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
          );
          expect(parsed.claims).toEqual(sorted);
          expect(serializeKnowledge("wren", parsed.claims)).toBe(text);
        },
      ),
      { numRuns: 500 },
    );
  });

  // Review item 5: a claim the GM wrote under "## GM only" in a knowledge file is GM-only.
  it("keeps claims under a GM-only heading out of the holder's player view", () => {
    const file = [
      "# What wren knows",
      "<!-- bardo:knowledge v1 holder:wren -->",
      "",
      "- The inn is warm. <!-- k:k_pub observed ev:1 -->",
      "",
      "## GM only",
      "",
      "- SECRETMARK Wren is the lost heir. <!-- k:k_gm belief ev:1 -->",
      "- She knows Ide's name. <!-- k:k_name told ev:1 about:name:ide -->",
      "",
    ].join("\n");
    const k = parseKnowledge(file);
    expect(k.ok).toBe(true);
    if (!k.ok) return;
    const entity = (text: string): Entity => {
      const { header, body } = parseEntityFile(text);
      if (!header) throw new Error("no header");
      return { path: `${header.kind}/${header.id}.md`, header, body };
    };
    const entities = new Map<string, Entity>([
      ["inn", entity('---\nbardo: place\nid: inn\nname: "Inn"\n---\n')],
      [
        "wren",
        entity('---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\n---\n'),
      ],
      [
        "ide",
        entity(
          '---\nbardo: npc\nid: ide\nname: "Sister Ide"\nshown_as: "a pilgrim"\nat: inn\n---\n',
        ),
      ],
    ]);
    const view = sceneAs(
      {
        config: { ...defaultConfig("T"), party: ["wren"] },
        entities,
        claims: k.claims,
      },
      { kind: "character", id: "wren" },
    );
    const shown = JSON.stringify(view);
    expect(shown).toContain("The inn is warm.");
    expect(shown).not.toContain("SECRETMARK");
    expect(shown).not.toContain("Sister Ide"); // a GM-only name claim teaches nothing
    expect(
      visibleClaims(k.claims, { kind: "player", id: "wren" }).map(
        (v) => v.claim.id,
      ),
    ).toEqual(["k_pub"]);
    // the GM still sees them, a GM-only claim cannot be told, and a rewrite keeps the heading
    expect(
      visibleClaims(k.claims, { kind: "owner" }).map((v) => v.claim.id),
    ).toContain("k_gm");
    const gm = k.claims.find((c) => c.id === "k_gm") as Claim;
    expect(tell(gm, "tamsin", "ev-2", 2, "t_1").ok).toBe(false);
    const again = serializeKnowledge("wren", k.claims);
    const reparsed = parseKnowledge(again);
    expect(reparsed.ok && reparsed.claims).toEqual(k.claims);
    expect(again.indexOf("## GM only")).toBeLessThan(
      again.indexOf("SECRETMARK"),
    );
  });
});

describe("nameStamp", () => {
  it("stamps a name as its first SHA-256 hex digits, the same however often it is asked (property)", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 20 }), (name) => {
        const fresh = sha256Hex(
          stripControl(name).normalize("NFC").trim().toLowerCase(),
        ).slice(0, 16);
        expect(nameStamp(name)).toBe(fresh);
        expect(nameStamp(name)).toBe(fresh);
      }),
    );
  });
});

describe("claimId", () => {
  it("is the same for the same event, holder and topic, and differs when any of them does", () => {
    const a = { kind: "place" as const, id: "oakford" };
    const b = { kind: "place" as const, id: "mill" };
    expect(claimId("ev1", "pia", a)).toBe(claimId("ev1", "pia", a));
    expect(claimId("ev1", "pia", a)).toMatch(/^k_[0-9a-f]{24}$/);
    expect(claimId("ev1", "pia", a)).not.toBe(claimId("ev2", "pia", a));
    expect(claimId("ev1", "pia", a)).not.toBe(claimId("ev1", "tomas", a));
    expect(claimId("ev1", "pia", a)).not.toBe(claimId("ev1", "pia", b));
  });
});
