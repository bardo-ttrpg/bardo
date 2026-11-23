// The store's commit answers "nothing to do": the unchanged revision, nothing written, the lock
// released. One rule, tested here once; the four commands that use it are pinned end to end in
// noop-pins.test.ts.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Plan, plan, refuse } from "@bardo/core";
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
      store.commit(() => plan({ command: "record", summary: "s", output: 1 })),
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
      store.commit(() => plan({ command: "record", summary: "s", output: 1 })),
    );
    await run(store.commit(nothing));
    const next = await run(
      store.commit(() => plan({ command: "record", summary: "s", output: 1 })),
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

describe("commitProbed: refusals and noops are answered before the lock", () => {
  const real = (): Plan => plan({ command: "record", summary: "s", output: 1 });

  it("answers a noop with the real revision, without the lock or a .bardo folder", async () => {
    const dir = campaign();
    const store = await run(openStore(dir));
    const r = await run(store.commitProbed(nothing));
    expect(r).toMatchObject({ noop: true, seq: 0, output: { same: true } });
    expect(existsSync(join(dir, ".bardo"))).toBe(false);
  });

  it("answers a refusal as the error, without the lock or a .bardo folder", async () => {
    const dir = campaign();
    const store = await run(openStore(dir));
    const e = await run(
      Effect.flip(store.commitProbed(() => refuse("USAGE", "no"))),
    );
    expect(e).toMatchObject({ code: "USAGE" });
    expect(existsSync(join(dir, ".bardo"))).toBe(false);
  });

  it("gives the decision a real context, not an invented one", async () => {
    const dir = campaign();
    const store = await run(
      openStore(dir, { now: () => new Date(2026, 10, 19, 12) }),
    );
    await run(store.commit(real));
    const seen: { seq: number; today: string; ts: string }[] = [];
    await run(
      store.commitProbed((ctx) => {
        seen.push({ seq: ctx.seq, today: ctx.today, ts: ctx.ts });
        return real();
      }),
    );
    expect(seen).toHaveLength(2);
    for (const c of seen) {
      expect(c.seq).toBe(2);
      expect(c.today).toBe("2026-11-19");
      expect(c.ts).not.toBe("");
    }
  });

  it("a plan takes the lock and commits", async () => {
    const dir = campaign();
    const store = await run(openStore(dir));
    const r = await run(store.commitProbed(real));
    expect("noop" in r).toBe(false);
    expect(r.seq).toBe(1);
  });

  it("a refusal or noop is not STALE when an unrelated file changed meanwhile", async () => {
    const dir = campaign();
    const store = await run(openStore(dir));
    await run(store.read("rules/notice.md"));
    const file = join(dir, "rules/notice.md");
    writeFileSync(file, `${readFileSync(file, "utf8")}\nedited\n`);
    expect(await run(store.commitProbed(nothing))).toMatchObject({
      noop: true,
    });
    const e = await run(
      Effect.flip(store.commitProbed(() => refuse("USAGE", "no"))),
    );
    expect(e).toMatchObject({ code: "USAGE" });
  });

  it("a file the probe read and that changes before the lock makes a plan STALE", async () => {
    const dir = campaign();
    const store = await run(openStore(dir));
    const file = join(dir, "rules/notice.md");
    let calls = 0;
    const e = await run(
      Effect.flip(
        store.commitProbed(() =>
          Effect.gen(function* () {
            yield* store.read("rules/notice.md");
            if (++calls === 1)
              writeFileSync(file, `${readFileSync(file, "utf8")}\nedited\n`);
            return real();
          }),
        ),
      ),
    );
    expect(e).toMatchObject({ code: "STALE" });
  });

  it("with an unreadable state.json a refusal is still the refusal; a noop is BAD_CAMPAIGN", async () => {
    const dir = campaign();
    const store = await run(openStore(dir));
    await run(store.commit(real));
    writeFileSync(join(dir, ".bardo/state.json"), "{nope");
    const fresh = await run(openStore(dir));
    const e = await run(
      Effect.flip(fresh.commitProbed(() => refuse("USAGE", "no"))),
    );
    expect(e).toMatchObject({ code: "USAGE" });
    const n = await run(Effect.flip(fresh.commitProbed(nothing)));
    expect(n).toMatchObject({ code: "BAD_CAMPAIGN" });
  });
});
