// Review m9-fixes-2: a player view's output depends only on what the view believes, never on the
// truth. Differential secrecy (noninterference): random play runs twice from the same campaign,
// once as it is and once with random --gm condition changes put in between its steps (--gm checks
// whose effects add and remove conditions, timed or not, on anyone). After every step, every
// player and character view must read the same in both runs, the step's own output included:
// - the step's text or --json;
// - scene and history, for the party and for each character, and fight and check, each in text
//   and --json.
// Only what must differ is normalized: revision and event numbers (seq, ev-, r-, ev: and the
// numbers history and undo print), the knowledge ids made from them, the time stamps, and the
// counts of events and rolls that check prints. The dice are a fixed sequence that the inserted
// --gm checks do not use up, so the two runs roll alike.
//
// Undo takes back the latest event: before a step's undo, the second run first undoes the --gm
// changes put in after the event it takes back, so both runs undo the same step.
//
// learn --condition tells a character the truth, as a reveal must, so it teaches only a
// condition (prone) that no --gm change touches. Counters are left out: the next change the party
// sees of a counter shows what a hidden change did to it (the guide says so). The mixed runs'
// --gm checks change a counter only the GM sees (mark) beside their conditions.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { bardoIn, cleanup, copyExample, lines } from "./helpers.ts";

const dice = vi.hoisted(() => ({ n: 1 }));
vi.mock("node:crypto", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:crypto")>();
  return {
    ...real,
    randomInt: (max: number) => {
      dice.n = (dice.n * 48271) % 2147483647;
      return dice.n % max;
    },
  };
});

const PEOPLE = ["wren", "tamsin", "hollis", "vask", "mira"] as const;
/** Anyone, most often those beside the party, so that play and the --gm changes meet. */
const someone = fc.oneof(
  { weight: 3, arbitrary: fc.constant("hollis" as const) },
  { weight: 2, arbitrary: fc.constant("wren" as const) },
  fc.constantFrom("tamsin" as const, "vask" as const, "mira" as const),
);
/** How many --gm changes the second runs made, and after how many steps their truths differed. */
const tally = { hidden: 0, diverged: 0 };
/** The conditions every person has in the truth, as their files say. */
const truths = (dir: string) =>
  PEOPLE.map(
    (id) =>
      /\nconditions:\n((?: {2}- .*\n)+)/.exec(
        readFileSync(
          join(
            dir,
            id === "wren" || id === "tamsin" ? "characters" : "npcs",
            `${id}.md`,
          ),
          "utf8",
        ),
      )?.[1] ?? "",
  ).join("|");
/** What the --gm changes touch. */
const HIDDEN = ["cursed", "dazed", "hexed", "stunned"] as const;
const GM_OPS = ["gains", "gains for 10m", "gains for 1r", "loses"] as const;
const gmRule = (op: (typeof GM_OPS)[number], c: string) =>
  `g-${c}-${GM_OPS.indexOf(op)}`;

const step = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant("check" as const),
      rule: fc.constantFrom("jab", "hexmark", "daze1r", "cure"),
      target: fc.constantFrom("hollis", "tamsin"),
    }),
  },
  fc.constant({ kind: "far" as const }),
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant("condition" as const),
      holder: someone,
      op: fc.constantFrom("add" as const, "remove" as const),
      name: fc.constantFrom(...HIDDEN, "prone"),
      for: fc.constantFrom(null, "10m", "1r"),
    }),
  },
  fc.record({
    kind: fc.constant("counter" as const),
    holder: fc.constantFrom("hollis", "wren"),
  }),
  fc.record({
    kind: fc.constant("learn" as const),
    who: fc.constantFrom("wren", "tamsin"),
    holder: fc.constantFrom("hollis", "wren", "mira"),
  }),
  fc.record({
    kind: fc.constant("set" as const),
    holder: fc.constantFrom("hollis", "wren"),
    value: fc.constantFrom("calm", "angry"),
  }),
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("time" as const),
      span: fc.constantFrom("15m", "40m"),
    }),
  },
  fc.record({
    kind: fc.constant("travel" as const),
    to: fc.constantFrom("square", "lantern-inn", "old-mill"),
  }),
  fc.record({
    kind: fc.constant("move" as const),
    who: fc.constantFrom("tamsin", "hollis"),
    to: fc.constantFrom("square", "lantern-inn"),
  }),
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("fight" as const),
      action: fc.constantFrom("start", "turn", "turn", "end"),
    }),
  },
  fc.constant({ kind: "undo" as const }),
);
type Step = typeof step extends fc.Arbitrary<infer S> ? S : never;

