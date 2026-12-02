// Test helpers: run `bardo` in-process (fast, for property tests) or as a real process (for
// locks, crashes and concurrency, which need separate processes).
import {
  type SpawnSyncOptionsWithStringEncoding,
  spawn,
  spawnSync,
} from "node:child_process";
import fs, {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { Command } from "effect/cli";
import { command } from "../src/commands.ts";

export const BIN = fileURLToPath(
  new URL("../dist-test/bardo.mjs", import.meta.url),
);
// Process tests run the built bundle when it exists (pnpm check builds first), else the
// TypeScript entry through Node's type stripping, so they never silently skip.
const SRC = fileURLToPath(new URL("../src/main.ts", import.meta.url));
export const ENTRY = existsSync(BIN) ? BIN : SRC;
export const EXAMPLE = fileURLToPath(
  new URL("../../../examples/test-campaign", import.meta.url),
);
export const hasBin = () => existsSync(BIN);

/** This process's PID namespace, which a lock records beside the host (none off Linux). */
export const PID_NS = (() => {
  try {
    return readlinkSync("/proc/self/ns/pid");
  } catch {
    return undefined;
  }
})();

export const tempDir = (prefix = "bardo-test-") =>
  mkdtempSync(join(tmpdir(), prefix));
export const cleanup = (dir: string) =>
  rmSync(dir, { recursive: true, force: true });

/**
 * A fresh copy of the example campaign as it ships: campaign format 1, made before modules, so
 * the first command that changes it upgrades it to format 2 as its own event.
 */
export const copyShippedExample = () => {
  const dir = join(tempDir(), "campaign");
  cpSync(EXAMPLE, dir, { recursive: true });
  return dir;
};

/**
 * A fresh copy of the example campaign at format 2 with every module on: what the shipped one
 * reads as, without the upgrade event, so a test's event numbers are its own commands'. The
 * upgrade itself is tested on copyShippedExample (format-upgrade.test.ts).
 */
export const copyExample = () => {
  const dir = copyShippedExample();
  const file = join(dir, "bardo.json");
  const config = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(
    file,
    `${JSON.stringify({ ...config, bardo: 2, modules: ["world", "calendar", "combat"] }, null, 2)}\n`,
  );
  return dir;
};

export interface Ran {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly json: { ok: boolean; [k: string]: unknown } | null;
}

const parse = (s: string) => {
  try {
    return JSON.parse(s.trim().split("\n").pop() ?? "");
  } catch {
    return null;
  }
};

let queue: Promise<unknown> = Promise.resolve();

/** Runs bardo in this process. Calls are serialised (they share process.stdout). */
export function bardoIn(dir: string, ...args: string[]): Promise<Ran> {
  return bardoInAfter(() => undefined, dir, ...args);
}

/**
 * bardoIn, with `before` run in the same turn of the queue, just before the command: what it sets
 * (a test's dice seed) no other queued call can change in between.
 */
export function bardoInAfter(
  before: () => void,
  dir: string,
  ...args: string[]
): Promise<Ran> {
  const next = queue.then(async () => {
    before();
    const out: string[] = [];
    const err: string[] = [];
    const ow = process.stdout.write.bind(process.stdout);
    const ew = process.stderr.write.bind(process.stderr);
    const capture = (sink: string[]) =>
      ((s: string) => {
        sink.push(String(s));
        return true;
      }) as typeof process.stdout.write;
    process.stdout.write = capture(out);
    process.stderr.write = capture(err);
    process.exitCode = 0;
    try {
      await Effect.runPromise(
        Command.runWith(command, { version: "0.0.0" })([
          "--campaign",
          dir,
          ...args,
        ]).pipe(Effect.provide(NodeServices.layer)),
      );
    } finally {
      process.stdout.write = ow;
      process.stderr.write = ew;
    }
    const code = Number(process.exitCode ?? 0);
    process.exitCode = 0;
    const stdout = out.join("");
    return { code, stdout, stderr: err.join(""), json: parse(stdout) };
  });
  queue = next.catch(() => undefined);
  return next;
}

/** How long one spawned bin may run in a test before it is killed: a hang fails, never waits. */
export const SPAWN_TIMEOUT = 20_000;

/**
 * spawnSync with a timeout: a synchronous spawn blocks the worker, so vitest's own timeout cannot
 * fire while it waits. A child that outlives `ms` is killed (SIGTERM), and `error` says ETIMEDOUT.
 */
export const spawnBounded = (
  command: string,
  args: readonly string[],
  options: Omit<
    SpawnSyncOptionsWithStringEncoding,
    "encoding" | "timeout"
  > = {},
  ms = SPAWN_TIMEOUT,
) => spawnSync(command, args, { ...options, encoding: "utf8", timeout: ms });

/** Runs the built bin as a separate process. */
export function bardoBin(
  dir: string,
  args: string[],
  env: Record<string, string> = {},
): Ran {
  const r = spawnBounded(
    process.execPath,
    [ENTRY, "--campaign", dir, ...args],
    {
      env: { ...process.env, ...env },
    },
  );
  return {
    code: r.status ?? -1,
    stdout: r.stdout,
    stderr: r.stderr,
    json: parse(r.stdout),
  };
}

export function bardoBinAsync(
  dir: string,
  args: string[],
  env: Record<string, string> = {},
  nodeArgs: string[] = [],
): Promise<Ran> {
  return new Promise((resolve) => {
    const p = spawn(
      process.execPath,
      [...nodeArgs, ENTRY, "--campaign", dir, ...args],
      {
        env: { ...process.env, ...env },
      },
    );
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => {
      stdout += d;
    });
    p.stderr.on("data", (d) => {
      stderr += d;
    });
    p.on("close", (code) =>
      resolve({ code: code ?? -1, stdout, stderr, json: parse(stdout) }),
    );
  });
}

