// bardo set and bardo give (M7): changing facts after creation, the belief rule for changed facts,
// handing things over and splitting stacks, and what session zero lets them do.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { decideAdd } from "../src/commands/add.ts";
import { decideGive } from "../src/commands/give.ts";
import type { Noop, Plan } from "../src/commands/plan.ts";
import {
  believedAt,
  believedBefore,
  believedFacts,
  changeText,
  decideSet,
  factChangesOf,
  factHistory,
  keptBefore,
  type SetInput,
} from "../src/commands/set.ts";
import { setupGate } from "../src/commands/setup.ts";
import {
  parseEntityFile,
  type Scalar,
  serializeEntityFile,
} from "../src/entity/entityFile.ts";
import { isRefusal, type Refusal } from "../src/errors.ts";
import { nameStamp } from "../src/knowledge/knowledge.ts";
import type { EventLine } from "../src/log/events.ts";
import {
  newSessionZero,
  serializeSessionZero,
} from "../src/story/sessionZero.ts";
import { retiredOf } from "../src/views/viewLens.ts";
import type { Entity } from "../src/world.ts";
import { written } from "./helpers.ts";

const entity = (text: string, path: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error(path);
  return { path, header, body };
};
const world = () =>
  new Map(
    [
      entity('---\nbardo: place\nid: inn\nname: "Inn"\n---\n', "places/inn.md"),
      entity(
        '---\nbardo: place\nid: road\nname: "Road"\n---\n',
        "places/road.md",
      ),
      entity(
        '---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\nfacts:\n  mood: "calm"\n---\n',
        "characters/wren.md",
      ),
      entity(
        '---\nbardo: character\nid: ash\nname: "Ash"\nat: road\n---\n',
        "characters/ash.md",
      ),
      entity(
        '---\nbardo: npc\nid: hollis\nname: "Hollis"\nat: inn\nsecret:\n  debt: "forty crowns"\n---\n',
        "npcs/hollis.md",
      ),
      entity(
        '---\nbardo: thing\nid: torch\nname: "Torch"\nat: wren\nquantity: 5\n---\n',
        "things/torch.md",
      ),
    ].map((e) => [e.header.id, e] as const),
  );
const ctx = (seq = 2) => ({ seq, ts: "", today: "2026-01-01", minute: 0 });
const ok = <T>(r: Plan<T> | Noop<unknown> | Refusal): Plan<T> => {
  if (isRefusal(r)) throw new Error(`${r.code}: ${r.message}`);
  if ("noop" in r) throw new Error("noop");
  return r;
};
const code = (r: unknown) =>
  isRefusal(r)
    ? r.code
    : r !== null && typeof r === "object" && "noop" in r
      ? "NOOP"
      : "OK";
const setIn = (over: Partial<SetInput>): SetInput => ({
  id: "wren",
  assign: [],
  secret: false,
  unset: [],
  reveal: [],
  gm: false,
  reason: null,
  ...over,
});
const set = (over: Partial<SetInput>, w = world()) =>
  decideSet(
    setIn(over),
    { entity: w.get(over.id ?? "wren") ?? null, entities: w },
    ctx(),
  );
const header = (p: Plan<unknown>, i = 0) => {
  const h = parseEntityFile(written(p.changes[i])).header;
  if (!h) throw new Error("no header");
  return h;
};

