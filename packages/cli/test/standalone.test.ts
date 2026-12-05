// bardo as one executable with Node inside, for players without Node.js. The release builds it on
// each system and plays it there with scripts/smoke.ts; here the smoke play runs on the bundle,
// and the workflows that build it are held to the publish workflow's rules.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ENTRY } from "./helpers.ts";

const read = (p: string) =>
  readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const WORKFLOW = read("../../../.github/workflows/standalone.yml");
const CI = read("../../../.github/workflows/ci.yml");
const SMOKE = fileURLToPath(new URL("../scripts/smoke.ts", import.meta.url));
const pins = (yml: string) =>
  new Map(
    [...yml.matchAll(/uses: ([\w./-]+)@(\S+)/g)].map((m) => [m[1], m[2]]),
  );

describe("the standalone bardo", () => {
  it("the smoke play passes on the bundle, and fails on a bardo that answers wrong", () => {
    expect(
      execFileSync(process.execPath, [SMOKE, process.execPath, ENTRY], {
        encoding: "utf8",
      }),
    ).toMatch(/plays\n$/);
    // `node -e` answers no move as bardo would
    expect(() =>
      execFileSync(process.execPath, [SMOKE, process.execPath, "-e", ""], {
        stdio: "pipe",
      }),
    ).toThrow();
  });

  it("is played in CI with the oldest Node its engines allow, as the MCP server is", () => {
    const job = CI.slice(CI.indexOf("\n  oldest-node:"));
    // the type check knows the APIs of @types/node's minor, so engines allows no older Node
    for (const pkg of ["../package.json", "../../mcp/package.json"]) {
      const { engines, devDependencies } = JSON.parse(read(pkg));
      const types = devDependencies["@types/node"].replace(/\.\d+$/, "");
      expect(engines.node).toBe(`>=${types}`);
      expect(job).toContain(`node-version: ${types}.0`);
    }
    expect(
      JSON.parse(read("../../mcp/mcpb/manifest.json")).compatibility.runtimes
        .node,
    ).toBe(JSON.parse(read("../package.json")).engines.node.concat(".0"));
    expect(job).toContain(
      'node packages/cli/scripts/smoke.ts "$OLDEST_NODE" packages/cli/dist/bardo.mjs',
    );
    expect(job).toContain('"$OLDEST_NODE" packages/mcp/dist/bardo-mcp.mjs');
  });

  it("is built with one exact Node, the same in CI and in the release, and played before it ships", () => {
    const node = /node-version: (\S+)/;
    const job = CI.slice(CI.indexOf("\n  standalone:"));
    expect(WORKFLOW.match(node)?.[1]).toMatch(/^26\.\d+\.\d+$/);
    expect(job.match(node)?.[1]).toBe(WORKFLOW.match(node)?.[1]);
    for (const yml of [WORKFLOW, job]) {
      const steps = [
        "pnpm build",
        "node packages/cli/scripts/standalone.ts",
        "node packages/cli/scripts/smoke.ts packages/cli/build/standalone/bardo",
      ].map((s) => yml.indexOf(s));
      expect(steps.every((i) => i >= 0)).toBe(true);
      expect(steps).toEqual([...steps].sort((a, b) => a - b));
    }
    expect(job).toMatch(/os: \[ubuntu-latest, windows-latest, macos-latest\]/);
  });

  it("is released for five systems, only on a version tag off main, attached by the one job that may write", () => {
    expect(WORKFLOW).toMatch(/on:\n {2}push:\n {4}tags: \["v\*"\]\n/);
    expect(WORKFLOW).not.toMatch(/pull_request|workflow_dispatch|branches:/);
    expect(WORKFLOW).toMatch(/^permissions: \{\}\n/m);
    expect(WORKFLOW).not.toMatch(
      /secrets\.|id-token|\|\| *true|continue-on-error/,
    );
    const targets = [...WORKFLOW.matchAll(/target: ([\w-]+), os: /g)].map(
      (m) => m[1],
    );
    expect(targets).toEqual([
      "linux-x64",
      "linux-arm64",
      "darwin-arm64",
      "darwin-x64",
      "win32-x64",
    ]);
    const [build = "", release = ""] = WORKFLOW.split("\n  release:\n");
    expect(build).toMatch(/permissions:\n {6}contents: read\n/);
    expect(build).not.toMatch(/contents: write/);
    expect(release).toMatch(/needs: build\n/);
    expect(release).toMatch(/permissions:\n {6}contents: write\n/);
    const order = [
      'git merge-base --is-ancestor "$GITHUB_SHA" origin/main',
      'test "$GITHUB_REF_NAME" = "v$(node -p',
      "node packages/cli/scripts/smoke.ts",
      "sha256sum bardo-* > SHA256SUMS",
      "gh release upload",
    ].map((s) => WORKFLOW.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("makes the tag's release the way publish-mcp.yml does, so either may make it first", () => {
    const make = [
      'gh release view "$GITHUB_REF_NAME" >/dev/null 2>&1 \\',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion in the workflow, not a template
      '|| gh release create "$GITHUB_REF_NAME" --verify-tag --title "Bardo ${GITHUB_REF_NAME#v}" --notes "See CHANGELOG.md." \\',
      '|| gh release view "$GITHUB_REF_NAME" >/dev/null',
    ];
    const MCP = read("../../../.github/workflows/publish-mcp.yml");
    for (const yml of [WORKFLOW, MCP]) {
      const at = make.map((s) => yml.indexOf(s));
      expect(at.every((i) => i >= 0)).toBe(true);
      expect(at).toEqual([...at].sort((a, b) => a - b));
      expect(yml.indexOf("gh release upload")).toBeGreaterThan(at[2] ?? -1);
    }
  });

  it("pins every action to a commit SHA, the one CI uses where CI uses it", () => {
    for (const [action, ref] of pins(WORKFLOW)) {
      expect(ref, action).toMatch(/^[0-9a-f]{40}$/);
      expect(ref, action).toBe(pins(CI).get(action) ?? ref);
    }
    expect(pins(WORKFLOW).size).toBe(5);
  });
});
