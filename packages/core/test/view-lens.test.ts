// The one lens builder (views/viewLens.ts): who views, with which knowledge and protections,
// and which views are refused.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal } from "../src/errors.ts";
import type { Claim } from "../src/knowledge/knowledge.ts";
import type { EventLine } from "../src/log/events.ts";
import { makeLens, type ViewSpec } from "../src/views/lens.ts";
import {
  type LensSource,
  lensFor,
  lensViewers,
  retiredOf,
  tolerantEntities,
} from "../src/views/viewLens.ts";
import type { Entity } from "../src/world.ts";

const FILES = [
  '---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\n---\n',
  '---\nbardo: character\nid: loner\nname: "Loner"\nat: inn\n---\n',
  '---\nbardo: npc\nid: guest\nname: "Duchess Umbra"\nshown_as: "a masked guest"\nat: inn\nsecret:\n  word: "BLUE_SENTINEL"\n---\n',
  '---\nbardo: place\nid: inn\nname: "The Inn"\n---\n',
];
const entityOf = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error("no header");
  return { path: `x/${header.id}.md`, header, body };
};
const entities = new Map(
  FILES.map((t) => {
    const e = entityOf(t);
    return [e.header.id, e];
  }),
);
// "ghost" is in the party but has no file; "loner" is a character outside the party.
const config = { ...defaultConfig("T"), party: ["wren", "ghost"] };
const source: LensSource = { config, entities, claims: [], retired: [] };
const nameClaim = (holder: string): Claim => ({
  id: `k_${holder}`,
  holder,
  about: { kind: "name", id: "guest" },
  mode: "told",
  aware: true,
  state: "active",
  asserts: "The guest is Duchess Umbra.",
  source: { kind: "event", ref: "ev-1" },
  sourceRevision: 1,
  at: 1,
  secret: false,
});
const refusal = (spec: ViewSpec) => {
  const r = lensFor(spec, source);
  return isRefusal(r) ? { code: r.code, message: r.message } : null;
};

describe("lensFor refuses a view the caller may not take", () => {
  it("a plain --as takes a party character only, with one answer for every other id", () => {
    const usage = refusal({ kind: "character", id: "guest" });
    expect(usage?.code).toBe("USAGE");
    for (const id of ["loner", "inn", "ghost", "nobody"])
      expect(refusal({ kind: "character", id }), id).toEqual(usage);
    expect(refusal({ kind: "character", id: "wren" })).toBeNull();
  });
  it("the answer does not tell an NPC from a typo, whatever the id (property)", () => {
    const usage = refusal({ kind: "character", id: "guest" });
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constantFrom("guest", "loner", "inn", "ghost"),
          fc.stringMatching(/^[a-z][a-z0-9-]{0,12}$/),
        ),
        (id) => {
          fc.pre(id !== "wren");
          expect(refusal({ kind: "character", id })).toEqual(usage);
        },
      ),
    );
  });
  it("--gm --as takes any character or NPC and names what is wrong otherwise", () => {
    expect(refusal({ kind: "character", id: "nobody", gm: true })?.code).toBe(
      "UNKNOWN_ENTITY",
    );
    expect(refusal({ kind: "character", id: "inn", gm: true })?.code).toBe(
      "NOT_A_CHARACTER",
    );
    for (const id of ["guest", "loner", "wren"])
      expect(refusal({ kind: "character", id, gm: true }), id).toBeNull();
  });
  it("the party and the GM view are never refused", () => {
    expect(refusal({ kind: "party" })).toBeNull();
    expect(refusal({ kind: "gm" })).toBeNull();
  });
});

