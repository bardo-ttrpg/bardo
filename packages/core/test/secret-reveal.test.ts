// A character learns a secret (playtest 2026-11-21: an NPC confided "the cellar key", but every
// player view kept showing [hidden], so the agent could only leak it in its own narration).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { decideLearn, type LearnInput } from "../src/commands/learn.ts";
import type { Plan } from "../src/commands/plan.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal } from "../src/errors.ts";
import {
  type Claim,
  forget,
  parseKnowledge,
  serializeKnowledge,
} from "../src/knowledge/knowledge.ts";
import { HIDDEN, makeLens, protectedOf } from "../src/views/lens.ts";
import type { CommitContext, Entity, Knowledge } from "../src/world.ts";
import { written } from "./helpers.ts";

const entity = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error("no header");
  return { path: `npcs/${header.id}.md`, header, body };
};
const WREN = '---\nbardo: character\nid: wren\nname: "Wren"\n---\n';
const TAMSIN = '---\nbardo: character\nid: tamsin\nname: "Tamsin"\n---\n';
const IDE = (key = "the cellar key") =>
  `---\nbardo: npc\nid: sister-ide\nname: "Sister Ide"\nshown_as: "a hooded pilgrim"\nsecret:\n  carries: "${key}"\n  vow: "the silent order"\n---\n`;
const HOLLIS =
  '---\nbardo: npc\nid: hollis\nname: "Hollis"\nsecret:\n  hides: "the cellar key"\n---\n';
const entities = (...texts: string[]) =>
  new Map(texts.map((t) => [entity(t).header.id, entity(t)] as const));
const config = { ...defaultConfig("T"), party: ["wren", "tamsin"] };
const ctx = (seq: number): CommitContext => ({
  seq,
  ts: "2026-11-21T10:00:00.000Z",
  today: "2026-11-21",
  minute: 0,
});
const empty = (holder: string): Knowledge => ({
  path: `knowledge/${holder}.md`,
  holder,
  text: null,
  claims: [],
});
const input = (over: Partial<LearnInput>): LearnInput => ({
  who: "wren",
  fact: "Sister Ide carries the cellar key.",
  from: null,
  name: null,
  forget: null,
  secret: null,
  ...over,
});
const ok = (r: ReturnType<typeof decideLearn>): Plan => {
  if (isRefusal(r) || "noop" in r) throw new Error(JSON.stringify(r));
  return r;
};
const claimsOf = (p: Plan): Claim[] => {
  const k = parseKnowledge(written(p.changes[0]));
  if (!k.ok) throw new Error(k.issues.join());
  return k.claims;
};
const learnSecret = (
  w: Map<string, Entity>,
  over: Partial<LearnInput> = {},
): Claim[] =>
  claimsOf(
    ok(
      decideLearn(
        input({ secret: "sister-ide:carries", ...over }),
        { entities: w, knowledge: empty(over.who ?? "wren") },
        ctx(20),
      ),
    ),
  );
const RECORD =
  "Sister Ide showed the cellar key on the cord at her neck and kept the silent order to herself.";

