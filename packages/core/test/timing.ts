/** The fastest of `tries` runs of `run`, in milliseconds. */
export const fastest = (run: () => unknown, tries = 3) => {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < tries; i++) {
    const t = Date.now();
    run();
    best = Math.min(best, Date.now() - t);
  }
  return best;
};

// Stryker's instrumented run is about ten times slower, so a wall-clock budget means nothing
// there; the mutants are judged by the other tests (a backtracking mutant times out).
const env = (
  globalThis as { process?: { env: Record<string, string | undefined> } }
).process?.env;

export const underStryker = env?.STRYKER_MUTATOR_WORKER !== undefined;

// V8 coverage slows the code under test several times (vitest.config.ts sets BARDO_COVERAGE).
export const underCoverage = env?.BARDO_COVERAGE === "1";

/** Skip a wall-clock test where the run itself is slowed down. */
export const skipTiming = underStryker || underCoverage;

/** Shared CI runners (macOS, Windows) are slower and noisier than a developer machine. */
export const budget = (ms: number) => (env?.CI ? ms * 5 : ms);
