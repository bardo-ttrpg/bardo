// M9 part 1: a rule's effects (ADR 0005) through bardo rules and bardo roll. A check and all it
// applies are one event: its effect dice go to the dice log with it, undo voids them together,
// and every refusal comes before the first die.
import { readFileSync, writeFileSync } from "node:fs";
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
const diceLines = (dir: string) => {
  try {
    return read(dir, ".bardo/dice.jsonl").trim().split("\n").filter(Boolean);
  } catch {
    return [];
  }
};
const events = (dir: string) =>
  read(dir, ".bardo/events.jsonl")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};

/** A campaign with an approved rule `strike` that costs stamina and hurts its target. */
const withStrike = async (...extra: string[]) => {
  const dir = fresh();
  await ok(dir, "counter", "wren", "stamina", "=3");
  await ok(
    dir,
    "rules",
    "add",
    "strike",
    "--roll",
    "2d6+GRIT",
    "--band",
    "7+:hit",
    "--band=-6:miss",
    "--tie",
    "stalemate",
    "--modifiers=-2..+2",
    "--effect",
    "cost: self stamina -1",
    "--effect",
    "hit: target hp -1d6",
    "--effect",
    "hit: target gains bleeding for 10m",
    "--effect",
    "miss: self gains off-balance",
    ...extra,
  );
  await ok(dir, "rules", "approve", "strike");
  return dir;
};

describe("rules with effects", () => {
  it("shows the effects and modifiers for approval, in the party and GM views", async () => {
    const dir = await withStrike();
    for (const gm of [[], ["--gm"]]) {
      const r = await ok(dir, "rules", "show", "strike", ...gm);
      expect(r.stdout).toContain("Modifiers: -2..+2");
      expect(r.stdout).toContain(
        "Effects (Bardo applies them): cost: self stamina -1; hit: target hp -1d6; hit: target gains bleeding for 10m; miss: self gains off-balance.",
      );
      const j = await ok(dir, "rules", "show", "strike", "--json", ...gm);
      expect(j.json).toMatchObject({
        data: {
          modifiers: "-2..+2",
          effects: [
            "cost: self stamina -1",
            "hit: target hp -1d6",
            "hit: target gains bleeding for 10m",
            "miss: self gains off-balance",
          ],
        },
      });
    }
    expect(read(dir, "rules/strike.md")).toContain(
      "effects:\n  - cost: self stamina -1\n  - hit: target hp -1d6\n",
    );
  });
  it("refuses a bad effect in rules add, and check reports one written by hand", async () => {
    const dir = fresh();
    const r = await bardoIn(
      dir,
      "rules",
      "add",
      "jab",
      "--roll",
      "2d6",
      "--band",
      "7+:hit",
      "--band=-6:miss",
      "--effect",
      "graze: target hp -1",
      "--json",
    );
    expect(r.json).toMatchObject({ ok: false, error: { code: "USAGE" } });
    expect(r.stdout).toContain("names one of the rule's bands");
    writeFileSync(
      join(dir, "rules/jab.md"),
      "---\nbardo: rule\nid: jab\nstatus: draft\nroll: 2d6\nbands:\n  - 7+: hit\n  - -6: miss\neffects:\n  - hit: target hp *1\n---\n",
    );
    const c = await bardoIn(dir, "check", "--json");
    expect(JSON.stringify(c.json)).toContain("BAD_EFFECT");
    const show = await bardoIn(dir, "rules", "show", "jab", "--json");
    expect(show.json).toMatchObject({ ok: false, error: { code: "BAD_FILE" } });
    expect(show.stdout).toContain("BAD_EFFECT");
  });
  it("needs approval again after an effect changes", async () => {
    const dir = await withStrike();
    const file = join(dir, "rules/strike.md");
    writeFileSync(file, read(dir, "rules/strike.md").replace("-1d6", "-2d6"));
    const before = diceLines(dir).length;
    const r = await bardoIn(
      dir,
      "roll",
      "--check",
      "strike",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--json",
    );
    expect(r.json).toMatchObject({ error: { code: "CHECK_CHANGED" } });
    expect(diceLines(dir)).toHaveLength(before);
  });
});

