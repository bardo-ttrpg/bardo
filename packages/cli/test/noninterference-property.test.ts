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
// M10 adds --gm story material to the second run (GM threads and clues, a --gm clue on the
// public quest, a --gm record, a secret quest, GM schedules, far off and due within a minute or
// twenty, so that they fire during time,
// travel, moves and fight rounds, beside public ones the play schedules, and enough of both due
// at once to pass each schedule's cap of fires, a place and an NPC the party never meets, a secret
// fact and a public clue no one has found, and the truth behind
// what Mira believes and tells, and the truth of Hollis's debt, about which the party learns a
// belief) and a GM recap to its session ends, and compares the threads,
// clues, quests, sessions, the brief and searches whose words match all of it. One output depends
// on GM content by design: the recap leak check refuses a recap that gives the GM's words away,
// so a recap that copied them would be kept in one run and refused in the other. The test's recap
// copies none of them, and that refusal is tested on its own (m10-session, m10-fixes).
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
const tally = { hidden: 0, diverged: 0, story: 0, fired: 0 };
/** How many GM-only consequences fired in a run. */
const gmFires = (dir: string) =>
  (lines(join(dir, ".bardo/events.jsonl")) as { data?: { fired?: unknown } }[])
    .flatMap((e) => (Array.isArray(e.data?.fired) ? e.data.fired : []))
    .filter((f) => (f as { gm?: unknown }).gm === true).length;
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
  // a belief about a fact the second run's --gm set may give a truth (review m10-fixes P2-2)
  fc.record({
    kind: fc.constant("believe" as const),
    who: fc.constantFrom("wren", "tamsin"),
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
  // M10: threads and clues
  fc.record({
    kind: fc.constant("thread" as const),
    action: fc.constantFrom("add", "close", "reopen"),
  }),
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("tell" as const),
      teller: fc.constantFrom("mira", "wren"),
      listener: fc.constantFrom("wren", "tamsin", "hollis"),
    }),
  },
  fc.record({
    kind: fc.constant("session" as const),
    action: fc.constantFrom("start", "end", "end-bare"),
  }),
  fc.record({
    kind: fc.constant("distrust" as const),
    holder: fc.constantFrom("wren", "tamsin"),
  }),
  fc.record({
    kind: fc.constant("found" as const),
    clue: fc.constantFrom("open", "gm"),
    by: fc.constantFrom("wren", "tamsin", "hollis"),
  }),
  // a public consequence, due soon like the GM's: its id, its fire and any deferral are the
  // party's (review m10-fixes-2 P1-1, P2-1)
  fc.record({
    kind: fc.constant("schedule" as const),
    delay: fc.constantFrom("1m" as const, "20m" as const),
  }),
);
/** A wait long enough to stall a quest, for the pinned plays alone: random plays stay short. */
type Step =
  | (typeof step extends fc.Arbitrary<infer S> ? S : never)
  | { readonly kind: "wait" };

const gmCondition = fc.record({
  kind: fc.constant("condition" as const),
  who: someone,
  op: fc.constantFrom(...GM_OPS),
  condition: fc.constantFrom(...HIDDEN),
});
/** M10: --gm story material, whose words no player view may show or match. */
const gmStory = fc.constantFrom(
  { kind: "thread" as const },
  { kind: "clue" as const },
  // the truth of what Mira believes and tells: Vask's loyalty
  { kind: "truth" as const },
  // the truth behind what the believe step teaches: Hollis's debt
  { kind: "debt" as const },
  { kind: "record" as const },
  { kind: "quest" as const },
  // due long after any play the test makes: it never fires, it only waits
  { kind: "schedule" as const },
  // due within the next round, move or leg, or within a long wait: it fires in play (review
  // m10-fixes P1-1)
  { kind: "soon" as const, delay: "1m" as const },
  { kind: "soon" as const, delay: "20m" as const },
  // a place and an NPC there the party never meets (review m10 P2-4)
  { kind: "crypt" as const },
  { kind: "vesper" as const },
  // a secret fact, and a public clue no one has found: neither shows to the party (review
  // m10-fixes-4 P2-1)
  { kind: "hush" as const },
  { kind: "wetsand" as const },
  // a GM-only clue on the party's public quest (review m10-fixes-5 P1-1)
  { kind: "questclue" as const },
);
const gmChange = fc.oneof(
  { weight: 3, arbitrary: gmCondition },
  { weight: 2, arbitrary: gmStory },
);
type GmChange = typeof gmChange extends fc.Arbitrary<infer G> ? G : never;