describe("bardo set", () => {
  it("sets, changes, unsets and reveals facts; whoever is at the place sees the open ones", () => {
    const p = ok(set({ assign: ["mood=tired", "hp=3"], unset: [] }));
    expect(header(p).facts).toEqual({ mood: "tired", hp: 3 });
    expect(p.data).toMatchObject({
      witnesses: ["hollis", "wren"],
      changes: [
        { key: "mood", before: "calm", after: "tired", secret: false },
        { key: "hp", before: null, after: 3, secret: false },
      ],
    });
    const r = ok(set({ id: "hollis", reveal: ["debt"] }));
    expect(header(r)).toMatchObject({
      facts: { debt: "forty crowns" },
      secret: {},
    });
    const u = ok(set({ unset: ["mood"] }));
    expect(header(u).facts).toEqual({});
  });
  it("--gm and a secret change teach nobody, and keep secret values out of the log", () => {
    expect(ok(set({ assign: ["mood=x1"], gm: true })).data.witnesses).toEqual(
      [],
    );
    const s = ok(
      set({ id: "hollis", assign: ["debt=ninety crowns"], secret: true }),
    );
    expect(header(s).secret).toEqual({ debt: "ninety crowns" });
    expect(s.data.witnesses).toEqual([]);
    expect(JSON.stringify(s.data)).not.toContain("ninety");
    expect(s.summary).not.toContain("ninety");
  });
  it("validates as add does", () => {
    expect(code(set({}))).toBe("USAGE");
    expect(code(set({ id: "nobody", assign: ["a=1"] }))).toBe("UNKNOWN_ENTITY");
    expect(code(set({ assign: ["Bad Key=1"] }))).toBe("USAGE");
    expect(code(set({ assign: ["location=x"] }))).toBe("USAGE");
    expect(code(set({ assign: ["mood=a", "mood=b"] }))).toBe("USAGE");
    expect(code(set({ assign: ["mood=a"], unset: ["mood"] }))).toBe("USAGE");
    expect(code(set({ id: "hollis", assign: ["debt=x"], secret: true }))).toBe(
      "BAD_INPUT",
    );
    expect(code(set({ id: "hollis", assign: ["debt=ten"] }))).toBe("USAGE");
    expect(code(set({ reveal: ["mood"] }))).toBe("UNKNOWN_SECRET");
    expect(code(set({ unset: ["nothing"] }))).toBe("USAGE");
    expect(code(set({ assign: ["mood=calm"] }))).toBe("NOOP");
    expect(
      set({ id: "hollis", assign: ["seal=true"], secret: true }),
    ).toMatchObject({
      warnings: [{ code: "SECRET_NOT_HIDEABLE" }],
    });
  });
});

const setEvent = (
  seq: number,
  id: string,
  changes: { key: string; before: Scalar | null; after: Scalar | null }[],
  witnesses: string[],
): EventLine => ({
  v: 1,
  seq,
  id: `ev-${seq}`,
  ts: "",
  minute: 0,
  command: "set",
  summary: "",
  data: {
    id,
    name: id,
    changes: changes.map((c) => ({ ...c, secret: false })),
    witnesses,
  },
  files: [],
  rolls: [],
  undoes: null,
  undoable: true,
});

