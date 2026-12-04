// Session zero (ADR 0002): the questions, the file that keeps the answers, and the gate that
// keeps play waiting until it is done.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { validateWrite } from "../src/campaign/fileKinds.ts";
import type { Noop, Plan } from "../src/commands/plan.ts";
import {
  decideModulesAnswer,
  decideSetupAnswer,
  decideSetupAsk,
  decideSetupDone,
  gatePhase,
  MODULES_QUESTION,
  nextMirror,
  readSessionZero,
  SETUP_COMMANDS,
  sessionZeroIssues,
  setupGate,
  setupPhase,
  setupRecordIssues,
  setupView,
} from "../src/commands/setup.ts";
import { isWritablePath } from "../src/commands/undo.ts";
import { isRefusal, type Refusal } from "../src/errors.ts";
import type { EventLine } from "../src/log/events.ts";
import { EVENT_SPECS } from "../src/log/registry.ts";
import {
  MAX_ANSWER,
  newSessionZero,
  nextQuestion,
  parseSessionZero,
  SESSION_ZERO_PATH,
  SETUP_QUESTIONS,
  type SessionZero,
  serializeSessionZero,
  validAnswer,
} from "../src/story/sessionZero.ts";
import { written } from "./helpers.ts";

/**
 * One answer as the CLI records it: the modules question names module ids (here none, the
 * core alone) and switches them in the same event; every other question takes the player's words.
 */
const answerQ = (
  input: { id: string; answer: string | null; youDecide: boolean },
  sz: SessionZero,
) =>
  input.id === MODULES_QUESTION
    ? decideModulesAnswer(
        { ids: ["none"], youDecide: input.youDecide },
        sz,
        defaultConfig("X"),
        { fighting: false, tables: new Map() },
      )
    : decideSetupAnswer(input, sz);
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
const after = (p: Plan): SessionZero => {
  const z = parseSessionZero(written(p.changes[0]));
  if (!z.ok) throw new Error(z.issues.join(","));
  return z.value;
};
const answerAll = (sz: SessionZero) =>
  sz.answers.reduce(
    (z, a) =>
      after(ok(answerQ({ id: a.id, answer: null, youDecide: true }, z))),
    sz,
  );

describe("the setup questions", () => {
  it("are the eleven of ADR 0002 and the modules of ADR 0004, in order", () => {
    expect(SETUP_QUESTIONS.map((q) => q.id)).toEqual([
      "game",
      "setting",
      "modules",
      "tone",
      "limits",
      "party",
      "characters",
      "danger",
      "dice",
      "goal",
      "narration",
      "opening",
    ]);
    for (const q of SETUP_QUESTIONS) {
      expect(q.why.length).toBeGreaterThan(10);
      expect(q.ask.length).toBeGreaterThan(10);
      expect(q.youDecide.length).toBeGreaterThan(10);
    }
  });
  it("are asked one at a time, in order", () => {
    let sz = newSessionZero();
    for (const q of SETUP_QUESTIONS) {
      expect(nextQuestion(sz)?.id).toBe(q.id);
      expect(setupView(sz, false).nextQuestion?.askAs).toBe(q.ask);
      sz = after(
        ok(
          answerQ(
            { id: q.id, answer: `Answer to ${q.id}`, youDecide: false },
            sz,
          ),
        ),
      );
    }
    expect(nextQuestion(sz)).toBeNull();
  });
});

