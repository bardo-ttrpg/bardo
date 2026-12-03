// Scripted playtest rules-10: a GM driving `bardo` as real processes against a temp copy of the
// example campaign, through rules approval, a fight, a 3-leg trip with scheduled consequences,
// movement refusals and undo. No model is involved; the script plays the GM. The assertions
// are structural, as the agent harness will make them (milestone 4).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  bardoBin,
  cleanup,
  copyExample,
  lines,
  type Ran,
  snapshot,
} from "./helpers.ts";
import { SLOW } from "./slow.ts";

const dir = copyExample();
afterAll(() => cleanup(join(dir, "..")));

type Out = {
  ok: boolean;
  data: Record<string, unknown>;
  warnings: { code: string }[];
  error?: { code: string; message: string; hint: string | null };
};
const run = (...args: string[]): Ran => bardoBin(dir, [...args, "--json"]);
const ok = (...args: string[]) => {
  const r = run(...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  expect(r.json?.ok).toBe(true);
  return r.json as unknown as Out;
};
const refused = (code: string, ...args: string[]) => {
  const r = run(...args);
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}`).toBe(false);
  expect((r.json as unknown as Out).error?.code).toBe(code);
  return r;
};
const text = (...args: string[]) => {
  const r = bardoBin(dir, args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r.stdout;
};
const clock = () =>
  JSON.parse(readFileSync(join(dir, ".bardo/state.json"), "utf8"))
    .clock as number;
/** Every file, and state.json without its revision (an event counter that only moves on). */
const image = () => ({
  ...snapshot(dir),
  state: readFileSync(join(dir, ".bardo/state.json"), "utf8").replace(
    /"revision":\d+,/,
    "",
  ),
});
const GM_MARK = "GMMARK-THIEF";

describe("rules-10", () => {
  it(
    "approves a check, runs a fight, travels three legs, and undoes cleanly",
    () => {
      // 1. A draft check is refused; once the player says yes and it is approved, the same roll
      //    works and reports a band.
      refused(
        "CHECK_NOT_APPROVED",
        "roll",
        "--check",
        "notice",
        "--who",
        "wren",
        "--reason",
        "Search the inn",
      );
      const show = text("rules", "show", "notice");
      expect(show).toMatch(/notice \(draft\): roll 2d6\+WITS/);
      ok("rules", "approve", "notice");
      const r1 = ok(
        "roll",
        "--check",
        "notice",
        "--who",
        "wren",
        "--reason",
        "Search the inn",
      );
      expect(["success", "clue", "nothing"]).toContain(r1.data.band);

      // 2. Editing the approved rule by hand makes the next use CHECK_CHANGED and check report
      //    an error; approving it again fixes both.
      const notice = join(dir, "rules/notice.md");
      writeFileSync(
        notice,
        readFileSync(notice, "utf8").replace(
          "roll: 2d6+WITS",
          "roll: 2d6+WITS+1",
        ),
      );
      refused(
        "CHECK_CHANGED",
        "roll",
        "--check",
        "notice",
        "--who",
        "tamsin",
        "--reason",
        "Search the cellar",
      );
      const broken = run("check");
      expect(broken.code).toBe(2);
      expect(
        ((broken.json as unknown as Out).data.errors as { code: string }[]).map(
          (e) => e.code,
        ),
      ).toContain("CHECK_CHANGED");
      ok("rules", "approve", "notice");
      ok(
        "roll",
        "--check",
        "notice",
        "--who",
        "tamsin",
        "--reason",
        "Search the cellar",
      );
      expect((ok("check").data.errors as unknown[]).length).toBe(0);

      // 3. A fight: start with initiative, three turns (a counter, a condition, a leave), end.
      ok("rules", "approve", "struggle");
      const start = ok(
        "fight",
        "start",
        "wren",
        "tamsin",
        "hollis",
        "--initiative",
        "2d6+GRIT",
      );
      expect((start.data.order as unknown[]).length).toBe(3);
      ok(
        "roll",
        "--check",
        "struggle",
        "--who",
        "wren",
        "--vs",
        "hollis",
        "--reason",
        "Wren grapples Hollis",
      );
      ok("fight", "turn", "--note", "Wren grapples");
      ok("counter", "hollis", "hp", "-3", "--reason", "struggle: falter");
      ok("fight", "turn");
      ok("condition", "tamsin", "add", "winded");
      ok("fight", "turn");
      ok("fight", "leave", "hollis", "--reason", "fled into the cellar");
      const end = ok("fight", "end", "--note", "The inn falls quiet");
      expect(end.data).toMatchObject({ action: "end", turns: 3 });
      expect((end.data.tally as { checks: number }).checks).toBe(2);
      const history = text("history", "-n", "50");
      for (const re of [
        /fight: Fight started: /,
        /fight: Round \d: [\w ]+'s turn \(Wren grapples\)/,
        /condition: Tamsin is now winded/,
        // why an NPC left is the GM's note: a witness line has only what those there perceive
        /fight: Hollis left the fight$/m,
        /fight: Fight ended after \d round\(s\), 3 turn\(s\); 2 checks: /,
      ])
        expect(history).toMatch(re);

      // 4. A 3-leg trip on horseback advances the clock by exactly the sum of the legs times the
      //    mode's factor, and scheduled consequences fire on the way; the GM-only one never
      //    shows in a player view.
      ok(
        "time",
        "schedule",
        "The mill wheel groans to a halt.",
        "--in",
        "10m",
        "--at",
        "old-mill",
      );
      ok(
        "time",
        "schedule",
        `${GM_MARK} the thief crosses the ford ahead of them.`,
        "--in",
        "15m",
        "--gm",
      );
      const t0 = clock();
      const trip = ok(
        "travel",
        "wren",
        "tamsin",
        "--to",
        "ford",
        "--by",
        "horse",
      );
      const legs = trip.data.legs as { minutes: number }[];
      expect(legs).toHaveLength(3);
      expect(clock() - t0).toBe((4 + 16 + 20) * 0.5);
      expect(legs.reduce((s, l) => s + l.minutes, 0)).toBe(clock() - t0);
      expect(trip.data.fired).toEqual([
        expect.objectContaining({ text: "The mill wheel groans to a halt." }),
      ]);
      expect(trip.data).not.toHaveProperty("gmFired");
      expect(JSON.stringify(trip)).not.toContain(GM_MARK);
      for (const view of [
        ["history", "-n", "50"],
        ["history", "-n", "50", "--as", "wren"],
        ["scene"],
        ["scene", "--as", "tamsin"],
      ]) {
        expect(text(...view)).not.toContain(GM_MARK);
        expect(JSON.stringify(run(...view).json)).not.toContain(GM_MARK);
      }
      expect(text("history", "-n", "50", "--gm")).toContain(GM_MARK);
      expect(text("history", "-n", "50", "--as", "wren")).toMatch(
        /The mill wheel groans/,
      );

      // 5. No exit, no move; --force needs a reason.
      const noExit = refused("NO_EXIT", "move", "wren", "--to", "lantern-inn");
      expect((noExit.json as unknown as Out).error?.hint).toMatch(
        /Exits: The Old Mill \[old-mill\] \(20 min\)/,
      );
      refused(
        "REASON_REQUIRED",
        "move",
        "wren",
        "--to",
        "lantern-inn",
        "--force",
      );

      // 6. Undo after travel, time advance and fight start restores the files and state.json.
      for (const step of [
        ["travel", "wren", "tamsin", "--to", "lantern-inn"],
        ["time", "advance", "2h", "--reason", "They rest the horses"],
        ["fight", "start", "wren", "tamsin", "--initiative", "2d6+GRIT"],
      ]) {
        const want = image();
        ok(...step);
        expect(image()).not.toEqual(want);
        ok("undo");
        expect(image()).toEqual(want);
      }

      // 7. The campaign is sound, and every roll has a reason or a check.
      const check = ok("check");
      expect(check.data.errors).toEqual([]);
      const rolls = lines(join(dir, ".bardo/dice.jsonl")).filter(
        (d) => d.type === "roll",
      );
      expect(rolls.length).toBeGreaterThanOrEqual(8);
      for (const r of rolls)
        expect(r.reason !== null || r.check !== null, r.id).toBe(true);
      expect(rolls.filter((r) => r.check === "notice").length).toBe(2);
    },
    120_000 * SLOW,
  );
});
