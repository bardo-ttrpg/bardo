// Regressions for the store's commit path, found by the independent M1 review: lost updates,
// a stolen lock, untrusted journal paths and hand edits made after a crash.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type CommitContext,
  decideAdd,
  type Plan,
  parseUndoBlob,
  plan,
  sha256Hex,
} from "@bardo/core";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, PlatformError } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import { openStore, type StoreOptions } from "../src/store.ts";
import {
  bardoIn,
  cleanup,
  copyExample,
  lines,
  snapshot,
  tempDir,
} from "./helpers.ts";

const made: string[] = [];
const campaign = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});

const run = <A, E>(e: Effect.Effect<A, E, never>) => Effect.runPromise(e);
const node = <A, E, R>(e: Effect.Effect<A, E, R>) =>
  e.pipe(Effect.provide(NodeServices.layer)) as Effect.Effect<A, E, never>;

/** What `bardo add npc` does, up to the commit, with the store the caller opened. */
const addNpc = (dir: string, id: string, text: string, opts?: StoreOptions) =>
  Effect.gen(function* () {
    const store = yield* openStore(dir, opts);
    const config = yield* store.config;
    const { map, paths } = yield* store.entities;
    return {
      store,
      commit: store.commit((ctx) =>
        decideAdd(
          { kind: "npc", name: id, id, text },
          { config, entities: map, paths },
          ctx,
        ),
      ),
    };
  });

const rollPlan = (ctx: CommitContext, reason: string): Plan =>
  plan({
    command: "roll",
    summary: reason,
    rolls: [
      {
        id: `r-${ctx.seq}`,
        expr: "1d6",
        who: null,
        reason,
        check: null,
        terms: [
          {
            kind: "dice",
            sign: 1,
            notation: "1d6",
            dice: [3],
            kept: [0],
            value: 3,
          },
        ],
        total: 3,
      },
    ],
    output: null,
  });

const stateOf = (dir: string) =>
  JSON.parse(readFileSync(join(dir, ".bardo/state.json"), "utf8"));

describe("lost updates (review item 1)", () => {
  it("two adds of the same id, loaded before either commits: the second is STALE", async () => {
    const dir = campaign();
    const result = await run(
      node(
        Effect.gen(function* () {
          const a = yield* addNpc(dir, "bram", "Bram, the first.");
          const b = yield* addNpc(dir, "bram", "Bram, the second.");
          yield* a.commit;
          return yield* b.commit.pipe(Effect.flip);
        }),
      ),
    );
    expect(result).toMatchObject({ code: "STALE" });
    expect(readFileSync(join(dir, "npcs/bram.md"), "utf8")).toContain(
      "the first",
    );
    expect(lines(join(dir, ".bardo/events.jsonl"))).toHaveLength(1);
  });

  it("an entity added under another file name meanwhile makes add STALE", async () => {
    const dir = campaign();
    const result = await run(
      node(
        Effect.gen(function* () {
          const b = yield* addNpc(dir, "bram", "Bram.");
          // a hand-made file with the same id appears while add runs
          writeFileSync(
            join(dir, "npcs/innkeeper.md"),
            '---\nbardo: npc\nid: bram\nname: "Bram"\n---\n',
          );
          return yield* b.commit.pipe(Effect.flip);
        }),
      ),
    );
    expect(result).toMatchObject({ code: "STALE" });
    expect(existsSync(join(dir, "npcs/bram.md"))).toBe(false);
  });
});

