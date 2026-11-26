// Review m9-effects P1-1 to P2-4: one visibility rule for counters and conditions. A party
// character's counters are the party's, except a --gm change, which the player views do not see
// until a later witnessed change. An NPC's counters are the GM's: a witnessed check shows only
// its dice and the amount. A condition is learned by whoever is where its holder is when it comes,
// goes, ends or comes with a defeat; a --gm change teaches nobody. The fight's tally counts only
// the checks of this fight that the view witnessed, never a --gm one.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
const fresh = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});
const read = (dir: string, f: string) => readFileSync(join(dir, f), "utf8");
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
/** Every player view, in text and --json. */
const partyViews = async (dir: string) => {
  const out: string[] = [];
  for (const args of [
    ["scene"],
    ["scene", "--as", "wren"],
    ["scene", "--as", "tamsin"],
    ["history", "-n", "100"],
    ["history", "-n", "100", "--as", "wren"],
    ["history", "-n", "100", "--as", "tamsin"],
    ["history", "--rolls", "-n", "100"],
  ])
    for (const json of [[], ["--json"]]) {
      const r = await bardoIn(dir, ...args, ...json);
      out.push(r.stdout + r.stderr);
    }
  return out.join("\n");
};
/** An approved rule that always hits: wren and hollis have pow 20. */
const rule = async (dir: string, id: string, ...effects: string[]) => {
  for (const who of ["wren", "hollis"])
    if (
      !read(
        dir,
        `${who === "wren" ? "characters" : "npcs"}/${who}.md`,
      ).includes("pow:")
    )
      await ok(dir, "set", who, "pow=20");
  await ok(
    dir,
    "rules",
    "add",
    id,
    "--roll",
    "1d6+POW",
    "--band",
    "21+:hit",
    "--band=-20:miss",
    ...effects.flatMap((e) => ["--effect", e]),
  );
  await ok(dir, "rules", "approve", id);
};
const elsewhere = async (dir: string) => {
  await ok(
    dir,
    "add",
    "npc",
    "Vask",
    "--at",
    "old-mill",
    "--counter",
    "hp=9",
    "--fact",
    "pow=20",
  );
  await ok(
    dir,
    "add",
    "npc",
    "Mira",
    "--at",
    "old-mill",
    "--counter",
    "hp=9",
    "--fact",
    "pow=20",
  );
};

describe("conditions follow the belief rule", () => {
  it("a condition added where no party member is stays out of every player view (P1-1)", async () => {
    const dir = fresh();
    await ok(dir, "move", "hollis", "--to", "square");
    await ok(dir, "condition", "hollis", "add", "poisoned");
    const views = await partyViews(dir);
    expect(views).not.toContain("poisoned");
    expect((await ok(dir, "history", "--gm")).stdout).toContain("poisoned");
  });
  it("one added where the party is shows in history and scene", async () => {
    const dir = fresh();
    const r = await ok(dir, "condition", "hollis", "add", "poisoned");
    expect(r.stdout).toContain("Hollis is now poisoned.");
    expect((await ok(dir, "scene")).stdout).toMatch(/Hollis.*\[poisoned\]/);
    expect((await ok(dir, "history", "--as", "tamsin")).stdout).toContain(
      "Hollis is now poisoned",
    );
  });
  it("the condition command's own list holds only what the party knows", async () => {
    const dir = fresh();
    await ok(dir, "move", "hollis", "--to", "square");
    await ok(dir, "condition", "hollis", "add", "poisoned");
    const r = await ok(dir, "condition", "hollis", "add", "tired", "--json");
    expect(JSON.stringify(r.json)).not.toContain("poisoned");
    expect(r.stdout).not.toContain("poisoned");
  });
});

