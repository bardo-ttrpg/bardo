import { ERROR_CODES, type ErrorCode, type Refusal } from "@bardo/core";
import { Data } from "effect";

export class BardoError extends Data.TaggedError("BardoError")<{
  readonly code: ErrorCode;
  readonly message: string;
  readonly hint: string | null;
  readonly report?: {
    readonly command: string;
    readonly data: unknown;
    readonly text: string;
  };
}> {}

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
