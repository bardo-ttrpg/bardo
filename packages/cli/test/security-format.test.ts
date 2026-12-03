// Review m5-format #1 to #3 and #8, from the reviewer's reproductions. Each runs the command as
// the party would and looks at every byte it prints.
import {
  appendFileSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { budget } from "../../core/test/timing.ts";
import {
  bardoIn,
  cleanup,
  copyExample,
  ENTRY,
  spawnBounded,
} from "./helpers.ts";
import { SLOW } from "./slow.ts";

// Built from char codes, because Biome rewrites an escape for an invisible character into the
// character itself.
const LS = String.fromCharCode(0x2028);
const ZWSP = String.fromCharCode(0x200b);

const dirs: string[] = [];
const campaign = () => {
  const dir = copyExample();
  dirs.push(join(dir, ".."));
  return dir;
};
afterAll(() => {
  for (const d of dirs) cleanup(d);
});

describe("review #3: check and a file whose header does not parse", () => {
  const brokenPilgrim = (change: (text: string) => string = (t) => t) => {
    const dir = campaign();
    const file = readFileSync(join(dir, "npcs/hooded-pilgrim.md"), "utf8");
    rmSync(join(dir, "npcs/hooded-pilgrim.md"));
    writeFileSync(
      join(dir, "npcs/Sister Ide.md"),
      change(file.replace("grit: 1", "grit: oops")),
    );
    return dir;
  };
  // Re-review m5-sec P3-1: the name is still plainly in the file, however the header was written.
  const written: Record<string, (text: string) => string> = {
    "a blank line before ---": (t) => `\n${t}`,
    "--- with a trailing space": (t) => t.replace("---\n", "--- \n"),
    "CR-only line ends": (t) => t.replaceAll("\n", "\r"),
    "a header indented by one space": (t) =>
      t
        .split("\n")
        .map((l) => (l === "" ? l : ` ${l}`))
        .join("\n"),
    "name : with a space before the colon": (t) =>
      t.replace('name: "', 'name : "'),
    "a single-quoted name": (t) =>
      t.replace('name: "Sister Ide"', "name: 'Sister Ide'"),
  };
  for (const [name, change] of Object.entries(written))
    it(`party check hides the name of a file written with ${name}`, async () => {
      const dir = brokenPilgrim(change);
      for (const args of [["check"], ["check", "--json"]]) {
        const r = await bardoIn(dir, ...args);
        expect(r.stdout + r.stderr, args.join(" ")).not.toMatch(/Sister|Ide/);
        expect(r.stdout, args.join(" ")).toContain("a hooded pilgrim.md");
      }
    });
  it("the party report withholds the path, in text and JSON; check --gm still shows it", async () => {
    const dir = brokenPilgrim();
    for (const args of [["check"], ["check", "--json"]]) {
      const r = await bardoIn(dir, ...args);
      expect(r.code, args.join(" ")).toBe(2);
      expect(r.stdout + r.stderr, args.join(" ")).not.toMatch(/Sister|Ide/);
      expect(r.stdout, args.join(" ")).toContain("BAD_FILE");
    }
    const party = await bardoIn(dir, "check", "--json");
    expect(party.json).toMatchObject({
      warnings: expect.arrayContaining([
        expect.objectContaining({ code: "PATHS_HIDDEN" }),
      ]),
    });
    for (const args of [
      ["check", "--gm"],
      ["check", "--gm", "--json"],
    ]) {
      const gm = await bardoIn(dir, ...args);
      expect(gm.stdout, args.join(" ")).toContain("npcs/Sister Ide.md");
    }
  });
  it("a valid header with the same file name is still shown as the party knows it", async () => {
    const dir = campaign();
    renameSync(
      join(dir, "npcs/hooded-pilgrim.md"),
      join(dir, "npcs/Sister Ide.md"),
    );
    const r = await bardoIn(dir, "check", "--json");
    expect(r.stdout).not.toMatch(/Sister|Ide/);
    expect(r.stdout).toContain("npcs/a hooded pilgrim.md");
  });
});

describe("review #8: deeply nested bardo.json extension data", () => {
  const deepConfig = () => {
    const dir = campaign();
    const file = join(dir, "bardo.json");
    const config = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(
      file,
      `${JSON.stringify({ ...config, extension: "@@" }).replace('"@@"', `${"[".repeat(15_000)}${"]".repeat(15_000)}`)}\n`,
    );
    return dir;
  };
  it("check reports it as an error, and world seed refuses it instead of crashing", async () => {
    const dir = deepConfig();
    const checked = await bardoIn(dir, "check", "--gm", "--json");
    expect(checked.code).toBe(2);
    expect(checked.json).toMatchObject({
      data: {
        errors: [
          {
            code: "BAD_CAMPAIGN",
            path: "bardo.json",
            message: expect.stringContaining("levels"),
          },
        ],
      },
    });
    const seeded = await bardoIn(
      dir,
      "world",
      "seed",
      "--seed",
      "aabbccdd",
      "--json",
    );
    expect(seeded.json?.error).toMatchObject({ code: "BAD_CAMPAIGN" });
    expect(seeded.stdout).not.toContain("INTERNAL");
  });
});

describe("review #4: a heading-like line with thousands of spaces", () => {
  it("scene answers promptly, in text and JSON", async () => {
    const dir = campaign();
    appendFileSync(
      join(dir, "npcs/hollis.md"),
      `\n## ${" ".repeat(4000)}${LS}X\n`,
    );
    expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
    for (const args of [["scene"], ["scene", "--json"]]) {
      const t = Date.now();
      const r = await bardoIn(dir, ...args);
      expect(r.code, args.join(" ")).toBe(0);
      expect(Date.now() - t, args.join(" ")).toBeLessThan(budget(2000));
    }
  });
});

describe("re-review P2-2: a 60 kB line of blanks in GM text and in a rule", () => {
  // A fresh process, as the reviewer ran it: in the warm test process V8 has already compiled the
  // pattern to native code and the same line takes under a second.
  it("scene --gm joins a long GM section promptly", {
    timeout: 60_000 * SLOW,
  }, () => {
    const dir = campaign();
    appendFileSync(
      join(dir, "npcs/hollis.md"),
      `\n## GM only\n\na${" ".repeat(60_000)}b\n`,
    );
    for (const args of [
      ["scene", "--gm"],
      ["scene", "--gm", "--json"],
    ]) {
      const t = Date.now();
      const r = spawnBounded(process.execPath, [
        ENTRY,
        "--campaign",
        dir,
        ...args,
      ]);
      expect(r.status, args.join(" ")).toBe(0);
      expect(r.stdout.length, args.join(" ")).toBeGreaterThan(60_000);
      expect(Date.now() - t, args.join(" ")).toBeLessThan(budget(2000));
    }
  });
  it("rules and check parse a rule whose header value is a long run of blanks promptly", async () => {
    const dir = campaign();
    const file = join(dir, "rules/notice.md");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(
        "roll: 2d6+WITS",
        `roll: 2d6${" ".repeat(60_000)}x`,
      ),
    );
    for (const args of [["rules"], ["check"]]) {
      const t = Date.now();
      await bardoIn(dir, ...args);
      expect(Date.now() - t, args.join(" ")).toBeLessThan(budget(1500));
    }
  });
});

