import { exitCodeFor, stripControl, type Warning } from "@bardo/core";
import type { BardoError } from "./errors.ts";

export const clean = stripControl;

export interface Success {
  readonly command: string;
  readonly revision: number;
  readonly data: unknown;
  readonly warnings: readonly Warning[];
  readonly text: string;
  readonly render?: (data: unknown) => string;
  readonly exitCode?: number;
}

export const writeOut = (s: string) => {
  process.stdout.write(s.endsWith("\n") ? s : `${s}\n`);
};
const writeErr = (s: string) => {
  process.stderr.write(s.endsWith("\n") ? s : `${s}\n`);
};

export function emitSuccess(s: Success, json: boolean) {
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
  if (json) {
    writeOut(
      JSON.stringify({
        ok: false,
        ...(e.report ? { command: e.report.command } : {}),
        error: { code: e.code, message: e.message, hint: e.hint },
        ...(e.report ? { data: e.report.data } : {}),
      }),
    );
    return;
  }
  if (e.report) writeOut(clean(e.report.text));
  writeErr(
    clean(`error ${e.code}: ${e.message}${e.hint ? `\nhint: ${e.hint}` : ""}`),
  );
}
