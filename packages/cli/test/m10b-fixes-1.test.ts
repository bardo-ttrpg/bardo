// Review m10b-sight-log round 1 (docs/perception.md). P2-1: a sight's names hold only what its
// viewer perceived at the event, so a far bystander or a far giver or teller is known to no one.
// P2-2: the replies of time advance, move and travel list only the firings the party's sight
// shows, with the witnesses it names, and never the GM's reason.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const example = async (...adds: string[][]) => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  for (const a of adds) await must(dir, "add", ...a);
  await must(dir, "setup", "done");
  return dir;
};
const must = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r.stdout + r.stderr;
};
const json = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(true);
  return JSON.stringify(r.json?.data);
};
type StoredSight = { line: string | null; names: { id: string }[] };
/** The stored sights of the log's last event, by viewer. */
const lastSights = (dir: string): Record<string, StoredSight> => {
  const lines = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
    .split("\n")
    .filter((l) => l.trim());
  const e = JSON.parse(lines.at(-1) ?? "{}");
  return e.sights?.by ?? {};
};
const namesOf = (s: StoredSight | undefined) =>
  (s?.names ?? []).map((n) => n.id).sort();
const VIEWS = [
  ["search", "ula"],
  ["search", "vask"],
  ["session", "draft"],
  ["check"],
  ["history", "-n", "50"],
  ["brief", "--long"],
];
const views = async (dir: string) => {
  const out: string[] = [];
  for (const v of VIEWS) {
    out.push((await bardoIn(dir, ...v)).stdout);
    out.push((await bardoIn(dir, ...v, "--json")).stdout);
  }
  return out.map((s) =>
    s.replace(/"ts":"[^"]*"/g, "").replace(/"revision":\d+/g, ""),
  );
};

