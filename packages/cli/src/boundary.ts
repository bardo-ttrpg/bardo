// The one output boundary (review m2 r2 R1). Every byte a command prints passes `protect`
// once, in run(), just before it is written: data, text, warnings, store notices (a lock taken
// over), errors, hints and recovery errors. Only the --gm views pass it unchanged.
//
//   - The campaign's store is known from the moment it is opened, before any journal is
//     replayed, so even a recovery error is redacted.
//   - The party lens is built fresh from the files as they are when the output is written.
//   - When that lens cannot be built, an error keeps only its code and the generic message of
//     the error table, a committed change is acknowledged without its output, and a read fails
//     with BAD_FILE. `check`, whose job is to report broken files, uses a lens built from
//     whatever still reads instead (see `tolerantLens`).
//   - Redaction here is the last safety net: commands hide what they know to be secret by
//     classification (secret stats and counters, GM-only parts) before they render. Text is
//     rendered before this point, so no rendering decision ever reads a redacted value.
import {
  type CampaignConfig,
  defaultConfig,
  ENTITY_FOLDERS,
  type Entity,
  fieldKind,
  type Knowledge,
  type Lens,
  makeLens,
  markData,
  type Protected,
  parseEntityFile,
  protectedOf,
  redactDeep,
  redactStrings,
  stripControl,
  type ViewSpec,
  type Warning,
} from "@bardo/core";
import { Effect } from "effect";
import { BardoError, bardoError } from "./errors.ts";
import type { Success } from "./output.ts";
import type { Store } from "./store.ts";

/** What run() knows about the command being run, for the boundary. */
export interface Emission {
  // The open campaign, set as soon as it is opened (before recovery); null before that.
  store: Store | null;
  // "gm" for a --gm view: printed as it is, marked GM VIEW.
  view: "party" | "gm";
  // check: build the lens from what still reads (it reports broken files).
  tolerant: boolean;
  // The change this command committed, if any.
  committed: { readonly seq: number; readonly command: string } | null;
  // Notices the store gave while the command ran (a lock taken over).
  readonly notices: Warning[];
}

export const emission: Emission = {
  store: null,
  view: "party",
  tolerant: false,
  committed: null,
  notices: [],
};

export function resetEmission(opts: { gm?: boolean; tolerant?: boolean }) {
  emission.store = null;
  emission.view = opts.gm ? "gm" : "party";
  emission.tolerant = opts.tolerant ?? false;
  emission.committed = null;
  emission.notices.length = 0;
}

/**
 * What a lens needs: the config, the entities, the knowledge of its viewers, and what the event
 * log says entities hid (so a removed entity's name and secrets stay hidden).
 */
export const lensWorld = (store: Store, spec: ViewSpec) =>
  Effect.gen(function* () {
    const config = yield* store.config;
    const { map } = yield* store.entities;
    const retired = (yield* store.logs).events.lines.flatMap(
      (e) => e.protect ?? [],
    );
    const viewers =
      spec.kind === "party"
        ? config.party
        : spec.kind === "character"
          ? [spec.id]
          : [];
    const claims: Knowledge["claims"][number][] = [];
    for (const id of viewers)
      if (map.has(id)) claims.push(...(yield* store.knowledge(id)).claims);
    return { config, map, claims, retired };
  });

/** The party lens, from the files as they are now. */
export const partyLens = (store: Store) =>
  Effect.map(lensWorld(store, { kind: "party" }), (w) =>
    makeLens(
      { kind: "party" },
      {
        config: w.config,
        entities: w.map,
        claims: w.claims,
        retired: w.retired,
      },
    ),
  );

/**
 * The party lens from whatever still reads, for check: an entity file that does not parse is
 * left out (what the event log recorded about it still hides its names and secrets), and so are
 * knowledge files that do not parse, which can only hide more. Every header that parses adds
 * its protections, also one whose id another file already holds (review m2 r3 F2).
 */