describe("the belief rule for changed facts", () => {
  const wren = () => world().get("wren") as Entity;
  it("a viewer keeps the value it last saw; the GM view is the truth", () => {
    const e = {
      ...wren(),
      header: { ...wren().header, facts: { mood: "furious", new: 1 } },
    };
    const h = factHistory([
      setEvent(
        2,
        "wren",
        [{ key: "mood", before: "calm", after: "tired" }],
        ["wren"],
      ),
      setEvent(
        3,
        "wren",
        [{ key: "mood", before: "tired", after: "furious" }],
        [],
      ),
      setEvent(4, "wren", [{ key: "new", before: null, after: 1 }], ["ash"]),
    ]);
    expect(believedFacts(e, ["wren"], h)).toEqual({ mood: "tired" });
    expect(believedFacts(e, ["ash"], h)).toEqual({ mood: "calm", new: 1 });
    // the party view: the newest value any member knows
    expect(believedFacts(e, ["wren", "ash"], h)).toEqual({
      mood: "tired",
      new: 1,
    });
    expect(believedFacts(e, ["tamsin"], h)).toEqual({ mood: "calm" });
  });
  it("being told (learn --secret <id>:<key>) teaches the value of that moment", () => {
    const e = {
      ...wren(),
      header: { ...wren().header, facts: { mood: "furious" } },
    };
    const h = factHistory([
      setEvent(
        3,
        "wren",
        [{ key: "mood", before: "calm", after: "furious" }],
        [],
      ),
    ]);
    const claim = {
      id: "k1",
      holder: "ash",
      about: { kind: "fact" as const, id: "wren#mood" as const },
      mode: "told" as const,
      aware: true,
      state: "active" as const,
      source: { kind: "event" as const, ref: "ev-4" },
      sourceRevision: 4,
      at: 4,
      secret: false,
      valued: nameStamp("furious"),
    };
    expect(believedFacts(e, ["ash"], h, [claim])).toEqual({ mood: "furious" });
    expect(
      believedFacts(e, ["ash"], h, [{ ...claim, valued: nameStamp("x") }]),
    ).toEqual({
      mood: "calm",
    });
  });
  it("an undone change is forgotten (property: unwitnessed changes never reach a viewer)", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(fc.string({ minLength: 1, maxLength: 6 }), fc.boolean()),
          {
            minLength: 1,
            maxLength: 6,
          },
        ),
        (steps) => {
          let before: Scalar | null = "calm";
          const events = steps.map(([v, seen], i) => {
            const ev = setEvent(
              i + 2,
              "wren",
              [{ key: "mood", before, after: `v-${v}` }],
              seen ? ["wren"] : [],
            );
            before = `v-${v}`;
            return ev;
          });
          const e = {
            ...wren(),
            header: { ...wren().header, facts: { mood: before as Scalar } },
          };
          const got = believedFacts(e, ["wren"], factHistory(events)).mood;
          const lastSeen = steps
            .map((s, i) => (s[1] ? `v-${steps[i]?.[0]}` : null))
            .filter(Boolean)
            .at(-1);
          expect(got).toBe(lastSeen ?? "calm");
        },
      ),
    );
  });
});

const giveEvent = (
  seq: number,
  thing: string,
  id: string,
  merged = false,
): EventLine => ({
  ...setEvent(seq, id, [], []),
  command: "give",
  data: { thing, id, merged, count: 1, witnesses: [] },
});

describe("a part split off a stack keeps the stack's fact history (review m7-fixes P1-1)", () => {
  const events = [
    setEvent(
      2,
      "rope",
      [{ key: "color", before: null, after: "red" }],
      ["ana"],
    ),
    setEvent(3, "rope", [{ key: "color", before: "red", after: "black" }], []),
    giveEvent(4, "rope", "rope-2"),
    setEvent(
      5,
      "rope",
      [{ key: "color", before: "black", after: "blue" }],
      ["ana"],
    ),
  ];
  const change = {
    key: "color",
    before: "black",
    after: "white",
    secret: false,
  };
  it("so its before is what the viewers believed of the stack, never the hidden truth", () => {
    const beliefs = { facts: factHistory(events), claims: [] };
    expect(believedBefore(beliefs, ["ana"], "rope-2", change, 6)).toBe("red");
    expect(believedBefore(beliefs, ["pell"], "rope-2", change, 6)).toBeNull();
    // a later change to the stack is not the part's
    expect(
      factHistory(events)
        .get("rope-2#color")
        ?.map((s) => s.seq),
    ).toEqual([2, 3]);
  });
  it("not when the split was undone, nor for a part that joined a stack", () => {
    const undone = [
      ...events.slice(0, 3),
      {
        ...setEvent(5, "", [], []),
        command: "undo",
        undoes: 4,
        undoable: false,
      },
    ];
    expect(factHistory(undone).has("rope-2#color")).toBe(false);
    expect(
      factHistory([
        ...events.slice(0, 2),
        giveEvent(4, "rope", "rope-x", true),
      ]).has("rope-x#color"),
    ).toBe(false);
  });
  it("a part id used again starts from its stack's history alone, never its earlier life's (review m7-fixes-2 P3-6)", () => {
    const h = factHistory([
      setEvent(2, "rope", [{ key: "color", before: null, after: "red" }], []),
      giveEvent(3, "rope", "rope-2"),
      setEvent(
        4,
        "rope-2",
        [{ key: "knot", before: null, after: "tight" }],
        ["ana"],
      ),
      setEvent(
        5,
        "rope-2",
        [{ key: "color", before: "red", after: "blue" }],
        ["ana"],
      ),
      // rope-2 is gone (merged away, or deleted), and a new split takes its id
      giveEvent(6, "rope", "rope-2"),
    ]);
    expect(h.has("rope-2#knot")).toBe(false);
    expect(h.get("rope-2#color")).toEqual(h.get("rope#color"));
  });
});