describe("the session zero file", () => {
  it("is a path commands may write, and reads back", () => {
    expect(isWritablePath(SESSION_ZERO_PATH)).toBe(true);
    const text = serializeSessionZero(newSessionZero());
    expect(validateWrite(SESSION_ZERO_PATH, text)).toBeNull();
    expect(validateWrite(SESSION_ZERO_PATH, "# nothing\n")?.code).toBe(
      "BAD_INPUT",
    );
    expect(text).toContain(
      "## Limits: lines and veils\n<!-- q:limits open -->",
    );
  });
  it("round-trips any answers (property)", () => {
    const answer = fc
      .array(
        fc.oneof(
          fc.string({ minLength: 1, maxLength: 40 }),
          fc.constantFrom(
            "Lines: spiders.",
            "Veils: torture",
            "None.",
            "  - a list item",
          ),
        ),
        { minLength: 1, maxLength: 5 },
      )
      .map((ls) => ls.join("\n"));
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(fc.nat({ max: 10 }), fc.option(answer, { nil: null })),
          {
            maxLength: 12,
          },
        ),
        fc.boolean(),
        (steps, done) => {
          let sz: SessionZero = {
            ...newSessionZero(),
            status: done ? "done" : "setup",
          };
          for (const [i, a] of steps) {
            const id = SETUP_QUESTIONS[i]?.id ?? "game";
            const r = answerQ({ id, answer: a, youDecide: a === null }, sz);
            if (isRefusal(r)) {
              expect(
                a === null || !validAnswer(a.trim()) || a.length > MAX_ANSWER,
              ).toBe(true);
              continue;
            }
            if ("noop" in r) continue;
            sz = after(r);
          }
          const text = serializeSessionZero(sz);
          const back = parseSessionZero(text);
          expect(back.ok).toBe(true);
          if (back.ok) expect(back.value).toEqual(sz);
        },
      ),
    );
  });
  it("keeps the player's words, and marks what they left to the GM", () => {
    let sz = newSessionZero();
    sz = after(
      ok(
        answerQ(
          {
            id: "limits",
            answer: "Lines: no spiders.\nVeils: torture stays off-screen.",
            youDecide: false,
          },
          sz,
        ),
      ),
    );
    sz = after(ok(answerQ({ id: "tone", answer: null, youDecide: true }, sz)));
    const text = serializeSessionZero(sz);
    expect(text).toContain(
      "## Limits: lines and veils\n<!-- q:limits answered -->\nLines: no spiders.\nVeils: torture stays off-screen.\n",
    );
    expect(text).toContain(
      "## Tone\n<!-- q:tone you-decide -->\n_The player left this to the GM._\n",
    );
    expect(setupView(sz, false).limitsText).toBe(
      "Lines: no spiders.\nVeils: torture stays off-screen.",
    );
  });
  it("refuses a file it cannot read, and a campaign without one is set up", () => {
    expect(readSessionZero(null, "legacy")).toMatchObject({ status: "done" });
    expect(code(readSessionZero("garbage", "setup"))).toBe("BAD_FILE");
    const text = serializeSessionZero(newSessionZero());
    for (const broken of [
      text.replace("<!-- q:tone open -->", "<!-- q:tone maybe -->"),
      text.replace("## Tone\n<!-- q:tone open -->\n", ""),
      text.replace(
        "<!-- q:tone open -->",
        "<!-- q:tone open -->\n### a heading",
      ),
      text.replace(
        "<!-- q:tone open -->",
        "<!-- q:tone open -->\nan answer on an open question",
      ),
      `${text}\n## Again\n<!-- q:tone open -->\n`,
      text.replace("status:setup", "status:later"),
    ])
      expect(parseSessionZero(broken).ok, broken).toBe(false);
  });
});

