// Issue #73 item 1: a command appended after a damaged event log line, burying it, so that
// check --fix (which repairs only a torn last line) could no longer repair the log.
import {
  appendFileSync,
  readFileSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { bardoBin, bardoIn, cleanup, copyExample, hasBin } from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(join(d, ".."));
});
const played = async (...records: string[]) => {
  const dir = copyExample();
  made.push(dir);
  for (const r of records)
    expect((await bardoIn(dir, "record", r)).code).toBe(0);
  return dir;
};
const log = (dir: string) => join(dir, ".bardo/events.jsonl");
const checkErrors = async (dir: string) =>
  (
    (await bardoIn(dir, "check", "--json")).json as {
      data?: { errors?: { code: string }[] };
    }
  )?.data?.errors;

describe("a damaged event log is never buried (issue #73)", () => {
  it("refuses to write after a torn last line, and check --fix then repairs it (property)", async () => {
    const dir = await played("One.", "Two.");
    const whole = readFileSync(log(dir), "utf8");
    const last = whole.trimEnd().split("\n").at(-1) ?? "";
    await fc.assert(
      // cut 1 to all-but-one bytes of the last line and its newline: a torn fragment stays
      fc.asyncProperty(
        fc.integer({ min: 1, max: last.length - 1 }),
        async (cut) => {
          writeFileSync(log(dir), whole);
          truncateSync(log(dir), Buffer.byteLength(whole) - 1 - cut);
          const r = await bardoIn(dir, "record", "Three.", "--json");
          expect(r.json).toMatchObject({
            ok: false,
            error: { code: "BAD_CAMPAIGN" },
          });
          expect(r.json).toMatchObject({
            error: { hint: expect.stringContaining("check --fix") },
          });
          const fixed = await bardoIn(dir, "check", "--fix", "--json");
          expect(fixed.code, fixed.stdout).toBe(0);
          expect(await checkErrors(dir)).toEqual([]);
          expect((await bardoIn(dir, "record", "Three.")).code).toBe(0);
          expect(await checkErrors(dir)).toEqual([]);
        },
      ),
      { numRuns: 8 },
    );
  });
  it("refuses to write after a line in the middle that does not parse", async () => {
    const dir = await played("One.", "Two.", "Three.");
    const lines = readFileSync(log(dir), "utf8").split("\n");
    lines[1] = "garbage";
    writeFileSync(log(dir), lines.join("\n"));
    const before = readFileSync(log(dir), "utf8");
    for (const args of [["record", "Four."], ["undo"]]) {
      const r = await bardoIn(dir, ...args, "--json");
      expect(r.json).toMatchObject({
        ok: false,
        error: { code: "BAD_CAMPAIGN" },
      });
    }
    expect(readFileSync(log(dir), "utf8")).toBe(before);
  });
  it.skipIf(!hasBin())(
    "a crash that tore the journal's own event: the next command puts the whole line back",
    async () => {
      const dir = await played("One.");
      const fault = { BARDO_TESTING: "1", BARDO_TEST_FAULT: "state" };
      expect(bardoBin(dir, ["record", "Two."], fault).code).toBe(86);
      const { event } = JSON.parse(
        readFileSync(join(dir, ".bardo/pending.json"), "utf8"),
      ) as { event: string };
      appendFileSync(log(dir), event.slice(0, 60));
      expect((await bardoIn(dir, "record", "Three.")).code).toBe(0);
      expect(await checkErrors(dir)).toEqual([]);
      const seqs = readFileSync(log(dir), "utf8")
        .trimEnd()
        .split("\n")
        .map((l) => (JSON.parse(l) as { seq: number }).seq);
      expect(seqs).toEqual([1, 2, 3]);
    },
  );
  // PR #83 review F1, F2: a tear in the second of a command's dice lines, and a cut inside a
  // character, are the journal's own lines too, and never lock the campaign
  it.skipIf(!hasBin())(
    "a crash that tore the second of a command's dice lines: the next command puts it back",
    async () => {
      const dir = await played();
      const fault = { BARDO_TESTING: "1", BARDO_TEST_FAULT: "events" };
      expect(
        bardoBin(
          dir,
          ["fight", "start", "wren", "tamsin", "--initiative", "d20"],
          fault,
        ).code,
      ).toBe(86);
      const { dice } = JSON.parse(
        readFileSync(join(dir, ".bardo/pending.json"), "utf8"),
      ) as { dice: string[] };
      expect(dice.length).toBeGreaterThan(1);
      appendFileSync(
        join(dir, ".bardo/dice.jsonl"),
        `${dice[0]}\n${(dice[1] ?? "").slice(0, 40)}`,
      );
      expect((await bardoIn(dir, "time")).code).toBe(0);
      expect(await checkErrors(dir)).toEqual([]);
    },
  );
  it.skipIf(!hasBin())(
    "a crash that cut the journal's event inside a character: put back whole, whatever the byte (property)",
    async () => {
      const dir = await played("One.");
      const fault = { BARDO_TESTING: "1", BARDO_TEST_FAULT: "state" };
      expect(
        bardoBin(dir, ["record", "Café über naïve, ĳ 漢字 🎲."], fault).code,
      ).toBe(86);
      const pending = readFileSync(join(dir, ".bardo/pending.json"));
      const sound = readFileSync(log(dir));
      const event = Buffer.from(
        (JSON.parse(pending.toString("utf8")) as { event: string }).event,
      );
      const text = Buffer.from("Café über naïve, ĳ 漢字 🎲.");
      const textAt = event.indexOf(text);
      expect(textAt).toBeGreaterThan(0);
      await fc.assert(
        fc.asyncProperty(
          // a cut inside the text, where a character's bytes can be split
          fc.integer({ min: textAt + 1, max: textAt + text.length - 1 }),
          async (cut) => {
            writeFileSync(
              log(dir),
              Buffer.concat([sound, event.subarray(0, cut)]),
            );
            writeFileSync(join(dir, ".bardo/pending.json"), pending);
            // a read command finishes the stopped command, and leaves the log whole
            expect((await bardoIn(dir, "time")).code).toBe(0);
            expect(readFileSync(log(dir))).toEqual(
              Buffer.concat([sound, event, Buffer.from("\n")]),
            );
          },
        ),
        { numRuns: 12 },
      );
    },
  );
  // PR #83 review: a torn line that is not the stopped command's own, with its journal pending:
  // check --fix repairs the line first, then finishes the command, never locking the campaign
  it.skipIf(!hasBin())(
    "check --fix repairs a torn line that is not the journal's, then finishes the stopped command",
    async () => {
      const dir = await played("One.");
      const fault = { BARDO_TESTING: "1", BARDO_TEST_FAULT: "state" };
      expect(bardoBin(dir, ["record", "Two."], fault).code).toBe(86);
      appendFileSync(log(dir), '{"v":1,"seq":99,"id":"ev-x","ts":"20');
      const refused = await bardoIn(dir, "record", "Three.", "--json");
      expect(refused.json).toMatchObject({
        error: { hint: expect.stringContaining("check --fix") },
      });
      const fixed = await bardoIn(dir, "check", "--fix", "--json");
      expect(fixed.code, fixed.stdout).toBe(0);
      expect(await checkErrors(dir)).toEqual([]);
      expect((await bardoIn(dir, "record", "Three.")).code).toBe(0);
      const commands = readFileSync(log(dir), "utf8")
        .trimEnd()
        .split("\n")
        .map((l) => (JSON.parse(l) as { summary: string }).summary);
      expect(commands.some((c) => c.includes("Two."))).toBe(true);
      expect(await checkErrors(dir)).toEqual([]);
    },
  );
});
