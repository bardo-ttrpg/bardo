// Session zero (ADR 0002): the questions, the file that keeps the answers, and the gate that
// keeps play waiting until it is done.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Noop, Plan } from "../src/commands/plan.ts";
import { validateWrite } from "../src/commands/plan.ts";
import {
  decideSetupAnswer,
  decideSetupAsk,
  decideSetupDone,
  readSessionZero,
  SETUP_COMMANDS,
  setupGate,
  setupView,
} from "../src/commands/setup.ts";
import { isWritablePath } from "../src/commands/undo.ts";
import { isRefusal, type Refusal } from "../src/errors.ts";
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
      after(
        ok(decideSetupAnswer({ id: a.id, answer: null, youDecide: true }, z)),
      ),
    sz,
  );

describe("the setup questions", () => {
  it("are the eleven of ADR 0002, in its order", () => {
    expect(SETUP_QUESTIONS.map((q) => q.id)).toEqual([
      "game",
      "setting",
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
      expect(setupView(sz, false).next?.ask).toBe(q.ask);
      sz = after(
        ok(
          decideSetupAnswer(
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
            const r = decideSetupAnswer(
              { id, answer: a, youDecide: a === null },
              sz,
            );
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
        decideSetupAnswer(
          {
            id: "limits",
            answer: "Lines: no spiders.\nVeils: torture stays off-screen.",
            youDecide: false,
          },
          sz,
        ),
      ),
    );
    sz = after(
      ok(decideSetupAnswer({ id: "tone", answer: null, youDecide: true }, sz)),
    );
    const text = serializeSessionZero(sz);
    expect(text).toContain(
      "## Limits: lines and veils\n<!-- q:limits answered -->\nLines: no spiders.\nVeils: torture stays off-screen.\n",
    );
    expect(text).toContain(
      "## Tone\n<!-- q:tone you-decide -->\n_The player left this to the GM._\n",
    );
    expect(setupView(sz, false).limits).toBe(
      "Lines: no spiders.\nVeils: torture stays off-screen.",
    );
  });
  it("refuses a file it cannot read, and a campaign without one is set up", () => {
    expect(readSessionZero(null)).toMatchObject({ status: "done" });
    expect(code(readSessionZero("garbage"))).toBe("BAD_FILE");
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
      ok(
        decideSetupAnswer(
          { id: "dice", answer: "Show all", youDecide: false },
          sz,
        ),
      ),
    );
    const p = ok(
      decideSetupAnswer(
        { id: "dice", answer: "Roll secret ones", youDecide: false },
        sz,
      ),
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
      code(
        decideSetupAnswer(
          { id: "dice", answer: "Show all", youDecide: false },
          sz,
        ),
      ),
    ).toBe("NOOP");
  });
  it("refuses an unknown question, bad text, and an answer with --you-decide", () => {
    const sz = newSessionZero();
    expect(
      code(
        decideSetupAnswer({ id: "nope", answer: "x", youDecide: false }, sz),
      ),
    ).toBe("UNKNOWN_QUESTION");
    for (const bad of [
      "<!-- x -->",
      "# heading",
      "a\n## heading",
      "x".repeat(MAX_ANSWER + 1),
      "a\u0007b",
    ])
      expect(
        code(
          decideSetupAnswer({ id: "game", answer: bad, youDecide: false }, sz),
        ),
        bad,
      ).toBe("BAD_TEXT");
    expect(
      code(decideSetupAnswer({ id: "game", answer: "x", youDecide: true }, sz)),
    ).toBe("USAGE");
    expect(
      code(
        decideSetupAnswer({ id: "game", answer: null, youDecide: false }, sz),
      ),
    ).toBe("USAGE");
  });
  it("the GM may add questions, asked after Bardo's", () => {
    let sz = newSessionZero();
    const p = ok(decideSetupAsk("Any favourite books?", sz));
    expect(p.output).toMatchObject({ question: "ask-1" });
    sz = after(p);
    sz = after(ok(decideSetupAsk("Music while we play?", sz)));
    expect(sz.answers.map((a) => a.id).slice(-2)).toEqual(["ask-1", "ask-2"]);
    expect(code(decideSetupAsk("any favourite books?", sz))).toBe(
      "QUESTION_EXISTS",
    );
    expect(code(decideSetupAsk("# no", sz))).toBe("BAD_TEXT");
    sz = SETUP_QUESTIONS.reduce(
      (z, q) =>
        after(
          ok(decideSetupAnswer({ id: q.id, answer: null, youDecide: true }, z)),
        ),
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

describe("the setup gate", () => {
  const inSetup = serializeSessionZero(newSessionZero());
  const done = serializeSessionZero({ ...newSessionZero(), status: "done" });
  // Every command name an event carries. Building waits for nothing; playing waits for session zero.
  const BUILD = [
    "init",
    "setup",
    "quest",
    "add",
    "rules",
    "world",
    "counter",
    "condition",
    "undo",
    "accept",
    "repair",
  ];
  const PLAY = ["roll", "record", "learn", "move", "travel", "time", "fight"];
  it("refuses exactly the commands that play while in setup", () => {
    expect([...SETUP_COMMANDS].sort()).toEqual([...BUILD].sort());
    for (const c of BUILD) expect(setupGate(c, inSetup), c).toBeNull();
    for (const c of PLAY) {
      // A roll plays when it is a check; a plain roll is character creation (below).
      const r = setupGate(c, inSetup, c === "roll" ? { check: "notice" } : {});
      expect(r?.code, c).toBe("SETUP_PENDING");
      expect(r?.message).toContain(
        "Next question: game (The game and its rules)",
      );
    }
  });
  it("lets everything run once done, and in a campaign without the file", () => {
    for (const c of [...BUILD, ...PLAY]) {
      expect(setupGate(c, done)).toBeNull();
      expect(setupGate(c, null)).toBeNull();
    }
  });
  it("fails closed on a file it cannot read, and on a command it does not know", () => {
    expect(setupGate("record", "garbage")?.code).toBe("BAD_FILE");
    expect(setupGate("add", "garbage")).toBeNull();
    expect(setupGate("something-new", inSetup)?.code).toBe("SETUP_PENDING");
  });
  it("lets a plain roll through for character creation, never a check or an opposed roll", () => {
    expect(
      setupGate("roll", inSetup, { roll: "r-1", check: undefined }),
    ).toBeNull();
    expect(setupGate("roll", inSetup, { check: null, vs: null })).toBeNull();
    expect(setupGate("roll", inSetup, { check: "notice" })?.code).toBe(
      "SETUP_PENDING",
    );
    expect(
      setupGate("roll", inSetup, { check: "struggle", vs: "pilgrim" })?.code,
    ).toBe("SETUP_PENDING");
    expect(setupGate("roll", inSetup, { vs: "pilgrim" })?.code).toBe(
      "SETUP_PENDING",
    );
  });
  it("names the next open question, or says to finish", () => {
    const answered = answerAll(newSessionZero());
    expect(
      setupGate("record", serializeSessionZero(answered))?.message,
    ).toContain("bardo setup done");
  });
});
