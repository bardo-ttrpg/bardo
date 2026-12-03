// bardo set and bardo give end to end: who sees a change, the belief rule in the views, stacks,
// undo, session zero, and the secrecy property for a change nobody in the party saw.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEntityFile } from "@bardo/core";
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
import { SLOW } from "./slow.ts";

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

/** The newest part Bardo made of `base` (madeId: `<base>-e<event>`, review m13 P2-2). */
const newest = (dir: string, base: string) => {
  const ids = readdirSync(join(dir, "things"))
    .map((f) => new RegExp(`^(${base}-e(\\d+))\\.md$`).exec(f))
    .filter((m): m is RegExpExecArray => m !== null)
    .sort((a, b) => Number(b[2]) - Number(a[2]));
  return ids[0]?.[1] ?? `${base}-e?`;
};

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
      /Wren: mood set to "tired"/,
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
    // review m7 P3-2: the GM view says its sheet is the truth, and what the character believes
    const gmText = (await bardoIn(dir, "scene", "--gm", "--as", "wren")).stdout;
    expect(gmText).toMatch(
      /GM information: the true sheet, and what they know/,
    );
    expect(gmText).toMatch(/They believe: role="scout"/);
    expect(
      (
        (await bardoIn(dir, "scene", "--gm", "--as", "wren", "--json"))
          .json as unknown as { data: { sheet: { sheetBelief: unknown } } }
      ).data.sheet.sheetBelief,
    ).toEqual({ role: "scout" });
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
        thing: { id: expect.stringMatching(/^torch-e\d+$/) },
      },
    });
    expect((await bardoIn(dir, "scene", "--as", "tamsin")).stdout).toMatch(
      /Carrying: 2 × Torch \[torch-e\d+\]/,
    );
    // a compound key, so no plain word becomes one a secret cannot hide (review m7 P3-17)
    expect(
      (
        (await bardoIn(dir, "scene", "--as", "tamsin", "--json"))
          .json as unknown as {
          data: { sheet: { carrying: { stackSize?: number }[] } };
        }
      ).data.sheet.carrying[0]?.stackSize,
    ).toBe(2);
    expect((await bardoIn(dir, "scene", "--as", "wren")).stdout).toMatch(
      /Carrying: 1 × Torch|Carrying: Torch/,
    );
    expect((await bardoIn(dir, "history")).stdout).toMatch(
      /2 × Torch went to Tamsin/,
    );
    await bardoIn(dir, "undo");
    expect(snapshot(dir)).toEqual(before);
    expect(
      readdirSync(join(dir, "things")).some((f) => /^torch-e/.test(f)),
    ).toBe(false);
  });

  it("a part split off keeps what anyone knew of the stack: its name and its secrets (review m7 P3-12)", async () => {
    const dir = example();
    const add = await bardoIn(
      dir,
      "add",
      "thing",
      "Crown of Vos",
      "--shown-as",
      "a dull circlet",
      "--at",
      "wren",
      "--quantity",
      "3",
      "--secret",
      "curse=whispering madness",
      "--json",
    );
    const id = (add.json?.data as { id: string } | undefined)?.id ?? "";
    await bardoIn(
      dir,
      "learn",
      "wren",
      "It is the Crown of Vos.",
      "--name",
      id,
    );
    await bardoIn(
      dir,
      "learn",
      "wren",
      "It whispers.",
      "--secret",
      `${id}:curse`,
    );
    const before = (await bardoIn(dir, "scene", "--as", "wren")).stdout;
    expect(before).toMatch(/Crown of Vos/);
    const r = await bardoIn(
      dir,
      "give",
      id,
      "--to",
      "tamsin",
      "--count",
      "1",
      "--json",
    );
    const part =
      (r.json?.data as { thing: { id: string } } | undefined)?.thing.id ?? "";
    expect(part).not.toBe(id);
    expect(r.stdout + JSON.stringify(r.json)).not.toMatch(/a dull circlet/);
    const h = (await bardoIn(dir, "history", "-n", "1")).stdout;
    expect(h).toMatch(/1 × Crown of Vos went to Tamsin/);
    // Tamsin was never told: her own view still shows what she sees
    expect((await bardoIn(dir, "scene", "--as", "tamsin")).stdout).toMatch(
      /Carrying: a dull circlet/,
    );
    const k = readFileSync(join(dir, "knowledge/wren.md"), "utf8");
    expect(k).toContain(`${part}#curse`);
    await bardoIn(dir, "undo");
    expect(readFileSync(join(dir, "knowledge/wren.md"), "utf8")).not.toContain(
      part,
    );
  });

  it.each([
    ["a split", [["dull-circlet", "tamsin", "1"]]],
    [
      "a split of a split (review m7-fixes-2 P2-1)",
      [
        ["dull-circlet", "tamsin", "3"],
        ["@", "hollis", "2"],
      ],
    ],
    [
      "a split of a split of a split",
      [
        ["dull-circlet", "tamsin", "3"],
        ["@", "hollis", "2"],
        ["@", "lantern-inn", "1"],
      ],
    ],
  ] satisfies [string, [string, string, string][]][])(
    "undoing %s gives back the views of before it: the stack's learned name and secrets (review m7-fixes P2-1)",
    async (_, gives) => {
      const dir = example();
      await bardoIn(
        dir,
        "add",
        "thing",
        "Crown of Vos",
        "--shown-as",
        "Dull Circlet",
        "--at",
        "wren",
        "--quantity",
        "4",
        "--secret",
        "power=zqdominion",
      );
      await bardoIn(
        dir,
        "learn",
        "wren",
        "It is the Crown.",
        "--name",
        "dull-circlet",
      );
      await bardoIn(
        dir,
        "learn",
        "wren",
        "It rules.",
        "--secret",
        "dull-circlet:power",
      );
      await bardoIn(
        dir,
        "record",
        "Wren feels the Crown of Vos hum: zqdominion.",
      );
      const views = [
        ["scene", "--as", "wren"],
        ["scene", "--as", "tamsin"],
        ["scene"],
        ["history", "-n", "500", "--as", "wren"],
        ["history", "-n", "500"],
      ];
      const look = async () => {
        const out: string[] = [];
        for (const v of views)
          for (const j of [false, true])
            out.push(
              (
                await bardoIn(dir, ...v, ...(j ? ["--json"] : []))
              ).stdout.replace(/"revision":\d+,/, ""),
            );
        return out;
      };
      const before = await look();
      expect(before[0]).toMatch(/4 × Crown of Vos/);
      expect(before[6]).toMatch(/Crown of Vos hum: zqdominion/);
      for (const [from, to, count] of gives) {
        // "@": the part the give before it made
        const id = from === "@" ? newest(dir, "dull-circlet") : from;
        const r = await bardoIn(
          dir,
          "give",
          id,
          "--to",
          to,
          "--count",
          count,
          "--force",
          "--reason",
          "test",
          "--json",
        );
        expect(r.json?.ok).toBe(true);
      }
      for (const _ of gives) await bardoIn(dir, "undo");
      const after = await look();
      for (const [i, v] of before.entries()) {
        const now = after[i] ?? "";
        if (views[Math.floor(i / 2)]?.[0] === "scene") expect(now).toBe(v);
        // history gains the undone give and the undo; every earlier line reads as it did
        else if (i % 2 === 1) {
          type H = { data: { events: { seq: number; summary: string }[] } };
          const was = (JSON.parse(v) as H).data.events;
          const is = new Map(
            (JSON.parse(now) as H).data.events.map((e) => [e.seq, e.summary]),
          );
          expect(was.length).toBeGreaterThan(0);
          for (const e of was) expect(is.get(e.seq)).toBe(e.summary);
        } else {
          const lines = v.split("\n").filter((l) => /^\s*\d+ /.test(l));
          expect(lines.length).toBeGreaterThan(0);
          for (const line of lines) expect(now).toContain(line);
        }
      }
      expect(after[0]).toMatch(/4 × Crown of Vos/);
      expect(after[6]).toMatch(/Crown of Vos hum: zqdominion/);
    },
  );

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

