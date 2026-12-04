// Quests (ADR 0003): the file, the decisions, who may see which quest, and check's warnings.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { validateWrite } from "../src/campaign/fileKinds.ts";
import { eventContext, eventFor } from "../src/commands/history.ts";
import type { Noop, Plan } from "../src/commands/plan.ts";
import {
  decideQuestAdd,
  decideQuestClose,
  decideQuestClue,
  decideQuestDeadline,
  decideQuestStep,
  lastTouches,
  type QuestAddInput,
  questIssues,
  questList,
  questVisible,
  STALL_DAYS,
  STALL_EVENTS,
  seenSince,
} from "../src/commands/quest.ts";
import { isWritablePath } from "../src/commands/undo.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal, type Refusal } from "../src/errors.ts";
import type { Claim } from "../src/knowledge/knowledge.ts";
import type { EventLine } from "../src/log/events.ts";
import { defaultEngine, type EngineState } from "../src/state.ts";
import {
  parseQuests,
  QUESTS_PATH,
  type Quest,
  serializeQuests,
} from "../src/story/quests.ts";
import type { ViewSpec } from "../src/views/lens.ts";
import { lensFor } from "../src/views/viewLens.ts";
import type { CommitContext, Entity } from "../src/world.ts";
import { written } from "./helpers.ts";

const ok = <T>(r: Plan<T> | Noop<unknown> | Refusal): Plan<T> => {
  if (isRefusal(r)) throw new Error(`${r.code}: ${r.message}`);
  if ("noop" in r) throw new Error("noop");
  return r;
};
const code = (r: unknown) => (isRefusal(r) ? r.code : "OK");
const ent = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error("no header");
  return { path: `${header.kind}s/${header.id}.md`, header, body };
};
const entities = new Map(
  [
    ent('---\nbardo: place\nid: inn\nname: "Inn"\n---\n'),
    ent('---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\n---\n'),
    ent('---\nbardo: character\nid: tamsin\nname: "Tamsin"\nat: inn\n---\n'),
    ent('---\nbardo: npc\nid: hollis\nname: "Hollis"\nat: inn\n---\n'),
    ent(
      '---\nbardo: npc\nid: pilgrim\nname: "Sister Ide"\nshown_as: "a hooded pilgrim"\nat: inn\n---\n',
    ),
  ].map((e) => [e.header.id, e]),
);
const config = { ...defaultConfig("T"), party: ["wren", "tamsin"] };
const ctx = (
  seq: number,
  state: EngineState = defaultEngine,
): CommitContext => ({
  seq,
  ts: "2026-11-22T10:00:00.000Z",
  today: "2026-11-22",
  minute: state.clock,
  state,
});
const questsOf = (p: Plan): Quest[] => {
  const q = parseQuests(written(p.changes.find((c) => c.path === QUESTS_PATH)));
  if (!q.ok) throw new Error(q.issues.join(","));
  return [...q.quests];
};
const add = (
  quests: readonly Quest[],
  seq: number,
  input: Partial<QuestAddInput> & { kind: string },
) =>
  questsOf(
    ok(
      decideQuestAdd(
        {
          title: `Quest ${seq}`,
          goal: "Do the thing.",
          stakes: null,
          giver: null,
          owner: null,
          steps: [],
          ...input,
        },
        { quests, entities },
        ctx(seq),
      ),
    ),
  );
const lens = (spec: ViewSpec, claims: readonly Claim[] = []) => {
  const l = lensFor(spec, { config, entities, claims, retired: [] });
  if (isRefusal(l)) throw new Error(l.message);
  return l;
};
const learned = (
  holder: string,
  quest: string,
  extra: Partial<Claim> = {},
): Claim => ({
  id: `k-${holder}-${quest}`,
  holder,
  about: { kind: "quest", id: quest },
  mode: "observed",
  aware: true,
  state: "active",
  asserts: "They heard of it.",
  source: { kind: "event", ref: "ev-9" },
  sourceRevision: 9,
  at: 9,
  secret: false,
  ...extra,
});
const world = (claims: readonly Claim[] = [], engine = defaultEngine) => ({
  claims,
  engine,
  calendar: null,
});

