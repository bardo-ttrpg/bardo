/** Set by the published build (tsdown.config.ts), which then has no test seams. */
declare const BARDO_PUBLISHED: true | undefined;

/** The test seams a process may ask for; empty unless BARDO_TESTING=1 is also set. */
interface Seams {
  /** The commit step after which the process exits, or `render` to fail a command's text output. */
  readonly fault?: string;
  /** The lock wait, in milliseconds: shorter, or longer where a test queues many commands. */
  readonly lockWaitMs?: number;
  /** How long ago a file must have changed for the index to trust its stamp, in milliseconds. */
  readonly settleMs?: number;
}

export const readSeams = (
  env: Readonly<Record<string, string | undefined>>,
): Seams => {
  if (typeof BARDO_PUBLISHED !== "undefined" || env.BARDO_TESTING !== "1")
    return {};
  const wait = Number(env.BARDO_LOCK_WAIT_MS);
  const settle = Number(env.BARDO_INDEX_SETTLE_MS);
  return {
    ...(env.BARDO_INDEX_SETTLE_MS !== undefined &&
    env.BARDO_INDEX_SETTLE_MS !== "" &&
    Number.isInteger(settle) &&
    settle >= 0
      ? { settleMs: settle }
      : {}),
    ...(env.BARDO_TEST_FAULT ? { fault: env.BARDO_TEST_FAULT } : {}),
    ...(Number.isFinite(wait) && wait > 0 ? { lockWaitMs: wait } : {}),
  };
};
