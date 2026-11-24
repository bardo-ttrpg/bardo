// The third M10 fix review's findings, each pinned. The public schedule behaves exactly as if no
// GM-only consequence existed: GM-only ones have their own fire cap, pending limit and ids.
import { readFileSync, writeFileSync } from "node:fs";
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
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(true);
  return r.json as unknown as {
    revision: number;
    data: Record<string, unknown>;
    warnings: { code: string; message: string }[];
  };
};
const text = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r.stdout + r.stderr;
};
const norm = (s: string) =>
  s
    .replace(/"revision":\d+/g, '"revision":#')
    .replace(/"ts":"[^"]*"/g, '"ts":"#"')
    .replace(/\bev-\d+/g, "ev-#");
const gmSchedule = (dir: string, n: number, delay = "1m") =>
  (async () => {
    for (let i = 1; i <= n; i++)
      await ok(dir, "time", "schedule", `Hidden ${i}`, "--in", delay, "--gm");
  })();

describe("P1-1: GM-only consequences have their own cap of fires per advance", () => {
  const STEPS: { name: string; args: string[] }[] = [
    { name: "time advance", args: ["time", "advance", "5m"] },
    { name: "move", args: ["move", "tamsin", "--to", "square"] },
    { name: "travel", args: ["travel", "wren", "tamsin", "--to", "old-mill"] },
    { name: "fight turn", args: ["fight", "turn"] },
  ];
  /** A campaign with `open` public and `gm` GM-only consequences due during the step. */
  const twin = async (
    open: number,
    gm: number,
    step: string[],
    json: boolean,
  ) => {
    const dir = example();
    await ok(dir, "fight", "settings", "--round", "10m");
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    await ok(dir, "fight", "turn");
    await gmSchedule(dir, gm);
    for (let i = 1; i <= open; i++)
      await ok(dir, "time", "schedule", `The bell tolls ${i}`, "--in", "2m");
    if (step[0] !== "fight") await ok(dir, "fight", "end");
    const r = await bardoIn(dir, ...step, ...(json ? ["--json"] : []));
    expect(r.code, `${step.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
    return { dir, out: norm(r.stdout + r.stderr) };
  };

  for (const { name, args } of STEPS)
    it(`${name}: the party's reply reads as it would with no GM-only consequence due, and the GM's tells of both`, async () => {
      for (const json of [false, true])
        for (const open of [1, 4]) {
          const a = await twin(open, 0, args, json);
          const b = await twin(open, 4, args, json);
          expect(b.out, `${name} ${open}${json ? " --json" : ""}`).toBe(a.out);
          expect(b.out).not.toMatch(/Hidden|GM-only/);
          // the bell tolls in this step in both, as it would without them
          expect(b.out).toContain("The bell tolls 1");
          if (open === 4) expect(b.out).toContain("CONSEQUENCES_DEFERRED");
          else expect(b.out).not.toContain("CONSEQUENCES_DEFERRED");
        }
      const gm = await twin(1, 4, [...args, "--gm"], false);
      expect(gm.out).toMatch(/Fired g1 \[GM only\]/);
      expect(gm.out).toMatch(/Fired g3 \[GM only\]/);
      expect(gm.out).not.toMatch(/Fired g4/);
      expect(gm.out).toMatch(/Fired c1( at [^:]+)?: The bell tolls 1/);
      expect(gm.out).toContain(
        "warning CONSEQUENCES_DEFERRED: 1 more GM-only consequence(s) came due",
      );
    });

  it("with only GM-only consequences due, the party hears of nothing deferred", async () => {
    const run = async (gm: number) => {
      const dir = example();
      await gmSchedule(dir, gm);
      return norm(
        JSON.stringify((await ok(dir, "time", "advance", "5m")).warnings),
      );
    };
    expect(await run(4)).toBe(await run(0));
    expect(await run(4)).toBe("[]");
  });
});

describe("P2-1: GM-only consequences have their own ids", () => {
  const run = async (gm: boolean) => {
    const dir = example();
    if (gm)
      await ok(
        dir,
        "time",
        "schedule",
        "Smugglers raid the cellar",
        "--in",
        "3d",
        "--gm",
      );
    const out = [
      await text(dir, "time", "schedule", "The bell tolls", "--in", "2h"),
      await text(dir, "time", "schedule", "--list"),
      await text(dir, "time", "advance", "3h"),
      (await text(dir, "history", "-n", "1")).replace(/^\d+ /, "# "),
      norm(await text(dir, "brief", "--long")),
    ];
    return { dir, out: out.join("\n") };
  };

  it("a public consequence's id reads alike whether a GM-only one was scheduled or not", async () => {
    const a = await run(false);
    const b = await run(true);
    expect(norm(b.out)).toBe(norm(a.out));
    expect(a.out).toContain("Scheduled c1 in 2h");
    expect(a.out).toContain("Fired c1 at");
    // the GM-only one is g1, and --cancel takes it
    expect(await text(b.dir, "time", "schedule", "--list", "--gm")).toContain(
      "g1 in",
    );
    expect(await text(b.dir, "time", "schedule", "--cancel", "g1")).toContain(
      "Cancelled g1.",
    );
  });

  it("a campaign made before keeps its mixed c ids, and new ones follow the rule", async () => {
    const dir = example();
    await ok(dir, "time", "schedule", "Old hidden", "--in", "3d");
    await ok(dir, "time", "schedule", "Old public", "--in", "3d");
    // as an older Bardo wrote it: one counter for both, c1 GM-only
    const file = join(dir, ".bardo/state.json");
    const st = JSON.parse(readFileSync(file, "utf8"));
    st.schedule.pending[0].gm = true;
    writeFileSync(file, `${JSON.stringify(st, null, 2)}\n`);
    expect(await text(dir, "check")).toContain("0 error(s)");
    expect(
      (await ok(dir, "time", "schedule", "New", "--in", "1d")).data.id,
    ).toBe("c3");
    expect(
      (await ok(dir, "time", "schedule", "New hidden", "--in", "1d", "--gm"))
        .data.id,
    ).toBe("g1");
    const gm = await text(dir, "time", "schedule", "--list", "--gm");
    expect(gm).toMatch(/c1 in .*\[GM only\]: Old hidden/);
    expect(gm).toMatch(/c2 in .*: Old public/);
    const party = await text(dir, "time", "schedule", "--list");
    expect(party).not.toContain("Old hidden");
    expect(party).not.toContain("New hidden");
    expect(await text(dir, "time", "schedule", "--cancel", "c1")).toContain(
      "Cancelled c1.",
    );
  });

  it("a secret quest's deadline is GM-only, so it takes a g id", async () => {
    const dir = example();
    const q = await ok(
      dir,
      "quest",
      "add",
      "Flood the tunnel",
      "--kind",
      "secret",
      "--goal",
      "Hollis floods it.",
    );
    const id = String(q.data.questId ?? q.data.id);
    const d = await ok(
      dir,
      "quest",
      "deadline",
      id,
      "--in",
      "2d",
      "It floods.",
    );
    expect(d.data.questDeadline).toBe("g1");
    expect(await text(dir, "check", "--gm")).toContain("0 error(s)");
    await ok(dir, "quest", "deadline", id, "--in", "3d", "It floods later.");
    expect(await text(dir, "time", "schedule", "--list", "--gm")).toMatch(
      /^g2 in /m,
    );
  });
});

describe("P3-1: TOO_MANY_PENDING counts each schedule on its own", () => {
  it("twenty GM-only consequences leave the public schedule open, and its refusal counts only its own", async () => {
    const dir = example();
    await gmSchedule(dir, 20, "3d");
    expect(await text(dir, "time", "schedule", "--list")).toBe(
      "Nothing is scheduled.\n",
    );
    const r = await bardoIn(
      dir,
      "time",
      "schedule",
      "Hidden 21",
      "--in",
      "3d",
      "--gm",
    );
    expect(r.stderr).toContain(
      "20 GM-only consequences are already pending (at most 20 GM-only).",
    );
    for (let i = 1; i <= 20; i++)
      await ok(dir, "time", "schedule", `Bell ${i}`, "--in", "2h");
    const more = await bardoIn(
      dir,
      "time",
      "schedule",
      "Bell 21",
      "--in",
      "2h",
    );
    expect(more.stderr).toContain(
      "TOO_MANY_PENDING: 20 consequences are already pending (at most 20).",
    );
  });
});

describe("P3-6: the guide says when to look for a GM-only fire mid-session", () => {
  it("adds --gm to every clock-moving command while a GM-only consequence is pending, fight turn's row included", async () => {
    const guide = await text(example(), "guide");
    expect(guide).toContain(
      "While a GM-only consequence is pending (`bardo time schedule --list --gm` lists them), add `--gm` to every `time advance`, `move`, `travel` and `fight turn`",
    );
    expect(guide).toContain("`turn [--gm]\\|join [--side]\\|leave\\|end`");
    expect(guide).toContain("their ids are `g1`, `g2`");
    expect(guide).toContain(
      "At most 20 public and 20 GM-only ones can be pending, and at most 3 of each fire per advance",
    );
  });
});
