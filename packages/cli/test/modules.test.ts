// Modules in play (ADR 0004): a new campaign has the core only; a module that is off hides its
// commands and its view lines and keeps its files; switching it on restores everything; both
// are events, so undo covers them. Session zero's modules answer switches them in one event.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  bardoIn,
  cleanup,
  copyExample,
  lines,
  snapshot,
  tempDir,
} from "./helpers.ts";

const made: string[] = [];
const example = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
const fresh = async () => {
  const root = tempDir();
  made.push(root);
  const dir = join(root, "camp");
  expect((await bardoIn(dir, "init", dir, "--name", "Core")).code).toBe(0);
  return dir;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});

const codeOf = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  return r.json?.ok
    ? "OK"
    : (r.json?.error as { code: string } | undefined)?.code;
};
const modules = (dir: string) =>
  JSON.parse(readFileSync(join(dir, "bardo.json"), "utf8")).modules;

describe("a new campaign has the core only", () => {
  it("lists every module off, and refuses their commands with MODULE_OFF and how to switch one on", async () => {
    const dir = await fresh();
    expect(modules(dir)).toEqual([]);
    const list = await bardoIn(dir, "module");
    expect(list.stdout).toMatch(/\[off\] world \(World\): A generated/);
    expect(list.stdout).toMatch(/\[off\] combat/);
    for (const args of [
      ["fight"],
      ["fight", "start", "x"],
      ["world"],
      ["world", "seed"],
      ["world", "pack", "use", "neutral"],
      ["world", "routine", "x", "--home", "y"],
    ]) {
      const r = await bardoIn(dir, ...args, "--json");
      expect(r.json, args.join(" ")).toMatchObject({
        ok: false,
        error: { code: "MODULE_OFF" },
      });
      expect(
        (r.json as unknown as { error: { hint: string } }).error.hint,
      ).toMatch(/bardo module on (world|combat)/);
    }
    // bardo name stays core and names from the built-in pack
    expect(await codeOf(dir, "name", "--gm")).toBe("OK");
  });

  it("module on and off are events: undo takes them back", async () => {
    const dir = await fresh();
    expect(await codeOf(dir, "module", "on", "combat", "world")).toBe("OK");
    expect(modules(dir)).toEqual(["world", "combat"]);
    expect(await codeOf(dir, "world")).toBe("OK");
    const noop = await bardoIn(dir, "module", "on", "world");
    expect(noop.stdout).toMatch(/Unchanged/);
    expect(await codeOf(dir, "module", "off", "world")).toBe("OK");
    expect(await codeOf(dir, "world")).toBe("MODULE_OFF");
    await bardoIn(dir, "undo");
    expect(modules(dir)).toEqual(["world", "combat"]);
    await bardoIn(dir, "undo");
    expect(modules(dir)).toEqual([]);
    expect(await codeOf(dir, "module", "on", "no-such-module")).toBe(
      "UNKNOWN_MODULE",
    );
    const log = lines(join(dir, ".bardo/events.jsonl"));
    expect(log.filter((e) => e.command === "module").length).toBe(2);
  });
});

describe("a module that is off keeps its files and hides its views", () => {
  it("calendar off: the clock reads Day N, HH:MM; on again, the dates are back", async () => {
    const dir = example();
    expect((await bardoIn(dir, "time")).stdout).toMatch(/Restday 14 Sowing/);
    const cal = readFileSync(join(dir, "rules/world/calendar.md"), "utf8");
    await bardoIn(dir, "module", "off", "calendar");
    expect((await bardoIn(dir, "time")).stdout).toMatch(/It is Day 1, 00:00/);
    expect((await bardoIn(dir, "scene")).stdout).not.toMatch(/Sowing/);
    expect(readFileSync(join(dir, "rules/world/calendar.md"), "utf8")).toBe(
      cal,
    );
    await bardoIn(dir, "module", "on", "calendar");
    expect((await bardoIn(dir, "time")).stdout).toMatch(/Restday 14 Sowing/);
  });

  it("world off: no world line in scene and time, world files kept; on again, all back", async () => {
    const dir = example();
    expect(
      await codeOf(
        dir,
        "world",
        "seed",
        "--seed",
        "00".repeat(16),
        "--join",
        "square",
      ),
    ).toBe("OK");
    const files = () =>
      Object.fromEntries(
        Object.entries(snapshot(dir)).filter(([p]) =>
          p.startsWith("rules/world/"),
        ),
      );
    const kept = files();
    const sceneOn = (await bardoIn(dir, "scene")).stdout;
    const timeOn = (await bardoIn(dir, "time")).stdout;
    expect(`${sceneOn}${timeOn}`).toMatch(/World at /);
    await bardoIn(dir, "module", "off", "world");
    expect((await bardoIn(dir, "scene")).stdout).not.toMatch(/World at /);
    expect((await bardoIn(dir, "time")).stdout).not.toMatch(/World at /);
    expect(files()).toEqual(kept);
    expect(await codeOf(dir, "world")).toBe("MODULE_OFF");
    await bardoIn(dir, "module", "on", "world");
    expect((await bardoIn(dir, "scene")).stdout).toBe(sceneOn);
  });

  it("combat off: check still reads its files but does not warn about its rule", async () => {
    const dir = example();
    const cfg = join(dir, "bardo.json");
    const c = JSON.parse(readFileSync(cfg, "utf8"));
    const { writeFileSync } = await import("node:fs");
    writeFileSync(cfg, JSON.stringify({ ...c, combat: "no-such-rule" }));
    const warned = async () =>
      (
        (await bardoIn(dir, "check", "--json")).json as unknown as {
          data: { warnings: { code: string }[] };
        }
      ).data.warnings.map((w) => w.code);
    expect(await warned()).toContain("UNKNOWN_RULE");
    writeFileSync(
      cfg,
      JSON.stringify({
        ...c,
        combat: "no-such-rule",
        modules: ["world", "calendar"],
      }),
    );
    expect(await warned()).not.toContain("UNKNOWN_RULE");
  });
});

