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
export const underStryker =
  (globalThis as { process?: { env: Record<string, string | undefined> } })
    .process?.env.STRYKER_MUTATOR_WORKER !== undefined;