describe("a paused writer keeps its lock (review r2 item 1)", () => {
  // Writer A pauses after a commit step, and its lock looks ancient. A live process's lock is
  // never taken over, so writer B times out and A finishes its commit untouched.
  for (const step of ["journal", "undo", "files", "state", "events", "dice"])
    it(`while A pauses at "${step}", B times out and A commits`, async () => {
      const dir = campaign();
      let b: unknown = null;
      const pauseAndTry = (s: string) =>
        s !== step || b !== null
          ? Effect.void
          : Effect.gen(function* () {
              const lock = join(dir, ".bardo/lock");
              yield* Effect.sync(() =>
                writeFileSync(
                  lock,
                  JSON.stringify({
                    ...JSON.parse(readFileSync(lock, "utf8")),
                    ts: 0,
                  }),
                ),
              );
              const other = yield* openStore(dir, { lockWaitMs: 200 });
              b = yield* other
                .commit((ctx) => rollPlan(ctx, "B rolls"))
                .pipe(Effect.flip);
            }).pipe(Effect.orDie, Effect.provide(NodeServices.layer));
      await run(
        node(
          Effect.gen(function* () {
            const store = yield* openStore(dir, { fault: pauseAndTry });
            yield* store.commit((ctx) => rollPlan(ctx, "A rolls"));
          }),
        ),
      );
      expect(b).toMatchObject({ code: "LOCK_TIMEOUT" });
      expect(
        lines(join(dir, ".bardo/dice.jsonl")).map((d) => d.reason),
      ).toEqual(["A rolls"]);
      expect(existsSync(join(dir, ".bardo/lock"))).toBe(false);
    });
});

describe("a lock removed under a paused writer (second line of defence)", () => {
  // Writer A pauses after a commit step; its lock disappears (removed by hand, or taken over
  // from a host wrongly judged gone); writer B commits a roll. When A resumes it must notice it
  // no longer owns the lock and stop, and the logs must keep every line B wrote.
  for (const step of ["journal", "undo", "files", "state", "events", "dice"])
    it(`after A pauses at "${step}", B's roll survives and A stops with LOCK_LOST`, async () => {
      const dir = campaign();
      let paused = false;
      const pauseAndSteal = (s: string) =>
        s !== step || paused
          ? Effect.void
          : Effect.gen(function* () {
              paused = true;
              // the lock is removed...
              yield* Effect.sync(() => rmSync(join(dir, ".bardo/lock")));
              // ...and writer B commits while A sleeps
              const b = yield* openStore(dir);
              yield* b.commit((ctx) => rollPlan(ctx, "B rolls"));
            }).pipe(Effect.orDie, Effect.provide(NodeServices.layer));
      const a = await run(
        node(
          Effect.gen(function* () {
            const store = yield* openStore(dir, { fault: pauseAndSteal });
            return yield* store
              .commit((ctx) => rollPlan(ctx, "A rolls"))
              .pipe(Effect.flip);
          }),
        ),
      );
      expect(paused).toBe(true);
      expect(a).toMatchObject({ code: "LOCK_LOST" });
      const events = lines(join(dir, ".bardo/events.jsonl"));
      const dice = lines(join(dir, ".bardo/dice.jsonl"));
      // B rolled A's journal forward, then committed after it: nothing lost, nothing doubled.
      expect(events.map((e) => e.seq)).toEqual([1, 2]);
      expect(dice.map((d) => d.reason)).toEqual(["A rolls", "B rolls"]);
      expect(dice.map((d) => d.id)).toEqual(["r-1", "r-2"]);
      expect(stateOf(dir).revision).toBe(2);
    });

  it("a commit never truncates a log: seq comes from the log's tail", async () => {
    const dir = campaign();
    await run(
      node(
        Effect.gen(function* () {
          const s = yield* openStore(dir);
          yield* s.commit((ctx) => rollPlan(ctx, "one"));
          yield* s.commit((ctx) => rollPlan(ctx, "two"));
        }),
      ),
    );
    // state.json falls behind the log (an old writer reset it): the next seq still follows the
    // tail, and the existing lines stay as they were.
    writeFileSync(
      join(dir, ".bardo/state.json"),
      `${JSON.stringify({ bardo: 1, revision: 1, clock: 0 })}\n`,
    );
    const before = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8");
    await run(
      node(
        Effect.gen(function* () {
          const s = yield* openStore(dir);
          yield* s.commit((ctx) => rollPlan(ctx, "three"));
        }),
      ),
    );
    const after = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8");
    expect(after.startsWith(before)).toBe(true);
    expect(lines(join(dir, ".bardo/events.jsonl")).map((e) => e.seq)).toEqual([
      1, 2, 3,
    ]);
    expect(stateOf(dir).revision).toBe(3);
  });
});

