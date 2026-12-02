import type { WorldPack } from "./pack.ts";

/** The pack's name of a moon phase (0 = new moon, 4 = full moon); "" outside 0..7. */
export const moonName = (phase: number, pack: WorldPack): string =>
  Number.isInteger(phase) && phase >= 0 && phase < pack.moon.length
    ? (pack.moon[phase] ?? "")
    : "";

/** How an offscreen event reads. An unknown kind (a newer generator) reads neutrally. */
export function signText(kind: string, good: string, pack: WorldPack): string {
  const t =
    kind === "shortage"
      ? pack.signs.shortage
      : kind === "glut"
        ? pack.signs.glut
        : kind === "caravan"
          ? pack.signs.caravan
          : pack.signs.other;
  return t.replace("{good}", good);
}
