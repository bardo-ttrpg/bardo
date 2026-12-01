export const MINUTES_PER_DAY = 1440;
export const MAX_ADVANCE_DAYS = 100;
/** The longest single time advance (a long jump): ten years of 365 days, one event. */
export const MAX_JUMP_DAYS = 3650;

export type ParseDuration =
  | { readonly ok: true; readonly minutes: number }
  | { readonly ok: false; readonly code: "BAD_DURATION" };

const GRAMMAR = /^(?:(\d{1,4})d)?(?:(\d{1,5})h)?(?:(\d{1,6})m)?$/;
const BAD = { ok: false, code: "BAD_DURATION" } as const;

/** Never throws, whatever the input. */
export function parseDuration(
  input: unknown,
  minutesPerDay = MINUTES_PER_DAY,
  maxDays = MAX_ADVANCE_DAYS,
): ParseDuration {
  if (typeof input !== "string" || input.length > 32) return BAD;
  const text = input.trim().toLowerCase();
  const m = GRAMMAR.exec(text);
  if (!m || text === "") return BAD;
  const minutes =
    Number(m[1] ?? 0) * minutesPerDay +
    Number(m[2] ?? 0) * 60 +
    Number(m[3] ?? 0);
  if (minutes < 1 || minutes > maxDays * minutesPerDay) return BAD;
  return { ok: true, minutes };
}

/** The canonical spelling: 1d4h30m, 2h, 45m. */
export function formatDuration(
  minutes: number,
  minutesPerDay = MINUTES_PER_DAY,
): string {
  const d = Math.floor(minutes / minutesPerDay);
  const h = Math.floor((minutes % minutesPerDay) / 60);
  const m = minutes % 60;
  const out = `${d ? `${d}d` : ""}${h ? `${h}h` : ""}${m ? `${m}m` : ""}`;
  return out || "0m";
}
