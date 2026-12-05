import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, readlinkSync, truncateSync } from "node:fs";
import { hostname } from "node:os";
import {
  CALENDAR_PATH,
  type Claim,
  type CommitContext,
  contentOf,
  type DiceLine,
  decideGuide,
  decideUpgrade,
  deepFreeze,
  ENTITY_FOLDERS,
  type EngineState,
  type Entity,
  EntityFileError,
  type EntityHeader,
  type EventLine,
  engineFields,
  engineHash,
  eventSpecOf,
  type FileChange,
  type FileStamp,
  fileKindOf,
  type GateWorld,
  GUIDE_PATH,
  gatePhase,
  guideBackupPath,
  guideEdited,
  guideGap,
  hasLine,
  INDEX_SHARDS,
  type IndexEntry,
  indexWrites,
  isAgentFilePath,
  isModuleOn,
  isRecord,
  isRefusal,
  isRemoval,
  isSafePath,
  isSeq,
  isTrackedPath,
  isValidId,
  isWritablePath,
  type Knowledge,
  type KnowledgeParse,
  knowledgePath,
  LOG_VERSION,
  type LogRead,
  type LogRepair,
  lastSeq,
  logRepair,
  MAX_ENTITIES,
  MAX_SEQ,
  mirroredPhase,
  moduleOffRefusal,
  modulesOn,
  NOTES_HEADING,
  type Noop,
  nextMirror,
  type PerceiveWorld,
  type Plan,
  type Protected,
  parseConfig,
  parseDiceLine,
  parseEngine,
  parseEntityFile,
  parseEventLine,
  parseKnowledge,
  parseShard,
  parseUndoBlob,
  pauseGate,
  perceive,
  protectedOf,
  type Refusal,
  readableEngine,
  readCalendar,
  readLog,
  refuseAgentFile,
  retiredOf,
  SESSION_PART_BYTES,
  SESSION_ZERO_PATH,
  SETUP_STATE_KEY,
  SHARED_FOLDER,
  type Sha256,
  sameStamp,
  sessionPartPath,
  sessionPath,
  settled,
  settleTold,
  setupGate,
  setupPhase,
  shardNumber,
  shardPath,
  specWrites,
  stateObject,
  stateText,
  TRACKED_FOLDERS,
  UNDO_KEEP,
  type UndoBlob,
  undoBlobPath,
  upgradedConfigText,
  validateWrite,
  type Warning,
} from "@bardo/core";
import { Effect, FileSystem, Path } from "effect";
import pkg from "../package.json" with { type: "json" };
import { BardoError, bardoError, fromRefusal, messageOf } from "./errors.ts";
import {
  type AppendRefusal,
  appendTo,
  type Containment,
  capOf,
  containmentOf,
  isLink,
  isNonFile,
  isUnder,
  linkCount,
  readBounded,
  realPathOf,
  release as releaseStaged,
  removeTemp,
  resolved,
  stage,
  stampOf,
} from "./files.ts";
import { sha256Hex } from "./hash.ts";
import {
  type IndexWrite,
  type Journal,
  type JournalWrite,
  parseJournal,
  parseState,
  type State,
} from "./journal.ts";
import { guideBody } from "./templates/guide.ts";

const isEntityPath = (rel: string) =>
  rel.endsWith(".md") &&
  ENTITY_FOLDERS.some(
    (f) => rel.startsWith(`${f}/`) && !rel.slice(f.length + 1).includes("/"),
  );

const LOCK_WAIT_MS = 5000;
/** How long ago a file must have last changed for its stamp to stand for its text in the index. */
const INDEX_SETTLE_MS = 2000;
/** What wrote an index shard: another Bardo's parser may read a file otherwise. */
const INDEX_MADE = `bardo ${pkg.version}`;

/** The hint for a folder or a pipe where a file goes. Removing session zero's never finishes it. */
const nonFileHint = (rel: string) =>
  rel === SESSION_ZERO_PATH
    ? "Replace it with the real session-zero file; Bardo writes it anew with the next bardo setup answer once it is gone. Neither finishes session zero."
    : "Replace it with a real file, or remove it.";
const LOCK_UNVERIFIABLE_MS = 10 * 60_000;

export interface StoreOptions {
  readonly lockWaitMs?: number;
  readonly fault?: (step: string) => Effect.Effect<void, unknown>;
  readonly now?: () => Date;
  readonly warn?: (w: Warning) => void;
  readonly onCommit?: (c: { seq: number; command: string }) => void;
  /** INDEX_SETTLE_MS, shorter for the tests. */
  readonly settleMs?: number;
}

const JOURNAL = ".bardo/pending.json";
const LOCK = ".bardo/lock";
const STATE = ".bardo/state.json";
const EVENTS = ".bardo/events.jsonl";
const DICE = ".bardo/dice.jsonl";
const STEADY_FILES: ReadonlySet<string> = new Set([
  "bardo.json",
  STATE,
  EVENTS,
  DICE,
]);

/**
 * What this process last parsed of a file, by its path: a log (core readLog parses only what was
 * appended since), a knowledge file or an entity file (parsed again only when its text changed).
 * Each result is frozen, so every reader shares it. The least recently used are dropped past
 * `files` files or `chars` characters of their texts.
 */
export const keeper = (limits: {
  readonly files: number;
  readonly chars: number;
}) => {
  const parses = new Map<string, { readonly text: string }>();
  let chars = 0;
  return <T extends { readonly text: string }>(
    file: string,
    make: (prev: T | undefined) => T,
  ): T => {
    const prev = parses.get(file) as T | undefined;
    const v = make(prev);
    if (prev !== undefined) chars -= prev.text.length;
    parses.delete(file);
    parses.set(file, v);
    chars += v.text.length;
    if (parses.size <= limits.files && chars <= limits.chars) return v;
    for (const [old, kept] of parses) {
      if (parses.size <= limits.files && chars <= limits.chars) break;
      parses.delete(old);
      chars -= kept.text.length;
    }
    return v;
  };
};
/** Logs and knowledge files: 64 files and some 64 million characters, a few campaigns' worth. */
const keptFile = keeper({ files: 64, chars: 64 * 1024 * 1024 });
/** Entity files: some 16 million characters of text, a few campaigns' worth (tens of MB). */
const keptEntity = keeper({ files: 4 * MAX_ENTITIES, chars: 16 * 1024 * 1024 });
/** Index shards: a few campaigns' worth. */
const keptShard = keeper({ files: 4 * INDEX_SHARDS, chars: 64 * 1024 * 1024 });
/** The bytes after a log's last newline: a line a crash cut off while it was written, or none. */
const tornTail = (bytes: Buffer) => bytes.subarray(bytes.lastIndexOf(0x0a) + 1);
/**
 * Whether `torn` is the start of `line`, cut off by a crash: compared as bytes, since a cut can
 * fall inside a character, which reading the log as text would turn into U+FFFD (#73).
 */
const cutFrom = (line: string, torn: Buffer) => {
  const whole = Buffer.from(line);
  return (
    torn.length > 0 &&
    torn.length < whole.length &&
    whole.subarray(0, torn.length).equals(torn)
  );
};

const parsedLog = <T>(
  file: string,
  text: string,
  parse: (line: string) => T | null,
): LogRead<T> =>
  keptFile<LogRead<T>>(file, (prev) => readLog(prev ?? null, text, parse));
/** `parse` of `text`, again only when the text of `file` changed since it was last parsed. */
const parsedText = <T>(
  kept: ReturnType<typeof keeper>,
  file: string,
  text: string,
  parse: (text: string) => T,
): T =>
  kept<{ readonly text: string; readonly parsed: T }>(file, (prev) =>
    prev?.text === text ? prev : { text, parsed: deepFreeze(parse(text)) },
  ).parsed;
const parsedKnowledge = (file: string, text: string): KnowledgeParse =>
  parsedText(keptFile, file, text, parseKnowledge);

const isTag = (e: unknown, ...tags: string[]) => {
  const reason = isRecord(e) ? e.reason : undefined;
  const tag = isRecord(reason) ? reason._tag : undefined;
  return typeof tag === "string" && tags.includes(tag);
};

const internal = (e: unknown) =>
  e instanceof BardoError
    ? e
    : bardoError("INTERNAL", `File system error: ${String(messageOf(e))}`);

const errnoCode = (e: unknown): unknown => (isRecord(e) ? e.code : undefined);

/** The fields of a lock file, or null when its text is not a JSON object. */
const lockFields = (text: string): Record<string, unknown> | null => {
  try {
    const o: unknown = JSON.parse(text);
    return isRecord(o) ? o : null;
  } catch {
    return null;
  }
};

/**
 * When process `pid` started, which tells it from a later process given the same PID, or null
 * where that cannot be read. Linux: /proc/<pid>/stat, field 22. macOS: `ps -o lstart=`, a date
 * to the second, in UTC and the C locale so that every command reads the same text; two
 * processes started in the same second look the same, which keeps the lock held. Windows has
 * no cheap equivalent (a native module or a slow PowerShell call): there a lock naming a live
 * PID on this host stays held while that PID lives, whichever process has it now.
 */
export const startOf = (
  pid: number,
  platform: NodeJS.Platform = process.platform,
): number | string | null => {
  try {
    if (platform === "darwin") {
      const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
        encoding: "utf8",
        timeout: 1000,
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, LC_ALL: "C", TZ: "UTC0" },
      })
        .trim()
        .replace(/\s+/g, " ");
      return /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2} \d\d:\d\d:\d\d \d{4}$/.test(
        out,
      )
        ? out
        : null;
    }
    if (platform !== "linux") return null;
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const start = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
    return Number.isSafeInteger(start) ? start : null;
  } catch {
    return null;
  }
};

/** A temp file a lock file was written to before it was linked into place (files.ts `stage`). */
const LOCK_TEMP = /^lock(?:\.steal-[0-9a-f]{16})?\.(\d+)\.[0-9a-f]{8}\.tmp$/;

