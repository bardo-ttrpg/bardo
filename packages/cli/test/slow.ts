/**
 * How many times longer a test may take on this platform than its timeout says. On Windows the
 * store's tests run 4 to 8 times longer than on Linux (CI run 46915290758): every file open,
 * rename and fsync costs more there. Spawning the bin is not the cost (bin.test.ts takes 1.3
 * times as long). A timeout is there to fail a hang, so it grows with the platform.
 */
export const SLOW = process.platform === "win32" ? 6 : 1;