/** The GM recap a session end keeps: the second run's holds the GM's words. */
const gmRecap = (mixed: boolean) =>
  mixed
    ? `Hollis hides the ${GM_WORDS} from the party; nightshade grows there.`
    : "Nothing more happened.";

const argsOf = (s: Step, second = false): string[] => {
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
    case "believe":
      return [
        "learn",
        s.who,
        "Hollis owes nobody.",
        "--believes",
        "hollis:debt=none",
      ];
    case "set":
      return ["set", s.holder, `mood=${s.value}`];
    case "time":
      return ["time", "advance", s.span];
    case "wait":
      return ["time", "advance", "8d"];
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
    case "thread":
      return s.action === "add"
        ? ["thread", "add", "Mira owes the miller a favour.", "--about", "mira"]
        : s.action === "close"
          ? ["thread", "close", ids.thread, "--outcome", "Hollis paid it."]
          : ["thread", "reopen", ids.thread];
    case "tell":
      return ["tell", s.teller, s.listener, "--about", "vask"];
    case "distrust":
      return ["distrust", s.holder, "mira"];
    case "session":
      return s.action === "start"
        ? ["session", "start", "--title", "At the inn"]
        : s.action === "end"
          ? [
              "session",
              "end",
              "--recap",
              "Wren and Tamsin talked with Hollis about his debts.",
              "--gm-recap",
              gmRecap(second),
            ]
          : ["session", "end"];
    case "found":
      return [
        "clue",
        "found",
        s.clue === "open" ? ids.clue : ids.gmClue,
        "--by",
        s.by,
      ];
    case "schedule":
      return ["time", "schedule", "The bell tolls.", "--in", s.delay];
  }
};

/** Every player and character view. */
const VIEWS = (): string[][] => [
  ["scene"],
  ["scene", "--as", "wren"],
  ["scene", "--as", "tamsin"],
  ["history", "-n", "300"],
  ["history", "-n", "300", "--as", "wren"],
  ["history", "-n", "300", "--as", "tamsin"],
  ["fight"],
  ["check"],
  ["thread", "--all"],
  ["clue"],
  ["clue", "--as", "tamsin"],
  ["quest", "list"],
  ["session"],
  ["session", "draft"],
  ["brief"],
  ["brief", "--for", "tamsin", "--long"],
  ["search", "debt"],
  ["search", "vask loyal"],
  ["search", "smugglers tunnel"],
  ["search", "the", "--limit", "50"],
  // M10 fixes: the words of every --gm insertion, and the views the review found left out
  ["search", "traitor"],
  ["search", "cult"],
  ["search", "nightshade"],
  ["search", "tunnel", "--kind", "thread"],
  ["thread", "show", ids.thread],
  ["quest", "show", "q0"],
  ["brief", "--long"],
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
        /"(seq|undid|undoes|sinceEvent)":(\d+)/g,
        (_, k, n) => `"${k}":"${name(n)}"`,
      )
      .replace(/\bevent (\d+)/g, (_, n) => `event ${name(n)}`)
      .replace(/^(\d+) /gm, (_, n) => `${name(n)} `)
      .replace(/^- (\d+) /gm, (_, n) => `- ${name(n)} `)
      .replace(/\b(th|cl)(\d+)/g, (_, p, n) => `${p}-${name(n)}`)
      .replace(/\bk_[0-9a-f]+/g, "k_#")
      .replace(/\btold\.[a-z0-9_-]+\.[0-9a-f]{16}\b/g, "told.#")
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
    for (const v of VIEWS())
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
  // what Mira believes and tells, true in the first run; the second may make it false (truth)
  await must("set", "vask", "loyalty=loyal");
  await must(
    "learn",
    "mira",
    "Vask is loyal to the miller.",
    "--believes",
    "vask:loyalty=loyal",
  );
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
  // M10: a thread the party knows, a clue pointing to it, and one whose link is the GM's
  const made = async (
    key: keyof typeof ids,
    field: string,
    ...args: string[]
  ) => {
    const out = await r.run("setup", [...args, "--json"]);
    expect(out.code, out.stdout).toBe(0);
    const data = out.json?.data as Record<string, unknown> | undefined;
    ids[key] = String(data?.[field]);
  };
  await made(
    "thread",
    "threadId",
    "thread",
    "add",
    "Hollis owes the miller a debt.",
    "--about",
    "hollis",
  );
  await made(
    "clue",
    "clueId",
    "clue",
    "add",
    "A tally of debts chalked behind the bar.",
    "--points-to",
    ids.thread,
  );
  await made(
    "gmClue",
    "clueId",
    "clue",
    "add",
    "A smear of flour on the cellar door.",
    "--points-to",
    "hollis",
    "--gm",
  );
  for (const op of GM_OPS)
    for (const c of HIDDEN)
      await rule(
        gmRule(op, c),
        `hit: self ${op === "loses" ? "loses" : "gains"} ${c}${op.startsWith("gains for") ? op.slice("gains".length) : ""}`,
        ...(mixed ? ["hit: self mark -1"] : []),
      );
};

