// The campaign store: the one place that touches campaign files. Every mutating command is
// "load, decide in core, commit", and a commit runs in this order:
//
//   1. take .bardo/lock (O_EXCL, retried for up to 5 s). The lock holds the owner's pid, host,
//      time and a random token. A lock is never taken over from a live process: only when its
//      pid is gone on this host, or, for a lock from another host or one that cannot be read,
//      once it is older than 10 minutes (with a LOCK_TAKEN_OVER warning). Takers are serialised
//      by a guard that follows the same rule, so a live taker is never overtaken either.
//   2. re-hash every file the command read and re-list every folder it listed; a change gives
//      STALE. The event number is the log's tail + 1, read under the lock.
//   3. decide; every file the decision writes must parse back with the real parser (BAD_INPUT
//      or a cap code otherwise), and every path it writes must still hold what the command
//      read, or still be absent when it did not read it (STALE otherwise: no lost update).
//      The first event of a campaign also adopts every tracked file already there (a copied
//      example, files written by hand before play) as the baseline for check's HAND_EDIT.
//   4. write the journal .bardo/pending.json (atomically), holding each write's before hash,
//   5. write the undo image .bardo/undo/<seq>.json,
//   6. write each file atomically (temp file, fsync, rename; rename retried on Windows EPERM),
//      and .bardo/state.json (the clock, the fight and the schedule; the undo image keeps the
//      engine state before the event, so undo restores it),
//   7. append .bardo/events.jsonl and .bardo/dice.jsonl. The logs are append-only: a line is
//      appended after the current tail unless it is already there, never truncated or rewritten.
//   8. remove the journal and release the lock.
//
// Because a live writer keeps its lock however long it pauses, a writer cannot lose its lock
// between proving it holds it and writing. As a second line of defence (a lock removed by hand,
// a host that is wrongly judged dead), the writer still proves it holds the lock (its token is
// in the lock file) before each irreversible step and stops with LOCK_LOST otherwise.
//
// Steps 5 to 8 are "roll forward": a journal left by a crash is replayed by the next command.
// Replay is idempotent. It first validates the journal (every path is campaign-relative, outside
// .bardo/, and does not leave the campaign through a symlink: BAD_JOURNAL otherwise) and checks
// each file still holds its before or after content (RECOVERY_CONFLICT otherwise, so a hand
// edit made after the crash is never overwritten). Either refusal changes nothing.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import {
  type CampaignConfig,
  type CommitContext,
  checkUndoBlob,
  type DiceLine,
  ENTITY_FOLDERS,
  type EngineState,
  type Entity,
  EntityFileError,
  type EventLine,
  engineFields,
  engineHash,
  isRefusal,
  isSafePath,
  isTrackedPath,
  isValidId,
  isWritablePath,
  type Knowledge,
  knowledgePath,
  LOG_VERSION,
  type LogRepair,
  logRepair,
  type Noop,
  type ParsedLog,
  type Plan,
  type Protected,
  parseConfig,
  parseDiceLine,
  parseEngine,
  parseEntityFile,
  parseEventLine,
  parseKnowledge,
  parseLog,
  parseUndoBlob,
  protectedOf,
  type Refusal,
  sessionPath,
  sha256Hex,
  stateObject,
  stateText,
  TRACKED_FOLDERS,
  UNDO_KEEP,
  type UndoBlob,
  undoBlobPath,
  validateWrite,
  type Warning,
} from "@bardo/core";
import { Effect, FileSystem, Path } from "effect";
import { BardoError, bardoError, fromRefusal } from "./errors.ts";

const isEntityPath = (rel: string) =>
  rel.endsWith(".md") &&
  ENTITY_FOLDERS.some(
    (f) => rel.startsWith(`${f}/`) && !rel.slice(f.length + 1).includes("/"),
  );

export const LOCK_WAIT_MS = 5000;
// A lock from another host, or one that cannot be read, is taken over only after this long.
export const LOCK_UNVERIFIABLE_MS = 10 * 60_000;

export interface State {
  readonly bardo: 1;
  readonly revision: number;
  readonly clock: number;
  readonly [key: string]: unknown;
}

interface Journal {
  readonly v: 2;
  readonly seq: number;
  readonly writes: readonly {
    readonly path: string;
    readonly content: string | null;
    readonly before: string | null; // hash of the file before this command; null: absent
  }[];
  readonly undo: UndoBlob | null;
  readonly prune: string | null;
  readonly event: string;
  readonly dice: readonly string[];
  readonly state: State;
}

const HASH = /^[0-9a-f]{64}$/;
const isHashOrNull = (x: unknown) =>
  x === null || (typeof x === "string" && HASH.test(x));
const validState = (s: unknown): s is State => {
  const o = s as State;
  return (
    typeof o === "object" &&
    o !== null &&
    o.bardo === 1 &&
    Number.isSafeInteger(o.revision) &&
    o.revision >= 0 &&
    parseEngine(o) !== null
  );
};