describe("P2-1: a far bystander, giver or teller is known to no one", () => {
  it(
    "twins: Ula beside Vask at the mill, or at the ford; a forced give of his ring to Bram (r22)",
    async () => {
      const twin = async (ula: string) => {
        const dir = await example(
          ["npc", "Bram", "--id", "bram", "--at", "lantern-inn"],
          ["npc", "Vask", "--id", "vask", "--at", "old-mill"],
          ["npc", "Ula", "--id", "ula", "--at", ula],
          ["thing", "Silver Ring", "--id", "ring", "--at", "vask"],
        );
        await must(dir, "session", "start");
        const reply = await must(
          dir,
          "give",
          "ring",
          "--to",
          "bram",
          "--force",
          "--reason",
          "a messenger brings it",
        );
        const sights = lastSights(dir);
        for (const viewer of [":party", "wren", "tamsin"])
          expect(namesOf(sights[viewer]), viewer).not.toContain("ula");
        return { reply, views: await views(dir) };
      };
      const a = await twin("old-mill");
      const b = await twin("ford");
      expect(a.reply).not.toMatch(/Ula|Vask/);
      expect(b.reply).toBe(a.reply);
      for (const [i, v] of a.views.entries())
        expect(b.views[i], `view ${i}`).toBe(v);
      expect(a.views.join("\n")).not.toMatch(/Ula|Vask/);
    },
    60_000 * SLOW,
  );

  it(
    "twins: the ring is carried by Vask or by Ula, both far; the reply and its --json read alike (r6)",
    async () => {
      const twin = async (carrier: string) => {
        const dir = await example(
          ["npc", "Bram", "--id", "bram", "--at", "lantern-inn"],
          ["npc", "Vask", "--id", "vask", "--at", "old-mill"],
          ["npc", "Ula", "--id", "ula", "--at", "old-mill"],
          ["thing", "Silver Ring", "--id", "ring", "--at", carrier],
        );
        const args = [
          "give",
          "ring",
          "--to",
          "bram",
          "--force",
          "--reason",
          "a messenger brings it",
        ];
        const data = await json(dir, ...args);
        await must(dir, "undo");
        const text = await must(dir, ...args);
        return { data, text, views: await views(dir) };
      };
      const a = await twin("vask");
      const b = await twin("ula");
      expect(a.data).not.toMatch(/vask|ula/i);
      expect(a.text).not.toMatch(/Vask|Ula/);
      expect(b.data).toBe(a.data);
      expect(b.text).toBe(a.text);
      for (const [i, v] of a.views.entries())
        expect(b.views[i], `view ${i}`).toBe(v);
    },
    60_000 * SLOW,
  );

  it(
    "the GM's give reply still names the far giver and every witness",
    async () => {
      const dir = await example(
        ["npc", "Bram", "--id", "bram", "--at", "lantern-inn"],
        ["npc", "Vask", "--id", "vask", "--at", "old-mill"],
        ["npc", "Ula", "--id", "ula", "--at", "old-mill"],
        ["thing", "Silver Ring", "--id", "ring", "--at", "vask"],
      );
      const data = await json(
        dir,
        "give",
        "ring",
        "--to",
        "bram",
        "--force",
        "--reason",
        "a messenger brings it",
        "--gm-reply",
      );
      expect(data).toContain('"givenFrom":{"id":"vask"');
      expect(data).toContain('"id":"ula"');
    },
    60_000 * SLOW,
  );

  describe("events in front of the party whose data names someone far (r13)", () => {
    const far = () =>
      example(
        ["npc", "Vask", "--id", "vask", "--at", "old-mill"],
        ["npc", "Ula", "--id", "ula", "--at", "old-mill"],
        ["thing", "Copper Cup", "--id", "cup", "--at", "wren"],
      );
    it(
      "a) learn --from a far teller: no viewer comes to know the teller",
      async () => {
        const dir = await far();
        await must(
          dir,
          "learn",
          "wren",
          "The mill is cursed",
          "--from",
          "vask",
        );
        const sights = lastSights(dir);
        expect(namesOf(sights[":party"])).toEqual(["wren"]);
        expect(namesOf(sights.wren)).toEqual(["wren"]);
        expect(await must(dir, "session", "draft")).not.toMatch(/Vask/);
      },
      60_000 * SLOW,
    );
    it(
      "b) a forced give to a far NPC: the bystander beside him is known to no one",
      async () => {
        const dir = await far();
        const reply = await must(
          dir,
          "give",
          "cup",
          "--to",
          "vask",
          "--force",
          "--reason",
          "a raven carries it",
        );
        expect(reply).not.toMatch(/Ula/);
        const sights = lastSights(dir);
        for (const viewer of [":party", "wren", "tamsin"]) {
          expect(namesOf(sights[viewer]), viewer).not.toContain("ula");
          expect(namesOf(sights[viewer]), viewer).toContain("vask");
        }
        expect(await must(dir, "search", "ula")).not.toMatch(/entity ula/);
        expect(await must(dir, "session", "draft")).not.toMatch(/Ula/);
      },
      60_000 * SLOW,
    );
    it(
      "c) a forced fight start with a far NPC, and his leave: the bystander is known to no one",
      async () => {
        const dir = await far();
        await must(
          dir,
          "fight",
          "start",
          "wren",
          "vask",
          "--order",
          "wren,vask",
          "--force",
          "--reason",
          "arrows from afar",
        );
        for (const viewer of [":party", "wren", "tamsin"])
          expect(namesOf(lastSights(dir)[viewer]), viewer).not.toContain("ula");
        await must(dir, "fight", "leave", "vask");
        for (const viewer of [":party", "wren", "tamsin"])
          expect(namesOf(lastSights(dir)[viewer]), viewer).not.toContain("ula");
        expect(await must(dir, "search", "ula")).not.toMatch(/entity ula/);
      },
      60_000 * SLOW,
    );
  });

  it(
    "those who stood with the party still are: a give in front of it names Hollis in Seen by",
    async () => {
      const dir = await example([
        "thing",
        "Copper Cup",
        "--id",
        "cup",
        "--at",
        "wren",
      ]);
      const reply = await must(dir, "give", "cup", "--to", "tamsin");
      expect(reply).toMatch(/Seen by: .*Hollis/);
      expect(namesOf(lastSights(dir)[":party"])).toContain("hollis");
    },
    60_000 * SLOW,
  );
});

