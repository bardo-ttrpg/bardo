// What the user or agent sees. With --json, exactly one JSON object on stdout:
//   success  {"ok":true,"command","revision","data","warnings"}
//   failure  {"ok":false,"error":{"code","message","hint"}}; check adds "command" and its report
//            as "data" when an unfinished command blocks the campaign (PENDING_RECOVERY)
// Without it, readable text on stdout (errors on stderr). Text output never carries control
// characters, so a campaign file cannot drive the terminal.
import { exitCodeFor, type Warning } from "@bardo/core";
import type { BardoError } from "./errors.ts";

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
export const clean = (text: string) => text.replace(CONTROL, "");

export interface Success {
  readonly command: string;
  readonly revision: number;
  readonly data: unknown;
  readonly warnings: readonly Warning[];
  readonly text: string;
  /** A successful command that still reports problems (check finding errors) exits non-zero. */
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
