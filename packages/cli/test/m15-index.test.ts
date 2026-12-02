// M15 part 1: the entity index in .bardo/index/ is derived from the entity files and never their
// truth. A view read through it equals the view read from a full scan of the files, whatever
// commands and hand edits came before; a file whose stamp is the one its entry recorded is not
// read at all.
import { execFileSync } from "node:child_process";
import fs, {
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { plan, sha256Hex } from "@bardo/core";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { openStore } from "../src/store.ts";
import {
  bardoBin,
  bardoIn,
  cleanup,
  copyExample,
  hasBin,
  tempDir,
} from "./helpers.ts";

const made: string[] = [];
const campaign = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
const env = { ...process.env };
beforeAll(() => {
  process.env.BARDO_TESTING = "1";
  process.env.BARDO_INDEX_SETTLE_MS = "30";
});
afterAll(() => {
  process.env = env;
  for (const d of made) cleanup(d);
});
const settle = () => new Promise((r) => setTimeout(r, 45));

const INDEX = ".bardo/index";
const VIEWS = [
  ["scene", "--gm", "--json"],
  ["scene", "--json"],
  ["scene", "--as", "wren", "--json"],
  ["brief", "--gm", "--json"],
] as const;

/** Every view, read through the index and from a copy whose index is gone (a full scan). */
const viewsAgree = async (dir: string, label: string) => {
  const scan = join(tempDir("bardo-scan-"), "campaign");
  made.push(join(scan, ".."));
  cpSync(dir, scan, { recursive: true });
  rmSync(join(scan, INDEX), { recursive: true, force: true });
  for (const v of VIEWS) {
    const a = await bardoIn(dir, ...v);
    const b = await bardoIn(scan, ...v);
    expect(a.stdout, `${label}: ${v.join(" ")}`).toBe(b.stdout);
  }
  cleanup(join(scan, ".."));
};

const edit = (dir: string, rel: string, f: (t: string) => string) => {
  const p = join(dir, rel);
  if (!existsSync(p)) return;
  writeFileSync(p, f(readFileSync(p, "utf8")));
};
/** A same-size edit whose modification time is then put back: only ctime tells it happened. */
const sneaky = (dir: string, rel: string, from: string, to: string) => {
  const p = join(dir, rel);
  if (!existsSync(p)) return;
  const t = readFileSync(p, "utf8");
  if (!t.includes(from) || from.length !== to.length) return;
  // touch -r keeps the times to the nanosecond, as a careful tool would
  const ref = join(tempDir("bardo-ref-"), "ref");
  made.push(join(ref, ".."));
  writeFileSync(ref, "");
  execFileSync("touch", ["-r", p, ref]);
  writeFileSync(p, t.replace(from, to));
  execFileSync("touch", ["-r", ref, p]);
  return true;
};
const shards = (dir: string) => {
  try {
    return readdirSync(join(dir, INDEX)).map((n) => `${INDEX}/${n}`);
  } catch {
    return [];
  }
};

type Step = (dir: string, n: number) => Promise<unknown> | undefined;
const COMMANDS: Record<string, Step> = {
  record: (d) => bardoIn(d, "record", "The bell tolls", "--at", "lantern-inn"),
  move: (d, n) =>
    bardoIn(d, "move", "hollis", "--to", n % 2 ? "square" : "lantern-inn"),
  set: (d, n) => bardoIn(d, "set", "hollis", `mood="m${n}"`),
  advance: (d) => bardoIn(d, "time", "advance", "10m"),
  undo: (d) => bardoIn(d, "undo"),
  add: (d, n) =>
    bardoIn(
      d,
      "add",
      "npc",
      `Guest ${n}`,
      "--id",
      `guest-${n}`,
      "--at",
      "square",
    ),
  give: (d, n) =>
    bardoIn(d, "give", "brass-key", "--to", n % 2 ? "wren" : "old-mill"),
};
const EDITS: Record<string, Step> = {
  body: (d) =>
    void edit(d, "npcs/hollis.md", (t) =>
      t.includes("round")
        ? t.replace("round", "lean")
        : t.replace("lean", "round"),
    ),
  header: (d, n) =>
    void edit(d, "npcs/hollis.md", (t) =>
      t.replace(/^at: .*$/m, `at: ${n % 2 ? "square" : "lantern-inn"}`),
    ),
  sameSize: (d) =>
    void (
      sneaky(d, "places/lantern-inn.md", "warm", "cold") ||
      sneaky(d, "places/lantern-inn.md", "cold", "warm")
    ),
  sneakyHeader: (d) =>
    void (
      sneaky(d, "things/brass-key.md", "at: old-mill", "at: ford    ") ||
      sneaky(d, "things/brass-key.md", "at: ford    ", "at: old-mill")
    ),
  newFile: (d, n) =>
    void writeFileSync(
      join(d, `npcs/hand-${n}.md`),
      `---\nbardo: npc\nid: hand-${n}\nname: "Hand ${n}"\nat: lantern-inn\n---\nA face.\n`,
    ),
  removeFile: (d) => {
    const hand = readdirSync(join(d, "npcs")).find((x) =>
      x.startsWith("hand-"),
    );
    if (hand) unlinkSync(join(d, "npcs", hand));
    return undefined;
  },
  damageShard: (d) => {
    const s = shards(d)[0];
    if (s)
      writeFileSync(
        join(d, s),
        `${readFileSync(join(d, s), "utf8").slice(0, 40)}x`,
      );
    return undefined;
  },
  dropIndex: (d) =>
    void rmSync(join(d, INDEX), { recursive: true, force: true }),
};

describe("the entity index", () => {
  it("property: views read through the index equal views read from a full scan, after any commands and hand edits", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.oneof(
            fc
              .constantFrom(...Object.keys(COMMANDS))
              .map((k) => ["c", k] as const),
            fc
              .constantFrom(...Object.keys(EDITS))
              .map((k) => ["e", k] as const),
          ),
          { minLength: 3, maxLength: 9 },
        ),
        async (steps) => {
          const dir = campaign();
          await bardoIn(dir, "record", "start", "--at", "lantern-inn");
          for (const [i, [kind, name]] of steps.entries()) {
            await settle();
            const f = (kind === "c" ? COMMANDS : EDITS)[name];
            await f?.(dir, i);
            await viewsAgree(dir, `${i} ${kind} ${name}`);
          }
        },
      ),
      { numRuns: 8 },
    );
  }, 600_000);

  it("a settled campaign: a view reads only the entity files whose text it shows", async () => {
    const dir = campaign();
    await settle();
    await bardoIn(dir, "record", "settled", "--at", "lantern-inn");
    expect(shards(dir).length).toBeGreaterThan(0);
    await settle();
    await bardoIn(dir, "time", "advance", "1m");
    const opened = await readsDuring(dir, () => bardoIn(dir, "scene", "--gm"));
    // far off: the mill, the ford and the key that lies at the mill
    for (const far of [
      "places/old-mill.md",
      "places/ford.md",
      "things/brass-key.md",
    ])
      expect(opened(far), far).toBe(0);
    // here: the inn's own text is shown
    expect(opened("places/lantern-inn.md")).toBeGreaterThan(0);
  });

  it("a same-size hand edit that keeps the file's times is still read: the change time tells", async () => {
    const dir = campaign();
    await settle();
    await bardoIn(dir, "record", "one", "--at", "lantern-inn");
    await settle();
    await bardoIn(dir, "time", "advance", "1m");
    expect(
      shards(dir).some((s) =>
        readFileSync(join(dir, s), "utf8").includes(
          '"path":"npcs/hollis.md","hash"',
        ),
      ),
    ).toBe(true);
    const before = (await bardoIn(dir, "scene", "--gm")).stdout;
    expect(before).toMatch(/Hollis/);
    expect(
      sneaky(dir, "npcs/hollis.md", "at: lantern-inn", "at: square     "),
    ).toBe(true);
    expect((await bardoIn(dir, "scene", "--gm")).stdout).not.toMatch(/Hollis/);
    await viewsAgree(dir, "sneaky");
  });

  it("a damaged or missing index is rebuilt by the next command that changes the campaign", async () => {
    const dir = campaign();
    await bardoIn(dir, "record", "one", "--at", "lantern-inn");
    const before = Object.fromEntries(
      shards(dir).map((s) => [s, readFileSync(join(dir, s), "utf8")]),
    );
    const s = shards(dir)[0] ?? "";
    writeFileSync(join(dir, s), "garbage");
    const scene = (await bardoIn(dir, "scene", "--gm")).stdout;
    rmSync(join(dir, INDEX), { recursive: true });
    expect((await bardoIn(dir, "scene", "--gm")).stdout).toBe(scene);
    // read-only views never write it
    expect(shards(dir)).toEqual([]);
    await bardoIn(dir, "time", "advance", "1m");
    expect(shards(dir).sort()).toEqual(Object.keys(before).sort());
    const check = await bardoIn(dir, "check", "--gm", "--json");
    expect(check.json?.ok, check.stdout).toBe(true);
  });

  it("a hand edit made while a command decides is STALE, though the index trusted the file's stamp", async () => {
    const dir = campaign();
    await settle();
    await bardoIn(dir, "record", "one", "--at", "lantern-inn");
    await settle();
    await bardoIn(dir, "time", "advance", "1m");
    await settle();
    const { openStore } = await import("../src/store.ts");
    const NodeServices = await import("@effect/platform-node/NodeServices");
    const { Effect } = await import("effect");
    const { plan } = await import("@bardo/core");
    const r = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* openStore(dir, { settleMs: 30 });
        yield* store.entities;
        edit(dir, "npcs/hollis.md", (t) => t.replace("round", "lean"));
        return yield* Effect.result(
          store.commit(() =>
            plan({
              command: "record",
              summary: "x",
              data: { text: "x", gm: true, place: null, witnesses: [] },
              output: null,
            }),
          ),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    );
    expect(r._tag).toBe("Failure");
    expect(JSON.stringify(r)).toContain("STALE");
  });
});

