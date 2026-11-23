// What the world is, as every command sees it (refactor m5-world-reader): pinned before the
// four readings of the world's files become one. For each file of a seeded world that stops
// reading it pins what the views warn, what check reports and with which severity, and what
// `world seed` and `world pack use` do with it.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
const seeded = async () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  const r = await bardoIn(
    dir,
    "world",
    "seed",
    "--regions",
    "1",
    "--seed",
    "deadbeef",
    "--json",
  );
  expect(r.json?.ok).toBe(true);
  return dir;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});

type Issue = { code: string; message: string; path?: string };
type Reply = {
  ok: boolean;
  data: { errors: Issue[]; warnings: Issue[] };
  warnings?: Issue[];
  error?: Issue;
};
const run = async (dir: string, ...args: string[]) =>
  (await bardoIn(dir, ...args, "--json")).json as unknown as Reply;

const WORLD = "rules/world";
const put = (dir: string, file: string, text: string) =>
  writeFileSync(join(dir, WORLD, file), text);

const viewWarning = (path: string, what: string) => ({
  code: "BAD_WORLD_FILE",
  message: `${path} does not read (${what}), so the world is left out. Run bardo check.`,
  path,
});

interface Case {
  name: string;
  /** Spoil one world file. */
  spoil: (dir: string) => void;
  /** What time, scene and world show; history.md is read only by world --gm. */
  views: Issue | null;
  /** True when only `world --gm` (which reads history.md) shows the warning. */
  gmOnly?: boolean;
  errors: string[];
  warnings: string[];
  seed: "BAD_FILE" | "ok";
  packUse: "PACK_IN_USE" | "ok";
}

const NONSENSE = "nonsense\n";
const cases: Case[] = [
  {
    name: "a pack that is not JSON",
    spoil: (d) => put(d, "pack.json", "{ nope"),
    views: viewWarning(`${WORLD}/pack.json`, "its schema does not hold"),
    errors: ["BAD_PACK"],
    warnings: [],
    seed: "BAD_FILE",
    packUse: "PACK_IN_USE",
  },
  {
    name: "a pack whose schema does not hold",
    spoil: (d) => put(d, "pack.json", "{}"),
    views: viewWarning(`${WORLD}/pack.json`, "its schema does not hold"),
    errors: ["BAD_PACK"],
    warnings: [],
    seed: "BAD_FILE",
    packUse: "PACK_IN_USE",
  },
  {
    name: "no pack at all (the default pack stands in)",
    spoil: (d) => rmSync(join(d, WORLD, "pack.json")),
    views: null,
    errors: [],
    warnings: [],
    seed: "ok",
    packUse: "ok",
  },
  {
    name: "a geography that does not read",
    spoil: (d) => put(d, "geography.md", NONSENSE),
    views: viewWarning(`${WORLD}/geography.md`, "BAD_HEADER, UNKNOWN_LINE"),
    errors: ["BAD_WORLD_FILE"],
    warnings: ["BAD_HISTORY", "UNKNOWN_REFERENCE"],
    seed: "BAD_FILE",
    packUse: "ok",
  },
  {
    name: "a history that does not read",
    spoil: (d) => put(d, "history.md", NONSENSE),
    views: viewWarning(`${WORLD}/history.md`, "BAD_HEADER, UNKNOWN_LINE"),
    gmOnly: true,
    errors: ["BAD_WORLD_FILE"],
    warnings: [],
    seed: "BAD_FILE",
    packUse: "ok",
  },
  {
    name: "markets that do not read",
    spoil: (d) => put(d, "markets.md", NONSENSE),
    views: viewWarning(`${WORLD}/markets.md`, "BAD_HEADER, UNKNOWN_LINE"),
    errors: ["BAD_WORLD_FILE"],
    warnings: [],
    seed: "BAD_FILE",
    packUse: "ok",
  },
  {
    name: "markets that name a good the pack lacks",
    spoil: (d) => {
      const p = join(d, WORLD, "markets.md");
      writeFileSync(p, readFileSync(p, "utf8").replace(/grain/g, "zzgood"));
    },
    views: viewWarning(`${WORLD}/markets.md`, "BAD_PROFILE"),
    errors: ["PACK_LACKS_GOOD"],
    warnings: [],
    seed: "BAD_FILE",
    packUse: "PACK_IN_USE",
  },
];

