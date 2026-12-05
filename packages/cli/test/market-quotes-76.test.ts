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
});