describe("conditions from before this rule", () => {
  it("one in a file with no event is known only to its holder's own views", async () => {
    const dir = fresh();
    for (const [f, c] of [
      ["npcs/hollis.md", "drunk"],
      ["characters/wren.md", "tired"],
    ] as const) {
      const p = join(dir, f);
      writeFileSync(
        p,
        read(dir, f).replace(/\n---\n/, `\nconditions:\n  - ${c}\n---\n`),
      );
    }
    await ok(dir, "check", "--accept");
    const party = (await ok(dir, "scene", "--json")).stdout;
    expect(party).not.toContain("drunk");
    expect(party).toContain("tired");
    expect((await ok(dir, "scene", "--as", "wren")).stdout).toContain(
      "Conditions: tired",
    );
    const tamsin = (await ok(dir, "scene", "--as", "tamsin")).stdout;
    expect(tamsin).not.toContain("tired");
    expect(tamsin).not.toContain("drunk");
    expect((await ok(dir, "scene", "--gm")).stdout).toContain("drunk");
  });
  it("an old condition event teaches only the witnesses it recorded: the holder", async () => {
    const dir = fresh();
    await ok(dir, "condition", "hollis", "add", "drunk");
    await ok(dir, "condition", "wren", "add", "tired");
    const log = join(dir, ".bardo/events.jsonl");
    // as main wrote them: the holder alone witnessed it, no `had`, and no sights, which main
    // never stored
    writeFileSync(
      log,
      read(dir, ".bardo/events.jsonl")
        .trim()
        .split("\n")
        .map((l) => {
          const e = JSON.parse(l);
          if (e.command !== "condition") return l;
          const { had: _had, ...data } = e.data;
          const { sights: _sights, ...old } = e;
          return JSON.stringify({
            ...old,
            data: { ...data, witnesses: [data.id] },
          });
        })
        .join("\n")
        .concat("\n"),
    );
    const party = (await ok(dir, "scene")).stdout;
    expect(party).not.toContain("drunk");
    expect(party).toMatch(/Wren.*\[tired\]/);
    expect((await ok(dir, "scene", "--as", "tamsin")).stdout).not.toContain(
      "tired",
    );
  });
});

describe("a --gm check shows the player views nothing (P1-1)", () => {
  it("against a party character: the sheet keeps what the party knew, no condition, no line", async () => {
    const dir = fresh();
    await rule(dir, "trap", "hit: target hp -2", "hit: target gains cursed");
    const before = await ok(dir, "scene", "--as", "wren");
    expect(before.stdout).toContain("hp=8");
    await ok(
      dir,
      "roll",
      "--gm",
      "--check",
      "trap",
      "--who",
      "hollis",
      "--target",
      "wren",
      "--reason",
      "hidden trap",
    );
    expect(read(dir, "characters/wren.md")).toContain("hp: 6");
    const views = await partyViews(dir);
    // the rule names "cursed" (the player approved it); nothing says Wren has it
    expect(views).not.toMatch(
      /Conditions: cursed|Wren is now cursed|"cursed"\]/,
    );
    expect(views).not.toContain("hidden trap");
    expect(views).not.toContain("hp=6");
    expect(views).not.toContain('"hp":6');
    expect((await ok(dir, "scene", "--as", "wren")).stdout).toContain("hp=8");
    const gm = await ok(dir, "scene", "--gm", "--as", "wren");
    expect(gm.stdout).toContain("hp=6");
    expect(gm.stdout).toContain("cursed");
    // a later witnessed change shows the truth from then on
    await ok(dir, "counter", "wren", "hp", "-1");
    expect((await ok(dir, "scene", "--as", "wren")).stdout).toContain("hp=5");
    expect((await ok(dir, "history", "--as", "wren")).stdout).toContain(
      "Wren: hp 8 to 5",
    );
  });
  it("cannot take a combatant out of the fight: refused before any die", async () => {
    const dir = fresh();
    await ok(dir, "fight", "settings", "--defeat", "hp<=0");
    await rule(dir, "crush", "hit: target hp -9");
    await ok(dir, "fight", "start", "wren", "hollis");
    const r = await bardoIn(
      dir,
      "roll",
      "--gm",
      "--check",
      "crush",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--reason",
      "secret blow",
      "--json",
    );
    expect(r.json).toMatchObject({
      ok: false,
      error: { code: "GM_DEFEAT" },
    });
    expect(existsSync(join(dir, ".bardo/dice.jsonl"))).toBe(false);
    expect((await ok(dir, "fight")).stdout).not.toContain("defeated");
  });
});

