// The campaign store: the one place that touches campaign files. Every mutating command is
// "load, decide in core, commit", and a commit runs in this order:
//
//   1. take .bardo/lock (O_EXCL, retried for up to 5 s; a lock whose process is gone or that is
//      older than 60 s is stolen),
//   2. re-hash every file the command read; a change gives STALE,
//   3. write the journal .bardo/pending.json (atomically),
//   4. write the undo image .bardo/undo/<seq>.json,
//   5. write each file atomically (temp file, fsync, rename; rename retried on Windows EPERM),
//      and .bardo/state.json,
//   6. append .bardo/events.jsonl and .bardo/dice.jsonl (truncated first to their size before
//      this commit, so a replay never doubles a line),
//   7. remove the journal and release the lock.
//
// Steps 4 to 7 are "roll forward": a journal left by a crash is replayed by the next command,
// and every step is idempotent.
import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import {
  type CampaignConfig,
  type CommitContext,
  type DiceLine,
  ENTITY_FOLDERS,
  type Entity,
  EntityFileError,
  type EventLine,
  isRefusal,
  isSafePath,
  isValidId,
  type Knowledge,
  knowledgePath,
  LOG_VERSION,
  type ParsedLog,
  type Plan,
  parseConfig,
  parseDiceLine,
  parseEntityFile,
  parseEventLine,
  parseKnowledge,
  parseLog,
  parseUndoBlob,
  type Refusal,
  sha256Hex,
  UNDO_KEEP,
  type UndoBlob,
  undoBlobPath,
} from "@bardo/core";
import { Effect, FileSystem, Path } from "effect";
import { BardoError, bardoError, fromRefusal } from "./errors.ts";

export const LOCK_WAIT_MS = 5000;
export const LOCK_STALE_MS = 60_000;

export interface State {
  readonly bardo: 1;
  readonly revision: number;
  readonly clock: number;
  readonly [key: string]: unknown;
}

interface Journal {
  readonly v: 1;
  readonly seq: number;
  readonly writes: readonly {
    readonly path: string;
    readonly content: string | null;
  }[];
  readonly undo: UndoBlob | null;
  readonly prune: string | null;
  readonly event: string;
  readonly dice: readonly string[];
  readonly eventsSize: number;
  readonly diceSize: number;
  readonly state: State;
}

export interface StoreOptions {
  readonly lockWaitMs?: number;
  // Test seam: called after each commit step ("lock", "journal", "undo", "files", "state",
  // "events", "dice", "clear"). The CLI wires BARDO_TEST_FAULT to a hard process exit.
  readonly fault?: (step: string) => Effect.Effect<void>;
  readonly now?: () => Date;
}

const JOURNAL = ".bardo/pending.json";
const LOCK = ".bardo/lock";
const STEAL = ".bardo/lock.steal";
const STATE = ".bardo/state.json";
const EVENTS = ".bardo/events.jsonl";
const DICE = ".bardo/dice.jsonl";

const isTag = (e: unknown, ...tags: string[]) => {
  const reason = (e as { reason?: { _tag?: string } })?.reason;
  return reason?._tag !== undefined && tags.includes(reason._tag);
};

const internal = (e: unknown) =>
  e instanceof BardoError
    ? e
    : bardoError(
        "INTERNAL",
        `File system error: ${String((e as Error)?.message ?? e)}`,
      );

/** Finds the campaign root: an explicit folder, or the nearest parent holding bardo.json. */
export const locateCampaign = (explicit: string | null, cwd: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    if (explicit !== null) {
      const dir = path.resolve(cwd, explicit);
      if (
        yield* fs
          .exists(path.join(dir, "bardo.json"))
          .pipe(Effect.orElseSucceed(() => false))
      )
        return dir;
      return yield* bardoError("NO_CAMPAIGN", `No bardo.json in ${dir}.`);
    }
    let dir = path.resolve(cwd);
    for (;;) {
      if (
        yield* fs
          .exists(path.join(dir, "bardo.json"))
          .pipe(Effect.orElseSucceed(() => false))
      )
        return dir;
      const up = path.dirname(dir);
      if (up === dir) return yield* bardoError("NO_CAMPAIGN");
      dir = up;
    }
  });

export type Store = Effect.Success<ReturnType<typeof openStore>>;

