// Pins what learn, condition, rules approve and world seed do when there is nothing to do: the
// answer, that nothing is written (no event, no undo target, no pending.json), and that the
// lock is free afterwards. They hold before and after commit learned to answer "nothing to do".
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample, lines, snapshot } from "./helpers.ts";

const made: string[] = [];
const campaign = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});

type Json = {
  ok: boolean;
  command?: string;
  revision?: number;
  data?: Record<string, unknown>;
  warnings?: { code: string }[];
  error?: { code: string };
};
const json = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  return { code: r.code, json: r.json as Json, stdout: r.stdout };
};
const text = (dir: string, ...args: string[]) => bardoIn(dir, ...args);

const events = (dir: string) => lines(join(dir, ".bardo/events.jsonl"));
const noLeftovers = (dir: string) => {
  expect(existsSync(join(dir, ".bardo/pending.json"))).toBe(false);
  expect(existsSync(join(dir, ".bardo/lock"))).toBe(false);
};

describe("learn: a fact the holder already has", () => {
  const setup = async () => {
    const dir = campaign();
    expect(
      (await json(dir, "learn", "wren", "The well is poisoned.")).json.ok,
    ).toBe(true);
    return dir;
  };

  it("answers the same in text and json, exits 0, writes nothing", async () => {
    const dir = await setup();
    const before = snapshot(dir, false);
    const n = events(dir).length;
    const t = await text(dir, "learn", "wren", "The well is poisoned.");
    expect(t.code).toBe(0);
    expect(t.stdout).toContain("Nothing new: they already know this.");
    const j = await json(dir, "learn", "wren", "The well is poisoned.");
    expect(j.code).toBe(0);
    expect(j.json.ok).toBe(true);
    expect(j.json.command).toBe("learn");
    expect(j.json.revision).toBe(n);
    expect(j.json.data).toMatchObject({ event: null, who: "wren" });
    expect(j.json.warnings?.map((w) => w.code)).toEqual(["ALREADY_KNOWN"]);
    expect(snapshot(dir, false)).toEqual(before);
    expect(events(dir)).toHaveLength(n);
    noLeftovers(dir);
  });

  it("leaves no undo target: undo takes back the earlier learn", async () => {
    const dir = await setup();
    await json(dir, "learn", "wren", "The well is poisoned.");
    const u = await json(dir, "undo");
    expect(u.json.ok).toBe(true);
    expect(u.json.data).toMatchObject({ undid: 1 });
  });

  it("frees the lock: the next command commits", async () => {
    const dir = await setup();
    await json(dir, "learn", "wren", "The well is poisoned.");
    expect((await json(dir, "learn", "wren", "Another thing.")).json.ok).toBe(
      true,
    );
  });
});

describe("condition: already so", () => {
  const setup = async () => {
    const dir = campaign();
    expect((await json(dir, "condition", "wren", "add", "prone")).json.ok).toBe(
      true,
    );
    return dir;
  };

  it("add of a condition held, and remove of one not held: same answer, writes nothing", async () => {
    const dir = await setup();
    const before = snapshot(dir, false);
    const n = events(dir).length;
    const t = await text(dir, "condition", "wren", "add", "prone");
    expect(t.code).toBe(0);
    expect(t.stdout).toMatch(/Nothing changed: .* already has prone\./);
    const t2 = await text(dir, "condition", "wren", "remove", "frightened");
    expect(t2.code).toBe(0);
    expect(t2.stdout).toMatch(/Nothing changed: .* does not have frightened\./);
    const j = await json(dir, "condition", "wren", "add", "prone");
    expect(j.code).toBe(0);
    expect(j.json.ok).toBe(true);
    expect(j.json.command).toBe("condition");
    expect(j.json.revision).toBe(n);
    expect(j.json.data).toMatchObject({
      condition: "prone",
      conditions: ["prone"],
      id: "wren",
    });
    expect(j.json.warnings).toEqual([]);
    expect(snapshot(dir, false)).toEqual(before);
    expect(events(dir)).toHaveLength(n);
    noLeftovers(dir);
  });

  it("leaves no undo target, and frees the lock", async () => {
    const dir = await setup();
    await json(dir, "condition", "wren", "add", "prone");
    expect(
      (await json(dir, "condition", "wren", "add", "stunned")).json.ok,
    ).toBe(true);
    expect((await json(dir, "undo")).json.data).toMatchObject({ undid: 2 });
    expect((await json(dir, "undo")).json.data).toMatchObject({ undid: 1 });
  });
});

