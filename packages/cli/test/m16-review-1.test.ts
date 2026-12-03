// M16 review round 1: each finding's repro, as twins where it is a secrecy issue. The rule
// (docs/perception.md, "The world moving on its own"): what the GM's secrets make the world do may
// reach the party through a perceived, in-world channel (a rumour heard), never out of band (an
// id, a roll id, a count, a refusal, a cap, a true name).
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, lines, tempDir } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const fresh = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
const copyOf = (from: string) => {
  const d = join(tempDir(), "campaign");
  made.push(join(d, ".."));
  cpSync(from, d, { recursive: true });
  return d;
};
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r;
};
const out = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  return (r.stdout + r.stderr)
    .replace(/"ts":"[^"]*"/g, "")
    .replace(/"revision":\d+/g, "");
};
const json = async (dir: string, ...args: string[]) =>
  JSON.parse((await bardoIn(dir, ...args)).stdout);
const VIEWS: readonly (readonly string[])[] = [
  ["history", "-n", "300"],
  ["history", "-n", "300", "--rolls", "--json"],
  ["history", "-n", "300", "--as", "wren"],
  ["scene"],
  ["brief"],
  ["clock", "--json"],
  ["search", "Hand"],
];
const views = async (dir: string) => {
  const o: string[] = [];
  for (const v of VIEWS) o.push(`$ ${v.join(" ")}\n${await out(dir, ...v)}`);
  return o;
};

let seeded = "";
beforeAll(async () => {
  seeded = fresh();
  await ok(seeded, "setup", "done");
  await ok(seeded, "module", "on", "simulation", "factions", "economy");
  await ok(seeded, "world", "seed", "--seed", "5eed5eed5eed5eed");
}, 120_000 * SLOW);

describe("P1-1: the ticks move only the GM's clocks", () => {
  // the reviewer's twins: a public faction clock with --every, resources 0 or 5
  const twin = async (resources: string) => {
    const dir = fresh();
    await ok(dir, "setup", "done");
    await ok(dir, "module", "on", "simulation", "factions");
    await ok(dir, "add", "faction", "The Crown", "--id", "crown");
    await ok(
      dir,
      "clock",
      "add",
      "Tax the mill",
      "12",
      "--id",
      "tax",
      "--faction",
      "crown",
      "--every",
      "10d",
    );
    await ok(dir, "profile", "crown", "--resources", resources);
    const reply = await out(dir, "time", "advance", "20d");
    const tick = await out(dir, "clock", "tick", "tax", "1");
    return [reply, tick, ...(await views(dir))];
  };
  it("a public clock's value, ticks and refusals read alike whatever the faction's GM-only resources", async () => {
    const poor = await twin("0 nothing");
    const rich = await twin("5 gold mines");
    expect(rich).toEqual(poor);
    expect(poor[0]).toMatch(/Tax the mill: 0\/12 to 2\/12/);
    expect(poor[1]).not.toMatch(/CLOCK_FULL/);
  });
});

describe("P1-2: no party roll id counts the world's dice", () => {
  const TRAINING = `---
bardo: activity
id: training
name: "Sword training"
check: notice
every: week
cost:
  - self supplies -2
results:
  - success: self skill +1
  - clue: self skill +1
  - nothing: self gains sore for 1d
---

A week with the old sergeant.
`;
  const twin = async (faction: boolean) => {
    const dir = fresh();
    await ok(dir, "setup", "done");
    await ok(dir, "module", "on", "simulation", "factions", "downtime");
    writeFileSync(join(dir, "rules/training.md"), TRAINING);
    await ok(dir, "check", "--accept");
    await ok(dir, "rules", "approve", "notice");
    await ok(dir, "counter", "wren", "supplies", "=5");
    await ok(dir, "counter", "wren", "skill", "=0");
    await ok(dir, "add", "faction", "The Red Hand", "--id", "rh", "--gm");
    await ok(
      dir,
      "clock",
      "add",
      "Plot",
      "12",
      ...(faction ? ["--faction", "rh"] : []),
      "--gm",
    );
    await ok(dir, "downtime", "wren", "training", "--for", "2w");
    const h = await json(dir, "history", "-n", "300", "--rolls", "--json");
    return {
      ids: (h.data.rolls as { id: string }[]).map((r) => r.id),
      gm: lines(join(dir, ".bardo/dice.jsonl")).filter((d) => d.gm === true)
        .length,
    };
  };
  it("downtime's checks are numbered alike whether or not a hidden faction clock rolled", async () => {
    const a = await twin(false);
    const b = await twin(true);
    expect(b.ids).toEqual(a.ids);
    expect(a.ids.length).toBeGreaterThan(0);
    // the twins did differ: the hidden clock rolled the world's dice
    expect(b.gm).toBeGreaterThan(a.gm);
  });
});