describe("a seeded world with one file spoiled", () => {
  for (const c of cases)
    describe(c.name, () => {
      it("shows the views its warning, and leaves the world out", async () => {
        const dir = await seeded();
        c.spoil(dir);
        const shown = c.views ? [c.views] : [];
        for (const view of [["time"], ["scene"], ["world"]]) {
          const r = await run(dir, ...view);
          expect(r.ok, view.join(" ")).toBe(true);
          expect(r.warnings ?? [], view.join(" ")).toEqual(
            c.gmOnly ? [] : shown,
          );
        }
        const gm = await run(dir, "world", "--gm");
        expect(gm.ok).toBe(true);
        expect(gm.warnings ?? []).toEqual(shown);
      });

      it("makes check report it with its own code and severity", async () => {
        const dir = await seeded();
        c.spoil(dir);
        const r = await run(dir, "check");
        const not = (i: Issue) =>
          i.code !== "HAND_EDIT" && i.code !== "NO_MAIN_QUEST";
        expect(r.data.errors.filter(not).map((i) => i.code)).toEqual(c.errors);
        expect(r.data.warnings.filter(not).map((i) => i.code)).toEqual(
          c.warnings,
        );
      });

      it("has world seed refuse over a file that does not read, and world pack use go on or refuse", async () => {
        const dir = await seeded();
        c.spoil(dir);
        const seed = await run(dir, "world", "seed");
        if (c.seed === "ok") expect(seed.ok).toBe(true);
        else {
          expect(seed.ok).toBe(false);
          expect(seed.error?.code).toBe("BAD_FILE");
          expect(seed.error?.message).toBe(
            "A world file does not read, and world seed never writes over one.",
          );
        }
        const use = await run(dir, "world", "pack", "use", "neutral");
        if (c.packUse === "ok") expect(use.ok).toBe(true);
        else {
          expect(use.ok).toBe(false);
          expect(use.error?.code).toBe("PACK_IN_USE");
        }
      });
    });
});

describe("check's messages for the world's files", () => {
  const checkOf = async (dir: string) => (await run(dir, "check")).data;
  it("BAD_PACK names the pack's fields, and PACK_LACKS_GOOD names the goods and the pack", async () => {
    const dir = await seeded();
    put(dir, "pack.json", "{}");
    const bad = (await checkOf(dir)).errors.find((e) => e.code === "BAD_PACK");
    expect(bad?.path).toBe(`${WORLD}/pack.json`);
    expect(bad?.message).toMatch(
      /^The world pack does not read: bardo must be 1; .*\. Fix it, or run bardo world pack use default\.$/,
    );
    const dir2 = await seeded();
    const p = join(dir2, WORLD, "markets.md");
    writeFileSync(p, readFileSync(p, "utf8").replace(/grain/g, "zzgood"));
    const lacks = (await checkOf(dir2)).errors.find(
      (e) => e.code === "PACK_LACKS_GOOD",
    );
    expect(lacks?.path).toBe(`${WORLD}/pack.json`);
    expect(lacks?.message).toContain("(zzgood)");
  });
  it("BAD_WORLD_FILE names the file's kind and its issues, at its path", async () => {
    for (const [file, what] of [
      ["geography.md", "The world geography does not read"],
      ["history.md", "The world history does not read"],
      ["markets.md", "The world markets do not read"],
    ] as const) {
      const dir = await seeded();
      put(dir, file, NONSENSE);
      const e = (await checkOf(dir)).errors.find(
        (x) => x.code === "BAD_WORLD_FILE",
      );
      expect(e).toEqual({
        code: "BAD_WORLD_FILE",
        message: `${what} (BAD_HEADER, UNKNOWN_LINE).`,
        path: `${WORLD}/${file}`,
      });
    }
  });
  it("a broken pack does not also report the goods it cannot be asked about", async () => {
    const dir = await seeded();
    put(dir, "pack.json", "{ nope");
    const codes = (await checkOf(dir)).errors.map((e) => e.code);
    expect(codes).toEqual(["BAD_PACK"]);
  });
});

describe("the calendar", () => {
  it("a calendar that does not read is a warning in the views and an error in check; the world stays", async () => {
    const dir = await seeded();
    put(dir, "calendar.md", NONSENSE);
    const warning = {
      code: "BAD_CALENDAR",
      message: `${WORLD}/calendar.md does not read (BAD_FIELD, BAD_HEADER), so time shows as Day N, HH:MM. Run bardo check.`,
      path: `${WORLD}/calendar.md`,
    };
    for (const view of [["time"], ["scene"], ["world"], ["world", "--gm"]])
      expect((await run(dir, ...view)).warnings, view.join(" ")).toEqual([
        warning,
      ]);
    const r = await run(dir, "check");
    const e = r.data.errors.find((x) => x.code === "BAD_CALENDAR");
    expect(e?.path).toBe(`${WORLD}/calendar.md`);
    expect(e?.message).toMatch(
      /^The calendar does not read \(BAD_FIELD, BAD_HEADER\); time shows as Day N, HH:MM until it is fixed\.$/,
    );
    // The calendar does not make the world "broken": world seed still goes on.
    expect((await run(dir, "world", "seed")).ok).toBe(true);
  });
});