/** The ids setup gives the story material it makes (the same in both runs). */
const ids = { thread: "", clue: "", gmClue: "" };
/** Words only the GM's story material holds. */
const GM_WORDS = "smugglers tunnel beneath chapel";

const GM_ARGS: Partial<Record<GmChange["kind"], string[]>> = {
  truth: ["set", "vask", "loyalty=traitor", "--gm"],
  debt: ["set", "hollis", "debt=forty", "--gm"],
  record: ["record", `Hollis bricks up the ${GM_WORDS}.`, "--gm"],
  quest: [
    "quest",
    "add",
    `Flood the ${GM_WORDS}`,
    "--kind",
    "secret",
    "--goal",
    `Hollis means to flood the ${GM_WORDS}.`,
  ],
  schedule: [
    "time",
    "schedule",
    `The ${GM_WORDS} floods.`,
    "--in",
    "30d",
    "--gm",
  ],
  crypt: [
    "add",
    "place",
    "Sunken Crypt",
    "--text",
    "A flooded crypt where the cult meets.",
  ],
  vesper: [
    "add",
    "npc",
    "Lord Vesper",
    "--at",
    "sunken-crypt",
    "--text",
    "The cult's high priest, who stole the bell.",
  ],
  hush: ["set", "hollis", "--secret", "ledger=forty"],
  questclue: ["quest", "clue", "q0", `The ${GM_WORDS} hides the bell.`, "--gm"],
  wetsand: ["clue", "add", "Wet sand on the mill steps.", "--at", "old-mill"],
};