describe("lensFor builds the lens of the view", () => {
  const TEXT = "Duchess Umbra says BLUE_SENTINEL to Wren.";
  const specs: ViewSpec[] = [
    { kind: "party" },
    { kind: "gm" },
    { kind: "character", id: "wren" },
    { kind: "character", id: "guest", gm: true },
  ];
  it("the same lens as makeLens for every view it allows, with and without a name learned", () => {
    for (const claims of [[], [nameClaim("wren")]])
      for (const spec of specs) {
        const s = { ...source, claims };
        const lens = lensFor(spec, s);
        if (isRefusal(lens)) throw new Error(lens.message);
        const direct = makeLens(spec, s);
        expect(lens.redact(TEXT), JSON.stringify(spec)).toBe(
          direct.redact(TEXT),
        );
        expect(lens.view).toBe(direct.view);
        expect(lens.viewers).toEqual(direct.viewers);
        expect(lens.display("guest")).toEqual(direct.display("guest"));
      }
  });
  it("hides a retired protection of an entity that is gone", () => {
    const lens = lensFor(
      { kind: "party" },
      {
        ...source,
        retired: [
          {
            id: "old",
            names: ["Grey Wolf"],
            shownAs: "a cloaked rider",
            secrets: [],
          },
        ],
      },
    );
    if (isRefusal(lens)) throw new Error(lens.message);
    expect(lens.redact("Grey Wolf rides.")).toBe("a cloaked rider rides.");
  });
});

describe("lensViewers names whose knowledge the lens needs", () => {
  it("the party members that are entities, the one character, nobody for the GM", () => {
    expect(lensViewers({ kind: "party" }, config, entities)).toEqual(["wren"]);
    expect(
      lensViewers(
        { kind: "character", id: "guest", gm: true },
        config,
        entities,
      ),
    ).toEqual(["guest"]);
    expect(
      lensViewers({ kind: "character", id: "nobody" }, config, entities),
    ).toEqual([]);
    expect(lensViewers({ kind: "gm" }, config, entities)).toEqual([]);
  });
});

describe("retiredOf", () => {
  it("gathers what every event protected, oldest first", () => {
    const p = (id: string) => ({ id, names: [], secrets: ["XY"] });
    const events = [
      { protect: [p("a")] },
      {},
      { protect: [p("b"), p("c")] },
    ] as unknown as EventLine[];
    expect(retiredOf(events).map((x) => x.id)).toEqual(["a", "b", "c"]);
  });
});

describe("tolerantEntities keeps whatever parses (check's lens)", () => {
  const files = (texts: string[]) =>
    texts.map((text, i) => ({ path: `npcs/f${i}.md`, text }));
  it("leaves out a file that does not parse and a plain note", () => {
    const { entities: got, duplicates } = tolerantEntities(
      files([
        FILES[0] as string,
        "---\nbardo: npc\nid: [\n---\n",
        "Just a note.\n",
        FILES[2] as string,
      ]),
    );
    expect([...got.keys()]).toEqual(["wren", "guest"]);
    expect(got.get("guest")?.path).toBe("npcs/f3.md");
    expect(duplicates).toEqual([]);
  });
  it("the first file of an id wins; a later one's protections still hide (review m2 r3 F2)", () => {
    const twin =
      '---\nbardo: npc\nid: guest\nname: "Obsidian"\nshown_as: "a quiet clerk"\nsecret:\n  pin: "RED_DOOR"\n---\n';
    const { entities: got, duplicates } = tolerantEntities(
      files([FILES[2] as string, twin]),
    );
    expect(got.get("guest")?.header.name).toBe("Duchess Umbra");
    expect(duplicates).toEqual([
      {
        id: "guest",
        names: ["Obsidian"],
        shownAs: "a quiet clerk",
        secrets: ["RED_DOOR"],
      },
    ]);
    const lens = lensFor(
      { kind: "party" },
      { config, entities: got, claims: [], retired: duplicates },
    );
    if (isRefusal(lens)) throw new Error(lens.message);
    expect(lens.redact("Obsidian keeps RED_DOOR.")).toBe(
      "a quiet clerk keeps [hidden].",
    );
  });
});
