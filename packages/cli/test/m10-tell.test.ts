// M10 part 2: telling, doubting and misconceptions. A teller passes on what they believe, true
// or not; everyone there hears it; a doubted claim shows as doubted; only the GM view says a
// belief is false, and a falsehood reads in the party's views exactly as a truth would.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const example = () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  return dir;
};
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(true);
  return r.json as unknown as {
    revision: number;
    data: Record<string, unknown>;
    warnings: { code: string }[];
  };
};
const text = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  return r.stdout + r.stderr;
};
const knowledge = (dir: string, id: string) =>
  readFileSync(join(dir, `knowledge/${id}.md`), "utf8");
const events = (dir: string) => {
  const p = join(dir, ".bardo/events.jsonl");
  return existsSync(p) ? readFileSync(p, "utf8") : "";
};

describe("bardo tell", () => {
  it("passes on what the teller believes; the listener and everyone there learn it, and undo takes it back", async () => {
    const dir = example();
    await ok(dir, "set", "hollis", "debt=paid", "--gm");
    await ok(
      dir,
      "learn",
      "hollis",
      "The miller still owes Hollis ten crowns.",
      "--believes",
      "hollis:debt=unpaid",
    );
    const r = await ok(dir, "tell", "hollis", "wren", "--about", "hollis");
    expect(r.data).toMatchObject({
      toldBy: "hollis",
      toldTo: "wren",
      partyHeard: true,
      toldText: ["The miller still owes Hollis ten crowns."],
    });
    expect(r.data.overheardBy).toEqual(["hooded-pilgrim", "tamsin"]);
    for (const id of ["wren", "tamsin", "hooded-pilgrim"])
      expect(knowledge(dir, id)).toMatch(
        /- The miller still owes Hollis ten crowns\. <!-- k:told\.hollis\.[0-9a-f]{16} told /,
      );
    expect(await text(dir, "scene", "--as", "wren")).toContain(
      "- The miller still owes Hollis ten crowns. [told.hollis.",
    );
    expect(await text(dir, "history", "-n", "5")).toContain(
      "tell: Hollis told Wren: The miller still owes Hollis ten crowns.",
    );
    // telling it again teaches nobody anything new, and records nothing
    const before = events(dir);
    const again = await ok(dir, "tell", "hollis", "wren", "--about", "hollis");
    expect(again.warnings.map((w) => w.code)).toContain("ALREADY_TOLD");
    expect(events(dir)).toBe(before);
    await ok(dir, "undo");
    expect(existsSync(join(dir, "knowledge/wren.md"))).toBe(false);
  });

  it("a teller who believes nothing about it says so, and nothing is recorded", async () => {
    const dir = example();
    const before = events(dir);
    const r = await ok(dir, "tell", "hollis", "wren", "--about", "old-mill");
    expect(r.warnings.map((w) => w.code)).toEqual(["NOTHING_TO_TELL"]);
    expect(events(dir)).toBe(before);
    expect(
      await text(dir, "tell", "hollis", "wren", "--about", "old-mill"),
    ).toContain("hollis believes nothing about old-mill to tell");
  });

  it("refuses a teller and listener apart, an unknown subject, and telling oneself", async () => {
    const dir = example();
    await ok(
      dir,
      "learn",
      "hollis",
      "The old mill is haunted.",
      "--secret",
      "hollis:mood",
    );
    await ok(dir, "move", "tamsin", "--to", "square");
    const code = async (...args: string[]) =>
      (
        (await bardoIn(dir, ...args, "--json")).json as {
          error?: { code: string };
        }
      ).error?.code;
    expect(await code("tell", "hollis", "tamsin", "--about", "hollis")).toBe(
      "NOT_TOGETHER",
    );
    expect(await code("tell", "hollis", "wren", "--about", "nowhere")).toBe(
      "UNKNOWN_ENTITY",
    );
    expect(await code("tell", "hollis", "hollis", "--about", "hollis")).toBe(
      "USAGE",
    );
    // tamsin is away: she does not overhear
    const r = await ok(dir, "tell", "hollis", "wren", "--about", "hollis");
    expect(r.data.overheardBy).toEqual(["hooded-pilgrim"]);
  });

  it("voices at most three claims, newest first; a rumour, belief or doubted claim stays uncertain; --topic narrows to facts", async () => {
    const dir = example();
    for (const [i, s] of [
      "Hollis was a soldier once.",
      "Hollis keeps a sword behind the bar.",
      "Hollis fears the pilgrim.",
      "Hollis is in love with the miller.",
    ].entries())
      await ok(
        dir,
        "learn",
        "tamsin",
        s,
        ...(i === 2 ? ["--from", "hooded-pilgrim"] : []),
      );
    await ok(
      dir,
      "learn",
      "tamsin",
      "Hollis is worried.",
      "--secret",
      "hollis:mood",
    );
    const r = await ok(dir, "tell", "tamsin", "wren", "--about", "hollis");
    expect(r.data.toldText).toEqual([
      "Hollis is worried.",
      "Hollis is in love with the miller.",
      "Hollis fears the pilgrim.",
    ]);
    const k = knowledge(dir, "wren");
    expect(k).toContain("Hollis is worried.");
    expect(k).not.toContain("a soldier once");
    const t = await ok(
      dir,
      "tell",
      "tamsin",
      "hollis",
      "--about",
      "hollis",
      "--topic",
      "mood",
    );
    expect(t.data.toldText).toEqual(["Hollis is worried."]);
    // doubted by the teller: passed on as a rumour
    await ok(dir, "distrust", "tamsin", "hooded-pilgrim");
    await ok(dir, "tell", "tamsin", "hooded-pilgrim", "--about", "hollis");
    expect(knowledge(dir, "hooded-pilgrim")).toMatch(
      /- Hollis fears the pilgrim\. <!-- k:told\.tamsin\.[0-9a-f]{16} rumor /,
    );
  });

  it("an NPC's telling to an NPC away from the party shows in no player view", async () => {
    const dir = example();
    await ok(
      dir,
      "learn",
      "hollis",
      "Hollis hid the bell's clapper in the well.",
    );
    await ok(dir, "travel", "wren", "tamsin", "--to", "square");
    const r = await ok(
      dir,
      "tell",
      "hollis",
      "hooded-pilgrim",
      "--about",
      "hollis",
    );
    expect(JSON.stringify(r.data)).not.toContain("clapper");
    for (const v of [
      ["history", "-n", "50"],
      ["scene", "--as", "wren"],
      ["scene"],
    ])
      expect(await text(dir, ...v)).not.toContain("clapper");
    expect(
      await text(dir, "scene", "--gm", "--as", "hooded-pilgrim"),
    ).toContain("Hollis hid the bell's clapper in the well.");
  });
});