describe("the protection a split's part leaves behind (review m7-fixes P2-1)", () => {
  const prot = (id: string) => ({
    id,
    names: ["Crown of Vos"],
    shownAs: "Dull Circlet",
    secrets: [],
  });
  const withProtect = (e: EventLine, ids: string[]): EventLine => ({
    ...e,
    protect: ids.map(prot),
  });
  const split = withProtect(giveEvent(4, "crown", "crown-2"), [
    "crown",
    "crown-2",
  ]);
  const undo = withProtect(
    { ...setEvent(5, "", [], []), command: "undo", undoes: 4, undoable: false },
    ["crown-2"],
  );
  it("lifts as its stack's does once the split is undone, and only between the split and its undo", () => {
    const later = withProtect({ ...setEvent(6, "", [], []), command: "add" }, [
      "crown-2",
    ]);
    expect(retiredOf([split, undo, later]).map((p) => p.of ?? null)).toEqual([
      null,
      "crown",
      "crown",
      null,
    ]);
    expect(retiredOf([split]).map((p) => p.of ?? null)).toEqual([null, null]);
  });
  it("a part of a part lifts as the root stack's does, however deep, once every split is undone (review m7-fixes-2 P2-1)", () => {
    const deeper = (seq: number, from: string, to: string) =>
      withProtect(giveEvent(seq, from, to), [from, to]);
    const undoOf = (seq: number, undoes: number, id: string) =>
      withProtect(
        {
          ...setEvent(seq, "", [], []),
          command: "undo",
          undoes,
          undoable: false,
        },
        [id],
      );
    const events = [
      split,
      deeper(5, "crown-2", "crown-2-2"),
      deeper(6, "crown-2-2", "crown-2-2-2"),
      undoOf(7, 6, "crown-2-2-2"),
      undoOf(8, 5, "crown-2-2"),
      undoOf(9, 4, "crown-2"),
    ];
    const ofs = retiredOf(events).map((p) => `${p.id}:${p.of ?? "-"}`);
    expect(ofs).toEqual([
      "crown:-",
      "crown-2:crown",
      "crown-2:crown",
      "crown-2-2:crown",
      "crown-2-2:crown",
      "crown-2-2-2:crown",
      "crown-2-2-2:crown",
      "crown-2-2:crown",
      "crown-2:crown",
    ]);
    // the outer split kept: the inner part lifts as the part it came from, which still stands
    const kept = retiredOf([
      split,
      deeper(5, "crown-2", "crown-2-2"),
      undoOf(6, 5, "crown-2-2"),
    ]).map((p) => `${p.id}:${p.of ?? "-"}`);
    expect(kept).toEqual([
      "crown:-",
      "crown-2:-",
      "crown-2:-",
      "crown-2-2:crown-2",
      "crown-2-2:crown-2",
    ]);
  });
});