describe("answers", () => {
  it("re-answering replaces; the same answer again changes nothing", () => {
    let sz = newSessionZero();
    sz = after(
      ok(answerQ({ id: "dice", answer: "Show all", youDecide: false }, sz)),
    );
    const p = ok(
      answerQ({ id: "dice", answer: "Roll secret ones", youDecide: false }, sz),
    );
    expect(p.data).toMatchObject({
      action: "answer",
      question: "dice",
      replaced: true,
    });
    expect(after(p).answers.find((a) => a.id === "dice")?.text).toBe(
      "Roll secret ones",
    );
    expect(
      code(answerQ({ id: "dice", answer: "Show all", youDecide: false }, sz)),
    ).toBe("NOOP");
  });
  it("refuses an unknown question, bad text, and an answer with --you-decide", () => {
    const sz = newSessionZero();
    expect(
      code(answerQ({ id: "nope", answer: "x", youDecide: false }, sz)),
    ).toBe("UNKNOWN_QUESTION");
    for (const bad of [
      "<!-- x -->",
      "# heading",
      "a\n## heading",
      "x".repeat(MAX_ANSWER + 1),
      "a\u0007b",
    ])
      expect(
        code(answerQ({ id: "game", answer: bad, youDecide: false }, sz)),
        bad,
      ).toBe("BAD_TEXT");
    expect(
      code(answerQ({ id: "game", answer: "x", youDecide: true }, sz)),
    ).toBe("USAGE");
    expect(
      code(answerQ({ id: "game", answer: null, youDecide: false }, sz)),
    ).toBe("USAGE");
  });
  it("the GM may add questions, asked after Bardo's", () => {
    let sz = newSessionZero();
    const p = ok(decideSetupAsk("Any favourite books?", sz));
    expect(p.output).toMatchObject({ questionId: "ask-1" });
    sz = after(p);
    sz = after(ok(decideSetupAsk("Music while we play?", sz)));
    expect(sz.answers.map((a) => a.id).slice(-2)).toEqual(["ask-1", "ask-2"]);
    expect(code(decideSetupAsk("any favourite books?", sz))).toBe(
      "QUESTION_EXISTS",
    );
    expect(code(decideSetupAsk("# no", sz))).toBe("BAD_TEXT");
    sz = SETUP_QUESTIONS.reduce(
      (z, q) =>
        after(ok(answerQ({ id: q.id, answer: null, youDecide: true }, z))),
      sz,
    );
    expect(nextQuestion(sz)?.id).toBe("ask-1");
  });
});

describe("setup done", () => {
  it("needs every question answered and a main quest, and lists what is missing", () => {
    const sz = newSessionZero();
    const r = decideSetupDone(sz, false);
    expect(code(r)).toBe("SETUP_INCOMPLETE");
    if (isRefusal(r)) {
      for (const q of SETUP_QUESTIONS) expect(r.message).toContain(q.id);
      expect(r.message).toContain("main quest");
    }
    const answered = answerAll(sz);
    const noQuest = decideSetupDone(answered, false);
    expect(code(noQuest)).toBe("SETUP_INCOMPLETE");
    if (isRefusal(noQuest)) expect(noQuest.message).not.toContain("game (");
    const p = ok(decideSetupDone(answered, true));
    expect(after(p).status).toBe("done");
    expect(code(decideSetupDone(after(p), true))).toBe("NOOP");
  });
});

const event = (
  seq: number,
  command: string,
  data: Record<string, unknown> = {},
  undoes: number | null = null,
): EventLine => ({
  v: 1,
  seq,
  id: `ev-${seq}`,
  ts: "t",
  minute: 0,
  command,
  summary: command,
  data,
  files: [],
  rolls: [],
  undoes,
  undoable: undoes === null,
});

