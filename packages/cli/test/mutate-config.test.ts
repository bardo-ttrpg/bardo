import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../../../", import.meta.url);
const { mutate } = JSON.parse(
  readFileSync(new URL("stryker.config.json", root), "utf8"),
) as { mutate: string[] };

describe("pnpm mutate", () => {
  it("mutates files that exist, so a move cannot drop one unseen", () => {
    expect(mutate.filter((f) => !existsSync(new URL(f, root)))).toEqual([]);
  });
  it("mutates the journal's parsers with the store they came from", () => {
    expect(mutate).toEqual(
      expect.arrayContaining([
        "packages/cli/src/store.ts",
        "packages/cli/src/journal.ts",
      ]),
    );
  });
});
