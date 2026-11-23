// The store writes for an event only the file kinds its kind names in the event registry, and
// commits no event the registry does not know.
import { readFileSync } from "node:fs";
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

const attempt = <A, E>(e: Effect.Effect<A, E, unknown>) =>
  Effect.runPromise(
    Effect.result(e).pipe(
      Effect.provide(NodeServices.layer),
    ) as unknown as Effect.Effect<
      { _tag: string; failure?: { code?: string; message?: string } },
      never,
      never
    >,
  );

describe("commits follow the event registry", () => {
  it("refuses an event that writes a file its kind does not name, and writes nothing", async () => {
    const dir = campaign();
    const before = snapshot(dir, false);
    const r = await attempt(
      Effect.gen(function* () {
        const store = yield* openStore(dir);
        return yield* store.commit(() =>
          plan({
            command: "record",
            summary: "s",
            changes: [
              {
                path: "npcs/hollis.md",
                content: `${readFileSync(join(dir, "npcs/hollis.md"), "utf8")}\nMore.\n`,
              },
            ],
            output: 1,
          }),
        );
      }),
    );
    expect(r._tag).toBe("Failure");
    expect(r.failure?.code).toBe("INTERNAL");
    expect(snapshot(dir, false)).toEqual(before);
  });
  it("refuses an event the registry does not know", async () => {
    const dir = campaign();
    const r = await attempt(
      Effect.gen(function* () {
        const store = yield* openStore(dir);
        return yield* store.commit(() =>
          plan({ command: "dance", summary: "s", output: 1 }),
        );
      }),
    );
    expect(r.failure?.code).toBe("INTERNAL");
  });
});
