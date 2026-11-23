// bardo set and bardo give end to end: who sees a change, the belief rule in the views, stacks,
// undo, session zero, and the secrecy property for a change nobody in the party saw.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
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
afterAll(() => {
  for (const d of made) cleanup(d);
});
const codeOf = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  return r.json?.ok
    ? "OK"
    : (r.json?.error as { code: string } | undefined)?.code;
};
const sheet = async (dir: string, who: string) =>
  (
    (await bardoIn(dir, "scene", "--as", who, "--json")).json as unknown as {
      data: { sheet: { facts: Record<string, unknown> } };
    }
  ).data.sheet.facts;

describe("bardo set", () => {
  it("whoever is there sees the change: it shows in their sheet and history; undo takes it back", async () => {
    const dir = example();
    const r = await bardoIn(dir, "set", "wren", "mood=tired", "--json");
    expect(r.json).toMatchObject({
      ok: true,
      command: "set",
      data: {
        partySaw: true,
        factChanges: [
          { factKey: "mood", factBefore: null, factAfter: "tired" },
        ],
      },
    });
    expect((await sheet(dir, "wren")).mood).toBe("tired");
    expect((await bardoIn(dir, "history", "--as", "tamsin")).stdout).toMatch(
      /Wren: mood unset to "tired"/,
    );
    await bardoIn(dir, "undo");
    expect((await sheet(dir, "wren")).mood).toBeUndefined();
  });

  it("--gm teaches nobody: the sheet keeps the old value until the character is told (learn --secret)", async () => {
    const dir = example();
    await bardoIn(dir, "set", "wren", "wits=2", "role=spy", "--gm");
    expect(await sheet(dir, "wren")).toMatchObject({ role: "scout" });
    const gm = (
      (await bardoIn(dir, "scene", "--gm", "--as", "wren", "--json"))
        .json as unknown as {
        data: { sheet: { facts: Record<string, unknown> } };
      }
    ).data.sheet.facts;
    expect(gm.role).toBe("spy");
    expect(
      await codeOf(
        dir,
        "learn",
        "wren",
        "Wren is a spy now.",
        "--secret",
        "wren:role",
      ),
    ).toBe("OK");
    expect((await sheet(dir, "wren")).role).toBe("spy");
  });

  it("--secret, --reveal and --unset; secret rules as add has them", async () => {
    const dir = example();
    expect(
      await codeOf(
        dir,
        "set",
        "hollis",
        "vow=to keep the bell silent",
        "--secret",
      ),
    ).toBe("OK");
    expect(await codeOf(dir, "set", "hollis", "vow=x", "--secret")).toBe(
      "BAD_INPUT",
    );
    const reveal = await bardoIn(
      dir,
      "set",
      "hollis",
      "--reveal",
      "vow",
      "--json",
    );
    expect(reveal.json).toMatchObject({
      ok: true,
      data: { partySaw: true, factChanges: [{ factKey: "vow" }] },
    });
    expect(readFileSync(join(dir, "npcs/hollis.md"), "utf8")).toMatch(
      /facts:\n(.*\n)*\s+vow: "to keep the bell silent"/,
    );
    expect(await codeOf(dir, "set", "hollis", "--unset", "vow")).toBe("OK");
    expect(await codeOf(dir, "set", "hollis")).toBe("USAGE");
  });
});

describe("bardo set --reveal", () => {
  it("those who see a secret revealed learn it; a reveal nobody saw keeps it hidden", async () => {
    const seen = example();
    await bardoIn(seen, "set", "hooded-pilgrim", "--reveal", "carries");
    await bardoIn(seen, "record", "Wren eyes the cellar key.");
    expect((await bardoIn(seen, "history")).stdout).toMatch(
      /Wren eyes the cellar key\./,
    );
    const unseen = example();
    await bardoIn(
      unseen,
      "set",
      "hooded-pilgrim",
      "--reveal",
      "carries",
      "--gm",
    );
    await bardoIn(unseen, "record", "Wren eyes the cellar key.");
    const h = (await bardoIn(unseen, "history")).stdout;
    expect(h).not.toMatch(/cellar key/);
    expect(h).toMatch(/Wren eyes \[hidden\]/);
  });
});