/** A commit context that carries the engine state it was made from. */
type EngineContext = CommitContext & { readonly state: EngineState };

/** What a file's header protects, or null when the text is no entity file. */
const protectionOf = (text: string): Protected | null => {
  try {
    const { header } = parseEntityFile(text);
    return header ? protectedOf(header) : null;
  } catch (e) {
    if (e instanceof EntityFileError) return null;
    throw e;
  }
};

/** One log line the repair set aside: the damaged bytes are kept in `archive`. */
export interface RepairedLog {
  readonly path: string;
  readonly line: number;
  readonly archive: string;
}

/** A State that passed `validState` holds its engine fields, so the throw is not a way to fail: it only narrows the type. */
const engineOf = (s: State): EngineState => {
  const engine = parseEngine(s);
  if (engine === null)
    throw new RangeError("a validated state holds its engine fields");
  return engine;
};

/** Why a folder `--campaign` or `BARDO_CAMPAIGN` names holds no campaign: fixed text, no path. */
const namedFolderFault = (
  source: string,
  kind: "missing" | "empty" | "file",
) =>
  kind === "missing"
    ? `The folder ${source} names does not exist.`
    : kind === "empty"
      ? `The folder ${source} names holds no bardo.json.`
      : `The folder ${source} names is a file, not a campaign folder.`;
const namedFolderHint = (source: string) =>
  `Check the folder ${source} names: bardo init makes a campaign in a new or empty folder (--here for one that holds other files).`;
/**
 * The NO_CAMPAIGN texts the error boundary may show as they are: they hold no path, which could
 * hold a hidden name before any lens exists (#75).
 */
export const NAMED_FOLDER_TEXTS: ReadonlySet<string> = new Set(
  ["--campaign", "BARDO_CAMPAIGN"].flatMap((s) => [
    ...(["missing", "empty", "file"] as const).map((k) =>
      namedFolderFault(s, k),
    ),
    namedFolderHint(s),
  ]),
);

/**
 * The campaign a command runs in: the folder `--campaign` names; else the nearest folder holding
 * bardo.json, from `cwd` up; else the one `BARDO_CAMPAIGN` names. The folder you stand in beats a
 * stale BARDO_CAMPAIGN, as the help and README say (#75).
 */
export const locateCampaign = (
  flag: string | null,
  env: string | null,
  cwd: string,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const holds = (dir: string) =>
      fs
        .exists(path.join(dir, "bardo.json"))
        .pipe(Effect.orElseSucceed(() => false));
    const named = (given: string, source: string) =>
      Effect.gen(function* () {
        const dir = path.resolve(cwd, given);
        if (yield* holds(dir)) return dir;
        const kind = yield* fs.stat(dir).pipe(
          Effect.map((s) => s.type),
          Effect.orElseSucceed(() => null),
        );
        return yield* bardoError(
          "NO_CAMPAIGN",
          namedFolderFault(
            source,
            kind === null ? "missing" : kind === "Directory" ? "empty" : "file",
          ),
          namedFolderHint(source),
        );
      });
    if (flag !== null) return yield* named(flag, "--campaign");
    let dir = path.resolve(cwd);
    for (;;) {
      if (yield* holds(dir)) return dir;
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
    if (env !== null) return yield* named(env, "BARDO_CAMPAIGN");
    return yield* bardoError("NO_CAMPAIGN");
  });

export interface Witnessed {
  readonly ctx: CommitContext;
  readonly session: string | null;
  readonly knowledge: (holder: string) => Knowledge;
  /** The event log, read under the lock; [] unless the commit asked for it (`{ events: true }`). */
  readonly events: readonly EventLine[];
}

export interface Committed<Output = unknown> {
  readonly plan: Plan<Output>;
  readonly seq: number;
  readonly event: EventLine;
  /** AGENTS.md as the store wrote it again after the event; absent when it did not. */
  readonly guide?: GuideWritten;
}