/** The pure part of journal validation: shape, numbers and paths. Null when anything is off. */
function parseJournal(text: string): Journal | null {
  let j: Journal;
  try {
    j = JSON.parse(text) as Journal;
  } catch {
    return null;
  }
  if (
    typeof j !== "object" ||
    j === null ||
    j.v !== 2 ||
    !Number.isSafeInteger(j.seq) ||
    j.seq < 1 ||
    !Array.isArray(j.writes) ||
    !Array.isArray(j.dice) ||
    typeof j.event !== "string" ||
    !validState(j.state) ||
    j.state.revision !== j.seq
  )
    return null;
  const seen = new Set<string>();
  for (const w of j.writes) {
    if (
      typeof w !== "object" ||
      w === null ||
      typeof w.path !== "string" ||
      !isWritablePath(w.path) ||
      seen.has(w.path) ||
      !(w.content === null || typeof w.content === "string") ||
      !isHashOrNull(w.before)
    )
      return null;
    seen.add(w.path);
  }
  if (j.undo !== null) {
    const u = checkUndoBlob(j.undo);
    if (!u || u.seq !== j.seq) return null;
  }
  if (j.prune !== null) {
    const m =
      typeof j.prune === "string"
        ? /^\.bardo\/undo\/(\d{1,15})\.json$/.exec(j.prune)
        : null;
    if (!m || Number(m[1]) < 1 || Number(m[1]) >= j.seq) return null;
  }
  const ev = parseEventLine(j.event);
  if (!ev || ev.seq !== j.seq) return null;
  for (const d of j.dice) {
    const line = typeof d === "string" ? parseDiceLine(d) : null;
    if (!line || line.seq !== j.seq) return null;
  }
  return j;
}

export interface StoreOptions {
  readonly lockWaitMs?: number;
  // Test seam: called after each commit step ("lock", "journal", "undo", "files", "state",
  // "events", "dice", "clear"). With BARDO_TESTING=1 the CLI wires BARDO_TEST_FAULT to a hard exit.
  readonly fault?: (step: string) => Effect.Effect<void, unknown>;
  readonly now?: () => Date;
  // Notices for the command's output (a lock taken over).
  readonly warn?: (w: Warning) => void;
  // Told once a commit is final (its journal rolled forward): the output boundary then reports
  // a later failure as recorded, never as a refusal.
  readonly onCommit?: (c: { seq: number; command: string }) => void;
}

const JOURNAL = ".bardo/pending.json";
const LOCK = ".bardo/lock";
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

/**
 * What a decision with witnesses is given under the lock: the commit context, today's session
 * file, and the knowledge of any holder it asks for. It is given no dice, so running it again
 * gives the same answer.
 */
export interface Witnessed {
  readonly ctx: CommitContext;
  readonly session: string | null;
  readonly knowledge: (holder: string) => Knowledge;
}

/** What a commit wrote. `seq` is the new event's number. */
export interface Committed<Output = unknown> {
  readonly plan: Plan<Output>;
  readonly seq: number;
  readonly event: EventLine;
}

/** What a commit answers when the decision had nothing to do: the revision as it stands. */
export interface Unchanged<Output = unknown> {
  readonly noop: true;
  readonly seq: number;
  readonly output: Output;
  readonly warnings: readonly Warning[];
}

const pad = (n: number) => String(n).padStart(2, "0");
const dayOf = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const WITNESS_ROUNDS = 4;

export type Store = Effect.Success<ReturnType<typeof openStore>>;