export const tolerantLens = (store: Store) =>
  Effect.gen(function* () {
    // A broken bardo.json is one of the things check reports (review m2 r3 F6): without it the
    // lens has no viewers, so it hides every protected name and secret it can gather.
    const read = yield* Effect.result(store.config);
    const config: CampaignConfig =
      read._tag === "Success"
        ? read.success
        : { ...defaultConfig(""), party: [] };
    const map = new Map<string, Entity>();
    const duplicates: Protected[] = [];
    for (const folder of ENTITY_FOLDERS)
      for (const name of yield* store.listMarkdown(folder)) {
        const path = `${folder}/${name}`;
        const text = yield* Effect.orElseSucceed(store.read(path), () => null);
        if (text === null) continue;
        try {
          const { header, body } = parseEntityFile(text);
          if (!header) continue;
          if (!map.has(header.id)) map.set(header.id, { path, header, body });
          else {
            const p = protectedOf(header);
            if (p) duplicates.push(p);
          }
        } catch {
          // check reports it.
        }
      }
    const retired = [
      ...(yield* store.logs).events.lines.flatMap((e) => e.protect ?? []),
      ...duplicates,
    ];
    const claims: Knowledge["claims"][number][] = [];
    for (const id of config.party) {
      if (!map.has(id)) continue;
      const k = yield* Effect.result(store.knowledge(id));
      if (k._tag === "Success") claims.push(...k.success.claims);
    }
    return makeLens(
      { kind: "party" },
      { config, entities: map, claims, retired },
    );
  });

/** What a party view adds when it showed a path with a hidden name replaced (review m2 r3 F6). */
export const PATHS_HIDDEN_HINT =
  "run bardo check --gm to see real file paths (GM information: never show it to the player)";
const PATHS_HIDDEN: Warning = {
  code: "PATHS_HIDDEN",
  message: `Some file paths are shown as the party knows them, with a hidden name replaced; to repair files, ${PATHS_HIDDEN_HINT}.`,
};

/** Whether redacting changes a `path` anywhere in `value` (data or warnings). */
const hidesPath = (lens: Lens, value: unknown): boolean => {
  if (Array.isArray(value)) return value.some((x) => hidesPath(lens, x));
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(value).some(([k, v]) =>
    k === "path" && typeof v === "string"
      ? lens.redact(v, {
          bookkeeping: fieldKind("path", v) === "bookkeeping",
        }) !== v
      : hidesPath(lens, v),
  );
};

export const UNVIEWABLE =
  "The party view could not be built, so Bardo shows no details. Run bardo check, fix what it reports, then run the command again.";

const redactWarnings = (lens: Lens, ws: readonly Warning[]): Warning[] =>
  ws.map((w) => ({
    ...w,
    message: lens.redact(w.message),
    ...(w.path === undefined
      ? {}
      : {
          path: lens.redact(w.path, {
            bookkeeping: fieldKind("path", w.path) === "bookkeeping",
          }),
        }),
  }));

/** The outcome of a command as it reaches the boundary. */
export type Outcome =
  | { readonly ok: true; readonly success: Success }
  | { readonly ok: false; readonly error: BardoError };

/**
 * A failure after the command committed is not a refusal: the change stands. It is reported as
 * recorded, with its revision, so nobody runs the command again (review m2 r2 R6). The error's
 * text is not shown: only its code.
 */
const recorded = (
  c: { readonly seq: number; readonly command: string },
  code: string,
): Success => ({
  command: c.command,
  revision: c.seq,
  data: null,
  warnings: [
    {
      code: "OUTPUT_FAILED",
      message: `The change was recorded as event ${c.seq}, but its output could not be shown (${code}). Do not run the command again: bardo history shows what happened.`,
    },
  ],
  text: `Recorded (event ${c.seq}).`,
});

/**
 * `value` with control and invisible characters stripped from every string, before anything is
 * redacted (review m2 r3 F3): a name split by one would otherwise join up after the redaction.
 * An object key that changes is campaign-made (Bardo's own keys hold none), so `key` redacts it.
 */