describe("a set keeps what its viewers believed before it (review m7-fixes P3-D)", () => {
  const events = [
    setEvent(
      2,
      "dara",
      [{ key: "mood", before: null, after: "calm" }],
      ["pell"],
    ),
    setEvent(3, "dara", [{ key: "mood", before: "calm", after: "sly" }], []),
    setEvent(
      4,
      "dara",
      [{ key: "mood", before: "sly", after: "glad" }],
      ["ana"],
    ),
  ];
  const beliefs = { facts: factHistory(events), claims: [] };
  const kept = believedAt(
    "dara",
    "mood",
    ["pell", "ana", "bo"],
    beliefs,
    5,
    "glad",
  );
  it("each holder's value and the event they know it from; first for one who knows of none", () => {
    expect(kept).toEqual({
      first: null,
      by: { ana: { value: "glad", at: 4 }, pell: { value: "calm", at: 2 } },
    });
    expect(keptBefore(kept, ["pell"])).toBe("calm");
    expect(keptBefore(kept, ["pell", "ana"])).toBe("glad");
    expect(keptBefore(kept, ["bo"])).toBeNull();
  });
  it("the event's data keeps it, and a damaged copy is dropped", () => {
    const data = {
      changes: [
        {
          key: "mood",
          before: "glad",
          after: "sad",
          secret: false,
          believed: kept,
        },
      ],
    };
    expect(factChangesOf(data)[0]?.believed).toEqual(kept);
    const bad = {
      changes: [
        { ...data.changes[0], believed: { first: null, by: { x: 1 } } },
      ],
    };
    expect(factChangesOf(bad)[0]).toEqual({
      key: "mood",
      before: "glad",
      after: "sad",
      secret: false,
    });
  });
});

describe("decideSet: a set those there see teaches them the truth (review m7-fixes P3-A)", () => {
  const history = factHistory([
    setEvent(
      2,
      "hollis",
      [{ key: "mood", before: null, after: "calm" }],
      ["wren"],
    ),
    setEvent(3, "hollis", [{ key: "mood", before: "calm", after: "sly" }], []),
  ]);
  const hollis = (facts: Record<string, Scalar>) => {
    const h = world().get("hollis") as Entity;
    return { ...h, header: { ...h.header, facts } };
  };
  const run = (
    facts: Record<string, Scalar>,
    input: Partial<SetInput>,
    party = ["wren", "ash"],
  ) =>
    decideSet(
      {
        id: "hollis",
        assign: [],
        secret: false,
        unset: [],
        reveal: [],
        gm: false,
        reason: null,
        ...input,
      },
      {
        entity: hollis(facts),
        entities: world(),
        facts: history,
        party,
      },
      { seq: 4, ts: "", today: "", minute: 0 },
    );
  it("a set to the value it holds is a change for them; with --gm it changes nothing", () => {
    const r = run({ mood: "sly" }, { assign: ["mood=sly"] });
    expect(isRefusal(r) || "noop" in r).toBe(false);
    expect((r as Plan<unknown>).summary).toBe('Hollis: mood is "sly"');
    expect(
      "noop" in
        (run({ mood: "sly" }, { assign: ["mood=sly"], gm: true }) as object),
    ).toBe(true);
  });
  it("an unset of a fact it lacks, which they believe, is too; one nobody knows of changes nothing where the party is, and is refused elsewhere", () => {
    const r = run({}, { unset: ["mood"] });
    expect(isRefusal(r) || "noop" in r).toBe(false);
    expect("noop" in (run({}, { unset: ["mood"], gm: true }) as object)).toBe(
      true,
    );
    // a fact the party does not know of reads as one nobody ever had (review m7-fixes-2 P3-3)
    const unknown = run({}, { unset: ["other"] });
    const truthOnly = run({ other: "zq" }, { unset: ["other"] }, ["ash"]);
    expect("noop" in (unknown as object)).toBe(true);
    expect(isRefusal(truthOnly)).toBe(false);
    expect(isRefusal(run({}, { unset: ["other"] }, ["ash"]))).toBe(true);
  });
});

