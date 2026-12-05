// Issue #73 (integrity audit): a missing state.json reset the game state, a hand-edited undo
// image was written back as Bardo's own, and check did not notice deleted events.
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(join(d, ".."));
});
const played = async (...records: string[]) => {
  const dir = copyExample();
  made.push(dir);
  for (const r of records)
    expect((await bardoIn(dir, "record", r)).code, r).toBe(0);
  return dir;
};
const eventLines = (dir: string) =>
  readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean);

describe("integrity (issue #73)", () => {
  it("refuses, never resets, when state.json is missing but the log holds events", async () => {
    const dir = await played("Wren waits.");
    const before = eventLines(dir).length;
    rmSync(join(dir, ".bardo/state.json"));
    const r = await bardoIn(dir, "record", "Wren waits again.", "--json");
    expect(r.code).toBe(4);
    expect(r.json).toMatchObject({
      ok: false,
      error: { code: "BAD_CAMPAIGN" },
    });
    expect(eventLines(dir)).toHaveLength(before);
  });
  it("refuses to restore an undo image that does not match what the log recorded", async () => {
    const dir = await played();
    expect((await bardoIn(dir, "set", "wren", "mood=wary")).code).toBe(0);
    const undo = join(dir, ".bardo/undo");
    const image = join(
      undo,
      readdirSync(undo).sort(
        (a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10),
      )[readdirSync(undo).length - 1] ?? "",
    );
    const wren = join(dir, "characters/wren.md");
    const now = readFileSync(wren, "utf8");
    writeFileSync(
      image,
      readFileSync(image, "utf8").replace("A wiry scout", "A forged scout"),
    );
    const r = await bardoIn(dir, "undo", "--json");
    expect(r.json).toMatchObject({
      ok: false,
      error: { code: "BAD_UNDO" },
    });
    expect(readFileSync(wren, "utf8")).toBe(now);
  });
  it("check reports events deleted from the log", async () => {
    const dir = await played("One.", "Two.", "Three.", "Four.");
    const all = eventLines(dir);
    const gone = JSON.parse(all[1] ?? "{}").seq as number;
    writeFileSync(
      join(dir, ".bardo/events.jsonl"),
      `${[all[0], ...all.slice(2)].join("\n")}\n`,
    );
    const r = await bardoIn(dir, "check", "--json");
    const data = (
      r.json as {
        data?: {
          errors?: unknown[];
          warnings?: { code: string; message: string }[];
        };
      }
    )?.data;
    expect(data?.warnings).toContainEqual(
      expect.objectContaining({
        code: "EVENTS_MISSING",
        message: expect.stringContaining(
          `Event ${gone} is not in the event log`,
        ),
      }),
    );
    // a warning: check --accept still works, and the campaign does not get stuck (PR #82 review)
    expect(data?.errors).toEqual([]);
    expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
  });
});