describe("review m15 round 1", () => {
  const storeOf = (dir: string, settleMs: number) =>
    openStore(dir, { settleMs });
  const run = async <A>(e: Effect.Effect<A, unknown, unknown>) =>
    Effect.runPromise(
      e.pipe(Effect.provide(NodeServices.layer)) as Effect.Effect<
        A,
        unknown,
        never
      >,
    );
  const gmRecord = () =>
    plan({
      command: "record",
      summary: "x",
      data: { text: "x", gm: true, place: null, witnesses: [] },
      output: null,
    });
  const entryOf = (dir: string, rel: string) => {
    for (const s of shards(dir)) {
      const text = readFileSync(join(dir, s), "utf8");
      const body = JSON.parse(text.slice(text.indexOf("\n") + 1)) as {
        path: string;
        hash: string;
        stamp: unknown;
        header: { at: string | null } | null;
      }[];
      const e = body.find((x) => x.path === rel);
      if (e) return e;
    }
    return null;
  };

  it("P1-1: a hand edit while the command decides under the lock never leaves an entry pairing the new stamp with the old text", async () => {
    const dir = campaign();
    await settle();
    const r = await run(
      Effect.gen(function* () {
        const store = yield* storeOf(dir, 30);
        yield* store.entities;
        return yield* store.commit(() =>
          Effect.gen(function* () {
            edit(dir, "npcs/hollis.md", (t) =>
              t.replace("at: lantern-inn", "at: square"),
            );
            // a slow decision: the edit settles before the commit's sight pass reads the file
            yield* Effect.sleep("80 millis");
            return gmRecord();
          }),
        );
      }),
    );
    expect(r.seq).toBeGreaterThan(0);
    const text = readFileSync(join(dir, "npcs/hollis.md"), "utf8");
    const e = entryOf(dir, "npcs/hollis.md");
    expect(e?.hash).toBe(sha256Hex(text));
    expect(e?.header?.at).toBe("square");
    await settle();
    await bardoIn(dir, "time", "advance", "1m");
    await viewsAgree(dir, "after the edit under the lock");
    // nobody who is not there learns what is said at the inn
    await bardoIn(
      dir,
      "record",
      "Wren whispers the password.",
      "--at",
      "lantern-inn",
    );
    expect(existsSync(join(dir, "knowledge/hollis.md"))).toBe(false);
  });

  it("P3-3: an entity file whose stamp has not settled is compared by its text under the lock", async () => {
    const dir = campaign();
    await bardoIn(dir, "record", "one", "--at", "lantern-inn");
    // Written again now, so its stamp is new: the index cannot hold it, however slowly the
    // record above ran (a ford already settled then is in the index and would be trusted).
    edit(dir, "places/ford.md", (t) => t);
    const opened = await readsDuring(dir, () =>
      run(
        Effect.gen(function* () {
          const store = yield* storeOf(dir, 1e12);
          yield* store.entities;
          return yield* store.commit(() => gmRecord());
        }),
      ),
    );
    // read before the lock, under it (STALE) and in the sight pass: never trusted by stamp
    expect(opened("places/ford.md")).toBeGreaterThanOrEqual(3);
  });
});

