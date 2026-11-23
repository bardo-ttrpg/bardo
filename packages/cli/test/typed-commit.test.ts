// A decision's output type survives the commit: commit, commitProbed and commitWitnessed give
// back the output of the plan (and of the noop) the decision returned, typed, so a command
// never casts it back.
import { join } from "node:path";
import { type Noop, plan, type Refusal, refuse } from "@bardo/core";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { afterAll, describe, expect, expectTypeOf, it } from "vitest";
import { openStore } from "../src/store.ts";
import { cleanup, copyExample } from "./helpers.ts";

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

interface Out {
  readonly id: string;
  readonly count: number;
}
const decided = (count: number) =>
  plan({ command: "record", summary: "s", output: { id: "a", count } });

describe("the output type through the commit paths", () => {
  it("commit gives the plan's output, from a plain or an Effect decision", async () => {
    const store = await run(openStore(campaign()));
    const r = await run(store.commit(() => decided(1)));
    expectTypeOf(r.plan.output).toEqualTypeOf<{ id: string; count: number }>();
    expect(r.plan.output).toEqual({ id: "a", count: 1 });
    const e = await run(
      store.commit(() =>
        Effect.succeed<ReturnType<typeof decided>>(decided(2)),
      ),
    );
    expectTypeOf(e.plan.output.count).toEqualTypeOf<number>();
    // @ts-expect-error: the output has no such field
    e.plan.output.missing;
  });

  it("a decision that may be a noop gives Committed or Unchanged, each with its own type", async () => {
    const store = await run(openStore(campaign()));
    const decide = (
      same: boolean,
    ): ReturnType<typeof decided> | Noop<{ same: true }> | Refusal =>
      same ? { noop: true, output: { same: true } } : decided(3);
    const results = [
      [
        await run(store.commit(() => decide(true))),
        await run(store.commit(() => decide(false))),
      ],
      [
        await run(store.commitProbed(() => decide(true))),
        await run(store.commitProbed(() => decide(false))),
      ],
    ] as const;
    for (const [r, p] of results) {
      if ("noop" in r) {
        expectTypeOf(r.output).toEqualTypeOf<{ same: true }>();
        expect(r.output).toEqual({ same: true });
      } else expect.unreachable();
      if ("noop" in p) expect.unreachable();
      else {
        expectTypeOf(p.plan.output).toExtend<Out>();
        expect(p.plan.output.count).toBe(3);
      }
    }
  });

  it("commitWitnessed gives the plan's output", async () => {
    const store = await run(openStore(campaign()));
    const r = await run(
      store.commitWitnessed(({ ctx }) =>
        ctx.seq > 0 ? decided(ctx.seq) : refuse("USAGE"),
      ),
    );
    expectTypeOf(r.plan.output).toExtend<Out>();
    expect(r.plan.output.count).toBe(r.seq);
  });
});