describe("rules approve: already approved", () => {
  const setup = async () => {
    const dir = campaign();
    await json(
      dir,
      "rules",
      "add",
      "climb",
      "--roll",
      "2d6",
      "--band",
      "7+:up,-6:down",
    );
    expect((await json(dir, "rules", "approve", "climb")).json.ok).toBe(true);
    return dir;
  };

  it("answers the same in text and json, exits 0, writes nothing", async () => {
    const dir = await setup();
    const before = snapshot(dir, false);
    const n = events(dir).length;
    const t = await text(dir, "rules", "approve", "climb");
    expect(t.code).toBe(0);
    expect(t.stdout).toContain("climb is already approved as it stands.");
    const j = await json(dir, "rules", "approve", "climb");
    expect(j.code).toBe(0);
    expect(j.json.ok).toBe(true);
    expect(j.json.command).toBe("rules");
    expect(j.json.revision).toBe(n);
    expect(j.json.data).toMatchObject({ roll: "2d6" });
    expect(snapshot(dir, false)).toEqual(before);
    expect(events(dir)).toHaveLength(n);
    noLeftovers(dir);
  });

  it("leaves no undo target, and frees the lock", async () => {
    const dir = await setup();
    await json(dir, "rules", "approve", "climb");
    expect((await json(dir, "condition", "wren", "add", "prone")).json.ok).toBe(
      true,
    );
    await json(dir, "undo");
    // The undo before this one took back the condition; the next takes back the approval.
    const u = await json(dir, "undo");
    expect(u.json.ok).toBe(true);
    expect(u.json.data).toMatchObject({ undid: 2 });
  });
});

describe("world seed: the world already holds everything", () => {
  const SEED = "00".repeat(16);
  const setup = async () => {
    const dir = campaign();
    const r = await json(dir, "world", "seed", "--seed", SEED);
    expect(r.json.ok).toBe(true);
    return dir;
  };

  it("answers the same in text and json, exits 0, writes nothing", async () => {
    const dir = await setup();
    const before = snapshot(dir, false);
    const n = events(dir).length;
    const t = await text(dir, "world", "seed", "--seed", SEED);
    expect(t.code).toBe(0);
    expect(t.stdout).toContain(
      "Nothing to fill: the world already holds everything this seed makes.",
    );
    const j = await json(dir, "world", "seed", "--seed", SEED);
    expect(j.code).toBe(0);
    expect(j.json.ok).toBe(true);
    expect(j.json.command).toBe("world");
    expect(j.json.revision).toBe(n);
    expect(j.json.data).toMatchObject({ files: 0 });
    expect(snapshot(dir, false)).toEqual(before);
    expect(events(dir)).toHaveLength(n);
    noLeftovers(dir);
  });

  it("leaves no undo target, and frees the lock", async () => {
    const dir = await setup();
    await json(dir, "world", "seed", "--seed", SEED);
    expect((await json(dir, "condition", "wren", "add", "prone")).json.ok).toBe(
      true,
    );
    expect((await json(dir, "undo")).json.ok).toBe(true);
    const u = await json(dir, "undo");
    expect(u.json.data).toMatchObject({ undid: 1 });
    expect(readFileSync(join(dir, "bardo.json"), "utf8")).toBeTruthy();
  });
});

const NOOP_OR_REFUSAL: [string[], string, number][] = [
  [["condition", "wren", "remove", "prone"], "Nothing changed", 0],
  [["condition", "zed", "add", "prone"], "UNKNOWN_ENTITY", 2],
  [["rules", "approve", "climb"], "already approved", 0],
  [["rules", "approve", "nope"], "UNKNOWN_CHECK", 2],
  [["learn", "zed", "A fact."], "UNKNOWN_ENTITY", 2],
];

describe("a noop or refusal touches nothing and needs no lock", () => {
  it("leaves no .bardo folder in a fresh campaign", async () => {
    for (const [args, , code] of NOOP_OR_REFUSAL.filter(
      ([a]) => a[2] !== "climb",
    )) {
      const dir = campaign();
      expect((await text(dir, ...args)).code, args.join(" ")).toBe(code);
      expect(existsSync(join(dir, ".bardo")), args.join(" ")).toBe(false);
    }
  });

  it("answers the same when .bardo cannot be written", async () => {
    if (process.getuid?.() === 0) return;
    for (const [args, word, code] of NOOP_OR_REFUSAL) {
      const dir = campaign();
      await json(dir, "rules", "add", "climb", "--roll", "2d6");
      await json(dir, "rules", "approve", "climb");
      chmodSync(join(dir, ".bardo"), 0o555);
      try {
        const r = await text(dir, ...args);
        expect(r.code).toBe(code);
        expect(r.stdout + r.stderr).toContain(word);
      } finally {
        chmodSync(join(dir, ".bardo"), 0o755);
      }
    }
  });

  it("a refusal is not turned into BAD_CAMPAIGN by an unreadable state.json", async () => {
    const dir = campaign();
    await json(dir, "record", "Something happened.");
    writeFileSync(join(dir, ".bardo/state.json"), "{nope");
    const r = await json(dir, "condition", "zed", "add", "prone");
    expect(r.code).toBe(2);
    expect(r.json.error?.code).toBe("UNKNOWN_ENTITY");
  });
});