describe("P2-2: a reply lists only the firings the party's sight shows (r15, r20, r6)", () => {
  const mill = (who = "vask") =>
    example(
      ["npc", who === "vask" ? "Vask" : "Ula", "--id", who, "--at", "old-mill"],
      [
        "npc",
        "Old Kettle",
        "--id",
        "stranger",
        "--at",
        "old-mill",
        "--shown-as",
        "a grey stranger",
      ],
    );
  it(
    "time advance: no far firing, its witnesses or the GM's reason, text or --json; --gm-reply shows them",
    async () => {
      const dir = await mill();
      await must(
        dir,
        "time",
        "schedule",
        "The mill wheel cracks",
        "--in",
        "2m",
        "--at",
        "old-mill",
      );
      const args = ["time", "advance", "20m", "--reason", "ZQ they rest"];
      const data = await json(dir, ...args);
      expect(data).not.toMatch(/ZQ|vask|stranger|kettle|wheel|"c1"/i);
      expect(data).not.toContain('"reason"');
      await must(dir, "undo");
      const text = await must(dir, ...args);
      expect(text).not.toMatch(/Fired|Vask|stranger|kettle|ZQ|wheel/i);
      await must(dir, "undo");
      const gm = await must(dir, ...args, "--gm-reply");
      expect(gm).toMatch(/Fired c1 at The Old Mill: The mill wheel cracks/);
      expect(gm).toMatch(/Vask/);
      await must(dir, "undo");
      expect(await json(dir, ...args, "--gm-reply")).toContain(
        '"reason":"ZQ they rest"',
      );
    },
    60_000 * SLOW,
  );

  it(
    "the party's own move and travel: no far firing",
    async () => {
      const dir = await mill();
      await must(
        dir,
        "time",
        "schedule",
        "The mill wheel cracks",
        "--in",
        "2m",
        "--at",
        "old-mill",
      );
      const moved = await must(dir, "move", "wren", "tamsin", "--to", "square");
      expect(moved).not.toMatch(/Fired|Vask|wheel/i);
      await must(dir, "undo");
      const data = await json(
        dir,
        "travel",
        "wren",
        "tamsin",
        "--to",
        "square",
      );
      expect(data).not.toMatch(/vask|wheel|"c1"/i);
    },
    60_000 * SLOW,
  );

  it(
    "two firings, at the inn and at the mill: only the inn's, with those who stood there (r20)",
    async () => {
      const dir = await mill();
      await must(dir, "time", "schedule", "The bell tolls", "--in", "1m");
      await must(
        dir,
        "time",
        "schedule",
        "The mill wheel cracks",
        "--in",
        "2m",
        "--at",
        "old-mill",
      );
      const text = await must(dir, "time", "advance", "5m");
      expect(text).toMatch(
        /Fired c1 at The Lantern Inn: The bell tolls\. Witnesses: .*Hollis/,
      );
      expect(text).toMatch(/Witnesses: .*Wren/);
      expect(text).not.toMatch(/c2|wheel|Vask|stranger|kettle/i);
    },
    60_000 * SLOW,
  );

  it(
    "a round of the party's fight that runs the clock: no far firing",
    async () => {
      const dir = await mill();
      await must(
        dir,
        "fight",
        "start",
        "wren",
        "hollis",
        "--order",
        "wren,hollis",
      );
      await must(
        dir,
        "time",
        "schedule",
        "The mill wheel cracks",
        "--in",
        "1m",
        "--at",
        "old-mill",
      );
      let out = "";
      for (let k = 0; k < 3; k++) out += await must(dir, "fight", "turn");
      expect(out).not.toMatch(/Fired|Vask|wheel/i);
      expect(JSON.stringify(await json(dir, "fight", "turn"))).not.toMatch(
        /vask|wheel/i,
      );
    },
    60_000 * SLOW,
  );

  it(
    "twins: Vask or Ula stands at the mill when it fires; the replies read alike",
    async () => {
      const twin = async (who: string) => {
        const dir = await mill(who);
        await must(
          dir,
          "time",
          "schedule",
          "The mill wheel cracks",
          "--in",
          "2m",
          "--at",
          "old-mill",
        );
        const data = await json(dir, "time", "advance", "20m");
        await must(dir, "undo");
        return { data, text: await must(dir, "time", "advance", "20m") };
      };
      const a = await twin("vask");
      const b = await twin("ula");
      expect(b.data).toBe(a.data);
      expect(b.text).toBe(a.text);
    },
    60_000 * SLOW,
  );
});

