import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { spawnBounded } from "./helpers.ts";

const read = (p: string) =>
  readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const WORKFLOW = read("../../../.github/workflows/publish.yml");
const CI = read("../../../.github/workflows/ci.yml");

const pins = (yml: string) =>
  new Map(
    [...yml.matchAll(/uses: ([\w./-]+)@(\S+)/g)].map((m) => [m[1], m[2]]),
  );

describe("the npm publish workflow", () => {
  it("runs only on a pushed version tag", () => {
    expect(WORKFLOW).toMatch(/on:\n {2}push:\n {4}tags: \["v\*"\]\n/);
    expect(WORKFLOW).not.toMatch(/pull_request|workflow_dispatch|branches:/);
  });

  it("gets an OIDC token for npm trusted publishing and nothing else", () => {
    expect(WORKFLOW).toMatch(
      /permissions:\n {2}contents: read\n {2}id-token: write\n/,
    );
    expect(WORKFLOW).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN|secrets\./);
    expect(WORKFLOW.match(/permissions:/g)).toHaveLength(1);
    expect(WORKFLOW).toMatch(/persist-credentials: false/);
  });

  it("never skips or ignores a step", () => {
    expect(WORKFLOW).not.toMatch(/\|\| *true|continue-on-error|^\s*if:/m);
  });

  it("pins every action to a commit SHA, the same ones CI uses", () => {
    const used = pins(WORKFLOW);
    expect(used.size).toBeGreaterThan(0);
    for (const [action, ref] of used) {
      expect(ref, action).toMatch(/^[0-9a-f]{40}$/);
      expect(ref, action).toBe(pins(CI).get(action));
    }
    expect(WORKFLOW).toMatch(/runs-on: ubuntu-latest/);
  });

  it("refuses a tag off main or not naming the package's version, checks, then publishes with pnpm", () => {
    const steps = WORKFLOW.slice(WORKFLOW.indexOf("steps:"));
    const order = [
      'git merge-base --is-ancestor "$GITHUB_SHA" origin/main',
      "pnpm install --frozen-lockfile",
      'test "$GITHUB_REF_NAME" = "v$(node -p',
      "pnpm check",
      "pnpm publish --access public --no-git-checks",
    ].map((s) => steps.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(steps).toMatch(/working-directory: packages\/cli/);
    expect(steps).not.toMatch(/\bnpm (publish|install|ci)\b/);
  });
});