describe("re-review P2-1: invisible and lookalike characters the output keeps", () => {
  const c = String.fromCharCode;
  for (const [name, heading] of [
    ["a variation selector", `## GM${c(0xfe0f)} only`],
    ["U+034F inside GM", `## G${c(0x34f)}M only`],
    ["a Hangul filler before the hashes", `${c(0x3164)}## GM only`],
    ["a combining acute on M", `## GM${c(0x301)} only`],
    ["a Cyrillic M", `## G${c(0x41c)} only`],
    ["a Greek omicron", `## GM ${c(0x3bf)}nly`],
    ["a variation selector in a bold marker", `**GM${c(0xfe00)} only**`],
  ] as const)
    it(`scene shows nothing under a heading with ${name}, in text and JSON`, async () => {
      const dir = campaign();
      appendFileSync(
        join(dir, "npcs/hollis.md"),
        `\n${heading}\n\nGMLEAK-INVISIBLE: the innkeeper is the killer.\n`,
      );
      expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
      for (const args of [["scene"], ["scene", "--json"]]) {
        const r = await bardoIn(dir, ...args);
        expect(r.code, args.join(" ")).toBe(0);
        expect(r.stdout + r.stderr, args.join(" ")).not.toContain("GMLEAK");
      }
    });
});

describe("review #1: invisible characters in a GM heading", () => {
  it("scene shows nothing under `## GM<ZWSP> only`, in text and JSON", async () => {
    const dir = campaign();
    appendFileSync(
      join(dir, "npcs/hollis.md"),
      `\n## GM${ZWSP} only\n\nGMLEAK-ZEROWIDTH: the innkeeper is the killer.\n`,
    );
    expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
    for (const args of [["scene"], ["scene", "--json"]]) {
      const r = await bardoIn(dir, ...args);
      expect(r.code, args.join(" ")).toBe(0);
      expect(r.stdout + r.stderr, args.join(" ")).not.toContain("GMLEAK");
    }
  });
});