const sanitize = (value: unknown, key: (k: string) => string): unknown => {
  if (typeof value === "string") return stripControl(value);
  if (Array.isArray(value)) return value.map((x) => sanitize(x, key));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => {
      const s = stripControl(k);
      return [s === k ? k : key(s), sanitize(v, key)];
    }),
  );
};
const sanitizeOutcome = (o: Outcome, key: (k: string) => string): Outcome => {
  const s = (t: string) => stripControl(t);
  if (o.ok)
    return {
      ok: true,
      success: {
        ...o.success,
        data: sanitize(o.success.data, key),
        text: s(o.success.text),
        warnings: o.success.warnings.map((w) => ({
          ...w,
          message: s(w.message),
          ...(w.path === undefined ? {} : { path: s(w.path) }),
        })),
      },
    };
  const e = o.error;
  return {
    ok: false,
    error: new BardoError({
      code: e.code,
      message: s(e.message),
      hint: e.hint === null ? null : s(e.hint),
      ...(e.report
        ? {
            report: {
              command: e.report.command,
              data: sanitize(e.report.data, key),
              text: s(e.report.text),
            },
          }
        : {}),
    }),
  };
};

// Marks around the data's own text in a second rendering (see `lastNet`). The data was
// sanitized first, so it holds neither; nor does any renderer's own text.
const OPEN = "\u0002";
const CLOSE = "\u0003";

/**
 * Where text rendered from marked data (markData) came from the data: [start, end) ranges in
 * the text without its marks. Null when the marks do not pair up or the text without them is
 * not `plain` (the renderer treated the marked data differently): the source of the text is
 * then unknown.
 */
export function dataRanges(
  marked: string,
  plain: string,
): (readonly [number, number])[] | null {
  const ranges: [number, number][] = [];
  let out = "";
  let start = -1;
  for (const c of marked) {
    if (c === OPEN) {
      if (start >= 0) return null;
      start = out.length;
    } else if (c === CLOSE) {
      if (start < 0) return null;
      if (out.length > start) ranges.push([start, out.length]);
      start = -1;
    } else out += c;
  }
  return start < 0 && out === plain ? ranges : null;
}

/**
 * The last net over text a player view rendered from its redacted data (review m2 r3 F4, r4
 * F1). Bardo's ids, dates and times are left alone, and so is a hidden name that is one of
 * Bardo's own words ("Party view", "Round 1: …'s turn") where Bardo's own text holds it. Where
 * such a word overlaps text that came from the data, or where it cannot be told where the text
 * came from, every hidden name is hidden, Bardo's words included: campaign-derived text never
 * gets the exemption.
 */
export function lastNet(
  lens: Lens,
  plain: string,
  marked: string | null,
): string {
  const text = stripControl(plain);
  const ranges =
    marked === null || text !== plain || text.normalize("NFC") !== text
      ? null
      : dataRanges(marked, plain);
  const exempt =
    ranges !== null &&
    !lens
      .fixedWordHits(text)
      .some(([s, e]) => ranges.some(([a, b]) => s < b && a < e));
  return lens.redact(text, {
    bookkeeping: true,
    ...(exempt ? { fixedWords: true } : {}),
  });
}

/**
 * A success whose text is rendered from its data (Success.render), rendered: for a player view
 * from the data with its campaign fields already redacted (`view`), so Bardo's own words in the
 * text are never rewritten (review m2 r3 F4). With `mark`, it is rendered a second time from the
 * marked data, so the last net knows which parts of the text came from the data (r4 F1). When
 * rendering fails after a commit, the change is acknowledged as recorded; before one, it is an
 * INTERNAL error.
 */
const rendered = (
  o: Outcome,
  view: (data: unknown) => unknown,
  committed: Emission["committed"],
  mark = false,
): { outcome: Outcome; fromData: boolean; marked: string | null } => {
  if (!o.ok || o.success.render === undefined)
    return { outcome: o, fromData: false, marked: null };
  const { render, ...s } = o.success;
  try {
    const data = view(s.data);
    const text = render(data);
    let marked: string | null = null;
    if (mark)
      try {
        marked = render(markData(data, OPEN, CLOSE));
      } catch {
        marked = null;
      }
    return {
      outcome: { ok: true, success: { ...s, text } },
      fromData: true,
      marked,
    };
  } catch (d) {
    if (committed !== null)
      return {
        outcome: { ok: true, success: recorded(committed, "INTERNAL") },
        fromData: false,
        marked: null,
      };
    return {
      outcome: {
        ok: false,
        error: bardoError(
          "INTERNAL",
          `Unexpected error: ${String((d as Error)?.message ?? d)}`,
        ),
      },
      fromData: false,
      marked: null,
    };
  }
};