describe("a part joins a stack only when its viewers believe them alike (review m7-fixes-2 P3-1)", () => {
  const give = async (dir: string, id: string) => {
    const r = await bardoIn(
      dir,
      "give",
      id,
      "--to",
      "tamsin",
      "--count",
      "1",
      "--json",
    );
    expect(r.json?.ok).toBe(true);
    return (r.json as unknown as { data: { joinedStack: boolean } }).data
      .joinedStack;
  };
  it("not when the party believes a fact of the two differs, though the truths match", async () => {
    const dir = example();
    await bardoIn(
      dir,
      "add",
      "thing",
      "Rope",
      "--at",
      "wren",
      "--quantity",
      "4",
    );
    await bardoIn(dir, "set", "rope", "color=red");
    expect(await give(dir, "rope")).toBe(false);
    await bardoIn(dir, "set", newest(dir, "rope"), "color=zqblue");
    await bardoIn(dir, "set", "rope", "color=zqblue", "--gm");
    expect(await give(dir, "rope")).toBe(false);
    // once they believe the two alike, they join
    await bardoIn(dir, "set", "rope", "color=zqblue");
    await bardoIn(dir, "give", newest(dir, "rope"), "--to", "wren");
    expect(await give(dir, "rope")).toBe(true);
  });
  it("not when a viewer knows the true name of only one", async () => {
    const dir = example();
    await bardoIn(
      dir,
      "add",
      "thing",
      "Torch",
      "--shown-as",
      "a plain stick",
      "--id",
      "stick",
      "--at",
      "wren",
      "--quantity",
      "4",
    );
    expect(await give(dir, "stick")).toBe(false);
    await bardoIn(
      dir,
      "learn",
      "wren",
      "A torch.",
      "--name",
      newest(dir, "stick"),
    );
    expect(await give(dir, "stick")).toBe(false);
    await bardoIn(dir, "give", newest(dir, "stick"), "--to", "wren");
    await bardoIn(dir, "learn", "wren", "A torch.", "--name", "stick");
    expect(await give(dir, "stick")).toBe(true);
  });
  it("not when a viewer knows the secret of only one", async () => {
    const dir = example();
    await bardoIn(
      dir,
      "add",
      "thing",
      "Crown",
      "--at",
      "wren",
      "--quantity",
      "4",
      "--secret",
      "power=zqdominion",
    );
    expect(await give(dir, "crown")).toBe(false);
    await bardoIn(
      dir,
      "learn",
      "wren",
      "It rules.",
      "--secret",
      `${newest(dir, "crown")}:power`,
    );
    expect(await give(dir, "crown")).toBe(false);
    await bardoIn(dir, "give", newest(dir, "crown"), "--to", "wren");
    await bardoIn(dir, "learn", "wren", "It rules.", "--secret", "crown:power");
    expect(await give(dir, "crown")).toBe(true);
  });
  it(
    "whether it joins tells the party nothing they do not believe already (property)",
    async () => {
      type Step = {
        readonly stack: "rope" | "rope-2";
        readonly color: string;
        readonly gm: boolean;
      };
      await fc.assert(
        fc.asyncProperty(
          fc.array(
            fc.record({
              stack: fc.constantFrom("rope" as const, "rope-2" as const),
              color: fc.constantFrom("red", "zqblue"),
              gm: fc.boolean(),
            }),
            { maxLength: 5 },
          ),
          async (steps: Step[]) => {
            const dir = example();
            await bardoIn(
              dir,
              "add",
              "thing",
              "Rope",
              "--at",
              "wren",
              "--quantity",
              "4",
            );
            expect(await give(dir, "rope")).toBe(false);
            const part = newest(dir, "rope");
            // what is true of each stack, and what the party (there for every open set) believes
            const truth: Record<string, string | null> = {
              rope: null,
              "rope-2": null,
            };
            const belief: Record<string, string | null> = {
              rope: null,
              "rope-2": null,
            };
            for (const s of steps) {
              await bardoIn(
                dir,
                "set",
                s.stack === "rope" ? "rope" : part,
                `color=${s.color}`,
                ...(s.gm ? ["--gm"] : []),
              );
              truth[s.stack] = s.color;
              if (!s.gm) belief[s.stack] = s.color;
            }
            const joined = await give(dir, "rope");
            // a join shows only that the truths match: never when the party believes them unlike,
            // whatever the truth, so no hidden value follows from it
            if (belief.rope !== belief["rope-2"]) expect(joined).toBe(false);
            else expect(joined).toBe(truth.rope === truth["rope-2"]);
            cleanup(join(dir, ".."));
          },
        ),
        {
          numRuns: 25,
          examples: [
            [
              [
                { stack: "rope", color: "red", gm: false },
                { stack: "rope-2", color: "zqblue", gm: false },
                { stack: "rope", color: "zqblue", gm: true },
              ],
            ],
          ],
        },
      );
    },
    300_000 * SLOW,
  );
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
    await bardoIn(dir, "add", "thing", "Ring");
    expect(await codeOf(dir, "set", "ash", "class=ranger")).toBe("OK");
    expect(await codeOf(dir, "set", "mara", "mood=sly")).toBe("SETUP_PENDING");
    expect(await codeOf(dir, "set", "yard", "lit=true")).toBe("SETUP_PENDING");
    expect(await codeOf(dir, "give", "rope", "--to", "ash")).toBe("OK");
    // lying nowhere: not a starting thing to give (review m7-fixes P3-E); add it --at ash
    expect(await codeOf(dir, "give", "ring", "--to", "ash")).toBe(
      "SETUP_PENDING",
    );
    // an NPC's thing is not a starting thing (review m7 P2-1)
    expect(await codeOf(dir, "give", "bell", "--to", "ash")).toBe(
      "SETUP_PENDING",
    );
    expect(await codeOf(dir, "add", "character", "Bo", "--at", "yard")).toBe(
      "OK",
    );
    expect(await codeOf(dir, "give", "rope", "--to", "bo")).toBe("OK");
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
  it(
    "in scene, history, world, check, errors, the set itself, text and --json",
    async () => {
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
              const r = await bardoIn(
                dir,
                ...args,
                ...(json ? ["--json"] : []),
              );
              outs.push(r.stdout + r.stderr);
              if (r.code === 0)
                for (const v of views)
                  for (const j of [false, true]) {
                    const o = await bardoIn(
                      dir,
                      ...v,
                      ...(j ? ["--json"] : []),
                    );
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
    },
    240_000 * SLOW,
  );
});

describe("a later witnessed change shows the value its viewers believed, never the file's truth", () => {
  const token = "zqplotting";
  it("after a --gm set, in the set's output, history (text, --json, --as) and its undo", async () => {
    const dir = example();
    await bardoIn(dir, "set", "hollis", "mood=calm");
    await bardoIn(dir, "set", "hollis", `mood=${token}`, "--gm");
    const outs: string[] = [];
    for (const json of [false, true]) {
      const r = await bardoIn(
        dir,
        "set",
        "hollis",
        json ? "mood=happy" : "mood=glad",
        ...(json ? ["--json"] : []),
      );
      outs.push(r.stdout + r.stderr);
    }
    expect(outs[0]).toMatch(/mood "calm" -> "glad"/);
    for (const v of [
      ["history"],
      ["history", "--json"],
      ["history", "--as", "wren"],
      ["history", "--as", "tamsin", "--json"],
    ]) {
      const o = await bardoIn(dir, ...v);
      outs.push(o.stdout + o.stderr);
    }
    expect(outs[2]).toMatch(/Hollis: mood "calm" to "glad"/);
    expect(outs[2]).toMatch(/Hollis: mood "glad" to "happy"/);
    await bardoIn(dir, "undo");
    const u = await bardoIn(dir, "undo");
    outs.push(u.stdout + u.stderr);
    expect(u.stdout).toMatch(/mood "calm" to "glad"/);
    expect(outs.filter((o) => o.includes(token))).toEqual([]);
    const gm = (await bardoIn(dir, "history", "--gm")).stdout;
    expect(gm).toContain(token);
  });

  it("on a part split off a stack, after a --gm set of the stack (review m7-fixes P1-1)", async () => {
    const dir = example();
    await bardoIn(
      dir,
      "add",
      "thing",
      "Rope",
      "--at",
      "wren",
      "--quantity",
      "4",
    );
    await bardoIn(dir, "set", "rope", "color=red");
    await bardoIn(dir, "set", "rope", `color=${token}`, "--gm");
    const g = await bardoIn(
      dir,
      "give",
      "rope",
      "--to",
      "tamsin",
      "--count",
      "1",
    );
    expect(g.stdout).toMatch(/as rope-e\d+/);
    const r = await bardoIn(dir, "set", newest(dir, "rope"), "color=white");
    expect(r.stdout).toMatch(/color "red" -> "white"/);
    const outs = [r.stdout + r.stderr];
    for (const v of [
      ["history"],
      ["history", "--json"],
      ["history", "--as", "tamsin", "--json"],
      ["scene", "--as", "tamsin", "--json"],
    ])
      outs.push((await bardoIn(dir, ...v)).stdout);
    expect(outs[1]).toMatch(/Rope: color "red" to "white"/);
    const u = await bardoIn(dir, "undo");
    outs.push(u.stdout + u.stderr);
    expect(u.stdout).toMatch(/color "red" to "white"/);
    expect(outs.filter((o) => o.includes(token))).toEqual([]);
  });

  it("after a change made where no party member was", async () => {
    const dir = example();
    const fiat = ["--force", "--reason", "test"];
    await bardoIn(dir, "set", "old-mill", "state=quiet");
    await bardoIn(dir, "move", "wren", "--to", "old-mill", ...fiat);
    await bardoIn(dir, "set", "old-mill", "state=dusty");
    await bardoIn(dir, "move", "wren", "--to", "lantern-inn", ...fiat);
    await bardoIn(dir, "set", "old-mill", `state=${token}`);
    await bardoIn(dir, "move", "wren", "--to", "old-mill", ...fiat);
    const r = await bardoIn(dir, "set", "old-mill", "state=burning");
    expect(r.stdout).toMatch(/state "dusty" -> "burning"/);
    const outs = [r.stdout];
    for (const v of [["history"], ["history", "--as", "wren", "--json"]])
      outs.push((await bardoIn(dir, ...v)).stdout);
    expect(outs.filter((o) => o.includes(token))).toEqual([]);
  });
});

describe("a witnessed set never shows that a hidden change happened (review m7-fixes P3-A)", () => {
  const token = "zqplotting";
  const partyHistory = async (dir: string) =>
    (await bardoIn(dir, "history", "-n", "500")).stdout;
  it("a set back to what the party believes reads as one that changes nothing", async () => {
    const dir = example();
    await bardoIn(dir, "set", "hollis", "mood=calm");
    const noop = await bardoIn(dir, "set", "hollis", "mood=calm");
    const before = await partyHistory(dir);
    await bardoIn(dir, "set", "hollis", `mood=${token}`, "--gm");
    const r = await bardoIn(dir, "set", "hollis", "mood=calm");
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(noop.stdout);
    expect(r.stdout).toBe(
      "Unchanged as far as the party knows: nothing they see of Hollis changed. It may still have changed the truth: bardo history --gm shows it (never to the player).\n",
    );
    const json = await bardoIn(dir, "set", "hollis", "mood=calm", "--json");
    expect(json.json?.data).toMatchObject({ partySaw: true, factChanges: [] });
    expect(await partyHistory(dir)).toBe(before);
    expect((await bardoIn(dir, "history", "--gm")).stdout).toMatch(
      new RegExp(`mood "${token}" to "calm"`),
    );
  });

  it("unsetting a fact the party never knew of shows nothing; unsetting one they believe, after a hidden unset, shows it", async () => {
    const dir = example();
    const fiat = ["--force", "--reason", "test"];
    await bardoIn(dir, "set", "old-mill", `state=${token}`);
    await bardoIn(dir, "move", "wren", "tamsin", "--to", "old-mill", ...fiat);
    const before = await partyHistory(dir);
    const r = await bardoIn(dir, "set", "old-mill", "--unset", "state");
    expect(r.code).toBe(0);
    expect(r.stdout).not.toMatch(/unset|state/);
    expect(await partyHistory(dir)).toBe(before);

    await bardoIn(dir, "set", "old-mill", "mood=calm");
    await bardoIn(dir, "set", "old-mill", "--unset", "mood", "--gm");
    const u = await bardoIn(dir, "set", "old-mill", "--unset", "mood");
    expect(u.code).toBe(0);
    expect(u.stdout).toMatch(/mood unset \(was "calm"\)/);
    expect(await partyHistory(dir)).toMatch(
      /Old Mill: mood unset \(was "calm"\)/,
    );
  });

  it("a seen unset of a fact the party does not know reads exactly as one of a fact that does not exist (review m7-fixes-2 P3-3)", async () => {
    const dir = example();
    const fiat = ["--force", "--reason", "test"];
    await bardoIn(dir, "set", "old-mill", `state=${token}`);
    await bardoIn(dir, "set", "old-mill", "--secret", `ward=${token}x`);
    await bardoIn(dir, "set", "old-mill", "mood=calm");
    await bardoIn(dir, "set", "old-mill", "--unset", "mood", "--gm");
    // made where no party member was, the GM's typo is still an error there
    expect(await codeOf(dir, "set", "old-mill", "--unset", "nothing")).toBe(
      "USAGE",
    );
    await bardoIn(dir, "move", "wren", "tamsin", "--to", "old-mill", ...fiat);
    const reply = async (key: string) => {
      const text = await bardoIn(dir, "set", "old-mill", "--unset", key);
      const json = await bardoIn(
        dir,
        "set",
        "old-mill",
        "--unset",
        key,
        "--json",
      );
      return [
        text.code,
        text.stdout,
        json.stdout.replace(/"revision":\d+,/, ""),
      ];
    };
    const nothing = await reply("nothing");
    expect(nothing[0]).toBe(0);
    expect(nothing[1]).toBe(
      "Unchanged as far as the party knows: nothing they see of The Old Mill changed. It may still have changed the truth: bardo history --gm shows it (never to the player).\n",
    );
    const before = await partyHistory(dir);
    // a fact only the truth has, a secret they never learned, one a --gm unset took away
    for (const key of ["state", "ward", "mood"])
      expect(await reply(key)).toEqual(nothing);
    expect(await partyHistory(dir)).toBe(before);
    const gm = (await bardoIn(dir, "history", "--gm", "-n", "500")).stdout;
    expect(gm).toMatch(/Old Mill: state unset/);
    expect(readFileSync(join(dir, "places/old-mill.md"), "utf8")).not.toMatch(
      /state:|ward:/,
    );
  });

  it("a set to the value a --gm set made shows it to the witnesses, from what they believed", async () => {
    const dir = example();
    await bardoIn(dir, "set", "hollis", "mood=calm");
    await bardoIn(dir, "set", "hollis", `mood=${token}`, "--gm");
    const r = await bardoIn(dir, "set", "hollis", `mood=${token}`);
    expect(r.stdout).toMatch(new RegExp(`mood "calm" -> "${token}"`));
    expect(await partyHistory(dir)).toMatch(
      new RegExp(`Hollis: mood "calm" to "${token}"`),
    );
    expect((await bardoIn(dir, "history", "--gm")).stdout).toMatch(
      new RegExp(`Hollis: mood is "${token}"`),
    );
    const next = await bardoIn(dir, "set", "hollis", "mood=glad");
    expect(next.stdout).toMatch(new RegExp(`mood "${token}" -> "glad"`));
  });
});

describe("an old history line keeps its wording after a later undo (review m7-fixes P3-D)", () => {
  it("each set shows as its viewers saw it at the time", async () => {
    const dir = example();
    await bardoIn(dir, "set", "hollis", "mood=calm");
    await bardoIn(dir, "set", "hollis", "mood=zqplotting", "--gm");
    await bardoIn(dir, "set", "hollis", "mood=happy");
    await bardoIn(dir, "set", "hollis", "mood=sad");
    const line = /Hollis: mood "happy" to "sad"/;
    expect((await bardoIn(dir, "history")).stdout).toMatch(line);
    const u1 = await bardoIn(dir, "undo");
    expect(u1.stdout).toMatch(/mood "happy" to "sad"/);
    await bardoIn(dir, "undo");
    const h = (await bardoIn(dir, "history", "-n", "500")).stdout;
    expect(h).toMatch(/Hollis: mood "happy" to "sad" \[undone\]/);
    expect(h).toMatch(/Undid event \d+: Hollis: mood "happy" to "sad"/);
    expect(h).not.toMatch(/"calm" to "sad"/);
    expect(
      (await bardoIn(dir, "history", "-n", "500", "--as", "wren")).stdout,
    ).toMatch(/Hollis: mood "happy" to "sad"/);
  });
});

describe("a set keeps the beliefs of the party alone (review m7-fixes-2 P3-2)", () => {
  // what the set events of a crowded place weigh: 8 long facts of Hollis set three times
  const setsAmong = async (guests: number) => {
    const dir = example();
    for (let i = 0; i < guests; i++)
      await bardoIn(dir, "add", "npc", `Guest ${i}`, "--at", "lantern-inn");
    for (const round of ["a", "b", "c"])
      await bardoIn(
        dir,
        "set",
        "hollis",
        ...Array.from(
          { length: 8 },
          (_, k) => `f${k}=${round.repeat(200)}${k}`,
        ),
      );
    const sets = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
      .split("\n")
      .filter((l) => l.includes('"command":"set"'));
    const holders = new Set(
      sets.flatMap((l) =>
        (
          JSON.parse(l) as {
            data: { changes: { believed?: { by: object } }[] };
          }
        ).data.changes.flatMap((c) => Object.keys(c.believed?.by ?? {})),
      ),
    );
    // what each viewer perceived is kept apart (ADR 0007): it names the crowd by id alone
    const parsed = sets.map((l) => JSON.parse(l) as { sights?: unknown });
    const sightBytes = parsed
      .map((e) => JSON.stringify(e.sights ?? null).length)
      .reduce((a, b) => a + b, 0);
    const bytes = parsed
      .map(({ sights: _, ...rest }) => JSON.stringify(rest).length)
      .reduce((a, b) => a + b, 0);
    return { bytes, sightBytes, holders };
  };
  it("never an NPC's, so a crowd does not grow the log by its size", async () => {
    const alone = await setsAmong(0);
    const crowd = await setsAmong(20);
    expect([...crowd.holders].sort()).toEqual(["tamsin", "wren"]);
    // only the witness lists grow: 20 more ids in each of the three events
    expect(crowd.bytes - alone.bytes).toBeLessThan(3 * 20 * 16);
    // and the sights of the three events, for the party and both characters, by their ids alone
    expect(crowd.sightBytes - alone.sightBytes).toBeLessThan(3 * 3 * 20 * 40);
  });
});

describe("no unseen value reaches a player view across a sequence of changes (property)", () => {
  // Every step leaves its effect in place: sets seen and unseen, --gm, learn, give --count
  // (a split, or a part joining a stack: review m7-fixes P1-1) and undo, mixed.
  type Step =
    | { readonly op: "set"; readonly target: string; readonly gm: boolean }
    | { readonly op: "learn"; readonly who: string; readonly target: string }
    | { readonly op: "give"; readonly stack: string; readonly to: string }
    | { readonly op: "undo" };
  const party = ["wren", "tamsin"] as const;
  // The party is at the Lantern Inn, with Wren's six ropes (and the parts split off them);
  // nobody is at the mill, where the brass key lies.
  const stacks = ["rope", "rope-2", "rope-3"];
  const seenAt: Readonly<Record<string, boolean>> = {
    wren: true,
    hollis: true,
    "old-mill": false,
    "brass-key": false,
    ...Object.fromEntries(stacks.map((s) => [s, true])),
  };
  const stepOver = (targets: readonly string[]): fc.Arbitrary<Step> =>
    fc.oneof(
      {
        arbitrary: fc.record({
          op: fc.constant("set" as const),
          target: fc.constantFrom(...targets),
          gm: fc.boolean(),
        }),
        weight: 4,
      },
      fc.record({
        op: fc.constant("learn" as const),
        who: fc.constantFrom(...party),
        target: fc.constantFrom(...targets),
      }),
      {
        arbitrary: fc.record({
          op: fc.constant("give" as const),
          stack: fc.constantFrom(...stacks),
          to: fc.constantFrom("tamsin", "hollis", "wren"),
        }),
        weight: 2,
      },
      fc.constant({ op: "undo" as const }),
    );
  const views = (who: string | null) =>
    who === null
      ? [["scene"], ["history", "-n", "500"]]
      : [
          ["scene", "--as", who],
          ["history", "-n", "500", "--as", who],
        ];
  const sequence = (
    steps: fc.Arbitrary<Step[]>,
    numRuns: number,
    examples: Step[][] = [],
  ) =>
    fc.assert(
      fc.asyncProperty(
        steps,
        fc.stringMatching(/^[a-z]{5}$/),
        fc.boolean(),
        async (steps, word, json) => {
          const dir = example();
          await bardoIn(
            dir,
            "add",
            "thing",
            "Rope",
            "--at",
            "wren",
            "--quantity",
            "6",
          );
          // what each party member knows of the values we set; a token known to nobody is unseen
          const known = new Map<string, Set<string>>(
            party.map((p) => [p, new Set<string>()]),
          );
          const value = new Map<string, string>();
          // the events we made, newest last, with what they set (to restore `value` on undo)
          const made: { target: string; prior: string | undefined }[] = [];
          const tokens: string[] = [];
          const leaks: string[] = [];
          const unseenBy = (who: readonly string[]) =>
            tokens.filter((t) => who.every((p) => !known.get(p)?.has(t)));
          const check = (out: string, who: readonly string[], what: string) => {
            for (const t of unseenBy(who))
              if (out.includes(t)) leaks.push(`${what}: ${t}`);
          };
          for (const [i, s] of steps.entries()) {
            const flag = json ? ["--json"] : [];
            let out = "";
            if (s.op === "set") {
              const t = `zq${word}${"abcdefgh"[i]}`;
              tokens.push(t);
              const r = await bardoIn(
                dir,
                "set",
                s.target,
                `mood=${t}`,
                ...(s.gm ? ["--gm"] : []),
                ...flag,
              );
              out = r.stdout + r.stderr;
              if (r.code === 0) {
                made.push({ target: s.target, prior: value.get(s.target) });
                value.set(s.target, t);
                if (!s.gm && seenAt[s.target])
                  for (const p of party) known.get(p)?.add(t);
              }
            } else if (s.op === "learn") {
              const r = await bardoIn(
                dir,
                "learn",
                s.who,
                "They hear how it stands.",
                "--secret",
                `${s.target}:mood`,
                ...flag,
              );
              out = r.stdout + r.stderr;
              const v = value.get(s.target);
              if (r.code === 0) {
                made.push({ target: "", prior: undefined });
                if (v !== undefined) known.get(s.who)?.add(v);
              }
            } else if (s.op === "give") {
              const r = await bardoIn(
                dir,
                "give",
                s.stack,
                "--to",
                s.to,
                "--count",
                "1",
                "--json",
              );
              out = r.stdout + r.stderr;
              const d = r.json?.data as
                | {
                    thing: { id: string };
                    splitFrom: unknown;
                    joinedStack: boolean;
                  }
                | undefined;
              if (r.json?.ok && d) {
                const part =
                  d.splitFrom !== null && !d.joinedStack ? d.thing.id : "";
                const v = value.get(s.stack);
                if (part !== "" && v !== undefined) value.set(part, v);
                made.push({ target: part, prior: undefined });
              }
            } else if (made.length > 0) {
              const r = await bardoIn(dir, "undo", ...flag);
              out = r.stdout + r.stderr;
              const last = made.pop();
              if (last && last.target !== "")
                if (last.prior === undefined) value.delete(last.target);
                else value.set(last.target, last.prior);
            }
            check(out, party, `step ${i} ${s.op}`);
            for (const v of views(null))
              for (const j of [false, true]) {
                const o = await bardoIn(dir, ...v, ...(j ? ["--json"] : []));
                check(o.stdout + o.stderr, party, `${v.join(" ")} after ${i}`);
              }
            for (const p of party)
              for (const v of views(p))
                for (const j of [false, true]) {
                  const o = await bardoIn(dir, ...v, ...(j ? ["--json"] : []));
                  check(o.stdout + o.stderr, [p], `${v.join(" ")} after ${i}`);
                }
          }
          cleanup(join(dir, ".."));
          expect(leaks).toEqual([]);
        },
      ),
      { numRuns, examples: examples.map((e) => [e, "abcde", false]) },
    );
  it(
    "checks every player and character view after every step",
    async () => {
      await sequence(
        fc.array(stepOver(Object.keys(seenAt)), { minLength: 3, maxLength: 7 }),
        10,
      );
    },
    600_000 * SLOW,
  );
  it(
    "and on the stacks alone, where parts are split off, join stacks and are undone",
    async () => {
      await sequence(
        fc.array(stepOver(stacks), { minLength: 4, maxLength: 9 }),
        12,
        // review m7-fixes P1-1, too rare to count on finding at random
        [
          [
            { op: "set", target: "rope", gm: true },
            { op: "give", stack: "rope", to: "tamsin" },
            { op: "set", target: "rope-2", gm: false },
            { op: "undo" },
            { op: "undo" },
            { op: "set", target: "rope", gm: false },
          ],
        ],
      );
    },
    600_000 * SLOW,
  );
});

describe("stacks across give, split, merge and undo (property, review m7 P3-11)", () => {
  const holders = ["wren", "tamsin", "hollis", "lantern-inn"] as const;
  type Step =
    | {
        readonly op: "give";
        readonly pick: number;
        readonly to: (typeof holders)[number];
        readonly part: number;
      }
    | { readonly op: "undo" };
  const step: fc.Arbitrary<Step> = fc.oneof(
    {
      arbitrary: fc.record({
        op: fc.constant("give" as const),
        pick: fc.nat(),
        to: fc.constantFrom(...holders),
        part: fc.double({ min: 0, max: 1, noNaN: true }),
      }),
      weight: 3,
    },
    fc.constant({ op: "undo" as const }),
  );
  const torches = (dir: string) =>
    readdirSync(join(dir, "things"))
      .map((f) => parseEntityFile(readFileSync(join(dir, "things", f), "utf8")))
      .flatMap(({ header }) =>
        header && header.name === "Torch"
          ? [{ id: header.id, at: header.at, quantity: header.quantity ?? 1 }]
          : [],
      )
      .sort((a, b) => a.id.localeCompare(b.id));
  // what the party and each character see, which an undo gives back as it was (review m7-fixes P2-1)
  const views = async (dir: string) => {
    const out: string[] = [];
    for (const v of [
      ["scene"],
      ["scene", "--as", "wren"],
      ["scene", "--as", "tamsin"],
    ])
      out.push(
        (await bardoIn(dir, ...v, "--json")).stdout.replace(
          /"revision":\d+,/,
          "",
        ),
      );
    return out;
  };
  it(
    "conserves the total, never reuses an id, and undo restores every file and view",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 2, max: 9 }),
          fc.array(step, { minLength: 2, maxLength: 7 }),
          async (total, steps) => {
            const dir = example();
            // a shown-as stack whose true name Wren knows, and Tamsin does not
            await bardoIn(
              dir,
              "add",
              "thing",
              "Torch",
              "--shown-as",
              "a plain stick",
              "--id",
              "stick",
              "--at",
              "wren",
              "--quantity",
              String(total),
              "--secret",
              "flame=zqember",
            );
            await bardoIn(
              dir,
              "learn",
              "wren",
              "It is a torch.",
              "--name",
              "stick",
            );
            await bardoIn(
              dir,
              "learn",
              "wren",
              "It burns.",
              "--secret",
              "stick:flame",
            );
            await bardoIn(dir, "record", "Wren lights the Torch: zqember.");
            const start = snapshot(dir);
            const snaps: ReturnType<typeof snapshot>[] = [];
            const seen: string[][] = [];
            for (const s of steps) {
              if (s.op === "undo") {
                if (snaps.length === 0) continue;
                await bardoIn(dir, "undo");
                expect(snapshot(dir)).toEqual(snaps.pop());
                expect(await views(dir)).toEqual(seen.pop());
              } else {
                const all = torches(dir);
                const t = all[s.pick % all.length];
                if (!t) throw new Error("no torch");
                const count = Math.max(1, Math.ceil(s.part * t.quantity));
                const before = snapshot(dir);
                const looked = await views(dir);
                const r = await bardoIn(
                  dir,
                  "give",
                  t.id,
                  "--to",
                  s.to,
                  "--count",
                  String(count),
                  "--force",
                  "--reason",
                  "test",
                  "--json",
                );
                if (r.json?.ok) {
                  snaps.push(before);
                  seen.push(looked);
                } else expect(snapshot(dir)).toEqual(before);
              }
              const now = torches(dir);
              expect(now.reduce((n, t) => n + t.quantity, 0)).toBe(total);
              expect(new Set(now.map((t) => t.id)).size).toBe(now.length);
              expect(now.every((t) => t.quantity >= 1)).toBe(true);
            }
            while (snaps.length) {
              await bardoIn(dir, "undo");
              expect(snapshot(dir)).toEqual(snaps.pop());
              expect(await views(dir)).toEqual(seen.pop());
            }
            expect(snapshot(dir)).toEqual(start);
            cleanup(join(dir, ".."));
          },
        ),
        {
          numRuns: 15,
          // splits of parts, each undone in turn (review m7-fixes-2 P2-1); torches sort by id
          examples: [
            [
              4,
              [
                { op: "give", pick: 0, to: "tamsin", part: 0.75 },
                { op: "give", pick: 1, to: "hollis", part: 0.5 },
                { op: "undo" },
                { op: "undo" },
              ],
            ],
            [
              6,
              [
                { op: "give", pick: 0, to: "tamsin", part: 0.8 },
                { op: "give", pick: 1, to: "hollis", part: 0.6 },
                { op: "give", pick: 2, to: "lantern-inn", part: 0.3 },
                { op: "give", pick: 0, to: "wren", part: 0.5 },
                { op: "undo" },
                { op: "undo" },
                { op: "undo" },
              ],
            ],
          ],
        },
      );
    },
    300_000 * SLOW,
  );
});