const gmArgs = (g: GmChange): string[] => {
  if (g.kind === "condition")
    return [
      "roll",
      "--gm",
      "--check",
      gmRule(g.op, g.condition),
      "--who",
      g.who,
      "--reason",
      "hidden",
    ];
  if (g.kind === "thread")
    return [
      "thread",
      "add",
      `The ${GM_WORDS} will flood.`,
      "--gm",
      "--about",
      "hollis",
    ];
  if (g.kind === "clue")
    return [
      "clue",
      "add",
      `Wet sand from the ${GM_WORDS}.`,
      "--gm",
      "--points-to",
      ids.thread,
      "--at",
      "old-mill",
    ];
  if (g.kind === "soon")
    return [
      "time",
      "schedule",
      `The ${GM_WORDS} caves in.`,
      "--in",
      g.delay,
      "--gm",
    ];
  return GM_ARGS[g.kind] ?? [];
};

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
            const ran = await b.run(`gm-${i}-${k}`, gmArgs(g));
            if (ran.code === 0) {
              tally.hidden++;
              if (g.kind !== "condition") tally.story++;
            }
          }
          const label = `p${i}`;
          if (s.kind === "undo") {
            if (a.stack.at(-1)?.startsWith("p") !== true) continue;
            while (b.stack.at(-1)?.startsWith("gm-"))
              await b.run(`ungm-${i}`, ["undo"]);
          }
          const json = i % 2 === 0 ? ["--json"] : [];
          const args = [...argsOf(s), ...json];
          dice.n = 100 + i;
          const ra = await a.run(label, args);
          dice.n = 100 + i;
          const rb = await b.run(label, [...argsOf(s, true), ...json]);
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
        tally.fired += gmFires(b.dir);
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
): GmChange => ({ kind: "condition", who, op, condition });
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
  // M10: a falsehood Mira tells reads as a truth would, passed on and doubted
  [
    [
      after({ kind: "travel", to: "old-mill" }, { kind: "truth" }),
      plain({ kind: "tell", teller: "mira", listener: "wren" }),
      plain({ kind: "tell", teller: "wren", listener: "tamsin" }),
      plain({ kind: "distrust", holder: "tamsin" }),
      plain(UNDO),
      plain({ kind: "distrust", holder: "wren" }),
    ],
  ],
  // M10: a play session's start, draft and recap read alike beside --gm material
  [
    [
      plain({ kind: "session", action: "start" }),
      after(
        { kind: "check", rule: "jab", target: "hollis" },
        { kind: "thread" },
      ),
      after({ kind: "session", action: "end-bare" }, { kind: "clue" }),
      after({ kind: "session", action: "end" }, { kind: "truth" }),
      plain(UNDO),
      plain({ kind: "session", action: "end" }),
    ],
  ],
  // M10: a found clue and a thread's close and reopen read alike beside --gm story material
  [
    [
      after(
        { kind: "found", clue: "open", by: "wren" },
        { kind: "thread" },
        { kind: "clue" },
      ),
      after({ kind: "thread", action: "close" }, { kind: "thread" }),
      plain({ kind: "found", clue: "gm", by: "tamsin" }),
      after({ kind: "thread", action: "add" }, { kind: "clue" }),
      plain(UNDO),
      plain({ kind: "thread", action: "reopen" }),
    ],
  ],
  // M10 fixes: every kind of --gm story material, an unmet place and NPC, and a GM recap
  [
    [
      after(
        { kind: "session", action: "start" },
        { kind: "record" },
        { kind: "quest" },
      ),
      after(
        { kind: "tell", teller: "mira", listener: "wren" },
        { kind: "schedule" },
        { kind: "crypt" },
      ),
      after({ kind: "travel", to: "old-mill" }, { kind: "vesper" }),
      after(
        { kind: "tell", teller: "mira", listener: "wren" },
        { kind: "truth" },
      ),
      plain({ kind: "session", action: "end" }),
      plain(TIME),
      plain({ kind: "session", action: "start" }),
    ],
  ],
  // M10 fixes 2 (P2-2): a belief reads alike, its truth set by --gm or not there at all
  [
    [
      after({ kind: "believe", who: "wren" }, { kind: "debt" }),
      plain({ kind: "believe", who: "tamsin" }),
      plain(UNDO),
      plain({ kind: "tell", teller: "wren", listener: "tamsin" }),
    ],
  ],
  // M10 fixes 2 (P1-1): a GM-only consequence fires during time, travel, a move and a new round
  [
    [
      after(TIME, { kind: "soon", delay: "1m" }),
      after({ kind: "travel", to: "square" }, { kind: "soon", delay: "1m" }),
      after(
        { kind: "move", who: "tamsin", to: "lantern-inn" },
        { kind: "soon", delay: "1m" },
      ),
      plain({ kind: "fight", action: "start" }),
      plain({ kind: "fight", action: "turn" }),
      after({ kind: "fight", action: "turn" }, { kind: "soon", delay: "1m" }),
      after({ kind: "time", span: "40m" }, { kind: "soon", delay: "20m" }),
      plain(UNDO),
    ],
  ],
  // M10 fixes 3 (P1-1, P2-1): public consequences scheduled after GM-only ones keep their ids,
  // and four of each due at once fire as each schedule's own cap says, the party warned only of
  // its own deferral
  [
    [
      after(
        { kind: "schedule", delay: "1m" },
        { kind: "soon", delay: "1m" },
        { kind: "soon", delay: "1m" },
      ),
      after(
        { kind: "schedule", delay: "1m" },
        { kind: "soon", delay: "1m" },
        { kind: "soon", delay: "1m" },
      ),
      plain({ kind: "schedule", delay: "1m" }),
      plain({ kind: "schedule", delay: "1m" }),
      plain(TIME),
      plain(TIME),
      plain(UNDO),
      after({ kind: "schedule", delay: "20m" }, { kind: "soon", delay: "1m" }),
    ],
  ],
  // M10 fixes 4 (P2-2, seed 550158290): a secret quest added between two identical checks parts
  // nothing in a party view, so the second is a re-roll in both runs
  [
    [
      plain({ kind: "check", rule: "cure", target: "hollis" }),
      after(
        { kind: "check", rule: "cure", target: "hollis" },
        { kind: "quest" },
      ),
    ],
  ],
  // M10 fixes 5 (review m10-fixes-4 P2-1): an add of a place, an add of an NPC whose name the party
  // has not learned, a secret set and a public clue no one found, each between two identical
  // checks, part nothing in a player view: the party's view does not show them
  [
    [
      plain({ kind: "check", rule: "cure", target: "hollis" }),
      after(
        { kind: "check", rule: "cure", target: "hollis" },
        { kind: "crypt" },
      ),
      after(
        { kind: "check", rule: "cure", target: "hollis" },
        { kind: "vesper" },
      ),
      after(
        { kind: "check", rule: "cure", target: "hollis" },
        { kind: "hush" },
      ),
      after(
        { kind: "check", rule: "cure", target: "hollis" },
        { kind: "wetsand" },
      ),
      plain(UNDO),
    ],
  ],
  // M10 fixes 6 (review m10-fixes-5 P1-1): a GM-only clue on the public main quest between two
  // identical checks parts nothing for the party, and moves no stall count the party's check reads
  [
    [
      plain({ kind: "check", rule: "cure", target: "hollis" }),
      after(
        { kind: "check", rule: "cure", target: "hollis" },
        { kind: "questclue" },
      ),
      plain({ kind: "wait" }),
      after({ kind: "wait" }, { kind: "questclue" }),
      plain(UNDO),
    ],
  ],
];

describe("no player view tells what a --gm change did (noninterference)", () => {
  const runs = Number(process.env.NONINTERFERENCE_RUNS ?? 8);
  it("--gm checks that only add and remove conditions (property)", async () => {
    tally.hidden = tally.diverged = tally.story = tally.fired = 0;
    // fast-check counts the examples among numRuns: every pinned play runs, then `runs` random ones
    await fc.assert(property(false), {
      numRuns: runs + EXAMPLES.length,
      examples: EXAMPLES,
    });
    expect(tally.hidden).toBeGreaterThan(0);
    expect(tally.story).toBeGreaterThan(0);
    expect(tally.diverged).toBeGreaterThan(0);
    expect(tally.fired).toBeGreaterThanOrEqual(5);
  }, 900_000);
  it("--gm checks that also change a counter only the GM sees (property)", async () => {
    tally.hidden = tally.diverged = tally.story = 0;
    await fc.assert(property(true), {
      numRuns: Math.ceil(runs / 2) + EXAMPLES.length,
      examples: EXAMPLES,
    });
    expect(tally.hidden).toBeGreaterThan(0);
    expect(tally.diverged).toBeGreaterThan(0);
  }, 900_000);
});
