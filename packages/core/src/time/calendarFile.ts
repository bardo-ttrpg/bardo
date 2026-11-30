import { groupAt } from "../guards.ts";
import { C0_OR_DEL, utf8Length } from "../text.ts";
import { type CalendarDef, validateCalendar } from "./calendar.ts";

export const CALENDAR_PATH = "rules/world/calendar.md";
export const CALENDAR_FILE_VERSION = 1;
export const MAX_CALENDAR_FILE_BYTES = 8 * 1024;

export type CalendarFileIssue =
  | "TOO_LARGE"
  | "BAD_HEADER"
  | "UNSUPPORTED_VERSION"
  | "UNKNOWN_LINE"
  | "BAD_FIELD"
  | "BAD_RECORD"
  | "INVALID_CALENDAR";

const clean = (s: string) =>
  s.length > 0 &&
  s.length <= 40 &&
  s === s.trim() &&
  s === s.normalize("NFC") &&
  !s.includes("|") &&
  !C0_OR_DEL.test(s);

export function serializeCalendar(c: CalendarDef): string {
  return [
    "# Calendar",
    `<!-- bardo:calendar v${CALENDAR_FILE_VERSION} -->`,
    `hours per day: ${c.hoursPerDay}`,
    `start: ${c.start.year} | ${c.start.month + 1} | ${c.start.day}`,
    `leap: ${c.leap ? `${c.leap.every} | ${c.leap.month + 1}` : "none"}`,
    ...(c.moonPeriodDays === null ? [] : [`moon period: ${c.moonPeriodDays}`]),
    "",
    "## Months",
    ...c.months.map((m) => `- ${m.name} | ${m.days}`),
    "",
    "## Weekdays",
    ...c.weekdays.map((w) => `- ${w}`),
    "",
    ...(c.seasons.length
      ? [
          "## Seasons",
          ...c.seasons.map((s) => `- ${s.name} | ${s.startDay}`),
          "",
        ]
      : []),
    ...(c.moons === undefined
      ? []
      : [
          "## Moons",
          ...c.moons.map((m) => `- ${m.name} | ${m.periodDays}`),
          "",
        ]),
    ...(c.eras === undefined
      ? []
      : [
          "## Eras",
          ...c.eras.map((e) => `- ${e.name} | ${e.until ?? "-"}`),
          "",
        ]),
  ].join("\n");
}

export type CalendarParse =
  | { ok: true; calendar: CalendarDef }
  | { ok: false; issues: CalendarFileIssue[] };

const nat = (s: string | undefined) =>
  s !== undefined && /^\d{1,9}$/.test(s) ? Number(s) : null;

export function parseCalendar(text: string): CalendarParse {
  if (utf8Length(text) > MAX_CALENDAR_FILE_BYTES)
    return { ok: false, issues: ["TOO_LARGE"] };
  const issues = new Set<CalendarFileIssue>();
  let fileVersion: number | null = null;
  const f: Record<string, string> = {};
  const months: { name: string; days: number }[] = [];
  const weekdays: string[] = [];
  const seasons: { name: string; startDay: number }[] = [];
  let moons: { name: string; periodDays: number }[] | undefined;
  let eras: { name: string; until: number | null }[] | undefined;
  let section: "head" | "months" | "weekdays" | "seasons" | "moons" | "eras" =
    "head";
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    const marker = /^<!-- bardo:calendar v(\d+) -->$/.exec(line);
    if (marker) fileVersion = Number(marker[1]);
    else if (line.startsWith("# ")) continue;
    else if (line === "## Months") section = "months";
    else if (line === "## Weekdays") section = "weekdays";
    else if (line === "## Seasons") section = "seasons";
    else if (line === "## Moons" && moons === undefined) {
      section = "moons";
      moons = [];
    } else if (line === "## Eras" && eras === undefined) {
      section = "eras";
      eras = [];
    } else if (section === "head") {
      const m = /^(hours per day|moon period|start|leap): (.*)$/.exec(line);
      const field = m ? groupAt(m, 1) : "";
      if (!m || Object.hasOwn(f, field)) issues.add("BAD_FIELD");
      else f[field] = groupAt(m, 2).trim();
    } else if (line.startsWith("- ")) {
      const parts = line
        .slice(2)
        .split("|")
        .map((s) => s.trim());
      const name = parts[0] ?? "";
      if (section === "weekdays") {
        if (parts.length === 1 && clean(name)) weekdays.push(name);
        else issues.add("BAD_RECORD");
      } else if (section === "eras" && parts[1] === "-") {
        if (parts.length === 2 && clean(name))
          eras?.push({ name, until: null });
        else issues.add("BAD_RECORD");
      } else {
        const n = nat(parts[1]);
        if (parts.length !== 2 || !clean(name) || n === null)
          issues.add("BAD_RECORD");
        else if (section === "months") months.push({ name, days: n });
        else if (section === "moons") moons?.push({ name, periodDays: n });
        else if (section === "eras") eras?.push({ name, until: n });
        else seasons.push({ name, startDay: n });
      }
    } else issues.add("UNKNOWN_LINE");
  }
  if (fileVersion === null) issues.add("BAD_HEADER");
  else if (fileVersion !== CALENDAR_FILE_VERSION)
    issues.add("UNSUPPORTED_VERSION");
  const start = (f.start ?? "").split("|").map((s) => s.trim());
  const sy = nat(start[0]);
  const sm = nat(start[1]);
  const sd = nat(start[2]);
  const hours = nat(f["hours per day"]);
  const moon = f["moon period"] === undefined ? null : nat(f["moon period"]);
  let leap: CalendarDef["leap"] = null;
  if (f.leap !== undefined && f.leap !== "none") {
    const leapParts = f.leap.split("|").map((s) => s.trim());
    const every = nat(leapParts[0]);
    const lm = nat(leapParts[1]);
    if (leapParts.length !== 2 || every === null || lm === null || lm < 1)
      issues.add("BAD_FIELD");
    else leap = { every, month: lm - 1 };
  }
  const fields =
    start.length === 3 &&
    sy !== null &&
    sm !== null &&
    sm >= 1 &&
    sd !== null &&
    hours !== null &&
    !(f["moon period"] !== undefined && moon === null)
      ? { sy, sm, sd, hours }
      : null;
  if (fields === null) issues.add("BAD_FIELD");
  if (issues.size > 0 || fields === null)
    return { ok: false, issues: [...issues].sort() };
  const calendar: CalendarDef = {
    months,
    weekdays,
    leap,
    hoursPerDay: fields.hours,
    start: { year: fields.sy, month: fields.sm - 1, day: fields.sd },
    seasons,
    moonPeriodDays: moon,
    ...(moons === undefined ? {} : { moons }),
    ...(eras === undefined ? {} : { eras }),
  };
  return validateCalendar(calendar).length > 0
    ? { ok: false, issues: ["INVALID_CALENDAR"] }
    : { ok: true, calendar };
}