export const openStore = (root: string, options: StoreOptions = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const now = options.now ?? (() => new Date());
    const fault = options.fault ?? (() => Effect.void);
    const abs = (rel: string) => path.join(root, ...rel.split("/"));
    // Every campaign file this command read, with its hash (null: it did not exist).
    const reads = new Map<string, string | null>();

    const readRaw = (rel: string) =>
      fs.readFileString(abs(rel)).pipe(
        Effect.map((t): string | null => t),
        Effect.catchIf(
          (e) => isTag(e, "NotFound"),
          () => Effect.succeed(null),
        ),
        Effect.mapError(internal),
      );

    /** Reads a campaign file and remembers its hash for the STALE check. */
    const read = (rel: string) =>
      Effect.gen(function* () {
        if (!isSafePath(rel))
          return yield* bardoError("INTERNAL", `Unsafe path ${rel}.`);
        const text = yield* readRaw(rel);
        reads.set(rel, text === null ? null : sha256Hex(text));
        return text;
      });

    const listMarkdown = (folder: string) =>
      fs.readDirectory(abs(folder)).pipe(
        Effect.map((names) =>
          names.filter((n) => n.endsWith(".md") && !n.startsWith(".")).sort(),
        ),
        Effect.catchIf(
          (e) => isTag(e, "NotFound"),
          () => Effect.succeed([] as string[]),
        ),
        Effect.mapError(internal),
      );

    const config = Effect.gen(function* () {
      const text = yield* read("bardo.json");
      if (text === null) return yield* bardoError("NO_CAMPAIGN");
      const c = parseConfig(text);
      if (!c.ok)
        return yield* bardoError(
          "BAD_CAMPAIGN",
          c.message,
          "Fix bardo.json by hand.",
        );
      return c.config as CampaignConfig;
    });

    // A Markdown file without a bardo: header is a plain note: ignored here, flagged by check.
    const parseEntity = (rel: string, text: string): Entity | null => {
      try {
        const { header, body } = parseEntityFile(text);
        if (!header) return null;
        return { path: rel, header, body };
      } catch (e) {
        if (e instanceof EntityFileError)
          throw bardoError(
            "BAD_FILE",
            `${rel}: ${e.message}${e.line ? ` (line ${e.line})` : ""}`,
            "Fix the file by hand, then run bardo check.",
          );
        throw e;
      }
    };

    /** Every entity. A broken file stops the command (BAD_FILE): check explains it. */
    const entities = Effect.gen(function* () {
      const map = new Map<string, Entity>();
      const paths = new Set<string>();
      for (const folder of ENTITY_FOLDERS)
        for (const name of yield* listMarkdown(folder)) {
          const rel = `${folder}/${name}`;
          paths.add(rel);
          const text = yield* read(rel);
          if (text === null) continue;
          const entity = yield* Effect.try({
            try: () => parseEntity(rel, text),
            catch: internal,
          });
          if (!entity) continue;
          const dup = map.get(entity.header.id);
          if (dup)
            return yield* bardoError(
              "BAD_FILE",
              `${rel} and ${dup.path} both use the id ${entity.header.id}.`,
            );
          map.set(entity.header.id, entity);
        }
      return { map, paths };
    });

    /** One entity by id, reading only its own file when it is named after the id. */
    const entity = (id: string) =>
      Effect.gen(function* () {
        if (!isValidId(id)) return null;
        for (const folder of ENTITY_FOLDERS) {
          const rel = `${folder}/${id}.md`;
          const text = yield* read(rel);
          if (text === null) continue;
          const e = yield* Effect.try({
            try: () => parseEntity(rel, text),
            catch: internal,
          });
          if (e && e.header.id === id) return e;
        }
        // A file whose name differs from its id (check warns): fall back to a full scan.
        return (yield* entities).map.get(id) ?? null;
      });

    const knowledge = (holder: string) =>
      Effect.gen(function* () {
        const rel = knowledgePath(holder);
        const text = yield* read(rel);
        if (text === null)
          return {
            path: rel,
            holder,
            text: null,
            claims: [],
          } satisfies Knowledge;
        const k = parseKnowledge(text);
        if (!k.ok)
          return yield* bardoError(
            "BAD_FILE",
            `${rel} does not parse (${k.issues.join(", ")}).`,
            "Run bardo check.",
          );
        return {
          path: rel,
          holder,
          text,
          claims: k.claims,
        } satisfies Knowledge;
      });

    const logs = Effect.gen(function* () {
      const e = (yield* readRaw(EVENTS)) ?? "";
      const d = (yield* readRaw(DICE)) ?? "";
      return {
        events: parseLog(e, parseEventLine) as ParsedLog<EventLine>,
        dice: parseLog(d, parseDiceLine) as ParsedLog<DiceLine>,
      };
    });

    const state = Effect.gen(function* () {
      const text = yield* readRaw(STATE);
      if (text === null) return { bardo: 1, revision: 0, clock: 0 } as State;
      try {
        const s = JSON.parse(text) as State;
        if (
          s.bardo !== 1 ||
          !Number.isSafeInteger(s.revision) ||
          !Number.isSafeInteger(s.clock)
        )
          throw new Error();
        return s;
      } catch {
        return yield* bardoError(
          "BAD_CAMPAIGN",
          ".bardo/state.json cannot be read.",
        );
      }
    });

    const undoBlob = (seq: number) =>
      Effect.gen(function* () {
        const text = yield* readRaw(undoBlobPath(seq));
        return text === null ? null : parseUndoBlob(text);
      });

    // ---- low-level writes -------------------------------------------------------------
    const ensureDir = (rel: string) =>
      fs
        .makeDirectory(path.dirname(abs(rel)), { recursive: true })
        .pipe(Effect.mapError(internal));

    const retryBusy = <A, E, R>(op: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        for (let attempt = 1; ; attempt++) {
          const r = yield* Effect.result(op);
          if (r._tag === "Success") return r.success;
          if (attempt >= 10 || !isTag(r.failure, "PermissionDenied", "Busy"))
            return yield* Effect.fail(r.failure);
          yield* Effect.sleep(`${attempt * 20} millis`);
        }
      });

    const syncDir = (rel: string) =>
      Effect.scoped(
        Effect.gen(function* () {
          const dir = yield* fs.open(path.dirname(abs(rel)), { flag: "r" });
          yield* dir.sync;
        }),
      ).pipe(Effect.ignore); // not possible on every platform (Windows); best effort

    const writeAtomic = (rel: string, content: string) =>
      Effect.gen(function* () {
        yield* ensureDir(rel);
        const tmp = `${abs(rel)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
        yield* Effect.scoped(
          Effect.gen(function* () {
            const f = yield* fs.open(tmp, { flag: "w" });
            yield* f.writeAll(new TextEncoder().encode(content));
            yield* f.sync;
          }),
        );
        yield* retryBusy(fs.rename(tmp, abs(rel)));
        yield* syncDir(rel);
      }).pipe(Effect.mapError(internal));

    const remove = (rel: string) =>
      retryBusy(fs.remove(abs(rel))).pipe(
        Effect.catchIf(
          (e) => isTag(e, "NotFound"),
          () => Effect.void,
        ),
        Effect.mapError(internal),
      );

    const sizeOf = (rel: string) =>
      fs.stat(abs(rel)).pipe(
        Effect.map((s) => Number(s.size)),
        Effect.catchIf(
          (e) => isTag(e, "NotFound"),
          () => Effect.succeed(0),
        ),
        Effect.mapError(internal),
      );

    /** Appends lines to a log after cutting it back to `size` (its length before this commit). */
    const appendAt = (rel: string, size: number, lines: readonly string[]) =>
      Effect.gen(function* () {
        yield* ensureDir(rel);
        const current = yield* sizeOf(rel);
        if (current > size) yield* fs.truncate(abs(rel), size);
        if (!lines.length) return;
        yield* Effect.scoped(
          Effect.gen(function* () {
            const f = yield* fs.open(abs(rel), { flag: "a" });
            yield* f.writeAll(
              new TextEncoder().encode(lines.map((l) => `${l}\n`).join("")),
            );
            yield* f.sync;
          }),
        );
      }).pipe(Effect.mapError(internal));

    // ---- lock ----------------------------------------------------------------------------
    const host = hostname();
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "EPERM";
      }
    };
    const mtimeAge = (rel: string) =>
      fs.stat(abs(rel)).pipe(
        Effect.map((s) =>
          s.mtime._tag === "Some"
            ? now().getTime() - s.mtime.value.getTime()
            : 0,
        ),
        Effect.orElseSucceed(() => 0),
      );
    const isStale = (text: string | null, rel: string) =>
      Effect.gen(function* () {
        if (text === null) return false;
        try {
          const l = JSON.parse(text) as {
            pid: number;
            host: string;
            ts: number;
          };
          if (now().getTime() - l.ts > LOCK_STALE_MS) return true;
          return l.host === host && !alive(l.pid);
        } catch {
          // Half-written by a process that died between creating and filling it.
          return (yield* mtimeAge(rel)) > 2000;
        }
      });
    const steal = (seen: string) =>
      Effect.gen(function* () {
        const got = yield* Effect.result(
          Effect.scoped(fs.open(abs(STEAL), { flag: "wx" })).pipe(
            Effect.asVoid,
          ),
        );
        if (got._tag === "Failure") {
          if ((yield* mtimeAge(STEAL)) > 10_000) yield* remove(STEAL);
          return;
        }
        // Holding the steal guard: steal only the very lock we judged stale.
        const again = yield* readRaw(LOCK);
        if (again === seen && (yield* isStale(again, LOCK)))
          yield* remove(LOCK);
        yield* remove(STEAL);
      });

    const acquire = Effect.gen(function* () {
      yield* fs
        .makeDirectory(abs(".bardo"), { recursive: true })
        .pipe(Effect.mapError(internal));
      const token = randomBytes(8).toString("hex");
      const body = JSON.stringify({
        pid: process.pid,
        host,
        ts: now().getTime(),
        token,
      });
      const deadline = Date.now() + (options.lockWaitMs ?? LOCK_WAIT_MS);
      for (;;) {
        const got = yield* Effect.result(
          Effect.scoped(
            Effect.gen(function* () {
              const f = yield* fs.open(abs(LOCK), { flag: "wx" });
              yield* f.writeAll(new TextEncoder().encode(body));
              yield* f.sync;
            }),
          ),
        );
        if (got._tag === "Success") return token;
        if (!isTag(got.failure, "AlreadyExists"))
          return yield* internal(got.failure);
        const seen = yield* readRaw(LOCK);
        if (seen !== null && (yield* isStale(seen, LOCK))) {
          yield* steal(seen);
          continue;
        }
        if (Date.now() > deadline) return yield* bardoError("LOCK_TIMEOUT");
        yield* Effect.sleep(`${10 + Math.floor(Math.random() * 30)} millis`);
      }
    });
    const release = (token: string) =>
      Effect.gen(function* () {
        const text = yield* readRaw(LOCK);
        if (text?.includes(`"token":"${token}"`)) yield* remove(LOCK);
      }).pipe(Effect.ignore);

    const withLock = <A, E, R>(body: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        acquire.pipe(Effect.tap(() => fault("lock"))),
        () => body,
        (token) => release(token),
      );

    // ---- roll forward ----------------------------------------------------------------------
    const rollForward = (j: Journal) =>
      Effect.gen(function* () {
        if (j.undo)
          yield* writeAtomic(
            undoBlobPath(j.seq),
            `${JSON.stringify(j.undo)}\n`,
          );
        if (j.prune) yield* remove(j.prune);
        yield* fault("undo");
        for (const w of j.writes) {
          if (w.content === null) yield* remove(w.path);
          else yield* writeAtomic(w.path, w.content);
        }
        yield* fault("files");
        yield* writeAtomic(STATE, `${JSON.stringify(j.state)}\n`);
        yield* fault("state");
        yield* appendAt(EVENTS, j.eventsSize, [j.event]);
        yield* fault("events");
        yield* appendAt(DICE, j.diceSize, j.dice);
        yield* fault("dice");
        yield* remove(JOURNAL);
        yield* fault("clear");
      });

    const pendingJournal = Effect.gen(function* () {
      const text = yield* readRaw(JOURNAL);
      if (text === null) return null;
      try {
        const j = JSON.parse(text) as Journal;
        if (j.v !== 1 || !Number.isSafeInteger(j.seq)) throw new Error();
        for (const w of j.writes) if (!isSafePath(w.path)) throw new Error();
        return j;
      } catch {
        return yield* bardoError(
          "BAD_CAMPAIGN",
          ".bardo/pending.json is damaged.",
          "Remove it by hand after checking the files.",
        );
      }
    });

    /** Replays a journal a crashed command left behind. Safe to call from any command. */
    const recover = Effect.gen(function* () {
      if ((yield* readRaw(JOURNAL)) === null) return false;
      return yield* withLock(
        Effect.gen(function* () {
          const j = yield* pendingJournal;
          if (!j) return false;
          yield* rollForward(j);
          return true;
        }),
      );
    });

    // ---- commit ----------------------------------------------------------------------------
    type Decided = Plan | Refusal;
    const commit = (
      decide: (
        ctx: CommitContext,
      ) => Decided | Effect.Effect<Decided, BardoError>,
    ) =>
      Effect.gen(function* () {
        yield* recover;
        return yield* withLock(
          Effect.gen(function* () {
            const leftover = yield* pendingJournal;
            if (leftover) yield* rollForward(leftover);
            for (const [rel, hash] of reads) {
              const text = yield* readRaw(rel);
              if ((text === null ? null : sha256Hex(text)) !== hash)
                return yield* bardoError(
                  "STALE",
                  `${rel} changed while the command ran.`,
                  "Run the command again.",
                );
            }
            const st = yield* state;
            const seq = st.revision + 1;
            const date = now();
            const pad = (n: number) => String(n).padStart(2, "0");
            const ctx: CommitContext = {
              seq,
              ts: date.toISOString(),
              today: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
              minute: st.clock,
            };
            const d = decide(ctx);
            const decided = Effect.isEffect(d) ? yield* d : d;
            if (isRefusal(decided)) return yield* fromRefusal(decided);
            const plan = decided;
            for (const c of plan.changes)
              if (!isSafePath(c.path))
                return yield* bardoError("INTERNAL", `Unsafe path ${c.path}.`);
            const files: {
              path: string;
              before: string | null;
              after: string | null;
            }[] = [];
            const images: UndoBlob["files"][number][] = [];
            for (const c of plan.changes) {
              const before = yield* readRaw(c.path);
              const beforeHash = before === null ? null : sha256Hex(before);
              const afterHash =
                c.content === null ? null : sha256Hex(c.content);
              files.push({
                path: c.path,
                before: beforeHash,
                after: afterHash,
              });
              images.push({ path: c.path, before, after: afterHash });
            }
            for (const a of plan.adopt)
              files.push({ path: a.path, before: a.hash, after: a.hash });
            const event: EventLine = {
              v: LOG_VERSION,
              seq,
              id: `ev-${seq}`,
              ts: ctx.ts,
              minute: ctx.minute,
              command: plan.command,
              summary: plan.summary,
              data: plan.data,
              files,
              rolls: plan.rolls.map((r) => r.id),
              undoes: plan.undoes,
              undoable: plan.undoable,
            };
            const dice: DiceLine[] = [
              ...plan.rolls.map((r) => ({
                v: LOG_VERSION,
                type: "roll" as const,
                id: r.id,
                seq,
                ts: ctx.ts,
                minute: ctx.minute,
                expr: r.expr,
                who: r.who,
                reason: r.reason,
                check: r.check,
                terms: r.terms,
                total: r.total,
              })),
              ...plan.voids.map((id) => ({
                v: LOG_VERSION,
                type: "void" as const,
                id,
                seq,
                ts: ctx.ts,
              })),
            ];
            const journal: Journal = {
              v: 1,
              seq,
              writes: plan.changes,
              undo: plan.undoable ? { v: 1, seq, files: images } : null,
              prune: seq > UNDO_KEEP ? undoBlobPath(seq - UNDO_KEEP) : null,
              event: JSON.stringify(event),
              dice: dice.map((l) => JSON.stringify(l)),
              eventsSize: yield* sizeOf(EVENTS),
              diceSize: yield* sizeOf(DICE),
              state: { ...st, revision: seq },
            };
            yield* writeAtomic(JOURNAL, JSON.stringify(journal));
            yield* fault("journal");
            yield* rollForward(journal);
            return { plan, seq, event };
          }),
        );
      });

    const hashOf = (rel: string) =>
      readRaw(rel).pipe(Effect.map((t) => (t === null ? null : sha256Hex(t))));

    return {
      root,
      read,
      readRaw,
      listMarkdown,
      config,
      entities,
      entity,
      knowledge,
      logs,
      state,
      undoBlob,
      hashOf,
      recover,
      commit,
      writeAtomic,
    };
  });
