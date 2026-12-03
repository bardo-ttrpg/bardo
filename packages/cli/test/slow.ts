/**
 * How many times longer a test may take on this platform than its timeout says. On Windows the
 * store's tests run 4 to 8 times longer than on Linux (CI run 46915290758), and some 10 times on
 * a slow runner (run 46951897365): every file open, rename and fsync costs more there. Spawning
 * the bin is not the cost (bin.test.ts takes 1.3 times as long). On macOS (3-core runners, a
 * slower fsync) the noninterference parts run 1.6 to 2.5 times as long as on Linux, and three
 * --gm parts ran past their Linux budget (run 46975837597). A timeout is there to fail a hang,
 * so it grows with the platform: the default in vitest.config.ts, and every timeout a test gives
 * itself, which Vitest does not scale (slow.test.ts).
 */
export const SLOW =
  process.platform === "win32" ? 10 : process.platform === "darwin" ? 3 : 1;