describe("the setup phase comes from the log, never from the file alone", () => {
  const inSetup = serializeSessionZero(newSessionZero());
  const saysDone = serializeSessionZero({
    ...newSessionZero(),
    status: "done",
  });
  const started = [event(1, "init", { name: "C", setup: true })];
  const done = [...started, event(2, "setup", { action: "done" })];
  it("a campaign whose init started setup is in setup until a setup done stands", () => {
    expect(setupPhase(started, inSetup)).toBe("setup");
    expect(setupPhase(done, inSetup)).toBe("done");
    expect(setupPhase([...done, event(3, "undo", {}, 2)], inSetup)).toBe(
      "setup",
    );
  });
  it("a deleted, renamed or hand-edited file does not open it", () => {
    expect(setupPhase(started, null)).toBe("setup");
    expect(setupPhase(started, saysDone)).toBe("setup");
    expect(setupPhase(started, "garbage")).toBe("setup");
  });
  it("a campaign made before session zero is legacy, whatever its file says later", () => {
    expect(setupPhase([event(1, "init", { name: "C" })], null)).toBe("legacy");
    expect(setupPhase([], null)).toBe("legacy");
    expect(setupPhase([], saysDone)).toBe("legacy");
    expect(setupPhase([event(1, "roll", {})], saysDone)).toBe("legacy");
  });
  it("a log without init whose file says setup is in setup (a planted file opens nothing)", () => {
    expect(setupPhase([], inSetup)).toBe("setup");
  });
  it("the file's status follows the phase", () => {
    expect(readSessionZero(saysDone, "setup")).toMatchObject({
      status: "setup",
    });
    expect(readSessionZero(inSetup, "done")).toMatchObject({ status: "done" });
    expect(readSessionZero(null, "setup")).toMatchObject({ status: "setup" });
    const hint = readSessionZero("garbage", "setup");
    expect(isRefusal(hint) && hint.hint).toMatch(
      /Removing it does not finish session zero/,
    );
    expect(isRefusal(hint) && hint.hint).not.toMatch(/\bremove it\b/i);
  });
  it("check reports a missing file and an edited status as errors", () => {
    expect(
      sessionZeroIssues("setup", null, false).errors.map((e) => e.code),
    ).toEqual(["SESSION_ZERO_MISSING"]);
    expect(
      sessionZeroIssues("setup", saysDone, false).errors.map((e) => e.code),
    ).toEqual(["SESSION_ZERO_MISMATCH"]);
    expect(sessionZeroIssues("setup", inSetup, false)).toMatchObject({
      errors: [],
      warnings: [{ code: "SETUP_PENDING" }],
    });
    expect(sessionZeroIssues("legacy", null, false)).toEqual({
      errors: [],
      warnings: [],
    });
    expect(sessionZeroIssues("done", saysDone, true)).toEqual({
      errors: [],
      warnings: [],
    });
  });
});