describe("learn --secret: a character learns one secret value", () => {
  const w = entities(WREN, TAMSIN, IDE());
  it("lifts that value for the learner and the party, and nothing else", () => {
    const claims = learnSecret(w);
    const party = makeLens({ kind: "party" }, { config, entities: w, claims });
    const wren = makeLens(
      { kind: "character", id: "wren" },
      { config, entities: w, claims },
    );
    const tamsin = makeLens(
      { kind: "character", id: "tamsin" },
      { config, entities: w, claims: [] },
    );
    for (const l of [party, wren])
      expect(l.redact(RECORD)).toBe(
        `a hooded pilgrim showed the cellar key on the cord at her neck and kept ${HIDDEN} to herself.`,
      );
    expect(tamsin.redact(RECORD)).not.toMatch(/cellar key/);
  });

  it("hides the value again once it changes, or the claim is forgotten", () => {
    const claims = learnSecret(w);
    const changed = entities(WREN, TAMSIN, IDE("the chapel key"));
    const lens = (e: Map<string, Entity>, c: Claim[]) =>
      makeLens({ kind: "party" }, { config, entities: e, claims: c });
    const retired = [protectedOf(entity(IDE()).header)].flatMap((p) =>
      p ? [p] : [],
    );
    const after = makeLens(
      { kind: "party" },
      { config, entities: changed, claims, retired },
    );
    expect(after.redact("the cellar key, the chapel key")).toBe(
      `${HIDDEN}, ${HIDDEN}`,
    );
    expect(lens(w, claims.map(forget)).redact("the cellar key")).toBe(HIDDEN);
  });

  it("keeps a value hidden while another entity's secret holds it too", () => {
    const both = entities(WREN, TAMSIN, IDE(), HOLLIS);
    const claims = learnSecret(both);
    const party = makeLens(
      { kind: "party" },
      { config, entities: both, claims },
    );
    expect(party.redact("the cellar key")).toBe(HIDDEN);
  });

  it("never lifts for a GM-only claim, and the GM view is unchanged", () => {
    const claims = learnSecret(w).map((c) => ({ ...c, gmOnly: true as const }));
    expect(
      makeLens({ kind: "party" }, { config, entities: w, claims }).redact(
        "the cellar key",
      ),
    ).toBe(HIDDEN);
    expect(
      makeLens({ kind: "gm" }, { config, entities: w, claims: [] }).redact(
        RECORD,
      ),
    ).toBe(RECORD);
  });

  it("stores the secret and a stamp of its value, never the value itself", () => {
    const p = ok(
      decideLearn(
        input({ secret: "sister-ide:carries" }),
        { entities: w, knowledge: empty("wren") },
        ctx(20),
      ),
    );
    const text = written(p.changes[0]);
    expect(text).toMatch(/about:fact:sister-ide#carries sv:[0-9a-f]{16}/);
    expect(text.replace("Sister Ide carries the cellar key.", "")).not.toMatch(
      /cellar/,
    );
    const claims = claimsOf(p);
    expect(serializeKnowledge("wren", claims)).toBe(text);
  });

  it("refuses an unknown entity, an unknown key, --name with --secret, and a bad shape", () => {
    const code = (over: Partial<LearnInput>) => {
      const r = decideLearn(
        input(over),
        { entities: w, knowledge: empty("wren") },
        ctx(20),
      );
      return isRefusal(r) ? r.code : "ok";
    };
    expect(code({ secret: "nobody:carries" })).toBe("UNKNOWN_ENTITY");
    expect(code({ secret: "sister-ide:purse" })).toBe("UNKNOWN_SECRET");
    expect(code({ secret: "sister-ide" })).toBe("USAGE");
    expect(code({ secret: "sister-ide:carries", name: "sister-ide" })).toBe(
      "USAGE",
    );
    expect(code({ secret: "sister-ide:carries", fact: null })).toBe("USAGE");
  });

  it("is a no-op when the learner already holds that secret", () => {
    const claims = learnSecret(w);
    const r = decideLearn(
      input({ secret: "sister-ide:carries" }),
      {
        entities: w,
        knowledge: { ...empty("wren"), claims },
      },
      ctx(21),
    );
    expect("noop" in r).toBe(true);
  });

  it("a party view never shows a secret no viewer has learned (property)", () => {
    const both = entities(WREN, TAMSIN, IDE(), HOLLIS);
    const all = [
      ...learnSecret(both),
      ...learnSecret(both, { who: "tamsin", secret: "sister-ide:vow" }),
      ...learnSecret(both, { who: "wren", secret: "hollis:hides" }),
    ];
    fc.assert(
      fc.property(
        fc.subarray(all),
        fc.constantFrom("party", "wren", "tamsin"),
        (claims, who) => {
          const spec =
            who === "party"
              ? ({ kind: "party" } as const)
              : ({ kind: "character", id: who } as const);
          const viewers = who === "party" ? ["wren", "tamsin"] : [who];
          const out = makeLens(spec, { config, entities: both, claims }).redact(
            RECORD,
          );
          const knownBy = (fact: string) =>
            claims.some(
              (c) => viewers.includes(c.holder) && c.about.id === fact,
            );
          if (!knownBy("sister-ide#vow"))
            expect(out).not.toMatch(/silent order/);
          if (!(knownBy("sister-ide#carries") && knownBy("hollis#hides")))
            expect(out).not.toMatch(/cellar key/);
          else expect(out).toMatch(/cellar key/);
        },
      ),
    );
  });
});

describe("learn --secret warns when the value stays hidden (review m5-reveal F2)", () => {
  const warned = (
    w: Map<string, Entity>,
    over: Partial<LearnInput>,
    retired: Parameters<typeof makeLens>[1]["retired"] = [],
  ) => {
    const r = decideLearn(
      input({ secret: "sister-ide:carries", ...over }),
      {
        entities: w,
        knowledge: empty(over.who ?? "wren"),
        view: { config, entities: w, retired: retired ?? [] },
      },
      ctx(20),
    );
    return ok(r).warnings.map((x) => x.code);
  };
  it("says nothing when the party now sees it", () => {
    expect(warned(entities(WREN, TAMSIN, IDE()), {})).toEqual([]);
  });
  it("warns when another entity, current or retired, keeps the same value secret", () => {
    expect(warned(entities(WREN, TAMSIN, IDE(), HOLLIS), {})).toEqual([
      "SECRET_STILL_HIDDEN",
    ]);
    const gone = protectedOf(entity(HOLLIS).header);
    expect(
      warned(entities(WREN, TAMSIN, IDE()), {}, gone ? [gone] : []),
    ).toEqual(["SECRET_STILL_HIDDEN"]);
  });
  it("warns for a value Bardo cannot search for", () => {
    const flag = IDE().replace('vow: "the silent order"', "mark: true");
    expect(
      warned(entities(WREN, TAMSIN, flag), { secret: "sister-ide:mark" }),
    ).toEqual(["SECRET_STILL_HIDDEN"]);
  });
  // a number is never hidden by its value, so once learned it already shows (PR #80 review)
  it("says nothing for a number", () => {
    const n = IDE().replace('vow: "the silent order"', "mark: 7");
    expect(
      warned(entities(WREN, TAMSIN, n), { secret: "sister-ide:mark" }),
    ).toEqual([]);
  });
  it("says nothing for a learner outside the party: no player view changes", () => {
    const w = entities(WREN, TAMSIN, IDE(), HOLLIS);
    const r = decideLearn(
      input({ who: "hollis", secret: "sister-ide:carries" }),
      {
        entities: w,
        knowledge: empty("hollis"),
        view: { config, entities: w, retired: [] },
      },
      ctx(20),
    );
    expect(ok(r).warnings).toEqual([]);
  });
});