/** Everything a command prints, protected for the view it shows (see the top of this file). */
export const protect = (outcome: Outcome) =>
  Effect.gen(function* () {
    const notices = emission.notices.splice(0);
    const committed = emission.committed;
    let o: Outcome = outcome;
    if (!o.ok && committed !== null)
      o = { ok: true, success: recorded(committed, o.error.code) };
    if (o.ok)
      o = {
        ok: true,
        success: {
          ...o.success,
          warnings: [...o.success.warnings, ...notices],
        },
      };
    const store = emission.store;
    // A --gm view prints everything, marked. Before the campaign is open, nothing stored can
    // be in the output (a usage error, a missing campaign).
    if (emission.view === "gm" || store === null)
      return rendered(
        sanitizeOutcome(o, (k) => k),
        (d) => d,
        committed,
      ).outcome;
    const built = yield* Effect.result(
      emission.tolerant ? tolerantLens(store) : partyLens(store),
    );
    const lens = built._tag === "Success" ? built.success : null;
    let fromData = false;
    let marked: string | null = null;
    if (lens !== null) {
      const r = rendered(
        sanitizeOutcome(o, (k) => lens.redact(k)),
        (d) => redactStrings(lens, d),
        committed,
        true,
      );
      o = r.outcome;
      fromData = r.fromData;
      marked = r.marked;
    }
    if (lens === null) {
      if (!o.ok)
        return {
          ok: false,
          error: bardoError(o.error.code, undefined, UNVIEWABLE),
        } as Outcome;
      if (committed !== null)
        return {
          ok: true,
          success: {
            command: o.success.command,
            revision: o.success.revision,
            data: null,
            warnings: [
              {
                code: "VIEW_UNAVAILABLE",
                message:
                  "The command was recorded, but the party view could not be built afterwards, so its output is withheld. Run bardo check.",
              },
            ],
            text: `Done (event ${o.success.revision}).`,
          },
        } as Outcome;
      return {
        ok: false,
        error: bardoError("BAD_FILE", undefined, UNVIEWABLE),
      } as Outcome;
    }
    if (!o.ok) {
      const e = o.error;
      const pathsHidden = e.report ? hidesPath(lens, e.report.data) : false;
      const hint =
        e.hint === null
          ? null
          : `${lens.redact(e.hint)}${pathsHidden ? ` To repair files, ${PATHS_HIDDEN_HINT}.` : ""}`;
      return {
        ok: false,
        error: new BardoError({
          code: e.code,
          message: lens.redact(e.message),
          hint,
          ...(e.report
            ? {
                report: {
                  command: e.report.command,
                  data: redactDeep(lens, e.report.data),
                  text: lens.redact(e.report.text),
                },
              }
            : {}),
        }),
      } as Outcome;
    }
    const s = o.success;
    const pathsHidden = hidesPath(lens, s.data) || hidesPath(lens, s.warnings);
    return {
      ok: true,
      success: {
        ...s,
        data: redactDeep(lens, s.data),
        warnings: [
          ...redactWarnings(lens, s.warnings),
          ...(pathsHidden ? [PATHS_HIDDEN] : []),
        ],
        // Text rendered from redacted data is Bardo's own text with redacted campaign text in
        // it: the last net hides what is left, but leaves Bardo's words and bookkeeping alone
        // where Bardo's own text holds them (lastNet). Any other text is treated as campaign
        // prose (review m2 r3 F4, F5, r4 F1).
        text: fromData ? lastNet(lens, s.text, marked) : lens.redact(s.text),
      },
    } as Outcome;
  });