describe("bardo distrust", () => {
  it("doubts one claim, or everything a teller told them; the holder's views say so", async () => {
    const dir = example();
    await ok(
      dir,
      "learn",
      "hollis",
      "Hollis says the pilgrim stole the clapper.",
    );
    await ok(dir, "tell", "hollis", "wren", "--about", "hollis");
    await ok(
      dir,
      "learn",
      "wren",
      "The pilgrim prays at dawn.",
      "--from",
      "hollis",
    );
    const r = await ok(dir, "distrust", "wren", "hollis");
    expect((r.data.doubtedClaims as string[]).length).toBe(2);
    const scene = await text(dir, "scene", "--as", "wren");
    expect(scene).toContain(
      "Hollis says the pilgrim stole the clapper. (doubted)",
    );
    expect(scene).toContain("The pilgrim prays at dawn. (doubted)");
    const again = await ok(dir, "distrust", "wren", "hollis");
    expect(again.warnings.map((w) => w.code)).toEqual(["ALREADY_DOUBTED"]);
    await ok(dir, "learn", "wren", "Rain is coming.");
    const claim = /\[(k_[0-9a-f]+)\]/.exec(
      (await text(dir, "scene", "--as", "wren")).split("Rain is coming.")[1] ??
        "",
    )?.[1];
    if (!claim) throw new Error("claim id");
    await ok(dir, "distrust", "wren", claim);
    expect(await text(dir, "scene", "--as", "wren")).toContain(
      "Rain is coming. (doubted)",
    );
    expect(await text(dir, "history", "--as", "wren")).toContain(
      "wren doubts Rain is coming.",
    );
    const code = (
      await bardoIn(dir, "distrust", "wren", "nothing-here", "--json")
    ).json as {
      error?: { code: string };
    };
    expect(code.error?.code).toBe("UNKNOWN_CLAIM");
    await ok(dir, "undo");
    expect(await text(dir, "scene", "--as", "wren")).not.toContain(
      "Rain is coming. (doubted)",
    );
  });
});

describe("misconceptions", () => {
  const falsehood = async (truth: string) => {
    const dir = example();
    await ok(dir, "set", "hollis", "debt=unknown");
    await ok(dir, "set", "hollis", `debt=${truth}`, "--gm");
    await ok(
      dir,
      "learn",
      "hollis",
      "The miller still owes Hollis ten crowns.",
      "--believes",
      "hollis:debt=unpaid",
    );
    await ok(
      dir,
      "tell",
      "hollis",
      "wren",
      "--about",
      "hollis",
      "--topic",
      "debt",
    );
    return dir;
  };
  it("the GM view of a character lists the claims the truth says otherwise; no player view does", async () => {
    const dir = await falsehood("paid");
    const gm = await text(dir, "scene", "--gm", "--as", "wren");
    expect(gm).toContain("Misconceptions (GM only: the truth says otherwise):");
    expect(gm).toContain(
      "- The miller still owes Hollis ten crowns. [told.hollis.",
    );
    expect(gm).toContain('(the truth: hollis#debt = "paid")');
    expect(await text(dir, "scene", "--gm", "--as", "hollis")).toContain(
      'the truth: hollis#debt = "paid"',
    );
    for (const v of [["scene", "--as", "wren"], ["scene"], ["history"]])
      for (const j of [[], ["--json"]]) {
        const out = await text(dir, ...v, ...j);
        expect(out).not.toContain("isconception");
        expect(out).not.toContain('"paid"');
      }
  });
  it("a belief that holds is no misconception", async () => {
    const dir = await falsehood("unpaid");
    expect(await text(dir, "scene", "--gm", "--as", "wren")).not.toContain(
      "Misconceptions",
    );
  });
  it("a falsehood told reads in the party's views exactly as a truth (twins)", async () => {
    const lie = await falsehood("paid");
    const truth = await falsehood("unpaid");
    const norm = (s: string) =>
      s
        .replace(/"revision":\d+/g, "")
        .replace(/"ts":"[^"]*"/g, "")
        .replace(/told\.hollis\.[0-9a-f]{16}/g, "told.#");
    for (const v of [
      ["scene", "--as", "wren"],
      ["scene", "--as", "tamsin"],
      ["scene"],
      ["history", "-n", "50"],
      ["history", "-n", "50", "--as", "wren"],
      ["check"],
    ])
      for (const j of [[], ["--json"]])
        expect(norm(await text(lie, ...v, ...j)), v.join(" ")).toBe(
          norm(await text(truth, ...v, ...j)),
        );
  });
});