describe("the before a player view shows: what its viewers believed (review m7 P1-1)", () => {
  const change = (before: Scalar | null, after: Scalar | null) => ({
    key: "mood",
    before,
    after,
    secret: false,
  });
  const events = [
    setEvent(
      2,
      "dara",
      [{ key: "mood", before: null, after: "calm" }],
      ["pell"],
    ),
    setEvent(
      3,
      "dara",
      [{ key: "mood", before: "calm", after: "plotting" }],
      [],
    ),
    setEvent(
      4,
      "dara",
      [{ key: "mood", before: "plotting", after: "happy" }],
      ["pell"],
    ),
  ];
  const beliefs = { facts: factHistory(events), claims: [] };
  it("is the last value they saw, never one changed where none of them was", () => {
    expect(
      believedBefore(beliefs, ["pell"], "dara", change("plotting", "happy"), 4),
    ).toBe("calm");
    expect(
      believedBefore(beliefs, ["pell"], "dara", change("calm", "plotting"), 3),
    ).toBe("calm");
    // nobody in the view saw any change: the value as first made, here none
    expect(
      believedBefore(beliefs, ["ana"], "dara", change("plotting", "happy"), 4),
    ).toBeNull();
    // with no earlier change in the log, the change's own before stands
    expect(
      believedBefore(beliefs, ["pell"], "dara", change(null, "calm"), 2),
    ).toBeNull();
    expect(believedBefore(beliefs, ["pell"], "vos", change("x", "y"), 9)).toBe(
      "x",
    );
  });
  it("words a new fact as set, a removed one as unset", () => {
    expect(changeText("mood", null, "calm")).toBe('mood set to "calm"');
    expect(changeText("mood", "calm", null)).toBe('mood unset (was "calm")');
    expect(changeText("mood", null, null)).toBe("mood unset");
    // a set to the value the fact held, which shows it to those who believed otherwise
    expect(changeText("mood", "calm", "calm")).toBe('mood is "calm"');
    expect(changeText("hp", 3, 4, "->")).toBe("hp 3 -> 4");
  });
});

describe("bardo give", () => {
  const give = (over: Record<string, unknown>, w = world()) =>
    decideGive(
      {
        thing: "torch",
        to: "hollis",
        count: null,
        force: false,
        reason: null,
        ...over,
      },
      { entities: w, paths: new Set([...w.values()].map((e) => e.path)) },
      ctx(),
    );
  it("hands a whole thing over at the same place; witnesses learn it", () => {
    const p = ok(give({}));
    expect(header(p)).toMatchObject({ id: "torch", at: "hollis", quantity: 5 });
    expect(p.data).toMatchObject({
      from: "wren",
      to: "hollis",
      witnesses: ["hollis", "wren"],
    });
  });
  it("--count splits a stack into a new thing with an id from its event (review m13 P2-2), or joins the one identical stack there", () => {
    const p = ok(give({ count: 2 }));
    expect(header(p, 0)).toMatchObject({
      id: "torch",
      quantity: 3,
      at: "wren",
    });
    expect(p.changes[1]?.path).toBe("things/torch-e2.md");
    expect(header(p, 1)).toMatchObject({
      id: "torch-e2",
      quantity: 2,
      at: "hollis",
    });
    const w = world();
    const t = w.get("torch") as Entity;
    const theirs = {
      ...t,
      path: "things/torch-9.md",
      header: { ...t.header, id: "torch-9", at: "hollis", quantity: 1 },
    };
    w.set("torch-9", theirs);
    const m = ok(give({ count: 2 }, w));
    expect(m.output).toMatchObject({
      id: "torch-9",

      merged: true,
      stackNow: 3,
    });
    expect(header(m, 1)).toMatchObject({ id: "torch-9", quantity: 3 });
    // two identical stacks there: ambiguous, so a new thing
    w.set("torch-8", {
      ...theirs,
      path: "things/torch-8.md",
      header: { ...theirs.header, id: "torch-8" },
    });
    expect(ok(give({ count: 2 }, w)).output).toMatchObject({
      id: "torch-e2",
      merged: false,
    });
  });
  it("refuses what is not together, unless forced with a reason; never a person; a bad count", () => {
    expect(code(give({ to: "ash" }))).toBe("NOT_TOGETHER");
    expect(code(give({ to: "ash", force: true }))).toBe("REASON_REQUIRED");
    expect(code(give({ to: "ash", force: true, reason: "thrown" }))).toBe("OK");
    expect(code(give({ thing: "hollis" }))).toBe("USAGE");
    expect(code(give({ count: 6 }))).toBe("USAGE");
    expect(code(give({ count: 0 }))).toBe("USAGE");
    expect(code(give({ to: "wren" }))).toBe("ALREADY_THERE");
    expect(code(give({ to: "nobody" }))).toBe("UNKNOWN_ENTITY");
    expect(code(give({ to: "inn" }))).toBe("OK");
  });
  it("add makes a stack with --quantity, for a thing only", () => {
    const add = (kind: "thing" | "npc", quantity: number) =>
      decideAdd(
        { kind, name: "Torch", quantity },
        {
          config: { ...defaultConfig("X") },
          entities: new Map(),
          paths: new Set(),
        },
        ctx(),
      );
    const p = ok(add("thing", 3));
    expect(header(p).quantity).toBe(3);
    expect(code(add("npc", 3))).toBe("USAGE");
    expect(code(add("thing", 0))).toBe("USAGE");
    expect(header(ok(add("thing", 1))).quantity).toBeUndefined();
  });
  it("a quantity round-trips in the thing's file and is only for things", () => {
    const t = world().get("torch") as Entity;
    expect(serializeEntityFile(t.header, t.body)).toContain("quantity: 5");
    expect(
      serializeEntityFile({ ...t.header, quantity: 1 }, t.body),
    ).not.toContain("quantity");
    expect(() =>
      parseEntityFile("---\nbardo: npc\nid: x\nquantity: 2\n---\n"),
    ).toThrow();
    expect(() =>
      parseEntityFile("---\nbardo: thing\nid: x\nquantity: 0\n---\n"),
    ).toThrow();
  });
});

