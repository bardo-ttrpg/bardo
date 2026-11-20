// Review m5-format #1 to #3 and #8, from the reviewer's reproductions. Each runs the command as
// the party would and looks at every byte it prints.
import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const dirs: string[] = [];
const campaign = () => {
  const dir = copyExample();
  dirs.push(join(dir, ".."));
  return dir;
};
afterAll(() => {
  for (const d of dirs) cleanup(d);
});

describe("review #1: invisible characters in a GM heading", () => {
  it("scene shows nothing under `## GM<ZWSP> only`, in text and JSON", async () => {
    const dir = campaign();
    appendFileSync(
      join(dir, "npcs/hollis.md"),
      "\n## GM​ only\n\nGMLEAK-ZEROWIDTH: the innkeeper is the killer.\n",
    );
    expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
    for (const args of [["scene"], ["scene", "--json"]]) {
      const r = await bardoIn(dir, ...args);
      expect(r.code, args.join(" ")).toBe(0);
      expect(r.stdout + r.stderr, args.join(" ")).not.toContain("GMLEAK");
    }
  });
});
