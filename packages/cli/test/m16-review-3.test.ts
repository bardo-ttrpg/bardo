// M16 review round 3: the session log's parts, a full witness never stops time, the price shown.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const fresh = () => {
  const d = copyExample();
  made.push(join(d, ".."));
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

describe("F-1: a day's session log goes on in a new part before its readers would refuse it", () => {
  it("a full part is left as it is; the next lines start part 2; every command still works", async () => {
    const dir = fresh();
    await ok(dir, "setup", "done");
    await ok(dir, "record", "The bell is silent.");
    const day = readdirSync(join(dir, "sessions")).find((n) =>
      /^\d{4}-\d{2}-\d{2}\.md$/.test(n),
    );
    expect(day).toBeDefined();
    const first = join(dir, "sessions", day ?? "");
    const padded = `${readFileSync(first, "utf8")}${"- An old line of the day. <!-- ev-1 -->\n".repeat(30_000)}`;
    writeFileSync(first, padded);
    await ok(dir, "check", "--accept");
    await ok(dir, "record", "The bell rings again.");
    expect(readFileSync(first, "utf8")).toBe(padded);
    const second = join(dir, "sessions", (day ?? "").replace(".md", "-2.md"));
    expect(readFileSync(second, "utf8")).toMatch(/The bell rings again/);
    await ok(dir, "record", "And once more.");
    expect(readFileSync(second, "utf8")).toMatch(/And once more/);
    await ok(dir, "check");
  });
});

describe("F-2: a witness's full knowledge file never stops time, and no player reply names them", () => {
  // the reviewer's twins: Bram's file holds 400 claims; his hidden goal walks him to the ford
  // where a public consequence fires, or he has none and stays at the mill
  const twin = async (goal: boolean) => {
    const dir = fresh();
    await ok(dir, "setup", "done");
    await ok(dir, "module", "on", "simulation");
    await ok(dir, "add", "npc", "Bram", "--id", "bram", "--at", "old-mill");
    await ok(
      dir,
      "time",
      "schedule",
      "The ford floods.",
      "--in",
      "4d",
      "--at",
      "ford",
    );
    mkdirSync(join(dir, "knowledge"), { recursive: true });
    writeFileSync(
      join(dir, "knowledge/bram.md"),
      `# What bram knows\n<!-- bardo:knowledge v1 holder:bram -->\n\n${Array.from(
        { length: 400 },
        (_, i) =>
          `- Bram saw thing ${i}. <!-- k:k_${String(i).padStart(24, "0")} observed ev:2 t:0 about:event:ev-2 rev:2 -->`,
      ).join("\n")}\n`,
    );
    await ok(dir, "check", "--accept");
    await ok(
      dir,
      "clock",
      "add",
      "Flee",
      "6",
      ...(goal ? ["--npc", "bram", "--toward", "ford"] : []),
      "--gm",
    );
    const reply = await out(dir, "time", "advance", "6d");
    const views = [
      await out(dir, "history", "-n", "50"),
      await out(dir, "scene"),
      await out(dir, "check"),
    ];
    return { dir, reply, views };
  };
  it("both twins advance; their party replies and views read alike and name nobody", async () => {
    const still = await twin(false);
    const goal = await twin(true);
    for (const t of [still, goal]) {
      expect(t.reply).not.toMatch(/TOO_MANY_CLAIMS|bram|Bram/);
      for (const v of t.views) expect(v).not.toMatch(/KNOWLEDGE_FULL|bram/);
    }
    // the twins differ where nobody in the party sees: Bram walked to the ford in one
    expect(readFileSync(join(goal.dir, "npcs/bram.md"), "utf8")).toMatch(
      /\nat: ford\n/,
    );
    expect(readFileSync(join(still.dir, "npcs/bram.md"), "utf8")).toMatch(
      /\nat: old-mill\n/,
    );
    expect(goal.reply).toBe(still.reply);
    expect(goal.views).toEqual(still.views);
    // the GM's side says so
    const gm = await out(goal.dir, "check", "--gm");
    expect(gm).toMatch(/KNOWLEDGE_FULL/);
    expect(gm).toMatch(/bram/);
  });
  it("the GM's reply names who did not learn what they witnessed", async () => {
    const dir = fresh();
    await ok(dir, "setup", "done");
    await ok(dir, "add", "npc", "Bram", "--id", "bram", "--at", "ford");
    await ok(
      dir,
      "time",
      "schedule",
      "The ford floods.",
      "--in",
      "1d",
      "--at",
      "ford",
    );
    mkdirSync(join(dir, "knowledge"), { recursive: true });
    writeFileSync(
      join(dir, "knowledge/bram.md"),
      `# What bram knows\n<!-- bardo:knowledge v1 holder:bram -->\n\n${Array.from(
        { length: 400 },
        (_, i) =>
          `- Bram saw thing ${i}. <!-- k:k_${String(i).padStart(24, "0")} observed ev:2 t:0 about:event:ev-2 rev:2 -->`,
      ).join("\n")}\n`,
    );
    await ok(dir, "check", "--accept");
    const r = await ok(dir, "time", "advance", "2d", "--gm-reply");
    expect(r.stdout).toMatch(/Not learned \(their knowledge file is full/);
    expect(existsSync(join(dir, "knowledge/bram.md"))).toBe(true);
  });
});

describe("round 3 P3: the price shown is the price a buy of one charges", () => {
  it("a one-unit buy costs what the market listed", async () => {
    const dir = fresh();
    await ok(dir, "setup", "done");
    await ok(dir, "module", "on", "simulation", "economy");
    await ok(dir, "world", "seed", "--seed", "5eed5eed5eed5eed");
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
    for (let i = 0; i < 3; i++) {
      const m = JSON.parse((await ok(dir, "market", "--json")).stdout);
      const listed = (
        m.data.marketList[0].marketGoods as {
          marketGood: string;
          marketPrice: string;
        }[]
      ).find((g) => g.marketGood === "cloth")?.marketPrice;
      const r = await ok(dir, "buy", "wren", "cloth", "--qty", "1");
      expect(r.stdout).toContain(`for ${listed} `);
    }
  });
});
