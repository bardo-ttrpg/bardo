import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const pkg = (p: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../${p}/package.json`, import.meta.url),
      "utf8",
    ),
  ) as {
    engines?: { node?: string };
    devDependencies?: Record<string, string>;
  };
const major = (v = "") => Number(/\d+/.exec(v)?.[0]);

describe("@types/node", () => {
  // A newer major types APIs the oldest Node that Bardo supports lacks, so tsc would pass code
  // that fails there. It moves with engines.node, by hand (Dependabot leaves its majors alone).
  it.each(["packages/cli", "packages/mcp", "tools/bench", "tools/playtest"])(
    "in %s is the major of the oldest Node that Bardo runs on",
    (p) => {
      const oldest = major(pkg("packages/cli").engines?.node);
      expect(oldest).toBe(major(pkg("packages/mcp").engines?.node));
      expect(major(pkg(p).devDependencies?.["@types/node"])).toBe(oldest);
    },
  );
});
