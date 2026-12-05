// Issue #76 item 3: bardo market --to quoted prices from the static profile, ignoring today's
// stock and that a market pays less than it asks, so the planner's plan was not what buying here
// and selling there did.
import { cpSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, tempDir } from "./helpers.ts";

const SALT = fileURLToPath(
  new URL("../../../examples/the-salt-road", import.meta.url),
);
const AT = "drosdraedale-0a114e";
const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});

describe("the trade planner quotes what a trade does (issue #76)", () => {
  it("quotes the buy and sell prices that buy and sell then charge and pay", async () => {
    const home = tempDir();
    made.push(home);
    const dir = join(home, "c");
    cpSync(SALT, dir, { recursive: true });
    const quote = async () => {
      const plan = (await bardoIn(dir, "market", AT, "--to", AT)).stdout;
      const wool = /wool: buy (.+?), carry .+?, sell (.+?):/.exec(plan);
      expect(wool, plan).not.toBeNull();
      return { buy: wool?.[1], sell: wool?.[2] };
    };
    const before = await quote();
    const bought = (await bardoIn(dir, "buy", "oda", "wool")).stdout;
    expect(bought).toContain(`for ${before.buy} (`);
    // the buy moved the stock: the planner follows it, and quotes the sale that follows
    const after = await quote();
    const sold = (await bardoIn(dir, "sell", "oda", "wool")).stdout;
    expect(sold).toContain(`for ${after.sell} (`);
  });
  // PR #90 review: a sale paid in another currency is converted, as a trade converts it, and a
  // market quotes only what it sells
  it("converts a sale in another currency, and quotes only goods the first market sells", async () => {
    const home = tempDir();
    made.push(home);
    const dir = join(home, "c");
    cpSync(SALT, dir, { recursive: true });
    expect(
      (await bardoIn(dir, "set", "ralnowick-276300", "people=hill")).code,
    ).toBe(0);
    // the sale at Ralnowick in its own rings, and the same sale quoted from Drosdraedale in Marks
    const own = (
      await bardoIn(
        dir,
        "market",
        "ralnowick-276300",
        "--to",
        "ralnowick-276300",
        "--gm",
      )
    ).stdout;
    const rings = Number(/wool: .*?sell (\d+)c:/.exec(own)?.[1]);
    const plan = (
      await bardoIn(dir, "market", AT, "--to", "ralnowick-276300", "--gm")
    ).stdout;
    const marks = /wool: .*?sell (?:(\d+)g )?(\d+)b:/.exec(plan);
    expect(marks, plan).not.toBeNull();
    const base = Number(marks?.[1] ?? 0) * 10 + Number(marks?.[2]);
    // 4 rings = 5 Marks' bits (the pack's rate), rounded down as a seller is paid
    expect(Number.isInteger(rings) && rings > 0, own).toBe(true);
    expect(base).toBe(Math.floor((rings * 5) / 4));
    const hamlet = (
      await bardoIn(dir, "market", "aesvawick-55c253", "--to", AT, "--gm")
    ).stdout;
    expect(hamlet).toContain("fish: buy");
    expect(hamlet).not.toContain("wool: buy");
  });
});
