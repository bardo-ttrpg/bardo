import {
  ERROR_CODES,
  type ErrorCode,
  isRecord,
  type Refusal,
} from "@bardo/core";
import { Data } from "effect";

/** The `message` of a thrown value when it has one, else the value itself. */
export const messageOf = (e: unknown): unknown =>
  isRecord(e) ? (e.message ?? e) : e;

export class BardoError extends Data.TaggedError("BardoError")<{
  readonly code: ErrorCode;
  readonly message: string;
  readonly hint: string | null;
}> {}

/** What a failed command still has to show: its own output, printed before the error. */
export interface Report {
  readonly command: string;
  readonly data: unknown;
  readonly text: string;
}

/** A BardoError that carries the report of the command that failed (`check` with a pending journal). */
export class ReportedError extends BardoError {
  readonly report: Report;
  constructor(
    props: { code: ErrorCode; message: string; hint: string | null },
    report: Report,
  ) {
    super(props);
    this.report = report;
  }
}

export const bardoError = (
  code: ErrorCode,
  message?: string,
  hint?: string | null,
) =>
  new BardoError({
    code,
    message: message ?? ERROR_CODES[code][1],
    hint: hint ?? null,
  });

export const fromRefusal = (r: Refusal) =>
  new BardoError({ code: r.code, message: r.message, hint: r.hint });
