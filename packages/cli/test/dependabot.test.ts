import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) =>
  readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

describe("Dependabot", () => {
  it("waits as long as pnpm's minimumReleaseAge before it proposes a version, in every ecosystem", () => {
    const minutes = Number(
      /^minimumReleaseAge: (\d+)$/m.exec(
        read("../../../pnpm-workspace.yaml"),
      )?.[1],
    );
    const config = read("../../../.github/dependabot.yml");
    const ecosystems = config.match(/- package-ecosystem: \S+/g) ?? [];
    const cooldowns = config.match(/cooldown:\n\s+default-days: (\d+)/g) ?? [];
    expect(ecosystems).toEqual([
      "- package-ecosystem: npm",
      "- package-ecosystem: github-actions",
    ]);
    expect(cooldowns.map((c) => Number(/\d+/.exec(c)?.[0]) * 24 * 60)).toEqual(
      ecosystems.map(() => minutes),
    );
  });
  it("never proposes a new major of @types/node, which would type APIs the oldest Node lacks", () => {
    const config = read("../../../.github/dependabot.yml");
    const npm = config.split("- package-ecosystem: ")[1] ?? "";
    expect(npm).toMatch(
      /ignore:\n\s+- dependency-name: "@types\/node"\n\s+update-types: \["version-update:semver-major"\]/,
    );
  });
});