export const openStore = (root: string, options: StoreOptions = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const now = options.now ?? (() => new Date());
    const fault = options.fault ?? (() => Effect.void);
    const abs = (rel: string) => path.join(root, ...rel.split("/"));
    // Every campaign file this command read, with its hash when first read (null: it did not
    // exist), and every folder it listed. A decision rests on these, so the commit re-checks
    // them under the lock.
    const reads = new Map<string, string | null>();
    const listings = new Map<string, string>();
    // The bytes of each entity file this command read, so a second pass over the folders in the
    // same command reads nothing again. It lives in memory only, for one command, and a write
    // or removal by this store drops the file's entry.
    const texts = new Map<string, { text: string; hash: string } | null>();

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
        if (!reads.has(rel))
          reads.set(rel, text === null ? null : sha256Hex(text));
        return text;
      });

    const listRaw = (folder: string) =>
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

    /** Lists a folder's Markdown files and remembers the listing for the STALE check. */
    const listMarkdown = (folder: string) =>
      listRaw(folder).pipe(
        Effect.tap((names) =>
          Effect.sync(() => {
            if (!listings.has(folder)) listings.set(folder, names.join("/"));
          }),
        ),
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

    // Entity files are read in one synchronous pass a folder, since the cost of a seeded world
    // (2,000 files) was per-file overhead in the Effect file system. Every command reads every
    // file's own bytes: nothing is cached between commands, so no file under .bardo can stand
    // in for a campaign file (M3 fix 1; a cross-command parse cache would save about 10 ms at
    // 2,000 files, and a cached parse cannot be trusted without parsing again). The hash goes
    // to the STALE check, exactly as read() records it.
    const readEntityFile = (rel: string) => {
      if (texts.has(rel)) return texts.get(rel) ?? null;
      let r: { text: string; hash: string } | null;
      try {
        const text = readFileSync(abs(rel), "utf8");
        r = { text, hash: sha256Hex(text) };
      } catch (e) {
        if ((e as { code?: string }).code !== "ENOENT") throw e;
        r = null;
      }
      texts.set(rel, r);
      return r;
    };
    // Within one command, a file read again with the same hash is the same entity: parsing is
    // pure and nothing changes a parsed header in place, so the parse is reused.
    const parsed = new Map<string, { hash: string; entity: Entity | null }>();

    /** Every entity. A broken file stops the command (BAD_FILE): check explains it. */
    const entities = Effect.gen(function* () {
      const map = new Map<string, Entity>();
      const paths = new Set<string>();
      for (const folder of ENTITY_FOLDERS) {
        const names = yield* listMarkdown(folder);
        yield* Effect.try({
          try: () => {
            for (const name of names) {
              const rel = `${folder}/${name}`;
              paths.add(rel);
              if (!isSafePath(rel))
                throw bardoError("INTERNAL", `Unsafe path ${rel}.`);
              const r = readEntityFile(rel);
              if (!reads.has(rel)) reads.set(rel, r === null ? null : r.hash);
              if (r === null) continue;
              const known = parsed.get(rel);
              const entity =
                known?.hash === r.hash
                  ? known.entity
                  : parseEntity(rel, r.text);
              parsed.set(rel, { hash: r.hash, entity });
              if (!entity) continue;
              const dup = map.get(entity.header.id);
              if (dup)
                throw bardoError(
                  "BAD_FILE",
                  `${rel} and ${dup.path} both use the id ${entity.header.id}.`,
                );
              map.set(entity.header.id, entity);
            }
          },
          catch: internal,
        });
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
        if (!validState(s)) throw new Error();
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

    // ---- containment -------------------------------------------------------------------
    // A path must not leave the campaign through a symlink (a linked folder or file pointing
    // outside, or a dangling link). Checked before every write and delete.
    let realRoot: string | null = null;
    const contained = (rel: string) =>
      Effect.gen(function* () {
        if (realRoot === null)
          realRoot = yield* fs.realPath(root).pipe(Effect.mapError(internal));
        const top = realRoot;
        const inside = (p: string) => p === top || p.startsWith(top + path.sep);
        const segs = rel.split("/");
        for (let i = 1; i <= segs.length; i++) {
          const p = path.join(root, ...segs.slice(0, i));
          const r = yield* Effect.result(fs.realPath(p));
          if (r._tag === "Success") {
            if (!inside(r.success)) return false;
            continue;
          }
          if (!isTag(r.failure, "NotFound")) return false;
          // Missing: fine, unless it is a dangling symlink.
          const link = yield* Effect.result(fs.readLink(p));
          return link._tag === "Failure";
        }
        return true;
      });
    const mustContain = (rel: string) =>
      Effect.gen(function* () {
        if (!(yield* contained(rel)))
          return yield* bardoError(
            "BAD_FILE",
            `${rel} leads outside the campaign through a symbolic link.`,
            "Replace the link with a real file or folder.",
          );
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
        texts.delete(rel);
        yield* mustContain(rel);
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
      Effect.gen(function* () {
        texts.delete(rel);
        yield* mustContain(rel);
        yield* retryBusy(fs.remove(abs(rel))).pipe(
          Effect.catchIf(
            (e) => isTag(e, "NotFound"),
            () => Effect.void,
          ),
        );
      }).pipe(Effect.mapError(internal));

    /**
     * Appends the lines a log does not hold yet, after its current tail. Never truncates: a torn
     * last line (a crash mid-append) is closed with a newline and left for check to report.
     */
    const appendNew = (rel: string, wanted: readonly string[]) =>
      Effect.gen(function* () {
        const text = (yield* readRaw(rel)) ?? "";
        const have = new Set(text.split("\n"));
        const add = wanted.filter((l) => !have.has(l));
        if (!add.length) return;
        yield* mustContain(rel);
        yield* ensureDir(rel);
        const prefix = text !== "" && !text.endsWith("\n") ? "\n" : "";
        yield* Effect.scoped(
          Effect.gen(function* () {
            const f = yield* fs.open(abs(rel), { flag: "a" });
            yield* f.writeAll(
              new TextEncoder().encode(
                prefix + add.map((l) => `${l}\n`).join(""),
              ),
            );
            yield* f.sync;
          }),
        );
      }).pipe(Effect.mapError(internal));

    /** The highest event number in the log (0 when empty). Unparsable lines are skipped. */
    const tailSeq = Effect.gen(function* () {
      const { lines } = parseLog(
        (yield* readRaw(EVENTS)) ?? "",
        parseEventLine,
      );
      return lines.reduce((m, e) => Math.max(m, e.seq), 0);
    });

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
    /**
     * Whether a lock may be taken over, and the warning to give when it is. Never for a live
     * process on this host; for a gone one at once; for another host's lock or one that cannot
     * be read, only once it is older than LOCK_UNVERIFIABLE_MS.
     */
    const takeover = (text: string | null, rel: string) =>
      Effect.gen(function* () {
        if (text === null) return null;
        let l: { pid?: unknown; host?: unknown; ts?: unknown } | null = null;
        try {
          const o = JSON.parse(text);
          if (typeof o === "object" && o !== null) l = o;
        } catch {
          l = null;
        }
        if (
          l !== null &&
          l.host === host &&
          Number.isSafeInteger(l.pid) &&
          (l.pid as number) > 0
        )
          return alive(l.pid as number) ? null : ({ ok: true } as const);
        const age =
          l !== null && typeof l.host === "string" && Number.isFinite(l.ts)
            ? now().getTime() - (l.ts as number)
            : yield* mtimeAge(rel);
        if (age <= LOCK_UNVERIFIABLE_MS) return null;
        const minutes = Math.floor(age / 60_000);
        const message =
          l !== null && typeof l.host === "string"
            ? `Took over a campaign lock from another computer (${l.host}), ${minutes} minutes old. If a bardo command is still running there, its changes may conflict: run bardo check.`
            : `Took over a campaign lock that could not be read, ${minutes} minutes old. Run bardo check.`;
        return {
          ok: true,
          warning: { code: "LOCK_TAKEN_OVER", message, path: LOCK },
        } as const;
      });
    /**
     * Removes `target` (the lock, or an abandoned guard) only if it still holds `seen` and is
     * still abandoned. Takers are serialised by a guard keyed on the exact content they judged,
     * `.bardo/lock.steal-<hash>`, created with O_EXCL. Only the guard's holder may remove that
     * content, so no other taker can remove it and let a new lock appear in its place between
     * the holder's re-read and its removal. A guard holds its owner's pid, host, time and token
     * and follows the lock's own rule: it is never cleared while its owner is alive, however
     * old it is. A guard whose owner is gone is cleared the same way, under a guard keyed on its
     * own content (review r3 F1).
     */
    const clearAbandoned = (
      target: string,
      seen: string,
      depth = 0,
    ): Effect.Effect<void, BardoError> =>
      Effect.gen(function* () {
        const guard = `${LOCK}.steal-${sha256Hex(seen).slice(0, 16)}`;
        const token = randomBytes(8).toString("hex");
        const body = JSON.stringify({
          pid: process.pid,
          host,
          ts: now().getTime(),
          token,
        });
        const got = yield* Effect.result(
          Effect.scoped(
            Effect.gen(function* () {
              const f = yield* fs.open(abs(guard), { flag: "wx" });
              yield* f.writeAll(new TextEncoder().encode(body));
              yield* f.sync;
            }),
          ),
        );
        if (got._tag === "Failure") {
          if (!isTag(got.failure, "AlreadyExists"))
            return yield* internal(got.failure);
          // Another taker holds this guard. Clear it only when that taker is gone too.
          const held = yield* readRaw(guard);
          if (
            depth < 4 &&
            held !== null &&
            (yield* takeover(held, guard)) !== null
          )
            yield* clearAbandoned(guard, held, depth + 1);
          return;
        }
        yield* Effect.gen(function* () {
          const again = yield* readRaw(target);
          const t = again === seen ? yield* takeover(again, target) : null;
          if (t) {
            yield* remove(target);
            if (t.warning && target === LOCK) options.warn?.(t.warning);
          }
        }).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              if (yield* holds(guard, token)) yield* remove(guard);
            }).pipe(Effect.ignore),
          ),
        );
      });

    const acquire = Effect.gen(function* () {
      yield* mustContain(LOCK);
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
        if (seen === null) continue;
        if ((yield* takeover(seen, LOCK)) !== null) {
          yield* clearAbandoned(LOCK, seen);
          // Cleared: try again at once. Still there (a live taker holds the guard): wait.
          if ((yield* readRaw(LOCK)) !== seen) continue;
        }
        if (Date.now() > deadline)
          return yield* bardoError(
            "LOCK_TIMEOUT",
            undefined,
            "Try again. Bardo never takes the lock from a running command; if none is running, remove .bardo/lock by hand.",
          );
        yield* Effect.sleep(`${10 + Math.floor(Math.random() * 30)} millis`);
      }
    });
    const owns = (token: string) => holds(LOCK, token);
    /** Whether the lock or guard at `rel` names this token. */
    function holds(rel: string, token: string) {
      return Effect.gen(function* () {
        const text = yield* readRaw(rel).pipe(Effect.orElseSucceed(() => null));
        if (text === null) return false;
        try {
          return (JSON.parse(text) as { token?: unknown }).token === token;
        } catch {
          return false;
        }
      });
    }
    /** Proves this writer still holds the lock; LOCK_LOST when another took it over. */
    const own = (token: string) =>
      Effect.gen(function* () {
        if (!(yield* owns(token))) return yield* bardoError("LOCK_LOST");
      });
    const release = (token: string) =>
      Effect.gen(function* () {
        if (yield* owns(token)) yield* remove(LOCK);
      }).pipe(Effect.ignore);

    const withLock = <A, E, R>(
      body: (token: string) => Effect.Effect<A, E, R>,
    ) =>
      Effect.acquireUseRelease(
        acquire.pipe(Effect.tap(() => fault("lock").pipe(Effect.orDie))),
        body,
        (token) => release(token),
      );
    const step = (name: string) => fault(name).pipe(Effect.orDie);

    // ---- roll forward ----------------------------------------------------------------------
    /** Refuses (and changes nothing) unless every write still holds its before or after. */
    const preflight = (j: Journal) =>
      Effect.gen(function* () {
        const conflicts: string[] = [];
        for (const w of j.writes) {
          const now = yield* readRaw(w.path);
          const cur = now === null ? null : sha256Hex(now);
          const after = w.content === null ? null : sha256Hex(w.content);
          if (cur !== after && cur !== w.before) conflicts.push(w.path);
        }
        // The log moved past this command without its line: replaying would fork history.
        const raw = (yield* readRaw(EVENTS)) ?? "";
        const tail = parseLog(raw, parseEventLine).lines.reduce(
          (m, e) => Math.max(m, e.seq),
          0,
        );
        if (tail >= j.seq && !raw.split("\n").includes(j.event))
          conflicts.push(EVENTS);
        if (conflicts.length)
          return yield* bardoError(
            "RECOVERY_CONFLICT",
            `The unfinished command ${j.seq} would overwrite changes made since it stopped: ${conflicts.join(", ")}.`,
            "Keep the version you want, then remove .bardo/pending.json by hand and run bardo check. To find the files, run bardo check --gm to see real file paths (GM information: never show it to the player).",
          );
      });

    const rollForward = (j: Journal, token: string) =>
      Effect.gen(function* () {
        yield* preflight(j);
        yield* own(token);
        if (j.undo)
          yield* writeAtomic(
            undoBlobPath(j.seq),
            `${JSON.stringify(j.undo)}\n`,
          );
        if (j.prune) yield* remove(j.prune);
        yield* step("undo");
        for (const w of j.writes) {
          const now = yield* readRaw(w.path);
          const after = w.content === null ? null : sha256Hex(w.content);
          if ((now === null ? null : sha256Hex(now)) === after) continue;
          yield* own(token);
          if (w.content === null) yield* remove(w.path);
          else yield* writeAtomic(w.path, w.content);
        }
        yield* step("files");
        yield* own(token);
        const st = yield* state;
        yield* writeAtomic(
          STATE,
          stateText(
            Math.max(j.state.revision, st.revision),
            parseEngine(j.state) as EngineState,
            j.state,
          ),
        );
        yield* step("state");
        yield* own(token);
        yield* appendNew(EVENTS, [j.event]);
        yield* step("events");
        yield* own(token);
        yield* appendNew(DICE, j.dice);
        yield* step("dice");
        yield* own(token);
        yield* remove(JOURNAL);
        yield* step("clear");
      });

    /** The journal a crashed command left, validated; BAD_JOURNAL when it cannot be trusted. */
    const pendingJournal = Effect.gen(function* () {
      const text = yield* readRaw(JOURNAL);
      if (text === null) return null;
      const bad = (why: string) =>
        bardoError(
          "BAD_JOURNAL",
          `.bardo/pending.json cannot be replayed: ${why}. Nothing was changed.`,
          "bardo check still reports on the campaign. Check the files the journal names, then remove .bardo/pending.json by hand.",
        );
      const j = parseJournal(text);
      if (!j)
        return yield* bad("it is damaged or names a path Bardo may not write");
      for (const rel of [
        ...j.writes.map((w) => w.path),
        ...(j.prune ? [j.prune] : []),
        undoBlobPath(j.seq),
      ])
        if (!(yield* contained(rel)))
          return yield* bad(`${rel} leads outside the campaign`);
      return j;
    });

    /**
     * What `check` reports about a journal a crashed command left, without replaying it: null
     * when there is none, else the issue (BAD_JOURNAL, RECOVERY_CONFLICT or PENDING_RECOVERY).
     */
    const journalIssue = Effect.gen(function* () {
      if ((yield* readRaw(JOURNAL)) === null) return null;
      const issue = (code: string, message: string) => ({
        code,
        message,
        path: JOURNAL,
      });
      const j = yield* Effect.result(pendingJournal);
      if (j._tag === "Failure")
        return issue(
          j.failure.code,
          `${j.failure.message} ${j.failure.hint ?? ""}`.trim(),
        );
      if (j.success === null) return null;
      const pf = yield* Effect.result(preflight(j.success));
      if (pf._tag === "Failure")
        return issue(
          pf.failure.code,
          `${pf.failure.message} ${pf.failure.hint ?? ""}`.trim(),
        );
      return issue(
        "PENDING_RECOVERY",
        `Command ${j.success.seq} stopped before it finished (it writes ${j.success.writes.map((w) => w.path).join(", ") || "no files"}). The next command that changes the campaign (for example bardo check --accept) completes it.`,
      );
    });

    /** Replays a journal a crashed command left behind. Safe to call from any command. */
    const recover = Effect.gen(function* () {
      if ((yield* readRaw(JOURNAL)) === null) return false;
      return yield* withLock((token) =>
        Effect.gen(function* () {
          const j = yield* pendingJournal;
          if (!j) return false;
          yield* rollForward(j, token);
          return true;
        }),
      );
    });

    // ---- repair (check --fix) ----------------------------------------------------------
    const LOGS = [
      { path: EVENTS, parse: parseEventLine as (l: string) => unknown },
      { path: DICE, parse: parseDiceLine as (l: string) => unknown },
    ] as const;
    /** What check --fix would do to each log; only logs with damage are listed. */
    const logDamage = Effect.gen(function* () {
      const out: { path: string; text: string; repair: LogRepair }[] = [];
      for (const l of LOGS) {
        const text = (yield* readRaw(l.path)) ?? "";
        const repair = logRepair(text, l.parse);
        if (repair) out.push({ path: l.path, text, repair });
      }
      return out;
    });
    /**
     * Under the lock: moves each torn last line to .bardo/damaged/<time>-<log> and rewrites the
     * log atomically without it. Refuses (CANNOT_REPAIR, nothing changed) any other damage.
     */
    const repairLogs = (token: string) =>
      Effect.gen(function* () {
        const damage = yield* logDamage;
        for (const d of damage)
          if (!d.repair.ok)
            return yield* bardoError(
              "CANNOT_REPAIR",
              `${d.path} line ${d.repair.line}: ${d.repair.reason}. Nothing was changed.`,
              "Fix or remove that line by hand (keep a copy), then run bardo check.",
            );
        const stamp = now().toISOString().replace(/[:.]/g, "-");
        const done: { path: string; line: number; archive: string }[] = [];
        for (const d of damage) {
          if (!d.repair.ok) continue;
          const name = d.path.slice(".bardo/".length);
          let archive = `.bardo/damaged/${stamp}-${name}`;
          for (let n = 2; (yield* readRaw(archive)) !== null; n++)
            archive = `.bardo/damaged/${stamp}-${n}-${name}`;
          yield* own(token);
          yield* writeAtomic(archive, d.repair.damaged);
          yield* own(token);
          yield* writeAtomic(d.path, d.repair.kept);
          done.push({ path: d.path, line: d.repair.line, archive });
        }
        return done;
      });

    /**
     * check --fix: removes each takeover guard whose taker is gone, by the lock's own rule (a
     * taker that dies after removing the lock leaves its guard behind; review r4 P3). Under
     * the lock, and only when there is a guard to judge. A guard whose taker may still be
     * running is kept. Returns the paths removed.
     */
    const clearGuards = Effect.gen(function* () {
      const names = (yield* fs
        .readDirectory(abs(".bardo"))
        .pipe(Effect.orElseSucceed(() => [] as string[])))
        .filter((n) => /^lock\.steal-[0-9a-f]{16}$/.test(n))
        .sort();
      if (!names.length) return [] as string[];
      return yield* withLock((token) =>
        Effect.gen(function* () {
          const done: string[] = [];
          for (const n of names) {
            const rel = `.bardo/${n}`;
            const text = yield* readRaw(rel);
            if (text === null || (yield* takeover(text, rel)) === null)
              continue;
            yield* own(token);
            if ((yield* readRaw(rel)) !== text) continue;
            yield* remove(rel);
            done.push(rel);
          }
          return done;
        }),
      );
    });

    // ---- commit ----------------------------------------------------------------------------
    type Deciding<D> = (ctx: CommitContext) => D | Effect.Effect<D, BardoError>;
    const stale = (what: string) =>
      bardoError(
        "STALE",
        `${what} changed while the command ran.`,
        "Run the command again.",
      );
    // A decision that can be a noop gets Unchanged back for it: the revision as it stands, and
    // nothing written. One that cannot be a noop never sees that case.
    function commit<O>(
      decide: Deciding<Plan<O> | Refusal>,
      before?: (token: string) => Effect.Effect<void, BardoError>,
    ): Effect.Effect<Committed<O>, BardoError>;
    function commit<O, N>(
      decide: Deciding<Plan<O> | Noop<N> | Refusal>,
      before?: (token: string) => Effect.Effect<void, BardoError>,
    ): Effect.Effect<Committed<O> | Unchanged<N>, BardoError>;
    function commit<O, N>(
      decide: Deciding<Plan<O> | Noop<N> | Refusal>,
      // Store-level work done under the same lock before deciding (check --fix's log repair).
      before?: (token: string) => Effect.Effect<void, BardoError>,
    ): Effect.Effect<Committed<O> | Unchanged<N>, BardoError> {
      return Effect.gen(function* () {
        yield* recover;
        return yield* withLock((token) =>
          Effect.gen(function* () {
            const leftover = yield* pendingJournal;
            if (leftover) yield* rollForward(leftover, token);
            for (const [rel, hash] of reads) {
              const text = yield* readRaw(rel);
              if ((text === null ? null : sha256Hex(text)) !== hash)
                return yield* stale(rel);
            }
            for (const [folder, names] of listings)
              if ((yield* listRaw(folder)).join("/") !== names)
                return yield* stale(`The folder ${folder}/`);
            if (before) yield* before(token);
            const st = yield* state;
            // The event number follows the log's actual tail, whatever state.json says.
            const seq = Math.max(yield* tailSeq, st.revision) + 1;
            const ctx = contextAt(st, seq);
            const d = decide(ctx);
            const decided = Effect.isEffect(d) ? yield* d : d;
            if (isRefusal(decided)) return yield* fromRefusal(decided);
            if ("noop" in decided)
              return {
                noop: true as const,
                seq: st.revision,
                output: decided.output,
                warnings: decided.warnings ?? [],
              } satisfies Unchanged<N>;
            const plan = decided;
            for (const c of plan.changes) {
              if (!isWritablePath(c.path))
                return yield* bardoError("INTERNAL", `Unsafe path ${c.path}.`);
              yield* mustContain(c.path);
              // Every file a command writes must read back with the real parser. Undo restores
              // earlier contents exactly, so it is exempt.
              const unreadable =
                plan.undoes === null ? validateWrite(c.path, c.content) : null;
              if (unreadable) return yield* fromRefusal(unreadable);
            }
            const files: {
              path: string;
              before: string | null;
              after: string | null;
            }[] = [];
            const images: UndoBlob["files"][number][] = [];
            for (const c of plan.changes) {
              const before = yield* readRaw(c.path);
              const beforeHash = before === null ? null : sha256Hex(before);
              // The decision assumed what it read, or that a file it did not read is absent.
              const expected = reads.has(c.path)
                ? (reads.get(c.path) as string | null)
                : null;
              if (beforeHash !== expected) return yield* stale(c.path);
              const afterHash =
                c.content === null ? null : sha256Hex(c.content);
              files.push({
                path: c.path,
                before: beforeHash,
                after: afterHash,
              });
              images.push({ path: c.path, before, after: afterHash });
            }
            // What the entity files written or adopted hide, before and after, so player views
            // keep hiding it once the entity is gone (review r3 F3).
            const protect = new Map<string, Protected>();
            const note = (rel: string, text: string | null) => {
              if (text === null || !isEntityPath(rel)) return;
              try {
                const { header } = parseEntityFile(text);
                const p = header ? protectedOf(header) : null;
                if (p) protect.set(JSON.stringify(p), p);
              } catch {
                // A file that does not parse hides nothing a player view could show.
              }
            };
            for (const [i, c] of plan.changes.entries()) {
              note(c.path, images[i]?.before ?? null);
              note(c.path, c.content);
            }
            for (const a of plan.adopt) {
              files.push({ path: a.path, before: a.hash, after: a.hash });
              note(a.path, yield* readRaw(a.path));
            }
            // The first event adopts the tracked files already there as the baseline, so a
            // copied example starts clean and check reports only edits made after it.
            if (((yield* readRaw(EVENTS)) ?? "").trim() === "") {
              const named = new Set(files.map((f) => f.path));
              const found = ["bardo.json"];
              for (const folder of TRACKED_FOLDERS)
                for (const name of yield* listRaw(folder))
                  found.push(`${folder}/${name}`);
              for (const rel of found) {
                if (named.has(rel) || !isTrackedPath(rel)) continue;
                const text = yield* readRaw(rel);
                if (text === null) continue;
                const h = sha256Hex(text);
                files.push({ path: rel, before: h, after: h });
                note(rel, text);
              }
            }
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
              ...(protect.size ? { protect: [...protect.values()] } : {}),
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
                ...(r.band === undefined ? {} : { band: r.band }),
                ...(r.secretStat === undefined
                  ? {}
                  : { secretStat: r.secretStat }),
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
              v: 2,
              seq,
              writes: plan.changes.map((c, i) => ({
                path: c.path,
                content: c.content,
                before: (files[i] as { before: string | null }).before,
              })),
              undo: plan.undoable
                ? {
                    v: 1,
                    seq,
                    files: images,
                    // The engine state before the event, so undo restores it (M2).
                    ...(plan.state
                      ? {
                          state: {
                            before: engineFields(ctx.state as EngineState),
                            after: engineHash(plan.state),
                          },
                        }
                      : {}),
                  }
                : null,
              prune: seq > UNDO_KEEP ? undoBlobPath(seq - UNDO_KEEP) : null,
              event: JSON.stringify(event),
              dice: dice.map((l) => JSON.stringify(l)),
              state: plan.state
                ? stateObject(seq, plan.state, st)
                : { ...st, revision: seq },
            };
            yield* own(token);
            yield* writeAtomic(JOURNAL, JSON.stringify(journal));
            yield* step("journal");
            yield* rollForward(journal, token);
            options.onCommit?.({ seq, command: plan.command });
            return { plan, seq, event } satisfies Committed<O>;
          }),
        );
      });
    }

    // The context a decision is given for a commit at `seq`, from the state it rests on.
    // A campaign whose state does not read gets the first commit's context when probed, so a
    // refusal there is still the refusal; a noop then fails on the state itself.
    const contextAt = (st: State, seq: number): CommitContext => {
      const date = now();
      return {
        seq,
        ts: date.toISOString(),
        today: dayOf(date),
        minute: st.clock,
        state: parseEngine(st) as EngineState,
      };
    };

    /**
     * Commits a decision that may find nothing to do. It is decided first outside the lock, with
     * the real next context: a refusal or a noop is answered there, without the lock, so it
     * cannot be STALE, fail on a campaign that cannot be written, or create `.bardo/`. Only a plan
     * takes the lock and is decided again under it. Only a decision without dice can be run twice.
     */
    const commitProbed = <O, N>(
      decide: Deciding<Plan<O> | Noop<N> | Refusal>,
    ): Effect.Effect<Committed<O> | Unchanged<N>, BardoError> =>
      Effect.gen(function* () {
        const known = yield* Effect.result(
          Effect.gen(function* () {
            const st = yield* state;
            return contextAt(st, Math.max(yield* tailSeq, st.revision) + 1);
          }),
        );
        const ctx =
          known._tag === "Success"
            ? known.success
            : contextAt({ bardo: 1, revision: 0, clock: 0 }, 1);
        const d = decide(ctx);
        const decided = Effect.isEffect(d) ? yield* d : d;
        if (isRefusal(decided)) return yield* fromRefusal(decided);
        if ("noop" in decided)
          return {
            noop: true as const,
            seq: (yield* state).revision,
            output: decided.output,
            warnings: decided.warnings ?? [],
          } satisfies Unchanged<N>;
        return yield* commit(decide);
      });

    /**
     * Commits a decision whose witnesses depend on the state read under the lock. It reads
     * today's session, then runs the decision until it asks for no knowledge it has not been
     * given. Only a decision without dice can be run again, so none is passed.
     */
    const commitWitnessed = <O>(
      decide: (witnessed: Witnessed) => Plan<O> | Refusal,
    ): Effect.Effect<Committed<O>, BardoError> =>
      commit((ctx) =>
        Effect.gen(function* () {
          const session = yield* read(sessionPath(ctx.today));
          const loaded = new Map<string, Knowledge>();
          for (let round = 0; round < WITNESS_ROUNDS; round++) {
            const missing = new Set<string>();
            const decided = decide({
              ctx,
              session,
              knowledge: (holder) => {
                const k = loaded.get(holder);
                if (k) return k;
                missing.add(holder);
                return {
                  path: knowledgePath(holder),
                  holder,
                  text: null,
                  claims: [],
                };
              },
            });
            if (missing.size === 0) return decided;
            for (const h of missing) loaded.set(h, yield* knowledge(h));
          }
          return yield* bardoError(
            "INTERNAL",
            "Knowledge kept changing while deciding.",
          );
        }),
      );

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
      recover,
      journalIssue,
      logDamage,
      repairLogs,
      clearGuards,
      commit,
      commitProbed,
      commitWitnessed,
      writeAtomic,
    };
  });