describe("the setup gate", () => {
  const inSetup = serializeSessionZero(newSessionZero());
  const world = (sessionZeroText: string | null = inSetup) =>
    ({ phase: "setup", sessionZeroText, party: ["ash"] }) as const;
  // Every command name an event carries. Building waits for nothing; playing waits for session zero.
  const BUILD = [
    "init",
    "setup",
    "quest",
    "add",
    "rules",
    "world",
    "undo",
    "accept",
    "repair",
    "upgrade",
    "module",
    "guide",
    // table add builds; table roll plays, except as character creation (below)
    "table",
    // fight settings builds (how fights go); every other fight action plays (below)
    "fight",
    // M10: adding a thread or a clue builds; closing, reopening and finding play (below)
    "thread",
    "clue",
    // M11: profiles, bonds (starting relationships), factions and their members
    "profile",
    "bond",
    "faction",
    // M11: adding, showing and removing a clock builds; ticking it plays (below)
    "clock",
    // M12: the limits and the safety stop run everywhere: a safety edit is always possible
    "limits",
    "pause",
    // M12: character creation by rule builds, as add character does; seating the players too
    "create",
    "player",
    // M14: an exit, and a place made secret, are the world being built
    "exit",
    "hide",
    // M14: writing a puzzle builds; revealing it, a hint, an answer and a solve play
    "puzzle",
  ];
  const PLAY = [
    "roll",
    "record",
    "learn",
    "move",
    "travel",
    "time",
    "counter",
    "condition",
    "oracle",
    // M10: telling, doubting and play sessions
    "tell",
    "distrust",
    "session",
    // M12: advancement plays, and so does a handout
    "advance",
    "handout",
    // M14: a discovery and a change of the weather are the story moving
    "discover",
    "weather",
    // M14: downtime is time passing in the story
    "downtime",
  ];
  it("refuses exactly the commands that play while in setup", () => {
    expect([...SETUP_COMMANDS].sort()).toEqual([...BUILD].sort());
    for (const c of BUILD)
      expect(
        setupGate(
          c,
          world(),
          c === "fight"
            ? { action: "settings" }
            : c === "puzzle"
              ? { action: "add" }
              : {},
        ),
        c,
      ).toBeNull();
    for (const c of PLAY) {
      const r = setupGate(c, world(), c === "roll" ? { check: "notice" } : {});
      expect(r?.code, c).toBe("SETUP_PENDING");
      expect(r?.message).toContain(
        "Next question: game (The game and its rules)",
      );
    }
  });
  it("lets everything run once done, and in a campaign made before session zero", () => {
    for (const c of [...BUILD, ...PLAY]) {
      expect(setupGate(c, { ...world(), phase: "done" })).toBeNull();
      expect(setupGate(c, { ...world(null), phase: "legacy" })).toBeNull();
    }
  });
  it("tables: add builds; a roll is character creation only for a party character, never GM-only", () => {
    expect(setupGate("table", world(), { action: "add" })).toBeNull();
    expect(
      setupGate("table", world(), { action: "roll", who: "ash" }),
    ).toBeNull();
    for (const d of [
      { action: "roll" },
      { action: "roll", who: null },
      { action: "roll", who: "goblin" },
      { action: "roll", who: "ash", gm: true },
    ])
      expect(setupGate("table", world(), d)?.code, JSON.stringify(d)).toBe(
        "SETUP_PENDING",
      );
  });
  it("threads and clues: adding builds; closing, reopening a thread and finding a clue play (M10)", () => {
    expect(setupGate("thread", world(), { action: "add" })).toBeNull();
    expect(setupGate("clue", world(), { action: "add" })).toBeNull();
    for (const [c, action] of [
      ["thread", "close"],
      ["thread", "reopen"],
      ["clue", "found"],
    ])
      expect(
        setupGate(c ?? "", world(), { action })?.code,
        `${c} ${action}`,
      ).toBe("SETUP_PENDING");
  });
  it("fight settings builds; starting, turning, joining, leaving and ending a fight play (M9)", () => {
    expect(setupGate("fight", world(), { action: "settings" })).toBeNull();
    for (const action of ["start", "turn", "join", "leave", "end", undefined])
      expect(
        setupGate("fight", world(), { action })?.code,
        String(action),
      ).toBe("SETUP_PENDING");
  });
  it("a check with effects plays, effects, target and modifier alike (M9)", () => {
    for (const d of [
      { check: "strike", who: "ash", target: "goblin" },
      { check: "strike", who: "ash", target: "ash", mod: 1, modReason: "x" },
      {
        check: "strike",
        who: "ash",
        effects: { band: "hit", applied: [], defeated: [] },
      },
      { expr: "1d20", check: "strike", who: "ash" },
    ])
      expect(setupGate("roll", world(), d)?.code, JSON.stringify(d)).toBe(
        "SETUP_PENDING",
      );
  });
  it("a quest deadline waits like time schedule", () => {
    expect(setupGate("quest", world(), { action: "deadline" })?.code).toBe(
      "SETUP_PENDING",
    );
    expect(setupGate("quest", world(), { action: "add" })).toBeNull();
  });
  it("character creation: raw dice by nobody or a party character; =n counters and conditions on one", () => {
    const ok = [
      ["roll", { expr: "3d6" }],
      ["roll", { expr: "4d6kh3", who: "ash" }],
      ["roll", { expr: "2d6+1", who: null, check: null, vs: null }],
      ["counter", { id: "ash", set: true }],
      ["condition", { id: "ash" }],
    ] as const;
    for (const [c, d] of ok)
      expect(setupGate(c, world(), d), JSON.stringify(d)).toBeNull();
    const no = [
      ["roll", { expr: "2d6+WITS", who: "ash" }],
      ["roll", { expr: "6d10>=8", who: "ash" }],
      ["roll", { expr: "2d6", who: "goblin" }],
      ["roll", { expr: "2d6", who: "ash", check: "notice" }],
      ["roll", { expr: "2d6", vs: "goblin" }],
      ["roll", {}],
      ["counter", { id: "ash" }],
      ["counter", { id: "goblin", set: true }],
      ["condition", { id: "goblin" }],
    ] as const;
    for (const [c, d] of no)
      expect(setupGate(c, world(), d)?.code, JSON.stringify(d)).toBe(
        "SETUP_PENDING",
      );
  });
  it("fails closed on a file it cannot read (also for character creation), and on a command it does not know", () => {
    expect(setupGate("record", world("garbage"))?.code).toBe("BAD_FILE");
    expect(setupGate("roll", world("garbage"), { expr: "3d6" })?.code).toBe(
      "BAD_FILE",
    );
    expect(setupGate("add", world("garbage"))).toBeNull();
    expect(setupGate("something-new", world())?.code).toBe("SETUP_PENDING");
    expect(setupGate("record", world(null))?.message).toContain("is missing");
  });
  it("names the next open question, or says to finish", () => {
    const answered = answerAll(newSessionZero());
    expect(
      setupGate("record", world(serializeSessionZero(answered)))?.message,
    ).toContain("bardo setup done");
  });
});