describe("P3-1: a damaged stored sight is a damaged line (r10)", () => {
  it(
    "check reports it, and scene, history and check end without INTERNAL",
    async () => {
      const dir = await example();
      await must(dir, "session", "start");
      await must(dir, "condition", "wren", "add", "tired");
      await must(dir, "roll", "1d20", "--who", "wren", "--reason", "a try");
      const file = join(dir, ".bardo/events.jsonl");
      const lines = readFileSync(file, "utf8")
        .split("\n")
        .filter((l) => l.trim());
      const at = lines.findIndex((l) => JSON.parse(l).command === "condition");
      const e = JSON.parse(lines[at] ?? "{}");
      e.sights.by[":party"] = {
        ...e.sights.by[":party"],
        conditions: 5,
        keys: "x",
      };
      lines[at] = JSON.stringify(e);
      writeFileSync(file, `${lines.join("\n")}\n`);
      for (const view of [["scene"], ["history"], ["check"], ["brief"]]) {
        const r = await bardoIn(dir, ...view);
        expect(r.stdout + r.stderr, view.join(" ")).not.toMatch(
          /INTERNAL|Unexpected error/,
        );
      }
      const check = await bardoIn(dir, "check");
      expect(check.stdout + check.stderr).toMatch(/BAD_LOG/);
    },
    60_000 * SLOW,
  );
});

/**
 * The log as main before M10 (94c6b4b) wrote it: no sights, a roll recording only who saw it
 * (`seen`), and `forced` only on a forced check with effects.
 */
const asPreM10Wrote = (dir: string) => {
  const file = join(dir, ".bardo/events.jsonl");
  const out = readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => {
      const { sights: _, ...e } = JSON.parse(l);
      if (e.command === "roll") {
        delete e.data.whoSeen;
        delete e.data.vsSeen;
        delete e.data.targetSeen;
        if (e.data.effects === undefined) delete e.data.forced;
      }
      return JSON.stringify(e);
    });
  writeFileSync(file, `${out.join("\n")}\n`);
};

describe("P3-2: an old check that may have been forced keeps the safe reading (r12)", () => {
  const glare = async () => {
    const dir = await example([
      "npc",
      "Vask",
      "--id",
      "vask",
      "--at",
      "old-mill",
    ]);
    await must(
      dir,
      "rules",
      "add",
      "glare",
      "--roll",
      "1d20",
      "--band",
      "11+:win",
      "--band=-10:lose",
      "--tie",
      "attacker",
    );
    await must(dir, "rules", "approve", "glare");
    return dir;
  };
  it(
    "Hollis's forced glare at far Vask, with no effects, in main-before-M10's format: someone vs someone",
    async () => {
      const dir = await glare();
      await must(
        dir,
        "roll",
        "--check",
        "glare",
        "--who",
        "hollis",
        "--vs",
        "vask",
        "--force",
        "--reason",
        "ZQ b",
      );
      await must(
        dir,
        "roll",
        "--check",
        "glare",
        "--who",
        "hollis",
        "--target",
        "vask",
        "--force",
        "--reason",
        "ZQ a",
      );
      asPreM10Wrote(dir);
      const e = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8");
      expect(e).not.toMatch(/"forced"|whoSeen|"sights"/);
      const h = await must(dir, "history");
      expect(h).toMatch(/someone vs someone: glare \d+ to \d+, someone wins/);
      expect(h).not.toMatch(/vask|ZQ/i);
      expect(await must(dir, "search", "vask")).not.toMatch(/entity vask/);
      expect(await must(dir, "session", "draft")).not.toMatch(/Vask/);
      expect(await must(dir, "history", "--as", "wren")).not.toMatch(/vask/i);
    },
    60_000 * SLOW,
  );
  it(
    "one with no reason, which cannot have been forced, still names its sides to those who saw it",
    async () => {
      const dir = await glare();
      await must(
        dir,
        "roll",
        "--check",
        "glare",
        "--who",
        "hollis",
        "--vs",
        "hooded-pilgrim",
      );
      asPreM10Wrote(dir);
      expect(await must(dir, "history")).toMatch(
        /hollis vs a hooded pilgrim|hollis vs hooded-pilgrim|Hollis vs a hooded pilgrim/,
      );
    },
    60_000 * SLOW,
  );
});
