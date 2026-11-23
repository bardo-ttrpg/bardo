// bardo set and bardo give end to end: who sees a change, the belief rule in the views, stacks,
// undo, session zero, and the secrecy property for a change nobody in the party saw.
import { existsSync, readdirSync, readFileSync } from "node:fs";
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
        thing: { id: "torch-2" },
      },
    });
    expect((await bardoIn(dir, "scene", "--as", "tamsin")).stdout).toMatch(
      /Carrying: 2 × Torch \[torch-2\]/,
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
    expect(existsSync(join(dir, "things/torch-2.md"))).toBe(false);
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

describe("no unseen value reaches a player view across a sequence of changes (property)", () => {
  // Every step leaves its effect in place: sets seen and unseen, --gm, learn and undo, mixed.
  type Step =
    | { readonly op: "set"; readonly target: string; readonly gm: boolean }
    | { readonly op: "learn"; readonly who: string; readonly target: string }
    | { readonly op: "undo" };
  const party = ["wren", "tamsin"] as const;
  // The party is at the Lantern Inn; nobody is at the mill, where the brass key lies.
  const seenAt: Readonly<Record<string, boolean>> = {
    wren: true,
    hollis: true,
    "old-mill": false,
    "brass-key": false,
  };
  const step: fc.Arbitrary<Step> = fc.oneof(
    {
      arbitrary: fc.record({
        op: fc.constant("set" as const),
        target: fc.constantFrom(...Object.keys(seenAt)),
        gm: fc.boolean(),
      }),
      weight: 4,
    },
    fc.record({
      op: fc.constant("learn" as const),
      who: fc.constantFrom(...party),
      target: fc.constantFrom(...Object.keys(seenAt)),
    }),
    fc.constant({ op: "undo" as const }),
  );
  const views = (who: string | null) =>
    who === null
      ? [["scene"], ["history", "-n", "500"]]
      : [
          ["scene", "--as", who],
          ["history", "-n", "500", "--as", who],
        ];
  it("checks every player and character view after every step", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(step, { minLength: 3, maxLength: 7 }),
        fc.stringMatching(/^[a-z]{5}$/),
        fc.boolean(),
        async (steps, word, json) => {
          const dir = example();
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
      { numRuns: 10 },
    );
  }, 600_000);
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
      );
  it("conserves the total, never reuses an id, and undo restores every file byte for byte", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 9 }),
        fc.array(step, { minLength: 2, maxLength: 7 }),
        async (total, steps) => {
          const dir = example();
          await bardoIn(
            dir,
            "add",
            "thing",
            "Torch",
            "--at",
            "wren",
            "--quantity",
            String(total),
          );
          const start = snapshot(dir);
          const snaps: ReturnType<typeof snapshot>[] = [];
          for (const s of steps) {
            if (s.op === "undo") {
              if (snaps.length === 0) continue;
              await bardoIn(dir, "undo");
              expect(snapshot(dir)).toEqual(snaps.pop());
            } else {
              const all = torches(dir);
              const t = all[s.pick % all.length];
              if (!t) throw new Error("no torch");
              const count = Math.max(1, Math.ceil(s.part * t.quantity));
              const before = snapshot(dir);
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
              if (r.json?.ok) snaps.push(before);
              else expect(snapshot(dir)).toEqual(before);
            }
            const now = torches(dir);
            expect(now.reduce((n, t) => n + t.quantity, 0)).toBe(total);
            expect(new Set(now.map((t) => t.id)).size).toBe(now.length);
            expect(now.every((t) => t.quantity >= 1)).toBe(true);
          }
          while (snaps.length) {
            await bardoIn(dir, "undo");
            expect(snapshot(dir)).toEqual(snaps.pop());
          }
          expect(snapshot(dir)).toEqual(start);
          cleanup(join(dir, ".."));
        },
      ),
      { numRuns: 15 },
    );
  }, 300_000);
});