describe("the quests file", () => {
  it("is a path commands may write, and reads back", () => {
    expect(isWritablePath(QUESTS_PATH)).toBe(true);
    let qs = add([], 3, {
      kind: "main",
      title: "Ring the bell",
      stakes: "The fair fails.",
      giver: "hollis",
      steps: ["Ask Hollis", "Search the mill"],
    });
    qs = add(qs, 5, { kind: "personal", owner: "wren" });
    const text = serializeQuests(qs);
    expect(validateWrite(QUESTS_PATH, text)).toBeNull();
    expect(text).toContain(
      "## Ring the bell\n<!-- quest:q3 main open made:3 moved:3 at:0 giver:hollis -->\nGoal: Do the thing.\nStakes: The fair fails.\n- [ ] Ask Hollis\n- [ ] Search the mill\n",
    );
    expect(
      validateWrite(QUESTS_PATH, text.replace("main open", "main maybe"))?.code,
    ).toBe("BAD_INPUT");
  });
  it("round-trips any quests (property)", () => {
    const line = fc
      .string({ minLength: 1, maxLength: 30 })
      .map((s) => s.replace(/[\p{Cc}\u2028\u2029<>#]/gu, "x").trim())
      .filter((s) => s.length > 0);
    const quest = fc.record({
      title: line,
      goal: line,
      kind: fc.constantFrom("main", "side", "secret", "personal" as const),
      status: fc.constantFrom("open", "done", "failed", "abandoned" as const),
      stakes: fc.option(line, { nil: null }),
      outcome: fc.option(line, { nil: null }),
      steps: fc.array(fc.record({ text: line, done: fc.boolean() }), {
        maxLength: 4,
      }),
      clues: fc.array(
        fc.oneof(
          fc.record({
            kind: fc.constant("text" as const),
            text: line,
            gm: fc.boolean(),
          }),
          fc.record({
            kind: fc.constant("claim" as const),
            claim: fc.constantFrom("k_abc", "told-1"),
          }),
        ),
        { maxLength: 3 },
      ),
      deadline: fc.option(fc.constantFrom("c1", "c27"), { nil: null }),
      movedAt: fc.nat({ max: 100_000 }),
    });
    fc.assert(
      fc.property(fc.array(quest, { maxLength: 6 }), (drafts) => {
        const qs: Quest[] = drafts.map((d, i) => ({
          ...d,
          id: `q${i + 1}`,
          giver: i % 2 ? "hollis" : null,
          owner: d.kind === "personal" ? "wren" : null,
          made: i + 1,
          moved: i + 2,
        }));
        const back = parseQuests(serializeQuests(qs));
        expect(back).toEqual({ ok: true, quests: qs });
      }),
    );
  });
});

describe("quest decisions", () => {
  it("never reuses an id a hand-written file already holds: it refuses, never stepping past it (review m13 fixes 1 P3-7)", () => {
    const hand = add([], 4, { kind: "side" });
    const r = decideQuestAdd(
      {
        title: "Quest 4",
        goal: "Do the thing.",
        stakes: null,
        giver: null,
        owner: null,
        steps: [],
        kind: "side",
      } as unknown as Parameters<typeof decideQuestAdd>[0],
      { quests: hand, entities: new Map() } as unknown as Parameters<
        typeof decideQuestAdd
      >[1],
      { seq: 4, ts: "", today: "2026-01-01", minute: 0 },
    );
    expect(isRefusal(r) && r.code).toBe("ID_TAKEN");
    expect(add(hand, 5, { kind: "side" }).map((q) => q.id)).toEqual([
      "q4",
      "q5",
    ]);
  });
  it("adds a quest with an id from its event, never from a count", () => {
    const qs = add([], 17, { kind: "side" });
    expect(qs[0]).toMatchObject({
      id: "q17",
      status: "open",
      made: 17,
      moved: 17,
    });
  });
  it("keeps exactly one open main quest", () => {
    const qs = add([], 2, { kind: "main" });
    const second = decideQuestAdd(
      {
        title: "Another",
        kind: "main",
        goal: "x",
        stakes: null,
        giver: null,
        owner: null,
        steps: [],
      },
      { quests: qs, entities },
      ctx(3),
    );
    expect(code(second)).toBe("MAIN_QUEST_EXISTS");
    const closed = questsOf(
      ok(
        decideQuestClose(
          { id: "q2", status: "failed", outcome: "Too late." },
          qs,
          ctx(4),
        ),
      ),
    );
    expect(
      add(closed, 5, { kind: "main" }).filter((q) => q.kind === "main"),
    ).toHaveLength(2);
  });
  it("refuses a bad kind, a missing goal, an owner on the wrong kind, and unknown entities", () => {
    const base = {
      title: "T",
      goal: "G",
      stakes: null,
      giver: null,
      owner: null,
      steps: [],
    };
    const d = (i: Partial<QuestAddInput>) =>
      code(
        decideQuestAdd(
          { ...base, kind: "side", ...i },
          { quests: [], entities },
          ctx(2),
        ),
      );
    expect(d({ kind: "epic" })).toBe("USAGE");
    expect(d({ goal: null })).toBe("USAGE");
    expect(d({ kind: "personal" })).toBe("USAGE");
    expect(d({ owner: "wren" })).toBe("USAGE");
    expect(d({ kind: "personal", owner: "hollis" })).toBe("NOT_A_CHARACTER");
    expect(d({ kind: "personal", owner: "nobody" })).toBe("UNKNOWN_ENTITY");
    expect(d({ giver: "nobody" })).toBe("UNKNOWN_ENTITY");
    expect(d({ title: "<!-- x -->" })).toBe("BAD_TEXT");
    expect(d({ steps: ["# heading"] })).toBe("BAD_TEXT");
  });
  it("adds steps, marks them done, and counts each as progress", () => {
    let qs = add([], 2, { kind: "side", steps: ["One"] });
    qs = questsOf(
      ok(decideQuestStep({ id: "q2", text: "Two", done: null }, qs, ctx(8))),
    );
    expect(qs[0]?.moved).toBe(8);
    const p = ok(
      decideQuestStep({ id: "q2", text: null, done: 1 }, qs, ctx(9)),
    );
    expect(p.output).toMatchObject({ stepNo: 1, nextStep: "Two" });
    qs = questsOf(p);
    expect(qs[0]?.steps).toEqual([
      { text: "One", done: true },
      { text: "Two", done: false },
    ]);
    expect(
      code(decideQuestStep({ id: "q2", text: null, done: 1 }, qs, ctx(10))),
    ).toBe("UNKNOWN_STEP");
    expect(
      code(decideQuestStep({ id: "q2", text: null, done: 3 }, qs, ctx(10))),
    ).toBe("UNKNOWN_STEP");
    expect(
      code(decideQuestStep({ id: "q9", text: "x", done: null }, qs, ctx(10))),
    ).toBe("UNKNOWN_QUEST");
    expect(
      code(decideQuestStep({ id: "q2", text: "x", done: 1 }, qs, ctx(10))),
    ).toBe("USAGE");
  });
  it("ties a clue to a party claim, or keeps it as text", () => {
    let qs = add([], 2, { kind: "side" });
    qs = questsOf(
      ok(
        decideQuestClue(
          { id: "q2", clue: "k_abc", gm: false },
          qs,
          new Set(["k_abc"]),
          ctx(3),
        ),
      ),
    );
    qs = questsOf(
      ok(
        decideQuestClue(
          { id: "q2", clue: "Mud on the stairs", gm: false },
          qs,
          new Set(),
          ctx(4),
        ),
      ),
    );
    qs = questsOf(
      ok(
        decideQuestClue(
          { id: "q2", clue: "The miller lies", gm: true },
          qs,
          new Set(),
          ctx(5),
        ),
      ),
    );
    expect(qs[0]?.clues).toEqual([
      { kind: "claim", claim: "k_abc" },
      { kind: "text", text: "Mud on the stairs", gm: false },
      { kind: "text", text: "The miller lies", gm: true },
    ]);
    // a GM-only clue leaves where the quest last moved as it was (review m10-fixes-5 P1-1)
    expect([qs[0]?.moved, qs[0]?.movedAt]).toEqual([4, 0]);
  });
  it("a GM-only clue on a public quest shows in the GM's view alone (review m10-fixes-5 P1-1)", () => {
    const qs = add([], 2, { kind: "main" });
    const asEvent = (p: Plan, seq: number): EventLine => ({
      v: 1,
      seq,
      id: `ev-${seq}`,
      ts: "t",
      minute: 0,
      command: p.command,
      summary: p.summary,
      data: p.data,
      files: [],
      rolls: [],
      undoes: null,
      undoable: true,
    });
    const gm = asEvent(
      ok(
        decideQuestClue(
          { id: "q2", clue: "The miller lies", gm: true },
          qs,
          new Set(),
          ctx(3),
        ),
      ),
      3,
    );
    const open = asEvent(
      ok(
        decideQuestClue(
          { id: "q2", clue: "Mud on the stairs", gm: false },
          qs,
          new Set(),
          ctx(4),
        ),
      ),
      4,
    );
    const context = eventContext([gm, open], []);
    for (const spec of [
      { kind: "party" },
      { kind: "character", id: "wren" },
    ] as const) {
      expect(eventFor(lens(spec), gm, context), spec.kind).toBeNull();
      expect(eventFor(lens(spec), open, context)).toContain(
        "Mud on the stairs",
      );
    }
    expect(eventFor(lens({ kind: "gm" }), gm, context)).toContain("GM only");
  });
  it("schedules a deadline on the world clock; a secret quest's is GM-only; a new one replaces it", () => {
    const qs = add(add([], 2, { kind: "side" }), 3, { kind: "secret" });
    const p = ok(
      decideQuestDeadline(
        { id: "q2", text: "The fair opens.", in: "2d", at: null },
        { quests: qs, entities, calendar: null },
        ctx(4),
      ),
    );
    const s1 = p.state as EngineState;
    expect(s1.schedule.pending).toEqual([
      {
        id: "c1",
        text: "The fair opens.",
        due: 2 * 24 * 60,
        at: null,
        gm: false,
        made: 4,
      },
    ]);
    const qs1 = questsOf(p);
    expect(qs1[0]?.deadline).toBe("c1");
    const p2 = ok(
      decideQuestDeadline(
        { id: "q3", text: "The cult strikes.", in: "1d", at: null },
        { quests: qs1, entities, calendar: null },
        ctx(5, s1),
      ),
    );
    expect((p2.state as EngineState).schedule.pending[1]).toMatchObject({
      id: "g1",
      gm: true,
    });
    expect(p2.output).not.toHaveProperty("text");
    expect(p2.summary).not.toContain("cult");
    const p3 = ok(
      decideQuestDeadline(
        { id: "q2", text: "The fair opens early.", in: "1d", at: null },
        { quests: questsOf(p2), entities, calendar: null },
        ctx(6, p2.state),
      ),
    );
    expect((p3.state as EngineState).schedule.pending.map((c) => c.id)).toEqual(
      ["g1", "c2"],
    );
  });
  it("closes a quest with its outcome, and a closed quest stays closed", () => {
    const qs = add([], 2, { kind: "side" });
    expect(
      code(
        decideQuestClose({ id: "q2", status: "", outcome: "x" }, qs, ctx(3)),
      ),
    ).toBe("USAGE");
    expect(
      code(
        decideQuestClose(
          { id: "q2", status: "done", outcome: null },
          qs,
          ctx(3),
        ),
      ),
    ).toBe("USAGE");
    const closed = questsOf(
      ok(
        decideQuestClose(
          { id: "q2", status: "abandoned", outcome: "They left." },
          qs,
          ctx(3),
        ),
      ),
    );
    expect(closed[0]).toMatchObject({
      status: "abandoned",
      outcome: "They left.",
    });
    expect(
      code(
        decideQuestStep({ id: "q2", text: "x", done: null }, closed, ctx(4)),
      ),
    ).toBe("QUEST_CLOSED");
  });
  it("tells nothing of a secret quest in what it answers or summarises beyond its id", () => {
    const p = ok(
      decideQuestAdd(
        {
          title: "The cult below",
          kind: "secret",
          goal: "Stop the summoning.",
          stakes: "The town burns.",
          giver: null,
          owner: null,
          steps: ["Find the cellar"],
        },
        { quests: [], entities },
        ctx(2),
      ),
    );
    expect(JSON.stringify(p.output)).not.toMatch(/cult|summoning|cellar/);
    expect(JSON.stringify(p.data)).not.toMatch(/cult|summoning|cellar/);
  });
});

describe("closing a quest", () => {
  it("cancels its pending deadline in the same event, and leaves other consequences alone", () => {
    const qs = add(add([], 2, { kind: "side" }), 3, { kind: "side" });
    const d1 = ok(
      decideQuestDeadline(
        { id: "q2", text: "Doom.", in: "2d", at: null },
        { quests: qs, entities, calendar: null },
        ctx(4),
      ),
    );
    const d2 = ok(
      decideQuestDeadline(
        { id: "q3", text: "Other doom.", in: "3d", at: null },
        { quests: questsOf(d1), entities, calendar: null },
        ctx(5, d1.state),
      ),
    );
    const engine = d2.state as EngineState;
    const p = ok(
      decideQuestClose(
        { id: "q2", status: "done", outcome: "Saved." },
        questsOf(d2),
        ctx(6, engine),
      ),
    );
    expect((p.state as EngineState).schedule.pending.map((c) => c.id)).toEqual([
      "c2",
    ]);
    expect(p.data).toMatchObject({ action: "close", cancelled: "c1" });
    expect(p.output).toMatchObject({ questDeadline: "c1" });
    expect(p.summary).toContain("deadline c1 cancelled");
  });
  it("changes no state when the deadline already fired, or there was none", () => {
    const qs = add([], 2, { kind: "side" });
    expect(
      ok(
        decideQuestClose(
          { id: "q2", status: "failed", outcome: "Lost." },
          qs,
          ctx(3),
        ),
      ).state,
    ).toBeUndefined();
    const d = ok(
      decideQuestDeadline(
        { id: "q2", text: "Doom.", in: "1h", at: null },
        { quests: qs, entities, calendar: null },
        ctx(4),
      ),
    );
    const fired = ok(
      decideQuestClose(
        { id: "q2", status: "failed", outcome: "Too late." },
        questsOf(d),
        ctx(5),
      ),
    );
    expect(fired.state).toBeUndefined();
    expect(fired.data).not.toHaveProperty("cancelled");
  });
});

describe("who sees a quest", () => {
  const qs = add(
    add(add(add([], 2, { kind: "main" }), 3, { kind: "side" }), 4, {
      kind: "personal",
      owner: "wren",
    }),
    5,
    { kind: "secret" },
  );
  const byId = (id: string) => qs.find((q) => q.id === id) as Quest;
  it("main and side: every view; personal: its owner; secret: who learned of it; the GM: all", () => {
    const cases: [ViewSpec, readonly Claim[], string[]][] = [
      [{ kind: "gm" }, [], ["q2", "q3", "q4", "q5"]],
      [{ kind: "party" }, [], ["q2", "q3", "q4"]],
      [{ kind: "character", id: "tamsin" }, [], ["q2", "q3"]],
      [{ kind: "character", id: "wren" }, [], ["q2", "q3", "q4"]],
      [{ kind: "party" }, [learned("tamsin", "q5")], ["q2", "q3", "q4", "q5"]],
      [
        { kind: "character", id: "wren" },
        [learned("tamsin", "q5")],
        ["q2", "q3", "q4"],
      ],
      [
        { kind: "character", id: "tamsin" },
        [learned("tamsin", "q5")],
        ["q2", "q3", "q5"],
      ],
      [
        { kind: "party" },
        [learned("tamsin", "q5", { state: "forgotten" })],
        ["q2", "q3", "q4"],
      ],
      [
        { kind: "party" },
        [learned("tamsin", "q5", { gmOnly: true })],
        ["q2", "q3", "q4"],
      ],
      [{ kind: "party" }, [learned("hollis", "q5")], ["q2", "q3", "q4"]],
    ];
    for (const [spec, claims, ids] of cases) {
      const l = lens(spec, claims);
      expect(
        qs.filter((q) => questVisible(q, l, claims)).map((q) => q.id),
        JSON.stringify(spec),
      ).toEqual(ids);
      expect(
        questList(qs, l, world(claims))
          .map((v) => v.id)
          .sort(),
      ).toEqual(ids);
    }
    expect(questVisible(byId("q5"), lens({ kind: "gm" }), [])).toBe(true);
  });
  it("shows a giver by the name the view knows", () => {
    const g = add([], 2, { kind: "side", giver: "pilgrim" });
    expect(questList(g, lens({ kind: "party" }), world())[0]?.givenBy).toEqual({
      name: "a hooded pilgrim",
    });
    expect(questList(g, lens({ kind: "gm" }), world())[0]?.givenBy).toEqual({
      id: "pilgrim",
      name: "Sister Ide",
    });
  });
});

const C = "bdfgklmnprstvz";
const V = "aeiou";
const word = fc
  .array(
    fc.tuple(
      fc.constantFrom(...C),
      fc.constantFrom(...V),
      fc.constantFrom(...C),
    ),
    {
      minLength: 3,
      maxLength: 3,
    },
  )
  .map((ss) => ss.map((s) => s.join("")).join(""));

describe("a secret quest never reaches a player view before someone learns of it (property)", () => {
  it("quest list, history and check, in every player view", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            kind: fc.constantFrom(
              "main",
              "side",
              "secret",
              "personal" as const,
            ),
            words: fc.array(word, { minLength: 4, maxLength: 4 }),
            learner: fc.option(fc.constantFrom("wren", "tamsin", "hollis"), {
              nil: null,
            }),
            forgotten: fc.boolean(),
            deadline: fc.boolean(),
            stepDone: fc.boolean(),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        fc.constantFrom<ViewSpec>(
          { kind: "party" },
          { kind: "character", id: "wren" },
          { kind: "character", id: "tamsin" },
        ),
        (drafts, spec) => {
          let quests: Quest[] = [];
          let engine: EngineState = defaultEngine;
          const events: EventLine[] = [];
          const claims: Claim[] = [];
          let seq = 1;
          const log = (p: Plan) => {
            events.push({
              v: 1,
              seq,
              id: `ev-${seq}`,
              ts: "t",
              minute: engine.clock,
              command: p.command,
              summary: p.summary,
              data: p.data,
              files: [],
              rolls: [],
              undoes: null,
              undoable: true,
            });
            quests = questsOf(p);
            if (p.state) engine = p.state;
            seq++;
          };
          for (const d of drafts) {
            const [title = "", goal = "", step = "", doom = ""] = d.words;
            const kind =
              d.kind === "main" && quests.some((q) => q.kind === "main")
                ? "side"
                : d.kind;
            const r = decideQuestAdd(
              {
                title,
                kind,
                goal,
                stakes: goal,
                giver: null,
                owner: kind === "personal" ? "wren" : null,
                steps: [step],
              },
              { quests, entities },
              ctx(seq, engine),
            );
            const added = ok(r);
            const id = `q${seq}`;
            log(added);
            if (d.stepDone)
              log(
                ok(
                  decideQuestStep(
                    { id, text: null, done: 1 },
                    quests,
                    ctx(seq, engine),
                  ),
                ),
              );
            if (d.deadline)
              log(
                ok(
                  decideQuestDeadline(
                    { id, text: doom, in: "3h", at: null },
                    { quests, entities, calendar: null },
                    ctx(seq, engine),
                  ),
                ),
              );
            if (d.learner)
              claims.push(
                learned(
                  d.learner,
                  id,
                  d.forgotten ? { state: "forgotten" } : {},
                ),
              );
          }
          const l = lens(spec, claims);
          const viewers = l.viewers;
          const shown = JSON.stringify([
            questList(quests, l, world(claims, engine)),
            events.map((e) => eventFor(l, e, eventContext(events, []))),
            questIssues(quests, {
              setUp: true,
              eventsSince: (s: number) => seq - s,
              engine,
              calendar: null,
              config,
              entities,
            }).filter((i) => !i.secret),
          ]);
          for (const q of quests) {
            if (q.kind !== "secret") continue;
            const knows = claims.some(
              (c) =>
                c.about.id === q.id &&
                c.state !== "forgotten" &&
                viewers.includes(c.holder),
            );
            const words = [q.title, q.goal, ...q.steps.map((s) => s.text)];
            const pending = engine.schedule.pending.find(
              (c) => c.id === q.deadline,
            );
            if (!knows) {
              for (const w of words) expect(shown).not.toContain(w);
              expect(shown).not.toContain(`"${q.id}"`);
              expect(shown).not.toContain(`${q.id} `);
              expect(shown).not.toContain(`${q.id}'`);
            }
            if (pending) expect(shown).not.toContain(pending.text);
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("check's quest warnings", () => {
  const base: Parameters<typeof questIssues>[1] = {
    setUp: true,
    eventsSince: (s: number) => 2 - s,
    engine: defaultEngine,
    calendar: null,
    config,
    entities,
  };
  const codes = (qs: readonly Quest[], w: Partial<typeof base> = {}) =>
    questIssues(qs, { ...base, ...w }).map((i) => i.code);
  it("no open main quest in a set-up campaign; none while in setup", () => {
    expect(codes([])).toEqual(["NO_MAIN_QUEST"]);
    expect(codes([], { setUp: false })).toEqual([]);
  });
  it("an open quest with no step left", () => {
    expect(codes(add([], 2, { kind: "main" }))).toEqual(["QUEST_NO_NEXT_STEP"]);
    expect(codes(add([], 2, { kind: "main", steps: ["Go"] }))).toEqual([]);
  });
  it("a view counts toward a stall only the events it shows, the GM's every one", () => {
    const ev = (seq: number, shown = true) => ({ seq, shown });
    const events = [ev(1), ev(2, false), ev(3), ev(4, false), ev(5)];
    const party = seenSince(events, (e) => e.shown);
    expect(party(0)).toBe(3);
    expect(party(1)).toBe(2);
    expect(party(3)).toBe(1);
    expect(seenSince(events, () => true)(1)).toBe(4);
  });
  it("a view's stall starts at the latest event it shows that touched the quest or thread", () => {
    const ev = (
      seq: number,
      command: string,
      data: Record<string, unknown>,
      shown = true,
      undoes: number | null = null,
    ) => ({ seq, minute: seq * 100, command, data, undoes, shown });
    const events = [
      ev(1, "quest", { action: "add", quest: "q0" }),
      ev(2, "thread", { action: "add", thread: "th2" }),
      ev(3, "quest", { action: "clue", quest: "q0", gm: true }, false),
      ev(4, "clue", { action: "found", thread: "th2" }, false),
      ev(5, "quest", { action: "step", quest: "q0" }),
      ev(6, "undo", {}, true, 5),
      ev(7, "quest", { action: "close", quest: "q0" }),
    ];
    const party = lastTouches(events, (e) => e.shown);
    expect(party.quest("q0")).toEqual({ seq: 1, at: 100 });
    expect(party.thread("th2")).toEqual({ seq: 2, at: 200 });
    expect(party.quest("q9")).toBeNull();
    const gm = lastTouches(events, () => true);
    expect(gm.quest("q0")).toEqual({ seq: 3, at: 300 });
    expect(gm.thread("th2")).toEqual({ seq: 4, at: 400 });
    const qs = add([], 2, { kind: "main", steps: ["Go"] });
    const late = { ...defaultEngine, clock: STALL_DAYS * 24 * 60 + 100 };
    expect(codes(qs, { engine: late, touched: () => null })).toEqual([
      "QUEST_STALLED",
    ]);
    expect(
      codes(qs, { engine: late, touched: () => ({ seq: 2, at: 200 }) }),
    ).toEqual([]);
  });
  it("an event a view does not see never moves where its stall starts (property)", () => {
    const event = fc.record({
      command: fc.constantFrom("quest", "thread", "clue", "record"),
      action: fc.constantFrom("add", "step", "clue", "close", "found"),
      id: fc.constantFrom("q0", "th2"),
      shown: fc.boolean(),
    });
    fc.assert(
      fc.property(fc.array(event, { maxLength: 20 }), (raw) => {
        const lines = raw.map((r, i) => ({
          seq: i + 1,
          minute: i * 7,
          command: r.command,
          data: {
            action: r.action,
            ...(r.id.startsWith("q") ? { quest: r.id } : { thread: r.id }),
          },
          undoes: null,
          shown: r.shown,
        }));
        const all = lastTouches(lines, (e) => e.shown);
        const seenOnly = lastTouches(
          lines.filter((e) => e.shown),
          () => true,
        );
        for (const id of ["q0", "th2"]) {
          expect(all.quest(id)).toEqual(seenOnly.quest(id));
          expect(all.thread(id)).toEqual(seenOnly.thread(id));
        }
      }),
      { numRuns: 300 },
    );
  });
  it(`no progress for ${STALL_EVENTS} events or ${STALL_DAYS} in-game days`, () => {
    const qs = add([], 2, { kind: "main", steps: ["Go"] });
    expect(
      codes(qs, { eventsSince: (s: number) => 2 + STALL_EVENTS - 1 - s }),
    ).toEqual([]);
    expect(
      codes(qs, { eventsSince: (s: number) => 2 + STALL_EVENTS - s }),
    ).toEqual(["QUEST_STALLED"]);
    const late = { ...defaultEngine, clock: STALL_DAYS * 24 * 60 };
    expect(codes(qs, { engine: late })).toEqual(["QUEST_STALLED"]);
  });
  it("a deadline within the next in-game day, and one that has passed", () => {
    const qs = add([], 2, { kind: "main", steps: ["Go"] });
    const far = ok(
      decideQuestDeadline(
        { id: "q2", text: "Doom.", in: "3d", at: null },
        { quests: qs, entities, calendar: null },
        ctx(3),
      ),
    );
    const engine = far.state as EngineState;
    expect(
      codes(questsOf(far), { engine, eventsSince: (s: number) => 3 - s }),
    ).toEqual([]);
    expect(
      codes(questsOf(far), {
        engine: { ...engine, clock: 2 * 24 * 60 + 1 },
        eventsSince: (s: number) => 3 - s,
      }),
    ).toEqual(["QUEST_DEADLINE_NEAR"]);
    expect(
      codes(questsOf(far), {
        engine: defaultEngine,
        eventsSince: (s: number) => 3 - s,
      }),
    ).toEqual(["QUEST_DEADLINE_PASSED"]);
  });
  it("marks a secret quest's warnings, so the party view can leave them out", () => {
    const qs = add(add([], 2, { kind: "main", steps: ["Go"] }), 3, {
      kind: "secret",
    });
    expect(questIssues(qs, base).map((i) => [i.code, i.secret])).toEqual([
      ["QUEST_NO_NEXT_STEP", true],
    ]);
  });
});