describe("conditions that end on time (P1-2)", () => {
  it("a --gm check's condition elsewhere ends without a word to the party", async () => {
    const dir = fresh();
    await elsewhere(dir);
    await rule(dir, "poison", "hit: target gains poisoned for 1h");
    await ok(
      dir,
      "roll",
      "--gm",
      "--check",
      "poison",
      "--who",
      "vask",
      "--target",
      "mira",
      "--reason",
      "secret poisoning",
    );
    const t = await ok(dir, "time", "advance", "2h", "--reason", "sleep");
    expect(t.stdout).not.toContain("Mira");
    expect(
      JSON.stringify((await ok(dir, "time", "advance", "1m", "--json")).json),
    ).not.toContain("Mira");
    const views = await partyViews(dir);
    expect(views).not.toContain("Mira");
    expect(views).not.toContain("no longer poisoned");
    expect((await ok(dir, "history", "--gm")).stdout).toContain(
      "Mira is no longer poisoned",
    );
  });
  it("an unwitnessed one does not show; one the party knew shows only where they are", async () => {
    const dir = fresh();
    await ok(dir, "move", "hollis", "--to", "square");
    await ok(dir, "condition", "hollis", "add", "cursed", "--for", "10m");
    await ok(dir, "condition", "tamsin", "add", "dazed", "--for", "10m");
    await ok(dir, "condition", "hooded-pilgrim", "add", "weary", "--for", "1h");
    const t = await ok(dir, "time", "advance", "15m");
    expect(t.stdout).not.toContain("cursed");
    expect(t.stdout).toContain("Tamsin is no longer dazed");
    // the party leaves; the pilgrim's weariness ends where they are not
    await ok(dir, "move", "wren", "tamsin", "--to", "square");
    await ok(dir, "time", "advance", "1h");
    const views = await partyViews(dir);
    expect(views).not.toContain("cursed");
    expect(views).toContain("Tamsin is no longer dazed");
    expect(views).not.toContain("no longer weary");
    expect((await ok(dir, "history", "--gm")).stdout).toContain(
      "no longer weary",
    );
  });
});

describe("undo names only files near the party", () => {
  it("never a file elsewhere: an undone check or time passing does not tell whom it touched", async () => {
    const dir = fresh();
    await elsewhere(dir);
    await rule(dir, "bite", "hit: target gains dazed for 10m");
    await ok(
      dir,
      "roll",
      "--check",
      "bite",
      "--who",
      "vask",
      "--target",
      "mira",
      "--reason",
      "far",
    );
    const t = await ok(dir, "time", "advance", "15m");
    expect(t.stdout).not.toContain("Mira");
    for (let i = 0; i < 2; i++) {
      const u = await ok(dir, "undo");
      expect(u.stdout).not.toMatch(/Mira|Vask/);
      expect(
        JSON.stringify((await ok(dir, "history", "--json")).json),
      ).not.toMatch(/Mira|Vask/);
    }
    await ok(dir, "condition", "hollis", "add", "prone");
    expect((await ok(dir, "undo")).stdout).toContain("Restored: Hollis.");
  });
});

describe("the fight's tally (P1-3, P2-4)", () => {
  it("counts only this fight's checks the view saw, never a --gm one", async () => {
    const dir = fresh();
    await elsewhere(dir);
    await rule(dir, "hit", "hit: target hp -2");
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    await ok(
      dir,
      "roll",
      "--check",
      "hit",
      "--who",
      "vask",
      "--target",
      "mira",
      "--reason",
      "far away murder",
    );
    await ok(
      dir,
      "roll",
      "--gm",
      "--check",
      "hit",
      "--who",
      "hollis",
      "--target",
      "wren",
      "--reason",
      "b",
    );
    await ok(
      dir,
      "roll",
      "--check",
      "hit",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--reason",
      "a",
    );
    const end = await ok(dir, "fight", "end");
    expect(end.stdout).toContain("1 check: 1 hit");
    expect(end.stdout).toContain("Wren dealt 2 hp");
    expect(end.stdout).not.toContain("Mira");
    expect(end.stdout).not.toContain("Hollis dealt");
    const views = await partyViews(dir);
    expect(views).not.toContain("Mira");
    expect(views).not.toContain("Vask");
    expect(views).not.toContain("Hollis dealt");
    expect(views).not.toContain("2 checks");
    const gm = (await ok(dir, "history", "--gm")).stdout;
    expect(gm).toContain("2 checks");
    expect(gm).toContain("Hollis dealt 2 hp");
    expect(gm).not.toContain("Mira took");
  });
});

