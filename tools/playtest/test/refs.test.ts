// The scripted player names the threads and clues it made by their order, never by an id an
// event number made (review m10 P3-13).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializeClue, serializeThread } from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import { resolveRefs } from "../src/refs.ts";

const dir = mkdtempSync(join(tmpdir(), "refs-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("resolveRefs", () => {
  it("replaces {{thread:n}} and {{clue:n}} by the n-th one made, and leaves the rest", () => {
    mkdirSync(join(dir, "story/threads"), { recursive: true });
    mkdirSync(join(dir, "story/clues"), { recursive: true });
    const thread = (id: string, made: number) =>
      writeFileSync(
        join(dir, `story/threads/${id}.md`),
        serializeThread({
          id,
          text: "A promise.",
          status: "open",
          gm: false,
          about: [],
          quest: null,
          outcome: null,
          made,
          moved: made,
          movedAt: 0,
        }),
      );
    thread("th12", 12);
    thread("th3", 3);
    writeFileSync(
      join(dir, "story/clues/cl8.md"),
      serializeClue({
        id: "cl8",
        text: "Flour.",
        gm: false,
        points: null,
        at: null,
        made: 8,
        found: [],
      }),
    );
    expect(
      resolveRefs(dir, [
        "thread",
        "close",
        "{{thread:1}}",
        "{{thread:2}}",
        "{{clue:1}}",
        "{{clue:2}}",
        "{{quest:1}}",
      ]),
    ).toEqual([
      "thread",
      "close",
      "th3",
      "th12",
      "cl8",
      "{{clue:2}}",
      "{{quest:1}}",
    ]);
  });
});