/** Leaves a journal behind, as a crash right after writing it would. */
const crashAfterJournal = (dir: string, p: Plan) =>
  run(
    node(
      Effect.gen(function* () {
        const s = yield* openStore(dir, {
          fault: (step) =>
            step === "journal" ? Effect.die("crash") : Effect.void,
        });
        for (const c of p.changes) yield* s.read(c.path);
        yield* s.commit(() => p).pipe(Effect.exit);
      }),
    ),
  );
/** A valid npcs/hollis.md whose body is `body`. */
const hollis = (body: string) =>
  `---\nbardo: npc\nid: hollis\nname: "Hollis"\n---\n${body}`;
const recover = (dir: string) =>
  run(
    node(
      Effect.gen(function* () {
        const s = yield* openStore(dir);
        return yield* s.recover.pipe(Effect.flip);
      }),
    ),
  );

describe("journal recovery (review items 3 and 8)", () => {
  const outsideFile = () => {
    const root = tempDir("bardo-outside-");
    made.push(root);
    const f = join(root, "precious.txt");
    writeFileSync(f, "keep me\n");
    return { root, f };
  };
  const journal = (dir: string, j: unknown) =>
    writeFileSync(join(dir, ".bardo/pending.json"), JSON.stringify(j));
  const goodJournal = (dir: string) => {
    mkdirSync(join(dir, ".bardo"), { recursive: true });
    return {
      v: 2,
      seq: 1,
      writes: [],
      undo: null,
      prune: null,
      event: JSON.stringify({
        v: 1,
        seq: 1,
        id: "ev-1",
        ts: "2026-11-18T00:00:00.000Z",
        minute: 0,
        command: "record",
        summary: "x",
        data: {},
        files: [],
        rolls: [],
        undoes: null,
        undoable: true,
      }),
      dice: [],
      state: { bardo: 1, revision: 1, clock: 0 },
    };
  };

  it("refuses a journal that prunes a file outside the campaign, and changes nothing", async () => {
    const dir = campaign();
    const { f } = outsideFile();
    const rel = join("..", "..", f.split("/").slice(-2).join("/"));
    journal(dir, { ...goodJournal(dir), prune: rel });
    const before = snapshot(dir, false);
    const e = await recover(dir);
    expect(e).toMatchObject({ code: "BAD_JOURNAL" });
    expect(readFileSync(f, "utf8")).toBe("keep me\n");
    expect(snapshot(dir, false)).toEqual(before);
  });

  it("refuses journal writes outside the campaign, into .bardo/, or through a symlink", async () => {
    const dir = campaign();
    const { root, f } = outsideFile();
    symlinkSync(root, join(dir, "npcs", "elsewhere"));
    const bad = [
      [{ path: "../escape.md", content: "x", before: null }],
      [{ path: "/etc/escape.md", content: "x", before: null }],
      [{ path: ".bardo/state.json", content: "{}", before: null }],
      [{ path: "npcs/elsewhere/precious.txt", content: null, before: null }],
      [{ path: "npcs/elsewhere/new.md", content: "x", before: null }],
    ];
    for (const writes of bad) {
      journal(dir, { ...goodJournal(dir), writes });
      const e = await recover(dir);
      expect(e, JSON.stringify(writes)).toMatchObject({ code: "BAD_JOURNAL" });
    }
    const undoEscape = {
      ...goodJournal(dir),
      undo: {
        v: 1,
        seq: 1,
        files: [{ path: "../x.md", before: null, after: null }],
      },
    };
    journal(dir, undoEscape);
    expect(await recover(dir)).toMatchObject({ code: "BAD_JOURNAL" });
    journal(dir, { ...goodJournal(dir), event: "not json" });
    expect(await recover(dir)).toMatchObject({ code: "BAD_JOURNAL" });
    expect(readFileSync(f, "utf8")).toBe("keep me\n");
    expect(existsSync(join(root, "new.md"))).toBe(false);
    expect(existsSync(join(dir, ".bardo/events.jsonl"))).toBe(false);
  });

  it("refuses an undo image whose paths leave the campaign", async () => {
    const dir = campaign();
    await run(
      node(
        Effect.gen(function* () {
          const s = yield* openStore(dir);
          yield* s.commit(() =>
            plan({
              command: "record",
              summary: "x",
              changes: [{ path: "sessions/2026-01-01.md", content: "# A\n" }],
              output: null,
            }),
          );
        }),
      ),
    );
    writeFileSync(
      join(dir, ".bardo/undo/1.json"),
      JSON.stringify({
        v: 1,
        seq: 1,
        files: [
          {
            path: "../../escape.md",
            before: "pwned",
            after: null,
          },
        ],
      }),
    );
    expect(
      parseUndoBlob(readFileSync(join(dir, ".bardo/undo/1.json"), "utf8")),
    ).toBeNull();
    const u = await bardoIn(dir, "undo", "--json");
    expect(u.json).toMatchObject({
      ok: false,
      error: {
        code: "NOTHING_TO_UNDO",
        message: expect.stringMatching(/damaged/),
      },
    });
    expect(existsSync(join(dir, "..", "..", "escape.md"))).toBe(false);
    expect(readFileSync(join(dir, "sessions/2026-01-01.md"), "utf8")).toBe(
      "# A\n",
    );
  });

  it("refuses to overwrite a file edited by hand after the crash (RECOVERY_CONFLICT)", async () => {
    const dir = campaign();
    await crashAfterJournal(
      dir,
      plan({
        command: "move",
        summary: "x",
        changes: [
          { path: "npcs/hollis.md", content: hollis("Bardo's version\n") },
        ],
        output: null,
      }),
    );
    expect(existsSync(join(dir, ".bardo/pending.json"))).toBe(true);
    writeFileSync(join(dir, "npcs/hollis.md"), "The GM's later hand edit\n");
    const before = snapshot(dir, false);
    const e = await recover(dir);
    expect(e).toMatchObject({ code: "RECOVERY_CONFLICT" });
    expect(readFileSync(join(dir, "npcs/hollis.md"), "utf8")).toBe(
      "The GM's later hand edit\n",
    );
    expect(snapshot(dir, false)).toEqual(before);
  });

  it("refuses to roll a journal forward once another event took its number (RECOVERY_CONFLICT on the event log)", async () => {
    const dir = campaign();
    await crashAfterJournal(
      dir,
      plan({
        command: "record",
        summary: "x",
        changes: [{ path: "sessions/2026-01-01.md", content: "# A\n" }],
        output: null,
      }),
    );
    const pending = join(dir, ".bardo/pending.json");
    const j = JSON.parse(readFileSync(pending, "utf8")) as {
      seq: number;
      event: string;
    };
    const theirs = JSON.stringify({
      ...JSON.parse(j.event),
      id: `ev-${j.seq}-other`,
      summary: "another command got this number",
    });
    expect(theirs).not.toBe(j.event);
    const events = join(dir, ".bardo/events.jsonl");
    writeFileSync(events, `${theirs}\n`);
    const before = snapshot(dir, false);
    const e = await recover(dir);
    expect(e).toMatchObject({ code: "RECOVERY_CONFLICT" });
    expect((e as { message: string }).message).toContain(".bardo/events.jsonl");
    expect(readFileSync(events, "utf8")).toBe(`${theirs}\n`);
    expect(existsSync(pending)).toBe(true);
    expect(existsSync(join(dir, "sessions/2026-01-01.md"))).toBe(false);
    expect(snapshot(dir, false)).toEqual(before);
  });

  it("rolls a journal forward when its own event is already in the log", async () => {
    const dir = campaign();
    await crashAfterJournal(
      dir,
      plan({
        command: "record",
        summary: "x",
        changes: [{ path: "sessions/2026-01-01.md", content: "# A\n" }],
        output: null,
      }),
    );
    const j = JSON.parse(
      readFileSync(join(dir, ".bardo/pending.json"), "utf8"),
    ) as { event: string };
    writeFileSync(join(dir, ".bardo/events.jsonl"), `${j.event}\n`);
    await run(
      node(
        Effect.gen(function* () {
          const s = yield* openStore(dir);
          yield* s.recover;
        }),
      ),
    );
    expect(existsSync(join(dir, ".bardo/pending.json"))).toBe(false);
    expect(readFileSync(join(dir, "sessions/2026-01-01.md"), "utf8")).toBe(
      "# A\n",
    );
    expect(lines(join(dir, ".bardo/events.jsonl"))).toHaveLength(1);
  });

  it("rolls forward a file already written before the crash, and one not yet written", async () => {
    const dir = campaign();
    await crashAfterJournal(
      dir,
      plan({
        command: "move",
        summary: "x",
        changes: [
          { path: "npcs/hollis.md", content: hollis("new hollis\n") },
          { path: "sessions/2026-01-01.md", content: "# A\n" },
        ],
        output: null,
      }),
    );
    // the crash came after the first file was written
    writeFileSync(join(dir, "npcs/hollis.md"), hollis("new hollis\n"));
    await run(
      node(
        Effect.gen(function* () {
          const s = yield* openStore(dir);
          yield* s.recover;
        }),
      ),
    );
    expect(readFileSync(join(dir, "sessions/2026-01-01.md"), "utf8")).toBe(
      "# A\n",
    );
    const [ev] = lines(join(dir, ".bardo/events.jsonl"));
    expect(ev.files).toContainEqual({
      path: "npcs/hollis.md",
      before: expect.any(String),
      after: sha256Hex(hollis("new hollis\n")),
    });
  });
});