describe("the phase mirrored in state.json (re-review P2-R1)", () => {
  const done = event(2, "setup", { action: "done" });
  it("moves only on init, setup done and the undo of a setup done", () => {
    expect(
      nextMirror(null, "legacy", event(1, "init", { setup: true }), []),
    ).toBe("setup");
    expect(nextMirror(null, "legacy", event(1, "init", {}), [])).toBe("legacy");
    expect(nextMirror("setup", "setup", done, [])).toBe("done");
    expect(nextMirror("done", "done", event(3, "undo", {}, 2), [done])).toBe(
      "setup",
    );
    expect(nextMirror("setup", "legacy", event(4, "add", {}), [])).toBe(
      "setup",
    );
    expect(nextMirror(null, "setup", event(4, "add", {}), [])).toBe("setup");
  });
  it("the gate stays in setup on any disagreement", () => {
    expect(gatePhase("legacy", "setup")).toBe("setup");
    expect(gatePhase("done", "setup")).toBe("setup");
    expect(gatePhase("legacy", "done")).toBe("setup");
    expect(gatePhase("done", "done")).toBe("done");
    expect(gatePhase("legacy", null)).toBe("legacy");
  });
  it("check reports a disagreement and a state ahead of the log", () => {
    expect(
      setupRecordIssues("legacy", "setup", 4, 4).map((i) => i.code),
    ).toEqual(["SETUP_STATE_MISMATCH"]);
    expect(
      setupRecordIssues("setup", "setup", 4, 1).map((i) => i.code),
    ).toEqual(["LOG_BEHIND_STATE"]);
    expect(setupRecordIssues("done", "done", 4, 4)).toEqual([]);
    expect(setupRecordIssues("legacy", null, 4, 4)).toEqual([]);
  });
});

describe("M11: the setup gate for people, factions and clocks", () => {
  // Building: what the GM sets up before the first scene (a person's profile, the bonds the
  // party starts with, the factions and who belongs to them, the clocks and their deadlines).
  // Play: a clock's tick is something happening in the story.
  const GATES: Readonly<Record<string, string>> = {
    "profile/*": "build",
    "bond/*": "build",
    "faction/add": "build",
    "faction/join": "build",
    "faction/leave": "build",
    "clock/add": "build",
    "clock/remove": "build",
    "clock/tick": "play",
  };
  it("pins each kind's side", () => {
    for (const [key, gate] of Object.entries(GATES)) {
      const [command = "", action = ""] = key.split("/");
      const spec = EVENT_SPECS.find(
        (k) => k.command === command && k.action === action,
      );
      expect(spec?.gate, key).toBe(gate);
    }
  });
});