describe("bardo give", () => {
  it("splits a stack, shows quantities in sheets, and undo takes the split back", async () => {
    const dir = example();
    await bardoIn(dir, "add", "thing", "Torch", "--at", "wren");
    const torch = join(dir, "things/torch.md");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(
      torch,
      readFileSync(torch, "utf8").replace(
        "at: wren\n",
        "at: wren\nquantity: 3\n",
      ),
    );
    await bardoIn(dir, "check", "--accept");
    const before = snapshot(dir);
    const r = await bardoIn(
      dir,
      "give",
      "torch",
      "--to",
      "tamsin",
      "--count",
      "2",
      "--json",
    );
    expect(r.json).toMatchObject({
      ok: true,
      data: {
        giveCount: 2,
        splitFrom: { id: "torch" },
        thing: { id: "torch-2" },
      },
    });
    expect((await bardoIn(dir, "scene", "--as", "tamsin")).stdout).toMatch(
      /Carrying: 2 × Torch \[torch-2\]/,
    );
    expect((await bardoIn(dir, "scene", "--as", "wren")).stdout).toMatch(
      /Carrying: 1 × Torch|Carrying: Torch/,
    );
    expect((await bardoIn(dir, "history")).stdout).toMatch(
      /2 × Torch went to Tamsin/,
    );
    await bardoIn(dir, "undo");
    expect(snapshot(dir)).toEqual(before);
    expect(existsSync(join(dir, "things/torch-2.md"))).toBe(false);
  });

  it("refuses a giver and receiver apart unless forced, and move still refuses things", async () => {
    const dir = example();
    expect(await codeOf(dir, "give", "brass-key", "--to", "wren")).toBe(
      "NOT_TOGETHER",
    );
    expect(
      await codeOf(
        dir,
        "give",
        "brass-key",
        "--to",
        "wren",
        "--force",
        "--reason",
        "found",
      ),
    ).toBe("OK");
    expect(await codeOf(dir, "move", "brass-key", "--to", "square")).not.toBe(
      "OK",
    );
    const ev = lines(join(dir, ".bardo/events.jsonl")).at(-1);
    expect(ev).toMatchObject({ command: "give", data: { forced: true } });
  });
});

describe("session zero", () => {
  it("lets set and give run only as character creation", async () => {
    const root = tempDir();
    made.push(root);
    const dir = join(root, "camp");
    await bardoIn(dir, "init", dir, "--name", "Zero");
    await bardoIn(dir, "add", "place", "Yard");
    await bardoIn(dir, "add", "character", "Ash", "--at", "yard");
    await bardoIn(dir, "add", "npc", "Mara", "--at", "yard");
    await bardoIn(dir, "add", "thing", "Rope", "--at", "yard");
    await bardoIn(dir, "add", "thing", "Bell", "--at", "mara");
    expect(await codeOf(dir, "set", "ash", "class=ranger")).toBe("OK");
    expect(await codeOf(dir, "set", "mara", "mood=sly")).toBe("SETUP_PENDING");
    expect(await codeOf(dir, "set", "yard", "lit=true")).toBe("SETUP_PENDING");
    expect(await codeOf(dir, "give", "rope", "--to", "ash")).toBe("OK");
    expect(await codeOf(dir, "give", "bell", "--to", "yard")).toBe(
      "SETUP_PENDING",
    );
    expect(
      await codeOf(
        dir,
        "give",
        "bell",
        "--to",
        "ash",
        "--force",
        "--reason",
        "x",
      ),
    ).toBe("SETUP_PENDING");
  });
});

describe("a change no party member saw never shows its new value (property)", () => {
  // Unwitnessed: --gm on anyone, or a place, NPC or thing where no party member is.
  const targets = [
    ["wren", true],
    ["tamsin", true],
    ["hollis", true],
    ["hooded-pilgrim", true],
    ["lantern-inn", true],
    ["square", false],
    ["ford", false],
    ["old-mill", false],
    ["brass-key", false],
  ] as const;
  const views: readonly (readonly string[])[] = [
    ["scene"],
    ["scene", "--as", "wren"],
    ["scene", "--as", "tamsin"],
    ["history", "-n", "500"],
    ["history", "-n", "500", "--as", "wren"],
    ["history", "-n", "500", "--as", "tamsin"],
    ["world"],
    ["check"],
    ["set", "nobody-here", "x=1"],
    ["give", "nothing-here", "--to", "wren"],
    ["quest", "list"],
  ];
  it("in scene, history, world, check, errors, the set itself, text and --json", async () => {
    const dir = example();
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...targets),
        fc.stringMatching(/^[a-z]{6}$/),
        fc.constantFrom("mood", "role", "wits", "fresh"),
        fc.boolean(),
        async ([id, needsGm], word, key, secret) => {
          const token = `zq${word}`;
          const args = [
            "set",
            id,
            `${key}=${token}`,
            ...(needsGm ? ["--gm"] : []),
            ...(secret ? ["--secret"] : []),
          ];
          const outs: string[] = [];
          for (const json of [false, true]) {
            const r = await bardoIn(dir, ...args, ...(json ? ["--json"] : []));
            outs.push(r.stdout + r.stderr);
            if (r.code === 0)
              for (const v of views)
                for (const j of [false, true]) {
                  const o = await bardoIn(dir, ...v, ...(j ? ["--json"] : []));
                  outs.push(o.stdout + o.stderr);
                }
            if (r.code === 0) await bardoIn(dir, "undo");
          }
          const leaked = outs.filter((o) => o.includes(token));
          expect(leaked).toEqual([]);
        },
      ),
      { numRuns: 12 },
    );
  }, 240_000);
});
