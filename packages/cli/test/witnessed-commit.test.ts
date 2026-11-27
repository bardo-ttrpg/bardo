// The store's one commit path for decisions with witnesses: it loads the session for today and
// the knowledge each decision asks for, reruns the decision until nothing is missing, and
// gives the decision no dice.
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type Knowledge,
  knowledgePath,
  type Plan,
  plan,
  type Rng,
  serializeKnowledge,
  sessionPath,
} from "@bardo/core";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import { sha256Hex } from "../src/hash.ts";
import { openStore, type Witnessed } from "../src/store.ts";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
const campaign = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});

const run = <A, E>(e: Effect.Effect<A, E, unknown>) =>
  Effect.runPromise(
    e.pipe(Effect.provide(NodeServices.layer)) as Effect.Effect<A, E, never>,
  );

const noteFor = (holder: string, summary: string): Plan =>
  plan({
    command: "record",
    summary,
    output: null,
    changes: [
      {
        path: knowledgePath(holder),
        content: serializeKnowledge(holder, []),
      },
    ],
  });

describe("commitWitnessed", () => {
  it("hands the decision the session of today, read under the lock", async () => {
    const dir = campaign();
    const seen: { today: string; session: string | null }[] = [];
    let today = "";
    const store = await run(
      openStore(dir, { now: () => new Date(2026, 10, 19, 12) }),
    );
    mkdirSync(join(dir, "sessions"), { recursive: true });
    today = "2026-11-19";
    writeFileSync(join(dir, sessionPath(today)), "earlier\n");
    await run(
      store.commitWitnessed((w) => {
        seen.push({ today: w.ctx.today, session: w.session });
        return plan({ command: "record", summary: "x", output: null });
      }),
    );
    expect(seen).toEqual([{ today, session: "earlier\n" }]);
  });

  it("reruns the decision with each knowledge file it asked for, once", async () => {
    const dir = campaign();
    const store = await run(openStore(dir));
    const rounds: (readonly string[])[] = [];
    const r = await run(
      store.commitWitnessed((w) => {
        const k: Knowledge[] = ["wren", "tamsin"].map((h) => w.knowledge(h));
        rounds.push(k.map((x) => (x.text === null ? "absent" : "there")));
        return noteFor("wren", "A\n");
      }),
    );
    expect(rounds).toHaveLength(2);
    expect(r.plan.command).toBe("record");
  });

  it("gives INTERNAL after 4 rounds of a decision that keeps asking for more", async () => {
    const dir = campaign();
    const store = await run(openStore(dir));
    let calls = 0;
    const e = await run(
      store
        .commitWitnessed((w) => {
          calls++;
          w.knowledge(`holder-${calls}`);
          return noteFor("wren", "A\n");
        })
        .pipe(Effect.flip),
    );
    expect(calls).toBe(4);
    expect(e).toMatchObject({ code: "INTERNAL" });
    expect(() => readFileSync(join(dir, "knowledge/wren.md"))).toThrow();
  });

  it("is STALE when a knowledge file it loaded changed before the commit wrote it", async () => {
    const dir = campaign();
    mkdirSync(join(dir, "knowledge"), { recursive: true });
    const store = await run(openStore(dir));
    let round = 0;
    const e = await run(
      store
        .commitWitnessed((w) => {
          round++;
          w.knowledge("wren");
          if (round === 2)
            writeFileSync(join(dir, "knowledge/wren.md"), "hand edit\n");
          return noteFor("wren", "A\n");
        })
        .pipe(Effect.flip),
    );
    expect(e).toMatchObject({ code: "STALE" });
    expect(readFileSync(join(dir, "knowledge/wren.md"), "utf8")).toBe(
      "hand edit\n",
    );
  });

  it("takes no dice: a decision that needs an Rng cannot be passed", async () => {
    const dir = campaign();
    const store = await run(openStore(dir));
    const withDice = (_w: Witnessed, _rng: Rng): Plan =>
      plan({ command: "roll", summary: "x", output: null });
    // @ts-expect-error a witnessed decision is called with the witnessed state alone
    const bad = store.commitWitnessed(withDice);
    expect(bad).toBeDefined();
  });
});

// review perf-log P2-1, P3-1: what the commit writes is decided from the files on disk under the
// lock, never from what the command read before it decided
describe("a commit under the lock", () => {
  const moduleChange = (content: string): Plan =>
    plan({
      command: "module",
      summary: "x",
      output: null,
      changes: [{ path: "bardo.json", content }],
    });

  for (const [what, planned] of [
    ["changes", (t: string) => t.replace("{", '{"plan":1,')],
    ["leaves alone", (t: string) => t],
  ] as const)
    it(`is STALE when bardo.json, which the plan ${what}, was edited by hand while it decided`, async () => {
      const dir = campaign();
      const file = join(dir, "bardo.json");
      const original = readFileSync(file, "utf8");
      const edited = original.replace("{", '{"hand":1,');
      const store = await run(openStore(dir));
      await run(store.config);
      const e = await run(
        store
          .commit(() => {
            writeFileSync(file, edited);
            return moduleChange(planned(original));
          })
          .pipe(Effect.flip),
      );
      expect(e).toMatchObject({ code: "STALE" });
      expect(readFileSync(file, "utf8")).toBe(edited);
    });

  // review perf-log fixes round 2: what the commit decides after the decision is read anew
  it("refuses a module switched off by hand while it decided (MODULE_OFF)", async () => {
    const dir = campaign();
    expect((await bardoIn(dir, "module", "on", "oracle", "--json")).code).toBe(
      0,
    );
    const file = join(dir, "bardo.json");
    const log = join(dir, ".bardo/events.jsonl");
    const store = await run(openStore(dir));
    await run(store.config);
    const before = readFileSync(log, "utf8");
    const e = await run(
      store
        .commit(() => {
          const c = JSON.parse(readFileSync(file, "utf8"));
          c.modules = c.modules.filter((m: string) => m !== "oracle");
          writeFileSync(file, JSON.stringify(c, null, 2));
          return plan({
            command: "oracle",
            summary: "asked",
            output: null,
            data: { q: "x" },
          });
        })
        .pipe(Effect.flip),
    );
    expect(e).toMatchObject({ code: "MODULE_OFF" });
    expect(readFileSync(log, "utf8")).toBe(before);
  });

  it("records bardo.json in the first event as it is on disk after a hand edit while it decided", async () => {
    const dir = campaign();
    const file = join(dir, "bardo.json");
    const store = await run(openStore(dir));
    await run(store.config);
    await run(
      store.commit((ctx) => {
        writeFileSync(
          file,
          readFileSync(file, "utf8").replace('"name"', '"hand": 1, "name"'),
        );
        return noteFor("wren", `A ${ctx.seq}\n`);
      }),
    );
    const [first] = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
      .trim()
      .split("\n");
    const event = JSON.parse(first ?? "{}") as {
      files: { path: string; after: string }[];
    };
    expect(event.files.find((f) => f.path === "bardo.json")?.after).toBe(
      sha256Hex(readFileSync(file, "utf8")),
    );
  });

  it("puts its event on a line of its own after a torn line appended while it decided", async () => {
    const dir = campaign();
    const log = join(dir, ".bardo/events.jsonl");
    const store = await run(openStore(dir));
    await run(
      store.commit((ctx) => {
        appendFileSync(log, '{"torn":');
        return noteFor("wren", `A ${ctx.seq}\n`);
      }),
    );
    expect(readFileSync(log, "utf8").split("\n").slice(-3)).toEqual([
      '{"torn":',
      expect.stringMatching(/^\{"v":1,"seq":1,/),
      "",
    ]);
  });
});
