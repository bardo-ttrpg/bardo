/** The test seams a process may ask for; empty unless BARDO_TESTING=1 is also set. */
export interface Seams {
  /** The commit step after which the process exits, or `render` to fail a command's text output. */
  readonly fault?: string;
  /** A shorter lock wait, in milliseconds. */
  readonly lockWaitMs?: number;
}

export const readSeams = (
  env: Readonly<Record<string, string | undefined>>,
): Seams => {
  if (env.BARDO_TESTING !== "1") return {};
  const wait = Number(env.BARDO_LOCK_WAIT_MS);
  return {
    ...(env.BARDO_TEST_FAULT ? { fault: env.BARDO_TEST_FAULT } : {}),
    ...(Number.isFinite(wait) && wait > 0 ? { lockWaitMs: wait } : {}),
  };
};
