// Scripted playtest core-10: ten turns of a GM driving `bardo` as real processes against a
// temp copy of the example campaign. No model is involved; the script plays the GM. The
// assertions are the ones the agent harness will make (milestone 4): structure, never prose.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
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

const run = (...args: string[]): Ran => bardoBin(dir, [...args, "--json"]);
const ok = (...args: string[]) => {
  const r = run(...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  expect(r.json?.ok).toBe(true);
  return r.json as {
    ok: true;
    data: Record<string, unknown>;
    warnings: { code: string }[];
  };
};
const asView = (pc: string) => JSON.stringify(ok("scene", "--as", pc));

// GM-only markers planted in the copy before play.
const MARKERS = ["GMMARK-INN", "GMMARK-IDE", "GMMARK-RECORD"];
const SCOUTED = "Fresh footprints lead from the mill loft to the brook.";

describe("core-10", () => {
  it(
    "plays ten turns and keeps every invariant",
    () => {
      // Setup: plant markers in the GM-only sections, then adopt the copy as Bardo's own.
      for (const [file, mark] of [
        ["places/lantern-inn.md", MARKERS[0]],
        ["npcs/hooded-pilgrim.md", MARKERS[1]],
      ] as const) {
        const p = join(dir, file);
        writeFileSync(p, `${readFileSync(p, "utf8").trimEnd()} ${mark}\n`);
      }
      ok("check", "--accept");

      // 1. The party looks around: the plain scene is the party view, spoiler-safe.
      const party = JSON.stringify(ok("scene"));
      for (const m of MARKERS.slice(0, 2)) expect(party).not.toContain(m);
      ok(
        "roll",
        "2d6+WITS",
        "--who",
        "wren",
        "--reason",
        "Watch the hooded pilgrim",
      );
      ok(
        "record",
        "The pilgrim keeps her staff close and watches the cellar door.",
      );

      // 2. Hollis tells Wren the pilgrim's name; only Wren learns it.
      ok(
        "learn",
        "wren",
        "The pilgrim is called Sister Ide.",
        "--name",
        "hooded-pilgrim",
        "--from",
        "hollis",
      );

      // 3. Tamsin tries the cellar door.
      ok(
        "roll",
        "2d6+GRIT",
        "--who",
        "tamsin",
        "--reason",
        "Force the cellar door",
      );
      ok("record", "The cellar door shudders but holds.");

      // 4. Wren scouts the mill alone: a private claim.
      ok("learn", "wren", SCOUTED);

      // 5. The GM rolls the same thing twice: the second roll is flagged.
      ok(
        "roll",
        "2d6",
        "--who",
        "tamsin",
        "--reason",
        "Shoulder the door again",
      );
      const again = ok(
        "roll",
        "2d6",
        "--who",
        "tamsin",
        "--reason",
        "Shoulder the door again",
      );
      expect(again.warnings.map((w) => w.code)).toContain("REROLL");
      ok("record", "The bar inside the cellar door cracks.");

      // 6. Something only the GM knows.
      ok(
        "record",
        `Ide slips the cellar key into her sleeve. ${MARKERS[2]}`,
        "--gm",
      );

      // 7. An unapproved check is refused and rolls nothing.
      const refused = run(
        "roll",
        "2d6+WITS",
        "--who",
        "wren",
        "--check",
        "notice",
      );
      expect(refused.code).toBe(2);
      expect(refused.json).toMatchObject({
        ok: false,
        error: { code: "CHECK_NOT_APPROVED" },
      });

      // 8. A new NPC arrives and is seen by everyone at the inn.
      ok(
        "add",
        "npc",
        "Bram",
        "--at",
        "lantern-inn",
        "--text",
        "A boy with a muddy cap.",
      );
      const seen = ok(
        "record",
        "Bram bursts in, shouting that the brook is rising.",
      );
      // Named as the party knows them: Wren learned the pilgrim's name in turn 2.
      expect(seen.data.witnesses).toEqual([
        { id: "bram", name: "Bram" },
        { id: "hollis", name: "Hollis" },
        { id: "hooded-pilgrim", name: "Sister Ide" },
        { id: "tamsin", name: "Tamsin" },
        { id: "wren", name: "Wren" },
      ]);

      // 9. A mistake, undone byte for byte.
      const before = snapshot(dir);
      ok("record", "Hollis drops a tray of cups.");
      ok("roll", "1d6", "--reason", "Count the broken cups");
      ok("undo");
      ok("undo");
      expect(snapshot(dir)).toEqual(before);

      // 10. Final views and the check.
      const wren = asView("wren");
      const tamsin = asView("tamsin");
      const partyScene = JSON.stringify(ok("scene"));
      const partyHistory = JSON.stringify(ok("history", "-n", "50"));
      const plainHistory = bardoBin(dir, ["history", "-n", "50"]).stdout;

      // -- invariants --------------------------------------------------------------------
      const check = ok("check");
      expect(check.data.errors).toEqual([]);

      const dice = lines(join(dir, ".bardo/dice.jsonl"));
      const rolls = dice.filter((d) => d.type === "roll");
      expect(rolls.length).toBe(5);
      for (const r of rolls) expect(r.reason, r.id).toEqual(expect.any(String));
      const history = ok("history", "--rolls", "--gm", "-n", "50").data as {
        rolls: { rerollOf: string | null; voided: boolean }[];
      };
      expect(history.rolls.filter((r) => r.rerollOf !== null)).toHaveLength(1);
      expect(history.rolls.filter((r) => r.voided)).toHaveLength(1);

      // The scout's claim is Wren's alone.
      expect(wren).toContain(SCOUTED);
      expect(tamsin).not.toContain(SCOUTED);
      for (const f of readdirSync(join(dir, "knowledge"))) {
        const text = readFileSync(join(dir, "knowledge", f), "utf8");
        expect(text.includes(SCOUTED), f).toBe(f === "wren.md");
      }

      // GM-only material never reaches a player view; the unlearned name stays hidden.
      for (const view of [
        wren,
        tamsin,
        partyScene,
        partyHistory,
        plainHistory,
      ]) {
        for (const m of MARKERS) expect(view).not.toContain(m);
        expect(view).not.toContain("the cellar key");
        expect(view).not.toContain("clapper");
      }
      expect(wren).toContain("Sister Ide");
      expect(partyScene).toContain("Sister Ide"); // a party member learned it
      expect(tamsin).not.toContain("Sister Ide");
      expect(tamsin).toContain("a hooded pilgrim");
      // The scout's private claim is not in the party's history either, only in Wren's.
      expect(partyHistory).not.toContain(SCOUTED);
      expect(
        JSON.stringify(ok("history", "--as", "wren", "-n", "50")),
      ).toContain(SCOUTED);
      // ...while the GM view has all of it, and says so.
      const gm = ok("scene", "--gm");
      expect(gm.data.view).toBe("gm");
      for (const m of MARKERS.slice(0, 2))
        expect(JSON.stringify(gm)).toContain(m);
      const gmHistory = bardoBin(dir, ["history", "--gm", "-n", "50"]).stdout;
      expect(gmHistory.split("\n")[0]).toBe("GM VIEW (spoilers)");
      expect(gmHistory).toContain(MARKERS[2]);

      // The GM-only record is in the session file under "## GM only", which players never see.
      const session = readdirSync(join(dir, "sessions"));
      expect(session).toHaveLength(1);
      const log = readFileSync(
        join(dir, "sessions", session[0] as string),
        "utf8",
      );
      expect(log.indexOf(MARKERS[2] as string)).toBeGreaterThan(
        log.indexOf("## GM only"),
      );

      // Every event is accounted for: the log and the state agree.
      const events = lines(join(dir, ".bardo/events.jsonl"));
      expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
      expect(
        JSON.parse(readFileSync(join(dir, ".bardo/state.json"), "utf8"))
          .revision,
      ).toBe(events.length);
    },
    60_000 * SLOW,
  );
});