/** How often a command opened each path under `dir` to read it. */
const open = fs.openSync;
const reopen = (f: typeof open) => {
  fs.openSync = f;
  syncBuiltinESMExports();
};
afterEach(() => reopen(open));
const readsDuring = async (dir: string, f: () => Promise<unknown>) => {
  const counts = new Map<string, number>();
  reopen(((p: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode) => {
    const at = String(p);
    if (
      typeof flags === "number" &&
      (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR)) === 0 &&
      at.startsWith(`${dir}/`)
    ) {
      const rel = at.slice(dir.length + 1);
      counts.set(rel, (counts.get(rel) ?? 0) + 1);
    }
    return open(p, flags as fs.OpenMode, mode);
  }) as typeof open);
  try {
    await f();
  } finally {
    reopen(open);
  }
  return (rel: string) => counts.get(rel) ?? 0;
};

describe.skipIf(!hasBin())(
  "a command stopped while it writes the index",
  () => {
    for (const step of ["files", "index", "state"])
      it(`stopped after ${step}: the next command finishes it, and views equal a full scan`, async () => {
        const dir = campaign();
        const testing = { BARDO_TESTING: "1", BARDO_INDEX_SETTLE_MS: "0" };
        expect(
          bardoBin(dir, ["record", "one", "--at", "lantern-inn"], testing).code,
        ).toBe(0);
        const r = bardoBin(dir, ["move", "hollis", "--to", "square"], {
          ...testing,
          BARDO_TEST_FAULT: step,
        });
        expect(r.code, r.stdout + r.stderr).toBe(86);
        expect(existsSync(join(dir, ".bardo/pending.json"))).toBe(true);
        await viewsAgree(dir, `pending after ${step}`);
        expect(bardoBin(dir, ["time", "advance", "1m"], testing).code).toBe(0);
        expect(existsSync(join(dir, ".bardo/pending.json"))).toBe(false);
        await viewsAgree(dir, `recovered after ${step}`);
        expect(readFileSync(join(dir, "npcs/hollis.md"), "utf8")).toMatch(
          /^at: square$/m,
        );
        expect(bardoBin(dir, ["scene", "--gm"]).stdout).not.toMatch(/Hollis/);
      }, 60_000);
  },
);