/** AGENTS.md written again: where the hand-edited file it replaced is kept, and whether there were notes. */
export interface GuideWritten {
  readonly kept: string | null;
  readonly notesKept: boolean;
}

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
    // a plain relative path (the store's own names) is joined without path.join's work
    const rootDir = path.join(root, ".");
    const rootPrefix = rootDir.endsWith(path.sep)
      ? rootDir
      : rootDir + path.sep;
    const plain =
      /^(?!\.{1,2}(?:\/|$))[^/\\]+(?:\/(?!\.{1,2}(?:\/|$))[^/\\]+)*$/;
    const abs = (rel: string) =>
      plain.test(rel)
        ? rootPrefix + (path.sep === "/" ? rel : rel.split("/").join(path.sep))
        : path.join(root, ...rel.split("/"));
    /** What the command read of each file it may write, compared again under the lock. */
    const reads = new Map<string, string | null>();
    const listings = new Map<string, string>();
    const texts = new Map<string, string | null>();

    /**
     * The file's text through `decode`, or null when there is none. A file over a parser's cap
     * comes back as its first cap + 1 bytes, which that parser refuses as too large; any other
     * file over its cap, and anything that is not a regular file, is refused here.
     */
    let rootResolved: string | null = null;
    const campaignRoot = () => {
      rootResolved ??= resolved(root) ?? root;
      return rootResolved;
    };
    const readCapped = (rel: string, decode: (b: Buffer) => string) => {
      const real = resolved(abs(rel));
      if (real === null) return null;
      if (!isUnder(campaignRoot(), real))
        throw bardoError(
          "BAD_FILE",
          `${rel} leads outside the campaign through a symbolic link.`,
          "Replace the link with a real file or folder.",
        );
      const cap = capOf(rel);
      const r = readBounded(real, cap.bytes, cap.parsed);
      if (r.kind === "absent") return null;
      if (r.kind === "not-file")
        throw bardoError(
          "BAD_FILE",
          `${rel} is not a regular file.`,
          nonFileHint(rel),
        );
      if (r.over && !cap.parsed)
        throw bardoError(
          "BAD_FILE",
          `${rel} is larger than ${Math.floor(cap.bytes / (1024 * 1024))} MB.`,
          "Fix the file by hand, then run bardo check.",
        );
      // the same bytes read again (a commit reads the log once per phase) give the same string, which
      // readLog takes as its own without comparing or parsing it again
      const last = decoded.get(rel);
      if (last?.decode === decode && last.bytes.equals(r.bytes))
        return last.text;
      const text = decode(r.bytes);
      decoded.set(rel, { bytes: r.bytes, decode, text });
      return text;
    };
    const decoded = new Map<
      string,
      { bytes: Buffer; decode: (b: Buffer) => string; text: string }
    >();
    const utf8Text = (b: Buffer) => utf8.decode(b);
    const rawText = (b: Buffer) => b.toString("utf8");
    const utf8 = new TextDecoder();
    // Bardo's own files and bardo.json, and the folders' listings, are read once per phase: before
    // the lock, under it while the command decides, and again after the decision, from which the
    // commit decides the rest. The store's writes forget them, and each write reads the disk (onDisk).
    const steady = new Map<string, string | null>();
    const steadyListings = new Map<string, readonly string[]>();
    /** The entities as this phase loaded them (loadEntities), until a write or the phase ends. */
    let loaded: Loaded | null = null;
    const forget = (rel: string) => {
      steady.delete(rel);
      steadyListings.delete(rel.slice(0, Math.max(0, rel.lastIndexOf("/"))));
      if (isEntityPath(rel) || shardNumber(rel) !== null) loaded = null;
    };
    const forgetAll = () => {
      steady.clear();
      steadyListings.clear();
      texts.clear();
      loaded = null;
    };
    const readRaw = (rel: string) =>
      Effect.try({
        try: () => {
          const kept = steady.get(rel);
          if (kept !== undefined) return kept;
          const text = readCapped(rel, utf8Text);
          if (STEADY_FILES.has(rel) || shardNumber(rel) !== null)
            steady.set(rel, text);
          return text;
        },
        catch: internal,
      });

    /**
     * The file as it is on disk now, past what this phase read of it: what a commit writes over,
     * skips or appends to is decided from it, so a hand edit made while the command decided is
     * never written over or appended to unseen.
     */
    const onDisk = (rel: string) =>
      Effect.suspend(() => {
        steady.delete(rel);
        return readRaw(rel);
      });

    const read = (rel: string) =>
      Effect.gen(function* () {
        if (!isSafePath(rel))
          return yield* bardoError("INTERNAL", `Unsafe path ${rel}.`);
        const text = yield* readRaw(rel);
        if (!reads.has(rel)) reads.set(rel, text);
        return text;
      });

    /** A folder's Markdown names, after checking the folder does not lead out of the campaign. */
    const listRaw = (folder: string) =>
      Effect.suspend(() => {
        const kept = steadyListings.get(folder);
        return kept === undefined
          ? listFolder(folder).pipe(
              Effect.tap((names) =>
                Effect.sync(() => steadyListings.set(folder, names)),
              ),
            )
          : Effect.succeed([...kept]);
      });
    const listFolder = (folder: string) =>
      Effect.gen(function* () {
        const real = yield* Effect.try({
          try: () => resolved(abs(folder)),
          catch: internal,
        });
        if (real !== null && !isUnder(campaignRoot(), real))
          return yield* bardoError(
            "BAD_FILE",
            `${folder}/ leads outside the campaign through a symbolic link.`,
            "Replace the link with a real folder.",
          );
        return yield* fs.readDirectory(abs(folder)).pipe(
          Effect.map((names) =>
            names.filter((n) => n.endsWith(".md") && !n.startsWith(".")).sort(),
          ),
          Effect.catchIf(
            (e) => isTag(e, "NotFound"),
            (): Effect.Effect<string[]> => Effect.succeed([]),
          ),
          Effect.mapError(internal),
        );
      });

    const listMarkdown = (folder: string) =>
      listRaw(folder).pipe(
        Effect.tap((names) =>
          Effect.sync(() => {
            if (!listings.has(folder)) listings.set(folder, names.join("/"));
          }),
        ),
      );

    /**
     * The world event `event` is perceived in as it is decided (core perceive): the campaign as
     * the plan leaves it, read without counting among the command's reads, and the log up to and
     * including the event. Null when bardo.json does not parse (then nothing can be perceived).
     */
    const sightWorld = (
      changes: Plan<unknown>["changes"],
      before: readonly EventLine[],
      event: EventLine,
      dice: readonly DiceLine[],
    ) =>
      Effect.gen(function* () {
        const written = new Map(changes.map((c) => [c.path, contentOf(c)]));
        const textOf = (rel: string) =>
          written.has(rel)
            ? Effect.succeed(written.get(rel) ?? null)
            : readRaw(rel);
        const configText = yield* textOf("bardo.json");
        const c = configText === null ? null : parseConfig(configText);
        if (c === null || !c.ok) return null;
        const overlay = new Map<string, string | null>();
        for (const [rel, text] of written)
          if (isEntityPath(rel)) overlay.set(rel, text);
        const files = yield* loadEntities({ record: false, overlay });
        const entities = files.map;
        const claims = new Map<string, readonly Claim[]>();
        for (const id of c.config.party) {
          const text = yield* textOf(knowledgePath(id));
          const k =
            text === null
              ? null
              : parsedKnowledge(abs(knowledgePath(id)), text);
          claims.set(id, k?.ok ? k.claims : []);
        }
        const events = [...before, event];
        const calendar = readCalendar(
          isModuleOn(c.config, "calendar")
            ? yield* textOf(CALENDAR_PATH)
            : null,
        ).calendar;
        return {
          world: {
            config: c.config,
            entities,
            calendar,
            claimsOf: (id: string) => claims.get(id) ?? [],
            retired: retiredOf(events),
            events,
            dice,
          } satisfies PerceiveWorld,
          files,
        };
      });

    const config = Effect.gen(function* () {
      const text = yield* read("bardo.json");
      if (text === null) return yield* bardoError("NO_CAMPAIGN");
      const c = parseConfig(text);
      if (!c.ok)
        return yield* c.newer
          ? bardoError(
              "CAMPAIGN_TOO_NEW",
              c.message,
              "Update Bardo (pnpm add -g @bardo-ttrpg/cli), then run the command again.",
            )
          : bardoError("BAD_CAMPAIGN", c.message, "Fix bardo.json by hand.");
      return c.config;
    });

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

    /** A file of factions/ as an entity: a faction's alone, and never a failure (SHARED_FOLDER). */
    const sharedEntity = (rel: string, text: string): Entity | null => {
      try {
        const e = parseEntity(rel, text);
        return e?.header.kind === "faction" ? e : null;
      } catch {
        return null;
      }
    };

    // Synchronous node:fs on purpose: with a seeded world (2,000 files) the cost was per-file
    // overhead in the Effect file system, so entity folders are read in one pass.
    const readEntityFile = (rel: string): string | null => {
      const cached = texts.get(rel);
      return cached !== undefined ? cached : readEntityFileNow(rel);
    };
    /** The file as it is on disk now, past this phase's reads: what an index entry is built from. */
    const readEntityFileNow = (rel: string): string | null => {
      const text = readCapped(rel, rawText);
      texts.set(rel, text);
      return text;
    };
    const parsedEntity = (
      rel: string,
      text: string,
      read: (rel: string, text: string) => Entity | null,
    ) => parsedText(keptEntity, abs(rel), text, (t) => read(rel, t));

    /** The index shards as this phase reads them: each one's entries, null for a damaged one. */
    const indexShards = Effect.gen(function* () {
      const shards = new Map<number, readonly IndexEntry[] | null>();
      for (let n = 0; n < INDEX_SHARDS; n++) {
        const rel = shardPath(n);
        const text = yield* readRaw(rel).pipe(Effect.orElseSucceed(() => ""));
        if (text === null) continue;
        shards.set(
          n,
          parsedText(keptShard, abs(rel), text, (t) =>
            parseShard(t, n, sha256Hex, INDEX_MADE),
          ),
        );
      }
      return shards;
    });

    /** Each entity file a command decided from: the hash of its text and the stamp it had then. */
    const seenEntities = new Map<
      string,
      { readonly hash: Sha256 | null; readonly stamp: FileStamp | null }
    >();
    const settleMs = options.settleMs ?? INDEX_SETTLE_MS;
    const stampAt = (rel: string) =>
      Effect.try({ try: () => stampOf(abs(rel)), catch: internal });

    /** An entity from an index entry: its body is read only when something asks for it. */
    const indexedEntity = (rel: string, header: EntityHeader): Entity => {
      let body: string | null = null;
      return Object.freeze({
        path: rel,
        header,
        get body() {
          if (body === null) {
            try {
              const text = readEntityFile(rel);
              body = text === null ? "" : parseEntityFile(text).body;
            } catch {
              body = "";
            }
          }
          return body;
        },
      });
    };

    /**
     * The entity files as they are now, through the index: a file whose stamp is the one its entry
     * recorded is not read; any other is read, hashed and parsed (once per text in this process).
     * `entries` is what the index should say of each file on disk. With `overlay`, the files a
     * plan writes are read from it instead, as the plan leaves them.
     */
    interface Loaded {
      readonly map: Map<string, Entity>;
      readonly paths: Set<string>;
      readonly entries: Map<string, IndexEntry>;
      readonly shards: ReadonlyMap<number, readonly IndexEntry[] | null>;
    }
    const loadEntities = (opts: {
      readonly record: boolean;
      readonly overlay?: ReadonlyMap<string, string | null>;
    }): Effect.Effect<Loaded, BardoError> =>
      Effect.gen(function* () {
        const overlay = opts.overlay;
        const listed: (readonly [string, readonly string[]])[] = [];
        for (const folder of ENTITY_FOLDERS)
          listed.push([
            folder,
            opts.record ? yield* listMarkdown(folder) : yield* listRaw(folder),
          ]);
        if (opts.record) {
          const files = listed.reduce((n, [, names]) => n + names.length, 0);
          if (files > MAX_ENTITIES)
            return yield* bardoError(
              "TOO_MANY_ENTITIES",
              `The entity folders hold ${files.toLocaleString("en-US")} Markdown files; Bardo reads at most ${MAX_ENTITIES.toLocaleString("en-US")}.`,
              "Remove or merge files in characters/, npcs/, places/ and things/ by hand, then run bardo check.",
            );
        }
        const shards = yield* indexShards;
        const indexed = new Map<string, IndexEntry>();
        for (const es of shards.values())
          for (const e of es ?? []) indexed.set(e.path, e);
        const map = new Map<string, Entity>();
        const paths = new Set<string>();
        const entries = new Map<string, IndexEntry>();
        const nowMs = Date.now();
        const add = (rel: string, folder: string, entity: Entity | null) => {
          if (!entity) return;
          const dup = map.get(entity.header.id);
          if (dup && folder === SHARED_FOLDER) return;
          if (dup) {
            if (overlay) return;
            throw bardoError(
              "BAD_FILE",
              `${rel} and ${dup.path} both use the id ${entity.header.id}.`,
            );
          }
          map.set(entity.header.id, entity);
        };
        const ordered = [...listed].sort(
          ([a], [b]) =>
            Number(a === SHARED_FOLDER) - Number(b === SHARED_FOLDER),
        );
        // one synchronous pass: an Effect per file costs more than the file system calls
        const pass = () => {
          for (const [folder, names] of ordered) {
            const reader =
              folder === SHARED_FOLDER ? sharedEntity : parseEntity;
            const all = new Set(names.map((n) => `${folder}/${n}`));
            if (overlay)
              for (const rel of overlay.keys())
                if (isEntityPath(rel) && rel.startsWith(`${folder}/`))
                  all.add(rel);
            for (const rel of overlay ? [...all].sort() : all) {
              paths.add(rel);
              if (!isSafePath(rel))
                throw bardoError("INTERNAL", `Unsafe path ${rel}.`);
              if (overlay?.has(rel)) {
                const text = overlay.get(rel) ?? null;
                if (text === null) continue;
                let e: Entity | null = null;
                try {
                  e = reader(rel, text);
                } catch {
                  e = null;
                }
                add(rel, folder, e);
                continue;
              }
              const stamp = stampOf(abs(rel));
              const regular =
                stamp !== null && stamp !== "other" ? stamp : null;
              const entry = indexed.get(rel);
              if (entry?.stamp && regular && sameStamp(entry.stamp, regular)) {
                entries.set(rel, entry);
                if (opts.record && !seenEntities.has(rel))
                  seenEntities.set(rel, { hash: entry.hash, stamp: regular });
                add(
                  rel,
                  folder,
                  entry.header && indexedEntity(rel, entry.header),
                );
                continue;
              }
              let text: string | null;
              let entity: Entity | null;
              // the text is read after the stamp, from the disk, never from what an earlier
              // phase read: an entry pairs a stamp only with the text the file held then or later
              try {
                text = readEntityFileNow(rel);
                entity = text === null ? null : parsedEntity(rel, text, reader);
              } catch (e) {
                // tolerant (an overlay): a file Bardo cannot read or parse is no entity
                if (overlay) continue;
                throw e;
              }
              if (text === null) {
                if (opts.record && !seenEntities.has(rel))
                  seenEntities.set(rel, { hash: null, stamp: null });
                continue;
              }
              const hash = sha256Hex(text);
              // an unsettled stamp stands for nothing: a write in the same clock tick keeps it
              const kept =
                regular && settled(regular, nowMs, settleMs) ? regular : null;
              if (opts.record && !seenEntities.has(rel))
                seenEntities.set(rel, { hash, stamp: kept });
              entries.set(rel, {
                path: rel,
                hash,
                stamp: kept,
                header: entity?.header ?? null,
              });
              add(rel, folder, entity);
            }
          }
        };
        yield* Effect.try({ try: pass, catch: internal });
        return { map, paths, entries, shards };
      });

    const entities = Effect.gen(function* () {
      if (loaded === null) loaded = yield* loadEntities({ record: true });
      return { map: loaded.map, paths: loaded.paths };
    });

    /** Whether an entity file is still as the command saw it: by its stamp, else by its hash. */
    const unchangedEntity = (
      rel: string,
      seen: { readonly hash: Sha256 | null; readonly stamp: FileStamp | null },
    ) =>
      Effect.gen(function* () {
        const stamp = yield* stampAt(rel);
        if (
          seen.stamp !== null &&
          stamp !== null &&
          stamp !== "other" &&
          sameStamp(seen.stamp, stamp)
        )
          return true;
        const text = yield* readRaw(rel);
        return (text === null ? null : sha256Hex(text)) === seen.hash;
      });

    /** Whether `before`, a file's text on disk now, is what the command read or saw of it. */
    const sawAs = (rel: string, before: string | null) => {
      if (reads.has(rel)) return reads.get(rel) === before;
      const seen = seenEntities.get(rel);
      if (seen !== undefined)
        return (before === null ? null : sha256Hex(before)) === seen.hash;
      return before === null;
    };

    const entity = (id: string) =>
      Effect.gen(function* () {
        if (!isValidId(id)) return null;
        for (const folder of ENTITY_FOLDERS) {
          // factions/ is read with the rest, which keep an id it shares (SHARED_FOLDER)
          if (folder === SHARED_FOLDER) continue;
          const rel = `${folder}/${id}.md`;
          const text = yield* read(rel);
          if (text === null) continue;
          // A case-insensitive file system opens npcs/Hollis.md as npcs/hollis.md. That file is
          // not named after the id: the scan below finds it by its own name, as everywhere else.
          if (!(yield* listRaw(folder)).includes(`${id}.md`)) continue;
          const e = yield* Effect.try({
            try: () => parseEntity(rel, text),
            catch: internal,
          });
          if (e && e.header.id === id) return e;
        }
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
        const k = parsedKnowledge(abs(rel), text);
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

    const eventLog = Effect.gen(function* () {
      const text = (yield* readRaw(EVENTS)) ?? "";
      return parsedLog(abs(EVENTS), text, parseEventLine);
    });
    const logs = Effect.gen(function* () {
      const events = yield* eventLog;
      const d = (yield* readRaw(DICE)) ?? "";
      return { events, dice: parsedLog(abs(DICE), d, parseDiceLine) };
    });

    /**
     * What the setup gate decides from: the phase from the event log (never from the file alone),
     * the session-zero text and the party.
     */
    const setupWorld = Effect.gen(function* () {
      const sessionZeroText = yield* readRaw(SESSION_ZERO_PATH);
      const events = (yield* eventLog).lines;
      const cfg = yield* Effect.result(config);
      const st = yield* Effect.result(state);
      const logPhase = setupPhase(events, sessionZeroText);
      const mirror = st._tag === "Success" ? mirroredPhase(st.success) : null;
      return {
        phase: gatePhase(logPhase, mirror),
        logPhase,
        mirror,
        events,
        revision: st._tag === "Success" ? st.success.revision : 0,
        sessionZeroText,
        party: cfg._tag === "Success" ? cfg.success.party : [],
      } satisfies GateWorld & Record<string, unknown>;
    });

    const state = Effect.gen(function* () {
      const text = yield* readRaw(STATE);
      if (text === null) {
        // a missing state is a new campaign's only while the log holds no event: with events in
        // it, starting over would reset the clock, clocks, stock and rumours without a word (#73).
        // A pending journal restores the state itself; an unreadable log is reported where the
        // log is read (lens-modes.test); a torn line alone is no event.
        const quiet = Effect.orElseSucceed(() => null);
        const log = yield* readRaw(EVENTS).pipe(quiet);
        const pending = yield* readRaw(JOURNAL).pipe(quiet);
        if (
          pending === null &&
          log?.split("\n").some((l) => parseEventLine(l) !== null)
        )
          return yield* bardoError(
            "BAD_CAMPAIGN",
            ".bardo/state.json is missing, but the event log holds events: Bardo will not start the game state over.",
            "Put .bardo/state.json back from a copy or version control.",
          );
        const fresh: State = { bardo: 1, revision: 0, clock: 0 };
        return fresh;
      }
      const s = parseState(text);
      if (s === null)
        return yield* bardoError(
          "BAD_CAMPAIGN",
          ".bardo/state.json cannot be read.",
        );
      // events happened but their log is gone: a command would start the log over, and session
      // zero, the clocks and undo would read it as a new campaign (#74). A pending journal
      // writes the log itself; an unreadable log is reported where the log is read.
      if (s.revision > 0) {
        const quiet = Effect.orElseSucceed(() => "");
        const log = yield* readRaw(EVENTS).pipe(quiet);
        const pending = yield* readRaw(JOURNAL).pipe(quiet);
        // missing, or emptied: no line of it is an event (PR #87 review)
        const none =
          log === null ||
          !log.split("\n").some((l) => parseEventLine(l) !== null);
        if (none && pending === null)
          return yield* bardoError(
            "BAD_CAMPAIGN",
            `.bardo/events.jsonl ${log === null ? "is missing" : "holds no events"}, but .bardo/state.json says ${s.revision === 1 ? "1 event" : `${s.revision} events`} happened: Bardo will not start the log over.`,
            "Put .bardo/events.jsonl back from a copy or version control.",
          );
      }
      return s;
    });

    const undoBlob = (seq: number) =>
      Effect.gen(function* () {
        const text = yield* readRaw(undoBlobPath(seq));
        return text === null ? null : parseUndoBlob(text);
      });

    /**
     * Where a path leads: "inside" the campaign, "outside" it through a link, or "blocked" by a
     * file (named by `at`) standing where one of its folders should be.
     */
    let realRoot: string | null = null;
    const contained = (rel: string) =>
      Effect.try({
        try: (): Containment => {
          if (realRoot === null) {
            const r = realPathOf(root);
            if (r === "missing" || r === "unresolved")
              throw new Error(
                `The campaign folder ${root} cannot be resolved.`,
              );
            realRoot = r;
          }
          return containmentOf(root, realRoot, rel);
        },
        catch: internal,
      });
    const mustContain = (rel: string) =>
      Effect.gen(function* () {
        const c = yield* contained(rel);
        if (c.kind === "blocked")
          return yield* bardoError(
            "BAD_FILE",
            `${c.at} is a file, not a folder, so ${rel} cannot be written.`,
            "Move the file away, then run bardo check.",
          );
        if (c.kind === "outside")
          return yield* bardoError(
            "BAD_FILE",
            `${rel} leads outside the campaign through a symbolic link.`,
            "Replace the link with a real file or folder.",
          );
      });

    const nonFile = (rel: string) =>
      Effect.try({ try: () => isNonFile(abs(rel)), catch: internal });
    /** Refuses before anything is written when a folder (or a pipe) sits where a file goes. */
    const mustBeFileOrAbsent = (rel: string) =>
      Effect.gen(function* () {
        if (yield* nonFile(rel))
          return yield* bardoError(
            "BAD_FILE",
            `${rel} is not a regular file.`,
            nonFileHint(rel),
          );
      });

    /**
     * Bardo's own files a commit writes whatever it changes: each must be a regular file of its
     * own, not a symbolic link (even one inside the campaign), and a log, appended in place, must
     * have no other name. Checked under the lock before anything is written, so a refusal
     * changes nothing.
     */
    const ownFileSound = (rel: string) =>
      Effect.gen(function* () {
        yield* mustContain(rel);
        if (yield* Effect.try({ try: () => isLink(abs(rel)), catch: internal }))
          return yield* bardoError(
            "BAD_FILE",
            `${rel} is a symbolic link; Bardo keeps its own files as real files.`,
            "Replace the link with the file it points to, then run bardo check.",
          );
        yield* mustBeFileOrAbsent(rel);
        if (
          (rel === EVENTS || rel === DICE) &&
          (yield* Effect.try({
            try: () => linkCount(abs(rel)),
            catch: internal,
          })) > 1
        )
          return yield* logRefusal(rel, "linked");
      });
    const OWN_FILES = [JOURNAL, STATE, EVENTS, DICE] as const;
    const ownFilesSound = Effect.forEach(OWN_FILES, ownFileSound, {
      discard: true,
    });
    /** What `ownFilesSound` would refuse, every problem, for `check` to report. */
    const ownFileProblems = Effect.gen(function* () {
      const out: BardoError[] = [];
      for (const rel of OWN_FILES) {
        const r = yield* Effect.result(ownFileSound(rel));
        if (r._tag === "Failure" && r.failure.code === "BAD_FILE")
          out.push(r.failure);
      }
      return out;
    });

    const ensureDir = (rel: string) =>
      fs
        .makeDirectory(path.dirname(abs(rel)), { recursive: true })
        .pipe(Effect.mapError(internal));

    // Windows: a rename can fail with EPERM (or a remove with Busy), so both are retried.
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
        forget(rel);
        yield* mustContain(rel);
        yield* ensureDir(rel);
        const staged = yield* Effect.try({
          try: () => stage(abs(rel), content, campaignRoot()),
          catch: internal,
        });
        if (staged === "outside")
          return yield* bardoError(
            "BAD_FILE",
            `${rel} leads outside the campaign through a symbolic link.`,
            "Replace the link with a real file or folder.",
          );
        let renamed = false;
        yield* retryBusy(fs.rename(staged.tmp, staged.target)).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              renamed = true;
            }),
          ),
          Effect.onError(() => Effect.sync(() => removeTemp(staged.tmp))),
          Effect.ensuring(Effect.sync(() => releaseStaged(staged, renamed))),
        );
        if (staged.dir === null) yield* syncDir(rel);
      }).pipe(Effect.mapError(internal));

    const remove = (rel: string) =>
      Effect.gen(function* () {
        texts.delete(rel);
        forget(rel);
        yield* mustContain(rel);
        yield* retryBusy(fs.remove(abs(rel))).pipe(
          Effect.catchIf(
            (e) => isTag(e, "NotFound"),
            () => Effect.void,
          ),
        );
      }).pipe(Effect.mapError(internal));

    const logRefusal = (rel: string, why: AppendRefusal) =>
      why === "linked"
        ? bardoError(
            "BAD_FILE",
            `${rel} has another name (a hard link), so Bardo will not append to it.`,
            "Replace it with a copy of its own (copy the file, remove the original, rename the copy).",
          )
        : bardoError(
            "BAD_FILE",
            `${rel} is not a regular file.`,
            nonFileHint(rel),
          );

    const appendNew = (rel: string, wanted: readonly string[]) =>
      Effect.gen(function* () {
        const text = (yield* onDisk(rel)) ?? "";
        const add = wanted.filter((l) => !hasLine(text, l));
        if (!add.length) return;
        yield* mustContain(rel);
        yield* ensureDir(rel);
        let prefix = text !== "" && !text.endsWith("\n") ? "\n" : "";
        // a torn last line that begins the first line to add is that line, cut off by a crash
        // while it was written: cut it off at its first byte and write the whole line (#73)
        const first = add[0];
        if (prefix !== "" && first !== undefined) {
          const bytes = yield* Effect.try({
            try: () => readFileSync(abs(rel)),
            catch: internal,
          });
          const torn = tornTail(bytes);
          if (cutFrom(first, torn)) {
            yield* Effect.try({
              try: () => truncateSync(abs(rel), bytes.length - torn.length),
              catch: internal,
            });
            prefix = "";
          }
        }
        forget(rel);
        const refused = yield* Effect.try({
          try: () =>
            appendTo(abs(rel), prefix + add.map((l) => `${l}\n`).join("")),
          catch: internal,
        });
        if (refused) return yield* logRefusal(rel, refused);
      }).pipe(Effect.mapError(internal));

    const tailSeq = Effect.gen(function* () {
      const { lines } = yield* eventLog;
      return lastSeq(lines);
    });

    const host = hostname();
    const ns = (() => {
      try {
        return readlinkSync("/proc/self/ns/pid");
      } catch {
        return undefined;
      }
    })();
    // read when a lock is first taken: on macOS it costs a ps
    let start: ReturnType<typeof startOf> | undefined;
    const lockBody = (token: string) => {
      if (start === undefined) start = startOf(process.pid);
      return JSON.stringify({
        pid: process.pid,
        host,
        ns,
        start,
        ts: now().getTime(),
        token,
      });
    };
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return errnoCode(e) === "EPERM";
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
    const takeover = (text: string | null, rel: string) =>
      Effect.gen(function* () {
        if (text === null) return null;
        const l = lockFields(text);
        const pid = l?.pid;
        const lockHost = l?.host;
        const ts = l?.ts;
        if (
          lockHost === host &&
          l?.ns === ns &&
          typeof pid === "number" &&
          Number.isSafeInteger(pid) &&
          pid > 0
        ) {
          if (!alive(pid)) return { ok: true } as const;
          // a start time unknown on either side (an older lock, a hidden /proc, no ps) is no
          // mismatch; it is read only now, as on macOS that costs a ps
          const was = l?.start;
          if (typeof was !== "number" && typeof was !== "string") return null;
          const is = startOf(pid);
          return is === null || was === is ? null : ({ ok: true } as const);
        }
        const at = now().getTime();
        // A time in the future (or no whole number of milliseconds) is no age: the file's is used.
        const age =
          typeof lockHost === "string" &&
          typeof ts === "number" &&
          Number.isSafeInteger(ts) &&
          ts >= 0 &&
          ts <= at
            ? at - ts
            : yield* mtimeAge(rel);
        if (age <= LOCK_UNVERIFIABLE_MS) return null;
        const minutes = Math.floor(age / 60_000);
        const shownHost =
          typeof lockHost === "string" && /^[\w.-]{1,64}$/.test(lockHost)
            ? ` (${lockHost})`
            : "";
        const message =
          typeof lockHost === "string"
            ? `Took over a campaign lock from another computer or sandbox${shownHost}, ${minutes} minutes old. If a bardo command is still running there, its changes may conflict: run bardo check.`
            : `Took over a campaign lock that could not be read, ${minutes} minutes old. Run bardo check.`;
        return {
          ok: true,
          warning: { code: "LOCK_TAKEN_OVER", message, path: LOCK },
        } as const;
      });
    /**
     * Runs `use` with `create`, which creates the lock file `rel` holding `body` and fails with
     * AlreadyExists while it exists. The body is written and synced once, to a temp file in
     * `.bardo/`, and each `create` links it to `rel`: the lock never exists without its body,
     * which an empty lock (a command stopped between creating and writing it) lacked, so it
     * could not be checked and was held for 10 minutes. The temp file is removed when `use`
     * ends; one left by a stopped command is removed by the next command to take the lock.
     */
    const withLockFile = <A, E>(
      rel: string,
      body: string,
      use: (create: Effect.Effect<void, unknown>) => Effect.Effect<A, E>,
    ) =>
      Effect.gen(function* () {
        const staged = yield* Effect.try({
          try: () => stage(abs(rel), body, campaignRoot()),
          catch: internal,
        });
        if (staged === "outside")
          return yield* bardoError(
            "BAD_FILE",
            `${rel} leads outside the campaign through a symbolic link.`,
            "Replace the link with a real folder.",
          );
        let linked = false;
        const create = Effect.gen(function* () {
          yield* fault("lock-temp").pipe(Effect.orDie);
          // Windows: linking to a lock another command is deleting fails with EPERM
          const got = yield* Effect.result(
            retryBusy(fs.link(staged.tmp, staged.target)),
          );
          if (got._tag === "Success") {
            linked = true;
            return;
          }
          if (isTag(got.failure, "AlreadyExists"))
            return yield* Effect.fail(got.failure);
          // A file system without hard links (FAT, some network shares), or a temp file another
          // command removed: the lock is opened and written as before, which a command stopped
          // in between leaves empty.
          yield* Effect.scoped(
            Effect.gen(function* () {
              const f = yield* retryBusy(fs.open(abs(rel), { flag: "wx" }));
              yield* f.writeAll(new TextEncoder().encode(body));
              yield* f.sync;
            }),
          );
        });
        return yield* use(create).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              removeTemp(staged.tmp);
              releaseStaged(staged, linked);
            }),
          ),
        );
      });
    /** Removes the lock temp files of processes no longer running here; best effort. */
    const clearLockTemps = fs.readDirectory(abs(".bardo")).pipe(
      Effect.flatMap((names) =>
        Effect.forEach(
          names,
          (n) => {
            const pid = Number(LOCK_TEMP.exec(n)?.[1]);
            return pid > 0 && pid !== process.pid && !alive(pid)
              ? remove(`.bardo/${n}`).pipe(Effect.ignore)
              : Effect.void;
          },
          { discard: true },
        ),
      ),
      Effect.ignore,
    );
    const clearAbandoned = (
      target: string,
      seen: string,
      depth = 0,
    ): Effect.Effect<void, BardoError> =>
      Effect.gen(function* () {
        const guard = `${LOCK}.steal-${sha256Hex(seen).slice(0, 16)}`;
        const token = randomBytes(8).toString("hex");
        const got = yield* Effect.result(
          withLockFile(guard, lockBody(token), (create) => create),
        );
        if (got._tag === "Failure") {
          if (!isTag(got.failure, "AlreadyExists"))
            return yield* internal(got.failure);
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
      const deadline = Date.now() + (options.lockWaitMs ?? LOCK_WAIT_MS);
      return yield* withLockFile(LOCK, lockBody(token), (create) =>
        Effect.gen(function* () {
          for (;;) {
            const got = yield* Effect.result(create);
            if (got._tag === "Success") {
              yield* clearLockTemps;
              return token;
            }
            if (!isTag(got.failure, "AlreadyExists"))
              return yield* internal(got.failure);
            const seen = yield* readRaw(LOCK);
            if (seen === null) continue;
            if ((yield* takeover(seen, LOCK)) !== null) {
              yield* clearAbandoned(LOCK, seen);
              if ((yield* readRaw(LOCK)) !== seen) continue;
            }
            if (Date.now() > deadline)
              return yield* bardoError(
                "LOCK_TIMEOUT",
                undefined,
                "Try again. Bardo never takes the lock from a running command; if none is running, remove .bardo/lock by hand.",
              );
            yield* Effect.sleep(
              `${10 + Math.floor(Math.random() * 30)} millis`,
            );
          }
        }),
      );
    });
    const owns = (token: string) => holds(LOCK, token);
    function holds(rel: string, token: string) {
      return Effect.gen(function* () {
        const text = yield* readRaw(rel).pipe(Effect.orElseSucceed(() => null));
        if (text === null) return false;
        return lockFields(text)?.token === token;
      });
    }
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
        acquire.pipe(
          Effect.tap(() => Effect.sync(forgetAll)),
          Effect.tap(() => fault("lock").pipe(Effect.orDie)),
        ),
        body,
        (token) => release(token).pipe(Effect.ensuring(Effect.sync(forgetAll))),
      );
    // While the upgrade of a format-1 campaign commits, its steps are named upgrade-<step>, so a
    // test can stop it there without stopping the command's own commit at <step>.
    let upgrading = false;
    const step = (name: string) =>
      fault(upgrading ? `upgrade-${name}` : name).pipe(Effect.orDie);

    const preflight = (j: Journal) =>
      Effect.gen(function* () {
        const conflicts: string[] = [];
        for (const w of j.writes) {
          const now = yield* onDisk(w.path);
          const cur = now === null ? null : sha256Hex(now);
          const after = w.content === null ? null : sha256Hex(w.content);
          if (cur !== after && cur !== w.before) conflicts.push(w.path);
        }
        const raw = (yield* onDisk(EVENTS)) ?? "";
        const log = parsedLog(abs(EVENTS), raw, parseEventLine);
        const tail = lastSeq(log.lines);
        if (tail >= j.seq && !hasLine(raw, j.event)) conflicts.push(EVENTS);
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
          const now = yield* onDisk(w.path);
          const after = w.content === null ? null : sha256Hex(w.content);
          if ((now === null ? null : sha256Hex(now)) === after) continue;
          yield* own(token);
          if (w.content === null) yield* remove(w.path);
          else yield* writeAtomic(w.path, w.content);
        }
        yield* step("files");
        for (const w of j.index ?? []) {
          yield* own(token);
          const n = shardNumber(w.path);
          const readable =
            w.content !== null &&
            n !== null &&
            parseShard(w.content, n, sha256Hex, INDEX_MADE) !== null;
          if (readable && w.content !== null)
            yield* writeAtomic(w.path, w.content);
          else yield* remove(w.path);
        }
        yield* step("index");
        yield* own(token);
        const st = yield* state;
        yield* writeAtomic(
          STATE,
          stateText(
            Math.max(j.state.revision, st.revision),
            engineOf(j.state),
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
        return yield* bad(
          "it is damaged, or writes a file Bardo does not manage or could not read back",
        );
      for (const rel of [
        ...j.writes.map((w) => w.path),
        ...(j.prune ? [j.prune] : []),
        undoBlobPath(j.seq),
      ]) {
        const c = yield* contained(rel);
        if (c.kind === "blocked")
          return yield* bad(`${c.at} is a file, not a folder`);
        if (c.kind === "outside")
          return yield* bad(`${rel} leads outside the campaign`);
      }
      for (const rel of [
        ...j.writes.map((w) => w.path),
        ...(j.prune ? [j.prune] : []),
        ...(j.undo ? [undoBlobPath(j.seq)] : []),
      ])
        if (yield* nonFile(rel))
          return yield* bad(`${rel} is not a regular file`);
      return j;
    });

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
      // the files it writes, by path, so a view that hides a name in one says how to see it
      return {
        ...issue(
          "PENDING_RECOVERY",
          `Command ${j.success.seq} stopped before it finished (it writes ${j.success.writes.map((w) => w.path).join(", ") || "no files"}). The next command that changes the campaign (for example bardo check --accept) completes it.`,
        ),
        writes: j.success.writes.map((w) => ({ path: w.path })),
      };
    });

    /**
     * A journal a stopped command left, rolled forward; the command stopped before it wrote
     * AGENTS.md again, so a journal that writes bardo.json syncs the guide too (review m7 P3-7).
     */
    const recoverJournal = (j: Journal, token: string) =>
      Effect.gen(function* () {
        yield* rollForward(j, token);
        if (j.writes.some((w) => w.path === "bardo.json"))
          yield* syncGuide({ always: false, force: false, seq: j.seq, token });
      });

    const recover = Effect.gen(function* () {
      if ((yield* readRaw(JOURNAL)) === null) return false;
      return yield* withLock((token) =>
        Effect.gen(function* () {
          const j = yield* pendingJournal;
          if (!j) return false;
          yield* ownFilesSound;
          yield* logsSound(j);
          yield* recoverJournal(j, token);
          return true;
        }),
      );
    });

    const LOGS: readonly {
      readonly path: string;
      readonly parse: (line: string) => unknown;
    }[] = [
      { path: EVENTS, parse: parseEventLine },
      { path: DICE, parse: parseDiceLine },
    ];
    const logDamage = Effect.gen(function* () {
      const out: { path: string; text: string; repair: LogRepair }[] = [];
      for (const l of LOGS) {
        const text = (yield* readRaw(l.path)) ?? "";
        const repair = parsedLog(abs(l.path), text, l.parse).bad.length
          ? logRepair(text, l.parse)
          : null;
        if (repair) out.push({ path: l.path, text, repair });
      }
      return out;
    });
    /**
     * Refuses to write while a log holds a line that does not parse: a line appended after it
     * would bury it, and check --fix repairs only a torn last line (#73). The one exception is a
     * torn last line, the log's only damage, that begins the first line of the pending journal
     * the log does not hold yet: that line, which recovery puts back whole (appendNew).
     */
    const logsSound = (j: Journal | null) =>
      Effect.gen(function* () {
        for (const d of yield* logDamage) {
          if (j !== null && d.repair.ok) {
            const next = (d.path === EVENTS ? [j.event] : j.dice).find(
              (l) => !hasLine(d.text, l),
            );
            const bytes = yield* Effect.try({
              try: () => readFileSync(abs(d.path)),
              catch: internal,
            });
            if (next !== undefined && cutFrom(next, tornTail(bytes))) continue;
          }
          return yield* bardoError(
            "BAD_CAMPAIGN",
            d.repair.ok
              ? `${d.path} ends with a torn line (line ${d.repair.line}): a command stopped while writing it. Nothing was changed.`
              : `${d.path} line ${d.repair.line} does not parse, and lines added after it would bury it. Nothing was changed.`,
            d.repair.ok
              ? "Run bardo check --fix to repair it, then run the command again."
              : "Fix or remove that line by hand (keep a copy), then run bardo check.",
          );
        }
      });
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
        const done: RepairedLog[] = [];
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

    const clearGuards = Effect.gen(function* () {
      const names = (yield* fs
        .readDirectory(abs(".bardo"))
        .pipe(Effect.orElseSucceed((): string[] => [])))
        .filter((n) => /^lock\.steal-[0-9a-f]{16}$/.test(n))
        .sort();
      if (!names.length) return [];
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

    type Deciding<D> = (ctx: CommitContext) => D | Effect.Effect<D, BardoError>;
    const stale = (what: string) =>
      bardoError(
        "STALE",
        `${what} changed while the command ran.`,
        "Run the command again.",
      );
    /** Work done under the lock after the stale checks and before the command decides. */
    type Prepare = (token: string) => Effect.Effect<void, BardoError>;
    const nothingFirst: Prepare = () => Effect.void;

    function commit<O>(
      decide: Deciding<Plan<O> | Refusal>,
    ): Effect.Effect<Committed<O>, BardoError>;
    function commit<O, N>(
      decide: Deciding<Plan<O> | Noop<N> | Refusal>,
    ): Effect.Effect<Committed<O> | Unchanged<N>, BardoError>;
    function commit<O, N>(
      decide: Deciding<Plan<O> | Noop<N> | Refusal>,
    ): Effect.Effect<Committed<O> | Unchanged<N>, BardoError> {
      return commitAfter(nothingFirst, decide);
    }

    /**
     * Repairs the torn last line of the event and dice logs under the lock, then commits what
     * `decide` makes of the repairs (the plan that records them).
     */
    const commitRepairing = <O>(
      decide: (
        ctx: CommitContext,
        repaired: readonly RepairedLog[],
      ) => Plan<O> | Refusal,
    ): Effect.Effect<
      {
        readonly committed: Committed<O>;
        readonly repaired: readonly RepairedLog[];
      },
      BardoError
    > => {
      let repaired: readonly RepairedLog[] = [];
      const repair: Prepare = (token) =>
        repairLogs(token).pipe(
          Effect.tap((done) =>
            Effect.sync(() => {
              repaired = done;
            }),
          ),
          Effect.asVoid,
        );
      return commitAfter(repair, (ctx) => decide(ctx, repaired)).pipe(
        Effect.map((committed) => ({ committed, repaired })),
      );
    };

    /**
     * The index shards to write so the index says what each entity file holds once the plan's
     * changes are written: a file the plan writes gets the hash and header of its new text, and
     * no stamp until a later command sees it settled.
     */
    const indexAfter = (
      files: Loaded,
      changes: Plan<unknown>["changes"],
    ): IndexWrite[] => {
      const next = new Map(files.entries);
      for (const c of changes) {
        if (!isEntityPath(c.path)) continue;
        const text = contentOf(c);
        next.delete(c.path);
        if (text === null) continue;
        const shared = c.path.startsWith(`${SHARED_FOLDER}/`);
        let header: EntityHeader | null;
        try {
          header =
            (shared ? sharedEntity : parseEntity)(c.path, text)?.header ?? null;
        } catch {
          continue;
        }
        next.set(c.path, {
          path: c.path,
          hash: sha256Hex(text),
          stamp: null,
          header,
        });
      }
      return indexWrites(files.shards, next.values(), sha256Hex, INDEX_MADE);
    };

    /**
     * Writes one decided plan as event `seq`, under the lock: the gates (registry, module, setup),
     * the read-back and path checks, the journal, then the roll forward. `upgraded`: bardo.json
     * was upgraded to format 2 earlier in this commit, so a bardo.json this plan decided from the
     * old file is written at format 2.
     */
    const writePlan = <O>(
      decided: Plan<O>,
      st: State,
      seq: number,
      ctx: EngineContext,
      token: string,
      upgraded: boolean,
    ): Effect.Effect<Committed<O>, BardoError> =>
      Effect.gen(function* () {
        const upgradedPlan: Plan<O> = upgraded
          ? {
              ...decided,
              changes: decided.changes.map((c) =>
                c.path === "bardo.json" && !isRemoval(c)
                  ? { ...c, content: upgradedConfigText(c.content) }
                  : c,
              ),
            }
          : decided;
        // a learner who witnesses a change of what learn --condition told them leaves its told time
        const plan = settleTold(upgradedPlan, ctx.state);
        if (plan.state && !readableEngine(plan.state))
          return yield* bardoError(
            "INTERNAL_STATE",
            "The command would write a .bardo/state.json that Bardo could not read back. Nothing was changed.",
            "This is a hand edit of .bardo/state.json or a Bardo bug. Run bardo check: STATE_EDITED says the file was edited, so put back what was there (from a copy or version control); without it, report it at https://github.com/bardo-ttrpg/bardo-cli/issues. Running the command again with other input will not help.",
          );
        const spec = eventSpecOf(plan);
        if (spec === null)
          return yield* bardoError(
            "INTERNAL",
            `No event kind ${plan.command} is registered.`,
          );
        if (spec.module !== "core") {
          const text = yield* readRaw("bardo.json");
          const c = text === null ? null : parseConfig(text);
          if (!c?.ok)
            return yield* bardoError(
              "BAD_CAMPAIGN",
              "bardo.json cannot be read.",
              "Fix bardo.json by hand.",
            );
          if (!isModuleOn(c.config, spec.module))
            return yield* fromRefusal(moduleOffRefusal(spec.module));
        }
        const gate = yield* setupWorld;
        const waiting = setupGate(plan.command, gate, plan.data);
        if (waiting) return yield* fromRefusal(waiting);
        const paused = pauseGate(plan.command, plan.data, gate.events);
        if (paused) return yield* fromRefusal(paused);
        const mirror = nextMirror(
          gate.mirror,
          gate.logPhase,
          {
            command: plan.command,
            data: plan.data,
            undoes: plan.undoes,
          },
          gate.events,
        );
        // A campaign made before session zero keeps no mirror: it has no gate to guard.
        const { [SETUP_STATE_KEY]: _old, ...rest } = st;
        const mirrored: State =
          mirror === "legacy"
            ? { ...rest, bardo: 1, revision: st.revision, clock: st.clock }
            : { ...st, [SETUP_STATE_KEY]: mirror };
        for (const c of plan.changes) {
          // First, so a hand-named entity file (npcs/Hollis.md) is the BAD_INPUT `check`
          // warns about (ID_MISMATCH), not the gate's INTERNAL.
          if (isAgentFilePath(c.path))
            return yield* fromRefusal(refuseAgentFile(c.path));
          const unreadable = validateWrite(c.path, contentOf(c));
          if (unreadable) return yield* fromRefusal(unreadable);
          if (!isWritablePath(c.path))
            return yield* bardoError("INTERNAL", `Unsafe path ${c.path}.`);
          if (!specWrites(spec, fileKindOf(c.path)?.id ?? null))
            return yield* bardoError(
              "INTERNAL",
              `A ${plan.command} event may not write ${c.path}.`,
            );
          yield* mustContain(c.path);
          yield* mustBeFileOrAbsent(c.path);
        }
        for (const rel of [
          ...(plan.undoable ? [undoBlobPath(seq)] : []),
          ...(seq > UNDO_KEEP ? [undoBlobPath(seq - UNDO_KEEP)] : []),
        ]) {
          yield* mustContain(rel);
          yield* mustBeFileOrAbsent(rel);
        }
        const files: FileChange[] = [];
        const images: UndoBlob["files"][number][] = [];
        const writes: JournalWrite[] = [];
        for (const c of plan.changes) {
          const before = yield* onDisk(c.path);
          if (!sawAs(c.path, before)) return yield* stale(c.path);
          const beforeHash = before === null ? null : sha256Hex(before);
          const written = contentOf(c);
          const afterHash = written === null ? null : sha256Hex(written);
          files.push({
            path: c.path,
            before: beforeHash,
            after: afterHash,
          });
          images.push({ path: c.path, before, after: afterHash });
          writes.push({
            path: c.path,
            content: written,
            before: beforeHash,
          });
        }
        const protect = new Map<string, Protected>();
        const note = (rel: string, text: string | null) => {
          if (text === null || !isEntityPath(rel)) return;
          const p = protectionOf(text);
          if (p) protect.set(JSON.stringify(p), p);
        };
        for (const [i, c] of plan.changes.entries()) {
          note(c.path, images[i]?.before ?? null);
          note(c.path, contentOf(c));
        }
        for (const a of plan.adopt) {
          files.push({ path: a.path, before: a.hash, after: a.hash });
          note(a.path, yield* readRaw(a.path));
        }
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
        const unseen: EventLine = {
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
            ...(r.secretStat === undefined ? {} : { secretStat: r.secretStat }),
            ...(r.naturalBand === undefined
              ? {}
              : { naturalBand: r.naturalBand }),
            ...(r.gm === undefined ? {} : { gm: r.gm }),
            ...(r.table === undefined ? {} : { table: r.table }),
            ...(r.entry === undefined ? {} : { entry: r.entry }),
            ...(r.effect === undefined ? {} : { effect: r.effect }),
            ...(r.mod === undefined ? {} : { mod: r.mod }),
            ...(r.modReason === undefined ? {} : { modReason: r.modReason }),
            ...(r.label === undefined ? {} : { label: r.label }),
            ...(r.seeded === undefined ? {} : { seeded: r.seeded }),
          })),
          ...plan.voids.map((id) => ({
            v: LOG_VERSION,
            type: "void" as const,
            id,
            seq,
            ts: ctx.ts,
          })),
        ];
        const seenIn = yield* sightWorld(
          plan.changes,
          gate.events,
          unseen,
          dice,
        );
        const event: EventLine =
          seenIn === null
            ? unseen
            : { ...unseen, sights: perceive(unseen, seenIn.world) };
        const index =
          seenIn === null ? [] : indexAfter(seenIn.files, plan.changes);
        const journal: Journal = {
          v: 2,
          seq,
          writes,
          undo: plan.undoable
            ? {
                v: 1,
                seq,
                files: images,
                ...(plan.state
                  ? {
                      state: {
                        before: engineFields(ctx.state),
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
            ? stateObject(seq, plan.state, mirrored)
            : { ...mirrored, revision: seq },
          ...(index.length ? { index } : {}),
        };
        yield* own(token);
        yield* writeAtomic(JOURNAL, JSON.stringify(journal));
        yield* step("journal");
        yield* rollForward(journal, token);
        options.onCommit?.({ seq, command: plan.command });
        return { plan, seq, event } satisfies Committed<O>;
      });

    /** What Bardo would do with AGENTS.md for the campaign `configText` describes (core's decideGuide). */
    const guidePlan = (
      configText: string | null,
      opts: { readonly force: boolean; readonly always: boolean },
    ) =>
      Effect.gen(function* () {
        const c = parseConfig(configText ?? "");
        if (!c.ok) return null;
        const on = modulesOn(c.config);
        const text = yield* readRaw(GUIDE_PATH);
        const body = guideBody(c.config.name, on);
        return {
          on,
          text,
          body,
          plan: decideGuide({ text, on, body, ...opts }),
        };
      });

    /**
     * A command that switches modules (EventSpec.guide "switch") refuses, before it writes
     * anything, while AGENTS.md has hand edits that would leave the guide out of step; --force
     * writes the guide over them after the event, keeping a copy.
     */
    const guideBlocks = (p: Plan<unknown>) =>
      Effect.gen(function* () {
        if (eventSpecOf(p)?.guide !== "switch" || p.data.force === true)
          return null;
        const w = p.changes.find((c) => c.path === "bardo.json");
        if (w === undefined) return null;
        // a guide Bardo cannot read blocks nothing: writing it after the event warns instead
        const g = yield* guidePlan(contentOf(w), {
          force: false,
          always: false,
        }).pipe(Effect.orElseSucceed(() => null));
        return g?.plan.kind === "edited"
          ? guideEdited(
              `switch modules and leave it describing ${g.on.length ? "other modules" : "modules that are off"}`,
            )
          : null;
      });

    /**
     * Writes AGENTS.md again after event `seq`, under the same lock and only while it is held. It
     * is never one of an event's files, so a forged journal or undo image cannot write it. The
     * event is committed by then, so a guide Bardo cannot read or write is a warning that says so.
     */
    const syncGuide = (opts: {
      readonly always: boolean;
      readonly force: boolean;
      readonly seq: number;
      readonly token: string;
    }): Effect.Effect<Warning | GuideWritten | null> =>
      Effect.gen(function* () {
        const r = yield* Effect.result(
          Effect.gen(function* (): Effect.fn.Return<
            Warning | GuideWritten | null,
            BardoError
          > {
            const g = yield* guidePlan(yield* readRaw("bardo.json"), opts);
            if (g === null || g.plan.kind === "same") return null;
            if (g.plan.kind === "edited")
              return {
                code: "GUIDE_EDITED",
                message: `${GUIDE_PATH} has hand edits outside ${NOTES_HEADING}, so Bardo left it as it is, and ${guideGap(g.text ?? "", g.on, g.body)}. Move your text under ${NOTES_HEADING} and run bardo guide --write, or run bardo guide --write --force, which keeps ${NOTES_HEADING} and saves a copy of the old file in .bardo/.`,
                path: GUIDE_PATH,
              } satisfies Warning;
            const kept =
              g.plan.backup && g.text !== null
                ? guideBackupPath(opts.seq)
                : null;
            if (kept !== null && g.text !== null) {
              yield* own(opts.token);
              yield* writeAtomic(kept, g.text);
            }
            yield* own(opts.token);
            yield* writeAtomic(GUIDE_PATH, g.plan.text);
            return { kept, notesKept: g.plan.notesKept } satisfies GuideWritten;
          }),
        );
        return r._tag === "Success"
          ? r.success
          : ({
              code: "GUIDE_NOT_WRITTEN",
              message: `Event ${opts.seq} is saved, but Bardo could not write ${GUIDE_PATH} again (${r.failure.code}: ${r.failure.message}), so it may not describe the modules that are on. Fix the file, then run bardo check --fix or bardo guide --write.`,
              path: GUIDE_PATH,
            } satisfies Warning);
      });

    const afterCommit = <O>(done: Committed<O>, token: string) =>
      Effect.gen(function* () {
        const { plan } = done;
        const spec = eventSpecOf(plan);
        const guided =
          spec?.guide === "write"
            ? yield* syncGuide({
                always: true,
                force: plan.data.forced === true,
                seq: done.seq,
                token,
              })
            : plan.changes.some((c) => c.path === "bardo.json")
              ? yield* syncGuide({
                  always: false,
                  force: spec?.guide === "switch" && plan.data.force === true,
                  seq: done.seq,
                  token,
                })
              : null;
        return guided === null
          ? done
          : "kept" in guided
            ? { ...done, guide: guided }
            : {
                ...done,
                plan: { ...plan, warnings: [...plan.warnings, guided] },
              };
      });

    /**
     * Upgrades a format-1 campaign to format 2 as its own event, before the first command that
     * changes it (never before an undo, which may take the upgrade back). False when there is
     * nothing to upgrade. The test seams stop it as upgrade-<step>, not <step>, which stops the
     * command's own commit.
     */
    const upgradeFirst = (
      st: State,
      seq: number,
      ctx: EngineContext,
      token: string,
    ) =>
      Effect.gen(function* () {
        const text = yield* readRaw("bardo.json");
        const up = text === null ? null : decideUpgrade(text);
        if (up === null || text === null) return false;
        if (!reads.has("bardo.json")) reads.set("bardo.json", text);
        upgrading = true;
        yield* writePlan(up, st, seq, ctx, token, false).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              upgrading = false;
            }),
          ),
        );
        reads.set("bardo.json", yield* readRaw("bardo.json"));
        return true;
      });

    function commitAfter<O>(
      prepare: Prepare,
      decide: Deciding<Plan<O> | Refusal>,
    ): Effect.Effect<Committed<O>, BardoError>;
    function commitAfter<O, N>(
      prepare: Prepare,
      decide: Deciding<Plan<O> | Noop<N> | Refusal>,
    ): Effect.Effect<Committed<O> | Unchanged<N>, BardoError>;
    function commitAfter<O, N>(
      prepare: Prepare,
      decide: Deciding<Plan<O> | Noop<N> | Refusal>,
    ): Effect.Effect<Committed<O> | Unchanged<N>, BardoError> {
      // check --fix repairs a torn line (prepare) before it finishes a stopped command, whose
      // lines would bury it; every other command refuses a damaged log (#73)
      const repairing = prepare !== nothingFirst;
      return Effect.gen(function* () {
        if (!repairing) yield* recover;
        return yield* withLock((token) =>
          Effect.gen(function* () {
            yield* ownFilesSound;
            if (repairing) yield* prepare(token);
            const leftover = yield* pendingJournal;
            if (leftover) {
              yield* logsSound(leftover);
              yield* recoverJournal(leftover, token);
            }
            if (!repairing) yield* logsSound(null);
            for (const [rel, seen] of reads)
              if ((yield* readRaw(rel)) !== seen) return yield* stale(rel);
            for (const [rel, seen] of seenEntities)
              if (!reads.has(rel) && !(yield* unchangedEntity(rel, seen)))
                return yield* stale(rel);
            for (const [folder, names] of listings)
              if ((yield* listRaw(folder)).join("/") !== names)
                return yield* stale(`The folder ${folder}/`);
            const st = yield* state;
            const seq = Math.max(yield* tailSeq, st.revision) + 1;
            if (!isSeq(seq))
              return yield* bardoError(
                "BAD_CAMPAIGN",
                `The campaign has used its last event number (${MAX_SEQ}).`,
                "The event log or .bardo/state.json was edited by hand: run bardo check.",
              );
            const ctx = contextAt(st, seq);
            const d = decide(ctx);
            const decided = Effect.isEffect(d) ? yield* d : d;
            // what the commit decides from now on (the gates, the sights, the writes) reads anew
            forgetAll();
            if (isRefusal(decided)) return yield* fromRefusal(decided);
            if ("noop" in decided)
              return {
                noop: true as const,
                seq: st.revision,
                output: decided.output,
                warnings: decided.warnings ?? [],
              } satisfies Unchanged<N>;
            const blocked = yield* guideBlocks(decided);
            if (blocked) return yield* fromRefusal(blocked);
            const upgraded =
              eventSpecOf(decided)?.upgradesFirst !== false
                ? yield* upgradeFirst(st, seq, ctx, token)
                : false;
            if (!upgraded)
              return yield* afterCommit(
                yield* writePlan(decided, st, seq, ctx, token, false),
                token,
              );
            // The upgrade took this number: decide again at the next one, from the upgraded files.
            const st2 = yield* state;
            const ctx2 = contextAt(st2, seq + 1);
            const d2 = decide(ctx2);
            const again = Effect.isEffect(d2) ? yield* d2 : d2;
            forgetAll();
            if (isRefusal(again)) return yield* fromRefusal(again);
            if ("noop" in again)
              return {
                noop: true as const,
                seq: st2.revision,
                output: again.output,
                warnings: again.warnings ?? [],
              } satisfies Unchanged<N>;
            return yield* afterCommit(
              yield* writePlan(again, st2, seq + 1, ctx2, token, true),
              token,
            );
          }),
        );
      });
    }

    const contextAt = (st: State, seq: number): EngineContext => {
      const date = now();
      return {
        seq,
        ts: date.toISOString(),
        today: dayOf(date),
        minute: st.clock,
        state: engineOf(st),
      };
    };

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

    function commitWitnessed<O>(
      decide: (witnessed: Witnessed) => Plan<O> | Refusal,
      opts?: { readonly events?: boolean },
    ): Effect.Effect<Committed<O>, BardoError>;
    function commitWitnessed<O, N>(
      decide: (witnessed: Witnessed) => Plan<O> | Noop<N> | Refusal,
      opts?: { readonly events?: boolean },
    ): Effect.Effect<Committed<O> | Unchanged<N>, BardoError>;
    function commitWitnessed<O, N>(
      decide: (witnessed: Witnessed) => Plan<O> | Noop<N> | Refusal,
      opts: { readonly events?: boolean } = {},
    ): Effect.Effect<Committed<O> | Unchanged<N>, BardoError> {
      return commit((ctx) =>
        Effect.gen(function* () {
          // today's session log goes on in its latest part, or a new one once that is full, so
          // no write makes a log its readers refuse (review m16 round 3 F-1)
          const parts = (yield* listRaw("sessions")).flatMap((n) => {
            if (n === `${ctx.today}.md`) return [1];
            const m = /^(\d{4}-\d{2}-\d{2})-(\d+)\.md$/.exec(n);
            return m && m[1] === ctx.today ? [Number(m[2])] : [];
          });
          let part = Math.max(1, ...parts);
          let session = yield* read(sessionPartPath(ctx.today, part));
          if (
            session !== null &&
            Buffer.byteLength(session, "utf8") >= SESSION_PART_BYTES
          ) {
            part++;
            session = yield* read(sessionPartPath(ctx.today, part));
          }
          const partPath = sessionPartPath(ctx.today, part);
          const inPart = <P>(d: P): P =>
            d !== null &&
            typeof d === "object" &&
            "changes" in d &&
            Array.isArray((d as { changes: unknown }).changes) &&
            part > 1
              ? ({
                  ...d,
                  changes: (d as unknown as Plan<unknown>).changes.map((c) =>
                    c.path === sessionPath(ctx.today)
                      ? { ...c, path: partPath }
                      : c,
                  ),
                } as P)
              : d;
          const events = opts.events ? (yield* logs).events.lines : [];
          const loaded = new Map<string, Knowledge>();
          for (let round = 0; round < WITNESS_ROUNDS; round++) {
            const missing = new Set<string>();
            const decided = decide({
              ctx,
              session,
              events,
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
            if (missing.size === 0) return inPart(decided);
            for (const h of missing) loaded.set(h, yield* knowledge(h));
          }
          return yield* bardoError(
            "INTERNAL",
            "Knowledge kept changing while deciding.",
          );
        }),
      );
    }

    /**
     * `check --fix`: AGENTS.md written again when it was left behind the modules that are on (a
     * command stopped between its event and the guide, GUIDE_STALE). Hand edits leave it as it
     * is, with the warning. "written" when it wrote the file.
     */
    const repairGuide = Effect.suspend(() =>
      withLock((token) =>
        Effect.gen(function* () {
          const st = yield* state;
          return yield* syncGuide({
            always: false,
            force: false,
            seq: st.revision,
            token,
          });
        }),
      ),
    );

    /** `check --fix`: upgrades a format-1 campaign as its own event; Unchanged when it is not one. */
    const upgrade = Effect.suspend(() =>
      commit((_ctx) =>
        readRaw("bardo.json").pipe(
          Effect.map(
            (text) =>
              (text === null ? null : decideUpgrade(text)) ?? {
                noop: true as const,
                output: null,
              },
          ),
        ),
      ),
    );

    /**
     * `body` under the campaign's lock, waiting for a running command like any other: what it
     * reads, no commit is half way through (check, #74). It finishes no stopped command.
     */
    const locked = <A, E, R>(body: Effect.Effect<A, E, R>) =>
      withLock(() => body);

    return {
      root,
      locked,
      read,
      readRaw,
      listMarkdown,
      config,
      entities,
      entity,
      knowledge,
      logs,
      state,
      setupWorld,
      undoBlob,
      recover,
      repairGuide,
      journalIssue,
      ownFileProblems,
      logDamage,
      repairLogs,
      clearGuards,
      commit,
      commitRepairing,
      commitProbed,
      commitWitnessed,
      upgrade,
      writeAtomic,
    };
  });