interface Applied {
  kind: string;
  band: string;
  who: { id?: string; name: string };
  counter?: string;
  roll?: string | null;
  amount?: number | string;
  before?: number | string | null;
  after?: number | string;
  condition?: string;
}
const strike = (dir: string, ...args: string[]) =>
  bardoIn(
    dir,
    "roll",
    "--check",
    "strike",
    "--who",
    "wren",
    "--reason",
    "a swing",
    ...args,
  );

describe("rolling a check with effects", () => {
  it("applies the band's effects in the check's event and logs their dice with it", async () => {
    const dir = await withStrike();
    // enough for the worst case: 30 rounds, each a hit that strikes twice at 1 stamina
    await ok(dir, "counter", "wren", "stamina", "=60");
    const seen = new Set<string>();
    for (let i = 0; i < 30 && seen.size < 2; i++) {
      const hp = Number(/hp: (-?\d+)/.exec(read(dir, "npcs/hollis.md"))?.[1]);
      const r = await strike(dir, "--target", "hollis", "--json");
      expect(r.code, r.stdout).toBe(0);
      const data = r.json?.data as {
        id: string;
        band: string;
        effects: {
          band: string;
          applied: Applied[];
          rolls: { id: string; total: number }[];
        };
      };
      seen.add(data.band);
      const ev = events(dir).at(-1);
      expect(ev.command).toBe("roll");
      const fx = data.effects.applied;
      expect(fx[0]).toMatchObject({
        band: "cost",
        counter: "stamina",
        amount: -1,
      });
      if (data.band === "hit") {
        const dmg = fx.find((a) => a.counter === "hp");
        const roll = data.effects.rolls.find((x) => x.id === dmg?.roll);
        expect(roll?.id).toBe(`r-${ev.seq}-2`);
        expect(dmg?.amount).toBe(-(roll?.total ?? 0));
        // an NPC's counter is the GM's: the party view shows how much it changed, not its values
        expect(dmg?.before).toBe("[hidden]");
        expect(read(dir, "npcs/hollis.md")).toContain(
          `hp: ${hp - (roll?.total ?? 0)}`,
        );
        expect(read(dir, "npcs/hollis.md")).toContain("- bleeding");
        expect(ev.rolls).toEqual([`r-${ev.seq}`, `r-${ev.seq}-2`]);
        const lines = diceLines(dir)
          .slice(-2)
          .map((l) => JSON.parse(l));
        expect(lines.map((l) => [l.seq, l.effect ?? null])).toEqual([
          [ev.seq, null],
          [ev.seq, "hit: target hp -1d6"],
        ]);
        const text = await strike(dir, "--target", "hollis");
        expect(text.stdout).toMatch(/^strike: r-\d+: wren rolls/);
        expect(text.stdout).toContain("Cost: Wren stamina");
      } else {
        expect(read(dir, "characters/wren.md")).toContain("- off-balance");
        expect(ev.rolls).toEqual([`r-${ev.seq}`]);
      }
      expect(ev.files.map((f: { path: string }) => f.path).sort()).toEqual(
        data.band === "hit"
          ? ["characters/wren.md", "npcs/hollis.md"]
          : ["characters/wren.md"],
      );
    }
    expect(seen).toEqual(new Set(["hit", "miss"]));
    const h = await ok(dir, "history");
    expect(h.stdout).toMatch(
      /roll: wren rolled strike \(2d6\+GRIT\) about Hollis = \d+: (hit|miss); Wren stamina \d+ to \d+/,
    );
  });
  it("undo takes back the check and every effect together", async () => {
    const dir = await withStrike();
    const files = [
      "characters/wren.md",
      "npcs/hollis.md",
      ".bardo/state.json",
    ].map((f) => [f, read(dir, f)] as const);
    const r = await ok(
      dir,
      "roll",
      "--check",
      "strike",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--json",
    );
    const ids = r.json?.data as {
      id: string;
      effects: { rolls: { id: string }[] };
    };
    const rolled = [ids.id, ...ids.effects.rolls.map((x) => x.id)];
    const u = await ok(dir, "undo", "--json");
    const voided = (u.json?.data ?? {}) as { voided: string[] };
    expect([...voided.voided].sort()).toEqual(rolled.sort());
    for (const [f, text] of files)
      if (f !== ".bardo/state.json") expect(read(dir, f), f).toBe(text);
    expect(read(dir, ".bardo/state.json")).not.toContain("timers");
  });
  it("refuses before any die: no target, an unpaid cost, a target elsewhere, a bad modifier", async () => {
    const dir = await withStrike();
    await ok(dir, "counter", "hollis", "stamina", "=0");
    const before = diceLines(dir).length;
    const cases: [string[], string][] = [
      [["--who", "wren"], "TARGET_REQUIRED"],
      [["--target", "hollis", "--who", "tamsin"], "COST_UNPAID"],
      [["--target", "wren", "--who", "hollis"], "COST_UNPAID"],
      [["--who", "wren", "--target", "brass-key"], "NOT_TOGETHER"],
      [["--who", "wren", "--target", "old-mill"], "USAGE"],
      [
        [
          "--who",
          "wren",
          "--target",
          "hollis",
          "--mod=+3",
          "--mod-reason",
          "x",
        ],
        "BAD_MODIFIER",
      ],
      [["--who", "wren", "--target", "hollis", "--mod=+1"], "REASON_REQUIRED"],
    ];
    for (const [args, code] of cases) {
      const r = await bardoIn(
        dir,
        "roll",
        "--check",
        "strike",
        ...args,
        "--json",
      );
      expect(r.json, args.join(" ")).toMatchObject({
        ok: false,
        error: { code },
      });
    }
    expect(diceLines(dir)).toHaveLength(before);
  });
  it("logs a modifier with its reason, in the output and the history", async () => {
    const dir = await withStrike();
    const r = await ok(
      dir,
      "roll",
      "--check",
      "strike",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--mod=+2",
      "--mod-reason",
      "high ground",
      "--json",
    );
    expect(r.json?.data).toMatchObject({ mod: 2, modReason: "high ground" });
    const line = JSON.parse(
      diceLines(dir).at(
        -1 -
          ((r.json?.data ?? {}) as { effects: { rolls: unknown[] } }).effects
            .rolls.length,
      ) ?? "{}",
    );
    expect(line).toMatchObject({ mod: 2, modReason: "high ground" });
    const t = await ok(dir, "history");
    expect(t.stdout).toContain("(+2 high ground)");
    // the same check again with another modifier, nothing in between: still a re-roll
    const again = await ok(
      dir,
      "roll",
      "--check",
      "strike",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--mod=-1",
      "--mod-reason",
      "bad footing",
      "--json",
    );
    expect(JSON.stringify(again.json?.warnings)).toContain("REROLL");
  });
  it("a --gm check applies its effects and shows none of it to the party", async () => {
    const dir = await withStrike();
    const r = await ok(
      dir,
      "roll",
      "--check",
      "strike",
      "--who",
      "wren",
      "--target",
      "hollis",
      "--gm",
      "--reason",
      "unseen",
    );
    expect(r.stdout).toContain("GM VIEW");
    for (const view of [
      ["history"],
      ["history", "--rolls"],
      ["history", "--as", "wren"],
    ]) {
      const h = await ok(dir, ...view, "--json");
      expect(JSON.stringify(h.json), view.join(" ")).not.toContain("unseen");
    }
    const g = await ok(dir, "history", "--gm");
    expect(g.stdout).toContain("unseen");
  });
  it("names a hidden target as the party knows it, never by its name or id", async () => {
    const dir = await withStrike();
    await ok(dir, "counter", "wren", "stamina", "=20");
    let hit = false;
    for (let i = 0; i < 30 && !hit; i++) {
      const r = await ok(
        dir,
        "roll",
        "--check",
        "strike",
        "--who",
        "wren",
        "--target",
        "hooded-pilgrim",
        "--json",
      );
      hit = ((r.json?.data ?? {}) as { band?: string }).band === "hit";
      const out = JSON.stringify(r.json);
      expect(out).not.toContain("Sister Ide");
      expect(out).not.toContain("hooded-pilgrim");
      if (hit) expect(out).toContain("a hooded pilgrim");
      const t = await ok(dir, "history");
      expect(t.stdout).not.toContain("Sister Ide");
    }
    expect(hit).toBe(true);
  });
  it("hides a secret counter's numbers and dice from the party", async () => {
    const dir = await withStrike("--effect", "hit: target ward -1d4");
    // a ward counter that is also under secret: on Hollis
    const file = join(dir, "npcs/hollis.md");
    writeFileSync(
      file,
      read(dir, "npcs/hollis.md").replace(
        "counters:\n  hp: 6\n",
        "counters:\n  hp: 6\n  ward: 15\nsecret:\n  ward: 15\n",
      ),
    );
    await ok(dir, "check", "--accept");
    await ok(dir, "rules", "approve", "strike");
    await ok(dir, "counter", "wren", "stamina", "=20");
    let hit = false;
    for (let i = 0; i < 30 && !hit; i++) {
      const r = await ok(
        dir,
        "roll",
        "--check",
        "strike",
        "--who",
        "wren",
        "--target",
        "hollis",
        "--json",
      );
      const data = r.json?.data as {
        band: string;
        effects: { applied: Applied[]; rolls: { effect?: string }[] };
      };
      hit = data.band === "hit";
      if (!hit) continue;
      const ward = data.effects.applied.find((a) => a.counter === "ward");
      expect(ward).toMatchObject({
        before: "[hidden]",
        after: "[hidden]",
        amount: "[hidden]",
        roll: null,
      });
      expect(data.effects.rolls.some((x) => x.effect?.includes("ward"))).toBe(
        false,
      );
      const line = diceLines(dir)
        .map((l) => JSON.parse(l))
        .find((l) => l.effect === "hit: target ward -1d4");
      expect(line?.gm).toBe(true);
      const text = await ok(dir, "history", "--rolls", "--json");
      expect(JSON.stringify(text.json)).not.toContain(`"${line?.id}"`);
      const g = await ok(dir, "history", "--gm", "--rolls", "--json");
      expect(JSON.stringify(g.json)).toContain(`"${line?.id}"`);
    }
    expect(hit).toBe(true);
  });
});

describe("an opposed check with effects", () => {
  it("applies the winner's band to the loser, or only the cost on a stalemate", async () => {
    const dir = await withStrike();
    await ok(dir, "counter", "wren", "stamina", "=40");
    const outcomes = new Set<string>();
    for (let i = 0; i < 40 && outcomes.size < 3; i++) {
      const r = await ok(
        dir,
        "roll",
        "--check",
        "strike",
        "--who",
        "wren",
        "--vs",
        "hollis",
        "--json",
      );
      const d = r.json?.data as {
        winner: string;
        effects: {
          band: string | null;
          target: { id: string } | null;
          applied: Applied[];
        };
      };
      outcomes.add(d.winner);
      if (d.winner === "stalemate") {
        expect(d.effects.band).toBeNull();
        expect(d.effects.applied.map((a) => a.band)).toEqual(["cost"]);
      } else {
        const loser = d.winner === "attacker" ? "hollis" : "wren";
        expect(d.effects.target?.id).toBe(loser);
        const hp = d.effects.applied.find((a) => a.counter === "hp");
        if (hp) expect(hp.who.id).toBe(loser);
      }
    }
    expect(outcomes.has("attacker") && outcomes.has("defender")).toBe(true);
  });
});