describe("session zero: set and give play, except as character creation", () => {
  const gate = (command: string, data: Record<string, unknown>) =>
    setupGate(
      command,
      {
        phase: "setup",
        sessionZeroText: serializeSessionZero(newSessionZero()),
        party: ["wren"],
      },
      data,
    )?.code ?? "OK";
  it("allows exactly set on a party character and give of a starting thing to one", () => {
    expect(gate("set", { id: "wren" })).toBe("OK");
    const give = (from: string | null, fromKind: string | null) =>
      gate("give", { to: "wren", forced: false, from, fromKind });
    // a starting thing: lying at a place, or already a party character's
    expect(give("inn", "place")).toBe("OK");
    expect(give("wren", "character")).toBe("OK");
    // a thing lying nowhere cannot be given without --force, which setup refuses: add it
    // --at the character instead (review m7-fixes P3-E)
    expect(give(null, null)).toBe("SETUP_PENDING");
    // never an NPC's thing (review m7 P2-1), another character's or one inside a thing
    expect(give("hollis", "npc")).toBe("SETUP_PENDING");
    expect(give("vos", "character")).toBe("SETUP_PENDING");
    expect(give("chest", "thing")).toBe("SETUP_PENDING");
    expect(gate("give", { to: "wren", forced: false })).toBe("SETUP_PENDING");
    expect(gate("give", { to: "wren", forced: false, from: "hollis" })).toBe(
      "SETUP_PENDING",
    );
    expect(gate("set", { id: "hollis" })).toBe("SETUP_PENDING");
    expect(gate("set", { id: "inn" })).toBe("SETUP_PENDING");
    expect(gate("set", {})).toBe("SETUP_PENDING");
    expect(gate("give", { to: "hollis" })).toBe("SETUP_PENDING");
    expect(gate("give", { to: "inn" })).toBe("SETUP_PENDING");
    expect(
      gate("give", { to: "wren", forced: true, from: null, fromKind: null }),
    ).toBe("SETUP_PENDING");
  });
});
