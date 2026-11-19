// M3 review fixes, through the CLI as the review reproduced them.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, snapshot } from "./helpers.ts";

const dirs: string[] = [];
const fresh = () => {
  const d = copyExample();
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) cleanup(join(d, ".."));
});

describe("world seed and an unrelated file at a generated id (fix 2)", () => {
  it("refuses WORLD_CONFLICT, lists the path and changes nothing", async () => {
    const dir = fresh();
    const path = "places/virbaeholt-0f593b.md";
    writeFileSync(
      join(dir, path),
      '---\nbardo: place\nid: virbaeholt-0f593b\nname: "Handwritten vault"\n---\n\nMy prose.\n',
    );
    const before = snapshot(dir, false);
    for (const extra of [[], ["--join", "square"]]) {
      const r = await bardoIn(
        dir,
        "world",
        "seed",
        "--seed",
        "a1b2c3d4",
        ...extra,
        "--json",
      );
      expect(r.json?.ok).toBe(false);
      const error = r.json?.error as { code: string; message: string };
      expect(error.code).toBe("WORLD_CONFLICT");
      expect(error.message).toContain(path);
      expect(snapshot(dir, false)).toEqual(before);
    }
  });
});