describe("session zero's modules question", () => {
  it("bardo setup lists each module with what it is good for; the answer switches them in one event", async () => {
    const dir = await fresh();
    await bardoIn(dir, "setup", "answer", "game", "Simple 2d6 rules.");
    await bardoIn(dir, "setup", "answer", "setting", "A misty valley.");
    const s = await bardoIn(dir, "setup");
    expect(s.stdout).toMatch(/Next question: modules \(Modules\)/);
    expect(s.stdout).toMatch(/\[off\] world \(World\): A generated/);
    expect(s.stdout).toMatch(
      /bardo setup answer modules <ids\.\.\.> \(or none\)/,
    );
    const before = lines(join(dir, ".bardo/events.jsonl")).length;
    const r = await bardoIn(
      dir,
      "setup",
      "answer",
      "modules",
      "world",
      "combat",
      "--json",
    );
    expect(r.json).toMatchObject({
      ok: true,
      data: { questionId: "modules", answerText: "world, combat" },
    });
    expect(modules(dir)).toEqual(["world", "combat"]);
    expect(lines(join(dir, ".bardo/events.jsonl")).length).toBe(before + 1);
    expect(readFileSync(join(dir, "story/session-zero.md"), "utf8")).toMatch(
      /<!-- q:modules answered -->\nworld, combat/,
    );
    const gm = await bardoIn(
      dir,
      "setup",
      "answer",
      "modules",
      "calendar",
      "--you-decide",
    );
    expect(gm.stdout).toMatch(/left to the GM, who chose: calendar/);
    expect(modules(dir)).toEqual(["calendar"]);
    expect(
      await codeOf(dir, "setup", "answer", "modules", "--you-decide"),
    ).toBe("USAGE");
    expect(
      await codeOf(dir, "setup", "answer", "modules", "none", "world"),
    ).toBe("USAGE");
    expect(
      await codeOf(dir, "setup", "answer", "tone", "dark", "and", "grim"),
    ).toBe("USAGE");
    await bardoIn(dir, "undo");
    expect(modules(dir)).toEqual(["world", "combat"]);
    await bardoIn(dir, "setup", "answer", "modules", "none");
    expect(modules(dir)).toEqual([]);
  });
});

describe("combat off while a fight runs (review m7 P3-13)", () => {
  it("is refused until the fight ends, by module off and by the modules answer", async () => {
    const dir = copyExample();
    expect(
      (
        await bardoIn(
          dir,
          "fight",
          "start",
          "wren",
          "hollis",
          "--order",
          "wren,hollis",
          "--json",
        )
      ).json?.ok,
    ).toBe(true);
    const before = snapshot(dir);
    const off = await bardoIn(dir, "module", "off", "combat", "--json");
    expect(off.json).toMatchObject({
      ok: false,
      error: { code: "FIGHT_ACTIVE" },
    });
    const answer = await bardoIn(
      dir,
      "setup",
      "answer",
      "modules",
      "world",
      "--json",
    );
    expect(answer.json).toMatchObject({
      ok: false,
      error: { code: "FIGHT_ACTIVE" },
    });
    expect(snapshot(dir)).toEqual(before);
    expect(
      (await bardoIn(dir, "module", "off", "world", "--json")).json?.ok,
    ).toBe(true);
    await bardoIn(dir, "fight", "end");
    expect(
      (await bardoIn(dir, "module", "off", "combat", "--json")).json?.ok,
    ).toBe(true);
    cleanup(join(dir, ".."));
  });
});