describe("M12: the setup gate for safety, growth and the players", () => {
  // Building, and so open in setup: the limits, the pause and its resume (a safety edit and a
  // safety stop are always possible, and the pause gate lets them run while paused too), making
  // a character by the creation rule and placing its rolled values (character creation, as add
  // character is), and seating the players (who plays whom is decided at session zero).
  // Play: an advance and a handout are things happening in the story. Experience is a counter
  // change, under the counter's own rule (a first =n on a party character is creation).
  const GATES: Readonly<Record<string, string>> = {
    "limits/add": "build",
    "limits/remove": "build",
    "pause/pause": "build",
    "pause/resume": "build",
    "create/make": "build",
    "create/assign": "build",
    "player/add": "build",
    "player/remove": "build",
    "advance/*": "play",
    "handout/*": "play",
  };
  it("pins each kind's side", () => {
    for (const [key, gate] of Object.entries(GATES)) {
      const [command = "", action = ""] = key.split("/");
      const spec = EVENT_SPECS.find(
        (k) => k.command === command && k.action === action,
      );
      expect(spec?.gate, key).toBe(gate);
    }
  });
  it("runs only undo, the limits, pause and resume, the files' bookkeeping and the limits answer while paused", async () => {
    const { runsWhilePaused } = await import("../src/safety/pause.ts");
    const allowed = EVENT_SPECS.filter((k) =>
      runsWhilePaused(k.command, { action: k.action }),
    ).map((k) => `${k.command}/${k.action}`);
    expect([...new Set(allowed)].sort()).toEqual(
      [
        "limits/add",
        "limits/remove",
        "limits/*",
        "pause/pause",
        "pause/resume",
        "pause/*",
        "undo/*",
        // the files' own bookkeeping changes nothing in the game
        "accept/*",
        "repair/*",
        "guide/write",
        "guide/*",
        "upgrade/*",
      ].sort(),
    );
    expect(
      runsWhilePaused("setup", { action: "answer", question: "limits" }),
    ).toBe(true);
    expect(
      runsWhilePaused("setup", { action: "answer", question: "tone" }),
    ).toBe(false);
  });
});

describe("M13: the setup gate for gear, items and money", () => {
  // Building, and so open in setup: the currencies are the world pack's, written before play (no
  // event); the starting gear is add thing --at a character or a container, and a give to a party
  // character or into a container one of them carries, which is character creation (give's
  // creation test reads the container's holder); a starting purse is a counter's first =n on a
  // party character, under the counter's own creation rule.
  // Play: equipping, rolling an item, paying, buying and selling are things happening in the story.
  const GATES: Readonly<Record<string, string>> = {
    "equip/equip": "play",
    "equip/unequip": "play",
    "item/roll": "play",
    "pay/*": "play",
    "buy/*": "play",
    "sell/*": "play",
  };
  it("pins each kind's side", () => {
    for (const [key, gate] of Object.entries(GATES)) {
      const [command = "", action = ""] = key.split("/");
      const spec = EVENT_SPECS.find(
        (k) => k.command === command && k.action === action,
      );
      expect(spec?.gate, key).toBe(gate);
    }
  });
  const inSetup = serializeSessionZero(newSessionZero());
  const world = {
    phase: "setup",
    sessionZeroText: inSetup,
    party: ["ash"],
  } as const;
  it("starting gear into a party character's pack, and a starting purse, are creation", () => {
    expect(
      setupGate("give", world, {
        from: "camp",
        fromKind: "place",
        to: "pack",
        toHolder: "ash",
        forced: false,
      }),
    ).toBeNull();
    expect(
      setupGate("give", world, {
        from: "camp",
        fromKind: "place",
        to: "pack",
        forced: false,
      })?.code,
    ).toBe("SETUP_PENDING");
    expect(
      setupGate("counter", world, { id: "ash", name: "purse.mark", set: true }),
    ).toBeNull();
    // review m13 P2-4: closing or opening a container builds the scene, as adding it does; the
    // value and rarity of a thing a party character carries are their starting gear. Anything
    // else of a thing, or an NPC's door, still plays.
    expect(
      setupGate("condition", world, {
        id: "chest",
        name: "closed",
        container: true,
      }),
    ).toBeNull();
    expect(
      setupGate("condition", world, { id: "door", name: "closed" })?.code,
    ).toBe("SETUP_PENDING");
    expect(
      setupGate("set", world, {
        id: "sword",
        carrier: "ash",
        keys: ["value", "rarity"],
      }),
    ).toBeNull();
    expect(
      setupGate("set", world, { id: "sword", carrier: "ash", keys: ["mood"] })
        ?.code,
    ).toBe("SETUP_PENDING");
    expect(
      setupGate("set", world, { id: "sword", carrier: "orla", keys: ["value"] })
        ?.code,
    ).toBe("SETUP_PENDING");
    for (const c of ["equip", "item", "pay", "buy", "sell"])
      expect(
        setupGate(
          c,
          world,
          c === "item" || c === "equip"
            ? { action: c === "item" ? "roll" : "equip" }
            : {},
        )?.code,
        c,
      ).toBe("SETUP_PENDING");
  });
});