describe("Windows: the lock file is being deleted while another process takes it", () => {
  // On Windows, creating a file that another process has deleted while a third still holds it
  // open fails with EPERM (delete pending), not EEXIST: a moment of contention, not a fault
  // (CI run 47165258690, 8 concurrent rolls).
  // The lock is linked into place, or opened where the link is refused: both fail.
  const lockOpenFails = (times: number) =>
    Effect.provideServiceEffect(
      FileSystem.FileSystem,
      Effect.map(FileSystem.FileSystem, (real) => {
        let left = times;
        const pending = (method: string, p: string) =>
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method,
            pathOrDescriptor: p,
          });
        return {
          ...real,
          // decided at each run, as a real link or open is: a retry runs it again
          link: (from: string, to: string) =>
            Effect.suspend(() =>
              to.endsWith("lock") && left-- > 0
                ? Effect.fail(pending("link", to))
                : real.link(from, to),
            ),
          open: (p: string, o?: Parameters<FileSystem.FileSystem["open"]>[1]) =>
            Effect.suspend(() =>
              o?.flag === "wx" && p.endsWith("lock") && left-- > 0
                ? Effect.fail(pending("open", p))
                : real.open(p, o),
            ),
        };
      }),
    );
  const roll = (dir: string, times: number) =>
    run(
      node(
        Effect.gen(function* () {
          const store = yield* openStore(dir);
          return yield* store.commit((ctx) => rollPlan(ctx, "waits"));
        }).pipe(lockOpenFails(times), Effect.result),
      ),
    );

  it("waits and takes the lock once the file is gone", async () => {
    const dir = campaign();
    const r = await roll(dir, 3);
    expect(r._tag, JSON.stringify(r).slice(0, 600)).toBe("Success");
    expect(lines(join(dir, ".bardo/events.jsonl")).at(-1)).toMatchObject({
      command: "roll",
      summary: "waits",
    });
    expect(existsSync(join(dir, ".bardo/lock"))).toBe(false);
  });

  it("still fails, as before, when the folder truly cannot be written", async () => {
    const dir = campaign();
    const before = snapshot(dir);
    const r = await roll(dir, Number.POSITIVE_INFINITY);
    expect(r._tag).toBe("Failure");
    expect(JSON.stringify(r)).toContain("INTERNAL");
    expect(snapshot(dir)).toEqual(before);
  });
});
