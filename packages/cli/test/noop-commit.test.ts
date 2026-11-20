// The store's commit answers "nothing to do": the unchanged revision, nothing written, the lock
// released. One rule, tested here once; the four commands that use it are pinned end to end in
// noop-pins.test.ts.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { plan } from "@bardo/core";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import { openStore } from "../src/store.ts";
import { cleanup, copyExample, snapshot } from "./helpers.ts";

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

const warning = { code: "W", message: "careful" };
const nothing = () => ({
  noop: true as const,
  output: { same: true },
  warnings: [warning],
});

describe("commit with a noop decision", () => {
  it("returns the unchanged revision and the decision's output, and writes nothing", async () => {
    const dir = campaign();
    const store = await run(openStore(dir));
    const first = await run(
      store.commit(() => plan({ command: "x", summary: "s", output: 1 })),
    );
    const before = snapshot(dir, false);
    const r = await run(store.commit(nothing));
    expect(r).toEqual({
      noop: true,
      seq: first.seq,
      output: { same: true },
      warnings: [warning],
    });
    expect(snapshot(dir, false)).toEqual(before);
    expect(existsSync(join(dir, ".bardo/pending.json"))).toBe(false);
    expect(existsSync(join(dir, ".bardo/lock"))).toBe(false);
  });

  it("releases the lock: the next commit gets the next number", async () => {
    const dir = campaign();
    const store = await run(openStore(dir));
    const first = await run(
      store.commit(() => plan({ command: "x", summary: "s", output: 1 })),
    );
    await run(store.commit(nothing));
    const next = await run(
      store.commit(() => plan({ command: "x", summary: "s", output: 1 })),
    );
    expect("noop" in next).toBe(false);
    expect(next.seq).toBe(first.seq + 1);
  });

  it("works from a campaign with no events yet", async () => {
    const dir = campaign();
    const store = await run(openStore(dir));
    const r = await run(store.commit(nothing));
    expect(r.seq).toBe(0);
    expect(existsSync(join(dir, ".bardo/events.jsonl"))).toBe(false);
  });

  it("is still STALE when a file the decision read changed", async () => {
    const dir = campaign();
    const store = await run(openStore(dir));
    await run(store.read("rules/notice.md"));
    const file = join(dir, "rules/notice.md");
    writeFileSync(file, `${readFileSync(file, "utf8")}\nedited\n`);
    const exit = await run(Effect.flip(store.commit(nothing)));
    expect(exit).toMatchObject({ code: "STALE" });
  });
});
