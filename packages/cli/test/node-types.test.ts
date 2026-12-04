import { existsSync, readdirSync, readFileSync } from "node:fs";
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
const typed = ["packages", "tools"]
  .flatMap((d) =>
    readdirSync(new URL(`../../../${d}`, import.meta.url)).map(
      (n) => `${d}/${n}`,
    ),
  )
  .filter((p) =>
    existsSync(new URL(`../../../${p}/package.json`, import.meta.url)),
  )
  .filter((p) => pkg(p).devDependencies?.["@types/node"] !== undefined);
const major = (v = "") => Number(/\d+/.exec(v)?.[0]);

describe("@types/node", () => {
  it("is found in every workspace package that types Node", () => {
    expect(typed).toEqual(
      expect.arrayContaining(["packages/cli", "packages/mcp"]),
    );
  });
  // A newer major types APIs the oldest Node that Bardo supports lacks, so tsc would pass code
  // that fails there. It moves with engines.node, by hand (Dependabot leaves its majors alone).
  it.each(typed)(
    "in %s is the major of the oldest Node that Bardo runs on",
    (p) => {
      const oldest = major(pkg("packages/cli").engines?.node);
      expect(oldest).toBe(major(pkg("packages/mcp").engines?.node));
      expect(major(pkg(p).devDependencies?.["@types/node"])).toBe(oldest);
    },
  );
});
