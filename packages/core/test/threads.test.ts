// Threads and clues: their files read back as written (property), refuse what Bardo would not
// write, and a GM-only thread or link shows to no player view.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import {
  clueView,
  decideClueFound,
  type StoryWorld,
  threadView,
} from "../src/commands/thread.ts";
import {
  parseClue,
  parseTarget,
  parseThread,
  type StoryClue,
  serializeClue,
  serializeThread,
  type Thread,
} from "../src/story/threads.ts";
import { makeLens } from "../src/views/lens.ts";

const word = fc.stringMatching(/^[A-Za-z][A-Za-z ,.'!?-]{0,40}[A-Za-z.!?]$/);
const ident = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/);
const nat = fc.nat({ max: 1_000_000 });

const thread = fc.record({
  id: nat.map((n) => `th${n}`),
  text: word,
  status: fc.constantFrom("open" as const, "closed" as const),
  gm: fc.boolean(),
  about: fc.uniqueArray(ident, { maxLength: 8 }),
  quest: fc.option(
    nat.map((n) => `q${n}`),
    { nil: null },
  ),
  outcome: word,
  made: nat,
  moved: nat,
  movedAt: nat,
});

const clue = fc.record({
  id: nat.map((n) => `cl${n}`),
  text: word,
  gm: fc.boolean(),
  points: fc.option(
    fc.oneof(
      nat.map((n) => `th${n}`),
      nat.map((n) => `q${n}`),
      ident,
      fc.tuple(ident, ident).map(([a, b]) => `${a}#${b}`),
    ),
    { nil: null },
  ),
  at: fc.option(ident, { nil: null }),
  made: nat,
  found: fc.uniqueArray(fc.record({ who: ident, at: nat }), {
    selector: (f) => f.who,
    maxLength: 5,
  }),
});

describe("thread and clue files", () => {
  it("a thread reads back as it was written (property)", () => {
    fc.assert(
      fc.property(thread, (raw) => {
        const t: Thread = {
          ...raw,
          outcome: raw.status === "closed" ? raw.outcome : null,
        };
        const p = parseThread(serializeThread(t));
        expect(p).toEqual({ ok: true, value: t });
      }),
    );
  });
  it("a clue reads back as it was written (property)", () => {
    fc.assert(
      fc.property(clue, (raw) => {
        const c: StoryClue = {
          ...raw,
          points: raw.points === null ? null : parseTarget(raw.points),
        };
        expect(parseClue(serializeClue(c))).toEqual({ ok: true, value: c });
      }),
    );
  });
  it("refuses a closed thread without an outcome, a bad marker, a twice-found clue and an oversized file", () => {
    const t: Thread = {
      id: "th3",
      text: "A promise.",
      status: "closed",
      gm: false,
      about: [],
      quest: null,
      outcome: null,
      made: 3,
      moved: 3,
      movedAt: 0,
    };
    expect(parseThread(serializeThread(t)).ok).toBe(false);
    expect(parseThread(serializeThread({ ...t, status: "open" })).ok).toBe(
      true,
    );
    expect(
      parseThread(
        serializeThread({ ...t, status: "open" }).replace("open", "open open"),
      ).ok,
    ).toBe(false);
    const c = `# Clue cl2\n<!-- bardo:clue v1 id:cl2 made:2 -->\n\nText: x.\nFound: wren ev:3\nFound: wren ev:4\n`;
    expect(parseClue(c)).toEqual({ ok: false, issues: ["BAD_FINDER"] });
    expect(parseClue(`${c}${" ".repeat(9000)}`)).toEqual({
      ok: false,
      issues: ["TOO_LARGE"],
    });
  });
  it("reads a target by its form", () => {
    expect(parseTarget("th4")).toEqual({ kind: "thread", id: "th4" });
    expect(parseTarget("q2-2")).toEqual({ kind: "quest", id: "q2-2" });
    expect(parseTarget("hollis")).toEqual({ kind: "entity", id: "hollis" });
    expect(parseTarget("hollis#Mood")).toEqual({
      kind: "fact",
      id: "hollis",
      key: "mood",
    });
    expect(parseTarget("Bad Id")).toBeNull();
  });
});

describe("what a player view sees of threads and clues", () => {
  const config = { ...defaultConfig("t"), party: ["wren"] };
  const lens = makeLens(
    { kind: "party" },
    { config, entities: new Map(), claims: [] },
  );
  const gmLens = makeLens(
    { kind: "gm" },
    { config, entities: new Map(), claims: [] },
  );
  const secret: Thread = {
    id: "th1",
    text: "The abbot plots.",
    status: "open",
    gm: true,
    about: [],
    quest: null,
    outcome: null,
    made: 1,
    moved: 1,
    movedAt: 0,
  };
  const found: StoryClue = {
    id: "cl2",
    text: "Wax on the door.",
    gm: false,
    points: { kind: "thread", id: "th1" },
    at: null,
    made: 2,
    found: [{ who: "wren", at: 3 }],
  };
  const world: StoryWorld = {
    threads: [secret],
    clues: [found],
    quests: [],
    claims: [],
  };
  it("never a GM-only thread, nor a link to one", () => {
    expect(threadView(secret, lens, world)).toBeNull();
    expect(threadView(secret, gmLens, world)?.threadText).toBe(
      "The abbot plots.",
    );
    expect(clueView(found, lens, world)).toMatchObject({
      clueText: "Wax on the door.",
      pointsTo: null,
    });
    expect(clueView(found, gmLens, world)?.pointsTo).toMatchObject({
      kind: "thread",
      id: "th1",
    });
    expect(clueView({ ...found, found: [] }, lens, world)).toBeNull();
  });
  it("finding a clue again is a no-op, and a GM-only link moves no thread", () => {
    const entities = new Map([
      [
        "wren",
        {
          path: "characters/wren.md",
          header: {
            id: "wren",
            kind: "character" as const,
            name: "Wren",
            at: null,
            facts: {},
            counters: {},
            conditions: [],
            secret: {},
          },
          body: "",
        },
      ],
    ]) as unknown as Parameters<typeof decideClueFound>[1]["entities"];
    const ctx = { seq: 9, ts: "t", today: "2026-01-01", minute: 0 };
    const knowledge = {
      path: "knowledge/wren.md",
      holder: "wren",
      text: null,
      claims: [],
    };
    const again = decideClueFound(
      { id: "cl2", by: "wren", reason: null },
      {
        clues: [found],
        threads: [secret],
        entities,
        knowledge,
        party: ["wren"],
      },
      ctx,
    );
    expect("noop" in again && again.noop).toBe(true);
    const open: Thread = { ...secret, gm: false };
    const first = decideClueFound(
      { id: "cl2", by: "wren", reason: null },
      {
        clues: [{ ...found, gm: true, found: [] }],
        threads: [open],
        entities,
        knowledge,
        party: ["wren"],
      },
      ctx,
    );
    if (!("changes" in first)) throw new Error("expected a plan");
    expect(first.changes.map((c) => c.path).sort()).toEqual([
      "knowledge/wren.md",
      "story/clues/cl2.md",
    ]);
  });
});
