import { exitCodeFor, stripControl, type Warning } from "@bardo/core";
import { type BardoError, ReportedError } from "./errors.ts";

export const clean = stripControl;

interface Reported {
  readonly command: string;
  readonly revision: number;
  readonly data: unknown;
  readonly warnings: readonly Warning[];
  readonly exitCode?: number;
}

/** What a command hands the boundary: its text now, or a renderer to run on the redacted data. */
export type Success = Reported &
  (
    | { readonly text: string; readonly render?: never }
    | { readonly render: (data: unknown) => string; readonly text?: never }
  );

/** A success after the boundary: the text is final, whichever way it was made. */
export type Printable = Reported & { readonly text: string };

/**
 * A renderer for `data` that the boundary can call with the redacted copy of it.
 * Redaction and sanitising rewrite strings and unsafe keys, never the shape, so the copy
 * is a `D` again; this is the one place that says so.
 */
export const erased = <D>(
  data: D,
  render: (data: D) => string,
): { readonly data: unknown; readonly render: (data: unknown) => string } => ({
  data,
  render: (copy) => render(copy as D),
});

export const writeOut = (s: string) => {
  process.stdout.write(s.endsWith("\n") ? s : `${s}\n`);
};
const writeErr = (s: string) => {
  process.stderr.write(s.endsWith("\n") ? s : `${s}\n`);
};

export function emitSuccess(s: Printable, json: boolean) {
  if (s.exitCode !== undefined) process.exitCode = s.exitCode;
  if (json) {
    writeOut(
      JSON.stringify({
        ok: true,
        command: s.command,
        revision: s.revision,
        data: s.data,
        warnings: s.warnings,
      }),
    );
    return;
  }
  const lines = [
    s.text,
    ...s.warnings.map(
      (w) => `warning ${w.code}: ${w.message}${w.path ? ` (${w.path})` : ""}`,
    ),
  ];
  writeOut(clean(lines.filter((l) => l !== "").join("\n")));
}

export function emitFailure(e: BardoError, json: boolean) {
  process.exitCode = exitCodeFor(e.code);
  const report = e instanceof ReportedError ? e.report : null;
  if (json) {
    writeOut(
      JSON.stringify({
        ok: false,
        ...(report ? { command: report.command } : {}),
        error: { code: e.code, message: e.message, hint: e.hint },
        ...(report ? { data: report.data } : {}),
      }),
    );
    return;
  }
  if (report) writeOut(clean(report.text));
  writeErr(
    clean(`error ${e.code}: ${e.message}${e.hint ? `\nhint: ${e.hint}` : ""}`),
  );
}