const gmChange = fc.record({
  who: someone,
  op: fc.constantFrom(...GM_OPS),
  condition: fc.constantFrom(...HIDDEN),
});
type GmChange = typeof gmChange extends fc.Arbitrary<infer G> ? G : never;

const argsOf = (s: Step): string[] => {
  switch (s.kind) {
    case "check":
      return [
        "roll",
        "--check",
        s.rule,
        "--who",
        "wren",
        "--target",
        s.target,
        "--reason",
        s.rule,
      ];
    case "far":
      return [
        "roll",
        "--check",
        "jab",
        "--who",
        "vask",
        "--target",
        "mira",
        "--reason",
        "far",
      ];
    case "condition":
      return [
        "condition",
        s.holder,
        s.op,
        s.name,
        ...(s.op === "add" && s.for ? ["--for", s.for] : []),
      ];
    case "counter":
      return ["counter", s.holder, "hp", "-1"];
    case "learn":
      return [
        "learn",
        s.who,
        `told of ${s.holder}`,
        "--condition",
        `${s.holder}:prone`,
      ];
    case "set":
      return ["set", s.holder, `mood=${s.value}`];
    case "time":
      return ["time", "advance", s.span];
    case "travel":
      return ["travel", "wren", "tamsin", "--to", s.to];
    case "move":
      return ["move", s.who, "--to", s.to];
    case "fight":
      return s.action === "start"
        ? ["fight", "start", "wren", "hollis", "--order", "wren,hollis"]
        : ["fight", s.action];
    case "undo":
      return ["undo"];
  }
};

/** Every player and character view. */
const VIEWS = [
  ["scene"],
  ["scene", "--as", "wren"],
  ["scene", "--as", "tamsin"],
  ["history", "-n", "300"],
  ["history", "-n", "300", "--as", "wren"],
  ["history", "-n", "300", "--as", "tamsin"],
  ["fight"],
  ["check"],
];

interface Ev {
  readonly seq: number;
  readonly undoes: number | null;
}

/** One of the two runs: its campaign, and a name for each of its events that both runs share. */
class Run {
  readonly dir = copyExample();
  readonly labels = new Map<number, string>();
  /** The events undo would take back, latest last, by name. */
  readonly stack: string[] = [];
  #seen = 0;