describe("the Homebrew bump workflow", () => {
  const BUMP = read("../../../.github/workflows/homebrew.yml");

  it("runs only after a Publish run that succeeded", () => {
    expect(BUMP).toMatch(
      /on:\n {2}workflow_run:\n {4}workflows: \[Publish\]\n {4}types: \[completed\]\n\n/,
    );
    expect(BUMP).toMatch(
      /if: github\.event\.workflow_run\.conclusion == 'success'\n/,
    );
    expect(BUMP).not.toMatch(/pull_request|workflow_dispatch|push:/);
  });

  it("holds no token permissions, and its one secret is the tap's deploy key, for checking the tap out", () => {
    expect(BUMP).toMatch(/^permissions: \{\}\n/m);
    expect(BUMP.match(/permissions:/g)).toHaveLength(1);
    expect(BUMP).not.toMatch(/id-token|NPM_TOKEN|NODE_AUTH_TOKEN/);
    expect(BUMP.match(/secrets\.\w+/g)).toEqual([
      "secrets.HOMEBREW_TAP_DEPLOY_KEY",
    ]);
    expect(BUMP).toMatch(
      /repository: bardo-ttrpg\/homebrew-tap\n {10}ssh-key: \$\{\{ secrets\.HOMEBREW_TAP_DEPLOY_KEY \}\}\n/,
    );
  });

  it("reads the tag through env, and bumps only a version tag", () => {
    expect(
      [...BUMP.matchAll(/\$\{\{ (github\.event\.[^}]*?) \}\}/g)].map(
        (m) => m[1],
      ),
    ).toEqual(["github.event.workflow_run.head_branch"]);
    expect(BUMP).toMatch(
      / {10}TAG: \$\{\{ github\.event\.workflow_run\.head_branch \}\}\n/,
    );
    expect(BUMP).toMatch(/\[\[ "\$TAG" =~ \^v\[0-9\]\+/);
  });

  /** The bump step's script, as the runner writes it to a file. */
  const script = () => {
    const at = BUMP.indexOf("        run: |\n");
    return BUMP.slice(at + "        run: |\n".length)
      .split("\n")
      .filter((l) => l.startsWith("          ") || l === "")
      .map((l) => l.slice(10))
      .join("\n");
  };

  it("hashes the tarball only once it is downloaded whole, waiting up to 10 minutes for it", () => {
    const s = script();
    expect(s).toMatch(/^set -euo pipefail\n/);
    expect(s).not.toMatch(/curl[^\n]*\|/);
    const retry =
      /--retry (\d+) --retry-delay (\d+) --retry-all-errors -o cli\.tgz "\$url"/.exec(
        s,
      );
    expect(Number(retry?.[1]) * Number(retry?.[2])).toBeGreaterThanOrEqual(600);
    expect(s.indexOf("test -s cli.tgz")).toBeLessThan(
      s.indexOf("sha256sum cli.tgz"),
    );
    expect(
      Number(/timeout-minutes: (\d+)/.exec(BUMP)?.[1]) * 60,
    ).toBeGreaterThan(600 + 60);
  });

  it.skipIf(process.platform === "win32")(
    "stops, writing nothing, when the tarball cannot be downloaded",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "bardo-bump-"));
      try {
        mkdirSync(join(dir, "bin"));
        mkdirSync(join(dir, "Formula"));
        const formula =
          '  url "https://example.invalid/old.tgz"\n  sha256 "' +
          "a".repeat(64) +
          '"\n';
        writeFileSync(join(dir, "Formula/bardo.rb"), formula);
        // curl as it fails on a 404: no file, exit 22; git must never be reached
        writeFileSync(join(dir, "bin/curl"), "#!/bin/sh\nexit 22\n", {
          mode: 0o755,
        });
        writeFileSync(
          join(dir, "bin/git"),
          "#!/bin/sh\necho git ran >&2\nexit 1\n",
          { mode: 0o755 },
        );
        writeFileSync(join(dir, "bump.sh"), script());
        const r = spawnBounded("bash", ["-e", "bump.sh"], {
          cwd: dir,
          env: { PATH: `${join(dir, "bin")}:/usr/bin:/bin`, TAG: "v9.9.9" },
        });
        expect(r.status).not.toBe(0);
        expect(r.stderr).not.toMatch(/git ran/);
        expect(readFileSync(join(dir, "Formula/bardo.rb"), "utf8")).toBe(
          formula,
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("pins every action to the commit SHA CI uses", () => {
    const used = pins(BUMP);
    expect(used.size).toBe(1);
    for (const [action, ref] of used)
      expect(ref, action).toBe(pins(CI).get(action));
  });
});

describe("the CI path filter", () => {
  /** Whether a push changing `path` runs CI: GitHub's rule, the last pattern that matches wins. */
  const runsFor = (yml: string, path: string) => {
    const list = yml.slice(yml.indexOf("paths:"), yml.indexOf("pull_request:"));
    let runs = false;
    for (const [, raw = ""] of list.matchAll(/^ {6}- "?([^"\n]+)"?$/gm)) {
      const drop = raw.startsWith("!");
      const glob = drop ? raw.slice(1) : raw;
      const re = new RegExp(
        `^${glob
          .replace(/[.+^${}()|[\]\\]/g, "\\$&")
          .replace(/\*\*\/|\*\*|\*/g, (w) =>
            w === "**/" ? "(?:.*/)?" : w === "**" ? ".*" : "[^/]*",
          )}$`,
      );
      if (re.test(path)) runs = !drop;
    }
    return runs;
  };

  it("runs CI for every documentation file a test or script reads, and skips the rest", () => {
    const sources = [
      ...readdirSync(new URL(".", import.meta.url), { recursive: true }),
      ...readdirSync(new URL("../scripts", import.meta.url)).map(
        (f) => `../scripts/${f}`,
      ),
    ].filter((f) => /\.(ts|mjs)$/.test(String(f)));
    const read = new Set<string>();
    for (const f of sources)
      for (const m of readFileSync(
        new URL(String(f).split("\\").join("/"), import.meta.url),
        "utf8",
      ).matchAll(/"\.\.\/\.\.\/\.\.\/([\w./-]+\.(?:md|yml))"/g))
        read.add(m[1] ?? "");
    expect([...read]).toEqual(
      expect.arrayContaining(["README.md", "docs/perception.md"]),
    );
    for (const p of read) expect(runsFor(CI, p), p).toBe(true);
    for (const p of [
      "src/x.ts",
      "examples/a/b.md",
      "packages/cli/test/fixtures/x.md",
    ])
      expect(runsFor(CI, p), p).toBe(true);
    for (const p of [
      "GLOSSARY.md",
      "docs/adr/0001.md",
      ".claude/skills/x/SKILL.md",
      "LICENSE",
    ])
      expect(runsFor(CI, p), p).toBe(false);
    // pull_request filters the same paths as push
    const on = CI.slice(0, CI.indexOf("permissions:"));
    const [push = "", pr = ""] = on.split("pull_request:");
    const listOf = (t: string) => t.match(/^ {6}- .*$/gm);
    expect(listOf(pr)).toEqual(listOf(push));
  });
});

describe("the weekly deep properties workflow", () => {
  const DEEP = read("../../../.github/workflows/deep-properties.yml");
  it("runs 40 random plays a property on a schedule or by hand, with CI's pinned actions", () => {
    expect(DEEP).toMatch(
      /on:\n {2}schedule:\n {4}- cron: .+\n {2}workflow_dispatch:\n/,
    );
    expect(DEEP).toMatch(
      /run: pnpm exec vitest run packages\/cli\/test\/noninterference-\n {8}env:\n {10}NONINTERFERENCE_RUNS: 40\n/,
    );
    const used = pins(DEEP);
    expect(used.size).toBe(3);
    for (const [action, ref] of used)
      expect(ref, action).toBe(pins(CI).get(action));
  });
});