describe("P1-4: the world's rumours never stop the clock", () => {
  it("a full knowledge file makes room by forgetting old rumours; the same rumour is heard once; no reply names the holder", async () => {
    const dir = copyOf(seeded);
    await ok(
      dir,
      "add",
      "npc",
      "Old Ferryman",
      "--id",
      "ferry",
      "--at",
      "konkewick-36be9d",
    );
    await ok(dir, "time", "advance", "2d");
    const path = join(dir, "knowledge/ferry.md");
    const head = "# What ferry knows\n<!-- bardo:knowledge v1 holder:ferry -->";
    const pad = Array.from(
      { length: 395 },
      (_, i) =>
        `- They say old news ${i}. <!-- k:k_${String(i).padStart(24, "0")} rumor ev:2 t:0 about:event:ev-2.u${String(i).padStart(10, "0")} rev:2 -->`,
    );
    mkdirSync(join(dir, "knowledge"), { recursive: true });
    writeFileSync(path, `${head}\n\n${pad.join("\n")}\n`);
    await ok(dir, "check", "--accept");
    for (let i = 0; i < 6; i++) {
      const r = await ok(dir, "time", "advance", "30d");
      expect(r.stdout + r.stderr).not.toMatch(/ferry|TOO_MANY_CLAIMS/);
    }
    const held = readFileSync(path, "utf8")
      .split("\n")
      .filter((l) => l.startsWith("- "));
    expect(held.length).toBeLessThanOrEqual(400);
    // the world's own rumours did arrive, and made room by forgetting old ones
    expect(held.some((l) => !/old news/.test(l))).toBe(true);
    expect(held.filter((l) => /old news/.test(l)).length).toBeLessThan(395);
    // the same words are never held twice
    const words = held.map((l) => l.replace(/ <!--.*$/, ""));
    expect(new Set(words).size).toBe(words.length);
  });
});

describe("P2-1: buying and selling back never makes money", () => {
  it("a trade is priced along the stock it moves, and a market pays less than it asks", async () => {
    const dir = copyOf(seeded);
    await ok(
      dir,
      "move",
      "wren,tamsin",
      "--to",
      "konkewick-36be9d",
      "--force",
      "--reason",
      "a ride",
    );
    await ok(dir, "counter", "wren", "purse.mark", "=100000");
    await ok(dir, "buy", "wren", "cloth", "--qty", "200");
    await ok(dir, "sell", "wren", "cloth", "--qty", "200");
    const purse = readFileSync(join(dir, "characters/wren.md"), "utf8").match(
      /purse\.mark: (\d+)/,
    )?.[1];
    expect(Number(purse)).toBeLessThan(100000);
  });
});

describe("P2-2: an overrule takes back only what still stands", () => {
  it("a shortage the stock has recovered from is nothing to take back", async () => {
    const dir = copyOf(seeded);
    await ok(dir, "time", "advance", "40d");
    const log = await json(dir, "world", "log", "--gm", "--json");
    const all = log.data.worldlog.flatMap(
      (d: { worldlog: { id: string; kind: string }[] }) => d.worldlog,
    );
    const stock = JSON.parse(
      readFileSync(join(dir, ".bardo/state.json"), "utf8"),
    ).sim?.stock;
    const gone = all.find(
      (x: { id: string; kind: string }) =>
        (x.kind === "shortage" || x.kind === "glut" || x.kind === "caravan") &&
        x.id !== "",
    );
    expect(gone).toBeDefined();
    // whatever it left, nothing crosses the usual: a recovered one refuses, a standing one shrinks
    const r = await bardoIn(
      dir,
      "overrule",
      gone.id,
      "--reason",
      "no shortage",
      "--gm-reply",
    );
    const after = JSON.parse(
      readFileSync(join(dir, ".bardo/state.json"), "utf8"),
    ).sim?.stock;
    // a notable result whose effects are gone can still be overruled: its chronicle line goes
    // (round 2 P3-2); one with nothing left at all is RESULT_GONE
    if (r.code !== 0) expect(r.stdout + r.stderr).toMatch(/RESULT_GONE/);
    else
      expect(
        readFileSync(join(dir, "rules/world/chronicle.md"), "utf8"),
      ).not.toMatch(new RegExp(`- ${gone.id} \\|`));
    for (const [m, goods] of Object.entries(after ?? {}))
      for (const [g, n] of Object.entries(goods as Record<string, number>)) {
        const was = (stock?.[m]?.[g] as number | undefined) ?? 0;
        expect(Math.sign(n) === Math.sign(was) || n === 0, `${m} ${g}`).toBe(
          true,
        );
      }
  });
});