  async run(label: string, args: readonly string[]) {
    const r = await bardoIn(this.dir, ...args);
    const all = lines(join(this.dir, ".bardo/events.jsonl")) as Ev[];
    for (const e of all.slice(this.#seen)) {
      this.labels.set(e.seq, e.undoes === null ? label : `undo-${label}`);
      if (e.undoes !== null) this.stack.pop();
      else this.stack.push(label);
    }
    this.#seen = all.length;
    return r;
  }

  async must(label: string, ...args: string[]) {
    const r = await this.run(label, args);
    expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  }

  /** The output with what must differ between the runs made alike. */
  norm(text: string) {
    const name = (n: string) => this.labels.get(Number(n)) ?? `?${n}`;
    return text
      .replace(/"revision":\d+/g, '"revision":#')
      .replace(/"ts":"[^"]*"/g, '"ts":"#"')
      .replace(/\b(ev|r)-(\d+)/g, (_, p, n) => `${p}-${name(n)}`)
      .replace(/\bev:(\d+)/g, (_, n) => `ev:${name(n)}`)
      .replace(
        /"(seq|undid|undoes)":(\d+)/g,
        (_, k, n) => `"${k}":"${name(n)}"`,
      )
      .replace(/\bevent (\d+)/g, (_, n) => `event ${name(n)}`)
      .replace(/^(\d+) /gm, (_, n) => `${name(n)} `)
      .replace(/\bk_[0-9a-f]+/g, "k_#")
      .replace(
        /"events":\d+,"rolls":\d+,"voided":\d+/g,
        '"events":#,"rolls":#,"voided":#',
      )
      .replace(
        /\bevents \d+, rolls \d+, voided \d+/g,
        "events #, rolls #, voided #",
      );
  }

  async views() {
    const out: string[] = [];
    for (const v of VIEWS)
      for (const j of [[], ["--json"]]) {
        const r = await bardoIn(this.dir, ...v, ...j);
        out.push(
          `$ ${[...v, ...j].join(" ")}\n${this.norm(r.stdout + r.stderr)}`,
        );
      }
    return out;
  }
}

const setup = async (r: Run, mixed: boolean) => {
  const must = (...args: string[]) => r.must("setup", ...args);
  await must("fight", "settings", "--round", "1m", "--defeat", "hp<=0");
  for (const name of ["Vask", "Mira"])
    await must(
      "add",
      "npc",
      name,
      "--at",
      "old-mill",
      "--counter",
      "hp=40",
      "--text",
      `${name} of the mill`,
    );
  for (const who of PEOPLE) {
    await must("set", who, "pow=20", "--gm");
    await must("counter", who, "mark", "=50");
  }
  await must("counter", "hollis", "hp", "=12");
  await must(
    "world",
    "routine",
    "mira",
    "--home",
    "old-mill",
    "--slot",
    "00:30-01:30 lantern-inn",
  );
  const rule = async (id: string, ...effects: string[]) => {
    await must(
      "rules",
      "add",
      id,
      "--roll",
      "1d6+POW",
      "--band",
      "21+:hit",
      "--band=-20:miss",
      ...effects.flatMap((e) => ["--effect", e]),
    );
    await must("rules", "approve", id);
  };
  await rule("jab", "hit: target hp -1d4", "hit: target gains dazed for 10m");
  await rule("hexmark", "hit: target gains hexed");
  await rule("daze1r", "hit: target gains stunned for 1r");
  await rule("cure", "hit: target loses dazed", "hit: target loses cursed");
  for (const op of GM_OPS)
    for (const c of HIDDEN)
      await rule(
        gmRule(op, c),
        `hit: self ${op === "loses" ? "loses" : "gains"} ${c}${op.startsWith("gains for") ? op.slice("gains".length) : ""}`,
        ...(mixed ? ["hit: self mark -1"] : []),
      );
};

const gmArgs = (g: GmChange) => [
  "roll",
  "--gm",
  "--check",
  gmRule(g.op, g.condition),
  "--who",
  g.who,
  "--reason",
  "hidden",
];

const property = (mixed: boolean) =>
  fc.asyncProperty(
    fc.array(
      fc.record({
        step,
        hidden: fc.array(gmChange, { maxLength: 2 }),
      }),
      { minLength: 4, maxLength: 12 },
    ),
    async (play) => {
      const a = new Run();
      const b = new Run();
      try {
        dice.n = 7;
        await setup(a, mixed);
        dice.n = 7;
        await setup(b, mixed);
        for (const [i, { step: s, hidden }] of play.entries()) {
          // the --gm changes, in the second run only, with dice of their own
          for (const [k, g] of hidden.entries()) {
            dice.n = 9_000 + k;
            if ((await b.run(`gm-${i}-${k}`, gmArgs(g))).code === 0)
              tally.hidden++;
          }
          const label = `p${i}`;
          if (s.kind === "undo") {
            if (a.stack.at(-1)?.startsWith("p") !== true) continue;
            while (b.stack.at(-1)?.startsWith("gm-"))
              await b.run(`ungm-${i}`, ["undo"]);
          }
          const args = [...argsOf(s), ...(i % 2 === 0 ? ["--json"] : [])];
          dice.n = 100 + i;
          const ra = await a.run(label, args);
          dice.n = 100 + i;
          const rb = await b.run(label, args);
          const what = `step ${i}: ${args.join(" ")}`;
          expect(rb.code, what).toBe(ra.code);
          expect(b.norm(rb.stdout + rb.stderr), what).toBe(
            a.norm(ra.stdout + ra.stderr),
          );
          const [va, vb] = [await a.views(), await b.views()];
          for (const [j, v] of va.entries()) expect(vb[j], what).toBe(v);
          // the comparison is worth something only where the truths differ
          if (truths(a.dir) !== truths(b.dir)) tally.diverged++;
        }
      } finally {
        cleanup(join(a.dir, ".."));
        cleanup(join(b.dir, ".."));
      }
    },
  );

const plain = (step: Step) => ({ step, hidden: [] as GmChange[] });
const after = (step: Step, ...hidden: GmChange[]) => ({ step, hidden });
const gm = (
  who: (typeof PEOPLE)[number],
  op: (typeof GM_OPS)[number],
  condition: (typeof HIDDEN)[number],
): GmChange => ({ who, op, condition });
const cond = (
  holder: (typeof PEOPLE)[number],
  op: "add" | "remove",
  name: (typeof HIDDEN)[number] | "prone",
  span: null | "10m" | "1r" = null,
): Step => ({ kind: "condition", holder, op, name, for: span });
const UNDO: Step = { kind: "undo" };
const TIME: Step = { kind: "time", span: "15m" };
const JAB: Step = { kind: "check", rule: "jab", target: "hollis" };
/** Pinned plays, one for each way a --gm change has shown so far: they run every time. */
const EXAMPLES: [{ step: Step; hidden: GmChange[] }[]][] = [
  // P2-1, P2-2: a condition change, and its undo, whatever the truth was
  [
    [
      after(cond("hollis", "add", "cursed"), gm("hollis", "gains", "cursed")),
      plain(UNDO),
      after(
        cond("hollis", "remove", "cursed"),
        gm("hollis", "gains", "cursed"),
      ),
      plain(UNDO),
      plain(cond("hollis", "add", "cursed")),
      after(cond("hollis", "add", "cursed"), gm("hollis", "loses", "cursed")),
    ],
  ],
  // P2-4: a round trip, and a party member's walk-in, after a --gm curse
  [
    [
      after({ kind: "travel", to: "square" }, gm("hollis", "gains", "cursed")),
      plain({ kind: "travel", to: "lantern-inn" }),
      after(
        { kind: "move", who: "tamsin", to: "square" },
        gm("wren", "gains", "hexed"),
      ),
      plain({ kind: "move", who: "tamsin", to: "lantern-inn" }),
    ],
  ],
  // a timed condition they saw ends for them on its time, whatever a --gm change did to it;
  // and the end of a --gm one is no one's, nor is its file in undo
  [
    [
      plain(cond("hollis", "add", "dazed", "10m")),
      after(
        TIME,
        gm("hollis", "loses", "dazed"),
        gm("wren", "gains for 10m", "cursed"),
      ),
      plain(UNDO),
      plain(TIME),
    ],
  ],
  // the time left they see is theirs: a --gm change sets a new end a minute later
  [
    [
      plain(cond("hollis", "add", "dazed", "10m")),
      plain({ kind: "fight", action: "start" }),
      plain({ kind: "fight", action: "turn" }),
      after(
        { kind: "fight", action: "turn" },
        gm("hollis", "gains for 10m", "dazed"),
      ),
      plain({ kind: "fight", action: "end" }),
    ],
  ],
  // a check's change, and its undo, read alike; the order of conditions is the view's
  [
    [
      after(
        { kind: "check", rule: "hexmark", target: "hollis" },
        gm("hollis", "gains", "hexed"),
      ),
      plain(UNDO),
      plain(cond("hollis", "add", "cursed")),
      after(
        { kind: "check", rule: "hexmark", target: "hollis" },
        gm("hollis", "loses", "cursed"),
      ),
    ],
  ],
  // a hand change that puts back what a check did keeps the re-roll a re-roll in both
  [
    [
      plain(JAB),
      after(cond("hollis", "remove", "dazed"), gm("hollis", "loses", "dazed")),
      plain(JAB),
    ],
  ],
];

describe("no player view tells what a --gm change did (noninterference)", () => {
  const runs = Number(process.env.NONINTERFERENCE_RUNS ?? 8);
  it("--gm checks that only add and remove conditions (property)", async () => {
    tally.hidden = tally.diverged = 0;
    await fc.assert(property(false), { numRuns: runs, examples: EXAMPLES });
    expect(tally.hidden).toBeGreaterThan(0);
    expect(tally.diverged).toBeGreaterThan(0);
  }, 900_000);
  it("--gm checks that also change a counter only the GM sees (property)", async () => {
    tally.hidden = tally.diverged = 0;
    await fc.assert(property(true), {
      numRuns: Math.ceil(runs / 2),
      examples: EXAMPLES,
    });
    expect(tally.hidden).toBeGreaterThan(0);
    expect(tally.diverged).toBeGreaterThan(0);
  }, 900_000);
});
