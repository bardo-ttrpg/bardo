// perf-log: a command reads Bardo's own files, bardo.json and the folder listings once before the
// lock, once under it while it decides, once after the decision, again where the commit decides a
// write from the disk (witnessed-commit), and once after the lock, never once per caller; the logs and knowledge it parses are shared, frozen,
// and parsed again only from what changed.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import { keeper, openStore } from "../src/store.ts";
import { bardoIn, cleanup, copyExample, readsDuring } from "./helpers.ts";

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

const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};

const isDeepFrozen = (x: unknown): boolean =>
  typeof x !== "object" ||
  x === null ||
  (Object.isFrozen(x) && Object.values(x).every(isDeepFrozen));

const OWN = [
  ".bardo/events.jsonl",
  ".bardo/dice.jsonl",
  ".bardo/state.json",
  "bardo.json",
];

describe("a command's reads", () => {
  it("reads each of Bardo's own files and bardo.json once per phase, and again only to decide a write", async () => {
    const dir = campaign();
    await ok(dir, "check", "--accept");
    for (let i = 0; i < 5; i++) {
      await ok(dir, "record", `Beat ${i}.`);
      await ok(dir, "learn", "wren", `Fact ${i}.`);
    }
    for (const args of [
      ["record", "One more beat."],
      ["roll", "2d6", "--who", "wren", "--reason", "Look around"],
      ["learn", "wren", "Another fact."],
    ]) {
      const n = await readsDuring(dir, () => ok(dir, ...args));
      // before the lock, while deciding, after the decision, for the journal's check and the
      // append, and after the lock
      for (const rel of OWN)
        expect(n(rel), `${args[0]} ${rel}`).toBeLessThanOrEqual(6);
    }
    const scene = await readsDuring(dir, () => ok(dir, "scene"));
    for (const rel of OWN)
      expect(scene(rel), `scene ${rel}`).toBeLessThanOrEqual(1);
  });

  it("shares frozen parses between commands, and parses an edited log again", async () => {
    const dir = campaign();
    await ok(dir, "check", "--accept");
    await ok(dir, "record", "First beat.");
    await ok(dir, "learn", "wren", "A fact.");
    const first = await run(openStore(dir).pipe(Effect.flatMap((s) => s.logs)));
    const wren = await run(
      openStore(dir).pipe(Effect.flatMap((s) => s.knowledge("wren"))),
    );
    expect(isDeepFrozen(first.events.lines)).toBe(true);
    expect(isDeepFrozen(first.dice.lines)).toBe(true);
    expect(isDeepFrozen(wren.claims)).toBe(true);
    await ok(dir, "record", "Second beat.");
    const second = await run(
      openStore(dir).pipe(Effect.flatMap((s) => s.logs)),
    );
    expect(second.events.lines.length).toBe(first.events.lines.length + 1);
    first.events.lines.forEach((e, i) => {
      expect(second.events.lines[i]).toBe(e);
    });
    // a hand edit of an earlier line is read as it now is
    const log = join(dir, ".bardo/events.jsonl");
    const lines = readFileSync(log, "utf8").split("\n");
    writeFileSync(log, ["{", ...lines.slice(1)].join("\n"));
    const edited = await run(
      openStore(dir).pipe(Effect.flatMap((s) => s.logs)),
    );
    expect(edited.events.bad).toEqual([1]);
    expect(edited.events.lines.length).toBe(second.events.lines.length - 1);
  });
});

describe("a store's re-reads", () => {
  it("see a file changed to other bytes of the same length, and back", async () => {
    const dir = campaign();
    const at = join(dir, "notes.md");
    const reads: string[] = [];
    await run(
      openStore(dir).pipe(
        Effect.flatMap((s) =>
          Effect.gen(function* () {
            for (const text of ["first", "other", "first", "first"]) {
              writeFileSync(at, text);
              reads.push(String(yield* s.readRaw("notes.md")));
            }
          }),
        ),
      ),
    );
    expect(reads).toEqual(["first", "other", "first", "first"]);
  });
});

describe("the process's parse cache", () => {
  it("keeps at most its files and characters, dropping the least recently used", () => {
    const kept = keeper({ files: 3, chars: 10 });
    let made = 0;
    const get = (file: string, text: string) =>
      kept<{ text: string; n: number }>(file, (prev) =>
        prev?.text === text ? prev : { text, n: ++made },
      ).n;
    expect(get("a", "1234")).toBe(1);
    expect(get("b", "1234")).toBe(2);
    expect(get("a", "1234")).toBe(1);
    // c brings the texts to 12 characters: b, the least recently used, goes
    expect(get("c", "1234")).toBe(3);
    expect(get("a", "1234")).toBe(1);
    expect(get("b", "1234")).toBe(4);
    // four short files: past three files, the oldest goes
    const few = keeper({ files: 3, chars: 100 });
    const at = (file: string) =>
      few<{ text: string; n: number }>(
        file,
        (prev) => prev ?? { text: "x", n: ++made },
      ).n;
    const first = at("w");
    at("x");
    at("y");
    at("z");
    expect(at("w")).not.toBe(first);
  });
});