describe("P2-3 and the owner's rule: a rumour that reaches the party is in-world, and only that", () => {
  // twins in a GM-only faction's resources; its goal is the inn, so its news starts where the
  // party stands: the views may differ in the rumour's own lines alone, and never name it
  const twin = async (resources: string) => {
    const dir = fresh();
    await ok(dir, "setup", "done");
    await ok(dir, "module", "on", "simulation", "factions");
    await ok(dir, "add", "faction", "The Ashen Hand", "--id", "ashen", "--gm");
    await ok(dir, "profile", "ashen", "--resources", resources);
    await ok(
      dir,
      "clock",
      "add",
      "Seize the inn",
      "3",
      "--id",
      "seize",
      "--faction",
      "ashen",
      "--toward",
      "lantern-inn",
      "--gm",
    );
    const replies = [
      await out(dir, "time", "advance", "10d"),
      await out(dir, "time", "advance", "10d"),
    ];
    return [...replies, ...(await views(dir))];
  };
  const RUMOUR = /got what it was after/;
  const without = (v: readonly string[]) =>
    v.map((x) =>
      x
        .split("\n")
        .map((l) =>
          l.replace(
            / \| u[0-9a-f]{10}: They say [^|]*got what it was after\./g,
            "",
          ),
        )
        .filter((l) => !RUMOUR.test(l))
        .join("\n")
        .replace(
          /,?\{"id":"u[0-9a-f]{10}"[^}]*got what it was after[^}]*\}[^\]]*\]\}/g,
          "",
        ),
    );
  it("the faction is never named; apart from the rumour's own lines, the twins read alike", async () => {
    const poor = await twin("0 nothing");
    const rich = await twin("5 gold mines");
    const all = [...poor, ...rich].join("\n");
    expect(all).not.toMatch(/Ashen/);
    expect(rich.join("\n")).toMatch(/a faction got what it was after/);
    expect(
      without(rich).filter((x) => !x.includes('"command":"history"')),
    ).toEqual(without(poor).filter((x) => !x.includes('"command":"history"')));
  });
});

describe("P3", () => {
  it("the simulation without the economy keeps the world's old market news and prices", async () => {
    const dir = fresh();
    await ok(dir, "setup", "done");
    await ok(dir, "world", "seed", "--seed", "5eed5eed5eed5eed");
    await ok(dir, "time", "advance", "40d");
    const before = await out(dir, "world", "--gm", "--json");
    await ok(dir, "module", "on", "simulation");
    const after = await out(dir, "world", "--gm", "--json");
    expect(after.replace(/"modules[^\]]*\]/g, "")).toBe(
      before.replace(/"modules[^\]]*\]/g, ""),
    );
  });
  it("with the module off the pack's rates stand; on, the exchange line reads in lowest terms", async () => {
    const dir = copyOf(seeded);
    await ok(
      dir,
      "move",
      "wren,tamsin",
      "--to",
      "konkewick-36be9d",
      "--force",
      "--reason",
      "a ride",
    );
    await ok(dir, "time", "advance", "30d");
    const on = await out(dir, "market");
    expect(on).toMatch(/Exchange:/);
    expect(on).not.toMatch(/\d{3,}r = /);
    await ok(dir, "module", "off", "simulation");
    expect(await out(dir, "market")).toMatch(/Hill rings: 4c = 5b/);
  });
  it("an overrule refused where the party stands names nobody in the plain reply", async () => {
    const dir = copyOf(seeded);
    await ok(
      dir,
      "clock",
      "add",
      "Errand",
      "6",
      "--npc",
      "hollis",
      "--toward",
      "konkewick-36be9d",
      "--gm",
    );
    await ok(
      dir,
      "move",
      "hollis",
      "--to",
      "drounvouness-2c15f4",
      "--force",
      "--reason",
      "away",
    );
    await ok(dir, "time", "advance", "30d");
    const log = await json(dir, "world", "log", "--gm", "--json");
    const leg = log.data.worldlog
      .flatMap((d: { worldlog: { id: string; kind: string }[] }) => d.worldlog)
      .find(
        (x: { kind: string }) => x.kind === "moved" || x.kind === "arrived",
      );
    if (!leg) return;
    const at = /npc[\s\S]*?at: ([a-z0-9-]+)/.exec(
      readFileSync(join(dir, "npcs/hollis.md"), "utf8"),
    )?.[1];
    await ok(
      dir,
      "move",
      "wren,tamsin",
      "--to",
      at ?? "",
      "--force",
      "--reason",
      "there",
    );
    const r = await out(dir, "overrule", leg.id, "--reason", "no");
    if (/OVERRULE_SEEN/.test(r)) expect(r).not.toMatch(/Hollis/);
  });
  it("a chronicle that does not read is kept as it is", async () => {
    const dir = copyOf(seeded);
    writeFileSync(join(dir, "rules/world/chronicle.md"), "# my own notes\n");
    await ok(dir, "time", "advance", "40d");
    expect(readFileSync(join(dir, "rules/world/chronicle.md"), "utf8")).toBe(
      "# my own notes\n",
    );
  });
});