describe("M14: the setup gate for exploration", () => {
  // Building, and so open in setup: an exit (the map being drawn, hidden ways among it) and a
  // place made secret (what the party will have to find). Play: a discovery (a character finds
  // something, usually by a check) and a change of the weather (the world moving in the story).
  const GATES: Readonly<Record<string, string>> = {
    "exit/*": "build",
    "hide/*": "build",
    "discover/*": "play",
    "weather/*": "play",
  };
  it("pins each kind's side", () => {
    for (const [key, gate] of Object.entries(GATES)) {
      const [command = "", action = ""] = key.split("/");
      const spec = EVENT_SPECS.find(
        (k) => k.command === command && k.action === action,
      );
      expect(spec?.gate, key).toBe(gate);
    }
  });
});

describe("M14: the setup gate for encounters, downtime and puzzles", () => {
  // An encounter table is written by table add and rolled by table roll (pinned above): writing
  // one builds, a roll by no one plays. Downtime is time passing in the story, so it plays.
  // Writing a puzzle is preparing the story, so it builds; bringing it before the party, giving
  // a hint, an answer tried and a solve happen in play (review m14 P3-4).
  const GATES: Readonly<Record<string, string>> = {
    "downtime/*": "play",
    "puzzle/add": "build",
    "puzzle/reveal": "play",
    "puzzle/hint": "play",
    "puzzle/attempt": "play",
    "puzzle/solve": "play",
    "puzzle/*": "play",
  };
  it("pins each kind's side", () => {
    for (const [key, gate] of Object.entries(GATES)) {
      const [command = "", action = ""] = key.split("/");
      const spec = EVENT_SPECS.find(
        (k) => k.command === command && k.action === action,
      );
      expect(spec?.gate, key).toBe(gate);
    }
  });
});

describe("M16: the setup gate for the world's ticks", () => {
  // The ticks add no event of their own: they run inside the event that moves the clock
  // (time advance, move, travel, downtime, a fight round), whose side is pinned above. An
  // overrule takes back something the world did in the story, so it plays; and no tick runs
  // before session zero, since nothing moves the clock in setup.
  const GATES: Readonly<Record<string, string>> = {
    "overrule/*": "play",
  };
  it("pins each kind's side", () => {
    for (const [key, gate] of Object.entries(GATES)) {
      const [command = "", action = ""] = key.split("/");
      const spec = EVENT_SPECS.find(
        (k) => k.command === command && k.action === action,
      );
      expect(spec?.gate, key).toBe(gate);
    }
  });
});