/** Every file under `dir` (relative path -> bytes as latin1), optionally skipping .bardo/. */
export function snapshot(
  dir: string,
  skipBardo = true,
): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const rel = relative(dir, p).split("\\").join("/");
      if (skipBardo && rel === ".bardo") continue;
      if (statSync(p).isDirectory()) walk(p);
      else out[rel] = readFileSync(p).toString("latin1");
    }
  };
  walk(dir);
  return out;
}

export const lines = (file: string) =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter((l) => l.trim() !== "")
        .map((l) => JSON.parse(l))
    : [];

/** What `bardo setup answer <id>` needs after the id: the modules question names its modules (here all of them). */
export const answerIds = (id: string): readonly string[] =>
  id === "modules" ? ["world", "calendar", "combat"] : [];

/**
 * How often `f` opened each file under the campaign `dir` to read it, by its path in the campaign.
 * The store opens a file by its path under `dir` or by its resolved path, which differs where the
 * temp folder is reached through a link (macOS's /var) or a short name (Windows). Counting
 * nothing at all means the paths did not match, so it throws rather than pass on zeros.
 */
export const readsDuring = async (dir: string, f: () => Promise<unknown>) => {
  const tops = [dir, realpathSync.native(dir)].map((d) => d + sep);
  const counts = new Map<string, number>();
  const open = fs.openSync;
  fs.openSync = ((p: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode) => {
    const at = String(p);
    const top = tops.find((t) => at.startsWith(t));
    if (
      top !== undefined &&
      typeof flags === "number" &&
      (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR)) === 0
    ) {
      const rel = at.slice(top.length).split(sep).join("/");
      counts.set(rel, (counts.get(rel) ?? 0) + 1);
    }
    return open(p, flags as fs.OpenMode, mode);
  }) as typeof open;
  syncBuiltinESMExports();
  try {
    await f();
  } finally {
    fs.openSync = open;
    syncBuiltinESMExports();
  }
  if (counts.size === 0) throw new Error(`no read under ${dir} was counted`);
  return (rel: string) => counts.get(rel) ?? 0;
};
