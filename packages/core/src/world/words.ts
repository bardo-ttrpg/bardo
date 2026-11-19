// Plain words for the moon, an offscreen event and the history eras, from the pack. Ported
// from the old world/moonText.ts and world/signText.ts. Shared by every view so they never
// disagree.
import type { WorldPack } from "./pack.ts";

/** The pack's name of a moon phase (0 = new moon, 4 = full moon); "" outside 0..7. */
export const moonName = (phase: number, pack: WorldPack): string =>
  Number.isInteger(phase) && phase >= 0 && phase < pack.moon.length
    ? (pack.moon[phase] as string)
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

// One sign line never exceeds this many characters; longer ones are cut, not rejected.
export const MAX_SIGN_CHARS = 160;
export const clipSign = (line: string): string => {
  if (line.length <= MAX_SIGN_CHARS) return line;
  const cut = line.slice(0, MAX_SIGN_CHARS);
  // Never end on half of a surrogate pair (an emoji cut in two).
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
};
