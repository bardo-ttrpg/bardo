// The noninterference properties run in parts, one file each, side by side. Each part records what
// its plays did; once every part of a property has run, vitest's global teardown checks that the
// plays together exercised what the property is about, so a property cannot pass by playing
// nothing worth comparing. A run of only some parts checks only the properties it completed; a part run
// without the setup fails.
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type TallyName =
  | "gm-only"
  | "gm-counter"
  | "unseen"
  | "direct-gm"
  | "direct-unseen";

export interface Tally {
  readonly hidden: number;
  readonly diverged: number;
  readonly story: number;
  readonly fired: number;
  readonly tried: number;
  readonly took: number;
  readonly fights: number;
  readonly rounds: number;
  readonly walkIns: number;
  readonly replies: number;
  readonly sights: number;
  /** The kinds of --gm change that ran (exit 0) at least once: a set, joined over the parts. */
  readonly ran?: readonly string[];
}

/**
 * The M14 kinds of --gm change, each run in a pinned play. A refused change is skipped in its
 * play, so a kind that always failed would test nothing: the --gm-only property fails when one
 * never ran (review m14 round 2 P3-4).
 */
const M14_KINDS = [
  "secretplace",
  "secretway",
  "crypt",
  "hiddenway",
  "hidecrypt",
  "secretunway",
  "secretunboth",
  "farexit",
  "farway",
  "farweather",
  "innway",
  "hidemillford",
  "shortcut",
];

/** The share of unseen steps both twins must take. */
const UNSEEN_TOOK_AT_LEAST = 0.6;

/** What the parts of each property must have done together: each failed guard, by what it says. */
const GUARDS: Record<TallyName, (t: Tally) => string[]> = {
  "gm-only": (t) => [
    ...(t.hidden > 0 ? [] : ["no --gm change took"]),
    ...(t.story > 0 ? [] : ["no --gm story change took"]),
    ...(t.diverged > 0 ? [] : ["the twins' truths never differed"]),
    ...(t.fired >= 5 ? [] : [`only ${t.fired} GM schedules fired, not 5`]),
    ...M14_KINDS.filter((k) => !(t.ran ?? []).includes(k)).map(
      (k) => `the --gm change ${k} never ran`,
    ),
  ],
  "gm-counter": (t) => [
    ...(t.hidden > 0 ? [] : ["no --gm change took"]),
    ...(t.diverged > 0 ? [] : ["the twins' truths never differed"]),
  ],
  unseen: (t) => [
    ...(t.story > 0 ? [] : ["no unseen story change took"]),
    ...(t.hidden > 0 ? [] : ["no unseen insertion took"]),
    // a play that refused every unseen step would compare nothing worth comparing
    ...(t.took >= Math.ceil(t.tried * UNSEEN_TOOK_AT_LEAST)
      ? []
      : [`both twins took only ${t.took} of ${t.tried} unseen steps`]),
    // the pinned plays begin two far fights, run rounds no party member sees, and Wren walks in
    // on one (m10-fixes-8 P3-3)
    ...(t.fights >= 2 ? [] : [`only ${t.fights} far fights began, not 2`]),
    ...(t.rounds >= 4 ? [] : [`only ${t.rounds} unseen rounds ran, not 4`]),
    ...(t.walkIns >= 1 ? [] : ["Wren never walked in on a far fight"]),
    ...(t.replies >= 1 ? [] : ["no step's replies were compared"]),
  ],
  "direct-gm": () => [],
  "direct-unseen": () => [],
};

export const DIR = "BARDO_NONINTERFERENCE_TALLIES";

/**
 * The folder the global setup made for the tallies. Without it no one would check the guards, so
 * a part fails at once instead of passing unchecked.
 */
export function tallyFolder(): string {
  const dir = process.env[DIR];
  if (dir === undefined)
    throw new Error(
      `${DIR} is not set: run the noninterference parts with vitest.config.ts, whose globalSetup checks what they tallied.`,
    );
  return dir;
}

/** Records what part `k` of `n` of a property did, for the teardown to add up. */
export function recordTally(
  name: TallyName,
  { k, n }: { readonly k: number; readonly n: number },
  tally: Tally,
) {
  const dir = tallyFolder();
  writeFileSync(
    join(dir, `${name}.${k}.${n}.json`),
    JSON.stringify({ name, k, n, tally }),
  );
}

/** vitest's global setup: a fresh folder for the parts' tallies, checked and removed at the end. */
export default function setup() {
  const dir = mkdtempSync(join(tmpdir(), "bardo-noninterference-"));
  process.env[DIR] = dir;
  return () => {
    const parts = readdirSync(dir).map(
      (f) =>
        JSON.parse(readFileSync(join(dir, f), "utf8")) as {
          name: TallyName;
          k: number;
          n: number;
          tally: Tally;
        },
    );
    rmSync(dir, { recursive: true, force: true });
    const failed: string[] = [];
    for (const name of Object.keys(GUARDS) as TallyName[]) {
      const mine = parts.filter((p) => p.name === name);
      const n = mine[0]?.n ?? 0;
      if (n === 0 || new Set(mine.map((p) => p.k)).size !== n) continue;
      const sum = mine.reduce<Record<string, number | string[]>>((acc, p) => {
        for (const [key, v] of Object.entries(p.tally))
          acc[key] = Array.isArray(v)
            ? [
                ...new Set([
                  ...((acc[key] as string[] | undefined) ?? []),
                  ...v,
                ]),
              ]
            : ((acc[key] as number | undefined) ?? 0) + (v as number);
        return acc;
      }, {}) as unknown as Tally;
      for (const why of GUARDS[name](sum)) failed.push(`${name}: ${why}`);
    }
    if (failed.length)
      throw new Error(
        `The noninterference plays did not exercise what they test: ${failed.join("; ")}.`,
      );
  };
}