describe("an NPC's counters are the GM's (P2-1)", () => {
  it("a witnessed check shows the dice and the amount, never the values", async () => {
    const dir = fresh();
    await rule(dir, "stab", "hit: target hp -1d4");
    const r = await ok(
      dir,
      "roll",
      "--check",
      "stab",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--reason",
      "stab",
    );
    const after = Number(/hp: (-?\d+)/.exec(read(dir, "npcs/hollis.md"))?.[1]);
    const amount = 6 - after;
    expect(r.stdout).toContain(`Hollis takes ${amount} hp`);
    expect(r.stdout).not.toContain("6 ->");
    const j = await ok(
      dir,
      "roll",
      "--check",
      "stab",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--reason",
      "stab again",
      "--json",
    );
    const fx = (
      j.json as unknown as { data: { effects: { applied: unknown[] } } }
    ).data.effects.applied[0];
    expect(fx).toMatchObject({ before: "[hidden]", after: "[hidden]" });
    const h = (await ok(dir, "history")).stdout;
    expect(h).toContain(`Hollis takes ${amount} hp (1d4 = ${amount})`);
    expect(h).not.toMatch(/Hollis hp \d/);
    expect((await ok(dir, "history", "--gm")).stdout).toMatch(
      /Hollis hp 6 to \d/,
    );
  });
  it("bardo counter on an NPC tells the party view nothing of it, not the change nor the values", async () => {
    const dir = fresh();
    const r = await ok(dir, "counter", "hollis", "hp", "-2", "--json");
    expect(r.json).toMatchObject({ data: { seen: false, line: null } });
    expect(JSON.stringify(r.json?.data)).not.toMatch(/before|after|delta|-2/);
    const gm = await ok(
      dir,
      "counter",
      "hollis",
      "hp",
      "-2",
      "--json",
      "--gm-reply",
    );
    expect(gm.json).toMatchObject({ data: { delta: -2 } });
    const t = await ok(dir, "counter", "hollis", "hp", "-5");
    expect(t.stdout).not.toMatch(/-> ?-?\d/);
    expect(t.stdout).toContain("bardo scene --gm --as hollis");
    expect(JSON.stringify(t)).not.toContain("COUNTER_AT_ZERO");
  });
});

describe("re-rolls (P2-2, P2-3)", () => {
  it("fight settings is no story event, and the party sees it", async () => {
    const dir = fresh();
    await rule(dir, "hit", "hit: target hp -1");
    const roll = [
      "roll",
      "--check",
      "hit",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--reason",
      "a",
    ];
    await ok(dir, ...roll);
    await ok(dir, "fight", "settings", "--round", "6s");
    const r = await ok(dir, ...roll);
    expect(r.stdout + r.stderr).toContain("REROLL");
    expect((await ok(dir, "history")).stdout).toContain("Combat settings");
  });
  it("a hand change that puts back what a check's effect did does not hide the re-roll", async () => {
    const dir = fresh();
    await rule(dir, "strike", "hit: target hp -6", "hit: target gains dazed");
    const roll = [
      "roll",
      "--check",
      "strike",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--reason",
      "swing",
    ];
    await ok(dir, ...roll);
    await ok(dir, "counter", "hollis", "hp", "=6", "--reason", "fix");
    const r = await ok(dir, ...roll);
    expect(r.stdout + r.stderr).toContain("REROLL");
    for (const v of [[], ["--gm"]])
      expect((await ok(dir, "history", ...v)).stdout).toContain("[REROLL");
    await ok(dir, "condition", "hollis", "remove", "dazed");
    const again = await ok(dir, ...roll);
    expect(again.stdout + again.stderr).toContain("REROLL");
  });
  it("ordinary play between two checks still parts them", async () => {
    const dir = fresh();
    await rule(dir, "strike", "hit: target hp -1");
    const roll = [
      "roll",
      "--check",
      "strike",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--reason",
      "swing",
    ];
    await ok(dir, ...roll);
    await ok(dir, "counter", "wren", "hp", "-1", "--reason", "bleeds");
    const r = await ok(dir, ...roll);
    expect(r.stdout + r.stderr).not.toContain("REROLL");
    // an NPC's counters are the GM's: a change of one is not in the party's view, so it parts
    // nothing there, and only the GM's view counts it (review m10-fixes-4 P2-1)
    await ok(dir, "counter", "hollis", "hp", "-1", "--reason", "bleeds");
    const hid = await ok(dir, ...roll);
    expect(hid.stdout + hid.stderr).toContain("REROLL");
    expect((await ok(dir, "history", "--gm", "-n", "1")).stdout).not.toContain(
      "[REROLL",
    );
    await ok(dir, "condition", "hollis", "add", "prone");
    const s = await ok(dir, ...roll);
    expect(s.stdout + s.stderr).not.toContain("REROLL");
  });
});
