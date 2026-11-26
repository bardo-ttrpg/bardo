// The last three items left at the M11 merge (private known issues), each pinned.
import { readFileSync } from "node:fs";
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

describe("left at the M11 merge", () => {
  it("a belief about a clock's value is refused, says why and what to do instead, and the doc agrees", async () => {
    const dir = example();
    expect(
      (await bardoIn(dir, "clock", "add", "Harvest", "6", "--id", "harvest"))
        .code,
    ).toBe(0);
    const r = await bardoIn(
      dir,
      "learn",
      "wren",
      "x",
      "--believes",
      "harvest:progress=5",
      "--json",
    );
    expect(r.json?.ok, r.stdout).toBe(false);
    expect(r.stdout).toContain("moves only by its ticks");
    expect(r.stdout).toContain("--secret harvest:progress");
    const doc = readFileSync(
      new URL("../../../docs/perception.md", import.meta.url),
      "utf8",
    );
    expect(doc).toContain(
      "`learn --believes` makes a misconception about a bond or a membership",
    );
    expect(doc).toContain("`learn --believes <clock>:progress=…` is refused");
  });

  it("the reserved-key refusal of --believes suggests a fact of the GM's own", async () => {
    const dir = example();
    const r = await bardoIn(
      dir,
      "learn",
      "wren",
      "Hollis is dead",
      "--believes",
      "hollis:status=dead",
    );
    expect(r.code).not.toBe(0);
    expect(r.stdout + r.stderr).toContain(
      "--believes hollis:fate=dead, with the truth bardo set hollis fate=<the truth> --gm",
    );
    // the hint's own commands are accepted
    expect(
      (
        await bardoIn(
          dir,
          "learn",
          "wren",
          "Hollis is dead",
          "--believes",
          "hollis:fate=dead",
        )
      ).code,
    ).toBe(0);
    expect(
      (await bardoIn(dir, "set", "hollis", "fate=alive", "--gm")).code,
    ).toBe(0);
  });

  it("--believes refuses a fact name bardo set would refuse, so its tip never names a refused command", async () => {
    const dir = example();
    for (const key of ["1st", "a b", "x!y"]) {
      const r = await bardoIn(
        dir,
        "learn",
        "wren",
        "x",
        "--believes",
        `hollis:${key}=x`,
        "--json",
      );
      expect(r.json?.ok, r.stdout).toBe(false);
      expect(r.stdout).toContain("not a valid fact name");
      expect(r.stdout).not.toContain("BELIEF_TIP");
      expect(
        (await bardoIn(dir, "set", "hollis", `${key}=x`, "--gm")).code,
      ).not.toBe(0);
    }
  });
});
