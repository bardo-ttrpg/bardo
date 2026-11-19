// Stable error codes. AGENTS.md lists them from this table, so the docs cannot drift from the
// code. A code never changes meaning once released; add new ones instead.

/** Exit codes: 0 ok, 1 usage, 2 refusal, 3 conflict, 4 invalid campaign, 5 internal. */
export type ErrorKind =
  | "usage"
  | "refusal"
  | "conflict"
  | "campaign"
  | "internal";

export const EXIT_CODES: Record<ErrorKind, number> = {
  usage: 1,
  refusal: 2,
  conflict: 3,
  campaign: 4,
  internal: 5,
};

export const ERROR_CODES = {
  USAGE: [
    "usage",
    "The command line is not valid. Run the command with --help.",
  ],
  BAD_ID: [
    "usage",
    "An id must be lowercase letters, digits, - or _, start with a letter, and not be a reserved device name.",
  ],
  BAD_TEXT: [
    "usage",
    "Text must be one line, without control characters or HTML comment markers, and not too long.",
  ],
  BAD_INPUT: [
    "usage",
    "The command would write a file Bardo could not read back. Change the input.",
  ],
  BAD_DICE: [
    "usage",
    "The dice expression is not valid (for example 2d6+1, d20+STR, 4d6kh3).",
  ],
  NO_CAMPAIGN: [
    "campaign",
    "No bardo.json found here or in a parent folder. Run bardo init, or pass --campaign <dir>.",
  ],
  CAMPAIGN_EXISTS: [
    "refusal",
    "This folder already holds a campaign (bardo.json exists).",
  ],
  BAD_CAMPAIGN: [
    "campaign",
    "bardo.json or a file under .bardo/ cannot be read.",
  ],
  BAD_FILE: [
    "campaign",
    "A campaign file cannot be read. Fix it by hand, then run bardo check.",
  ],
  ID_TAKEN: ["refusal", "Another entity already uses this id."],
  UNKNOWN_ENTITY: ["refusal", "No character, NPC, place or thing has this id."],
  NOT_A_PLACE: ["refusal", "That id is not a place."],
  NOT_A_CHARACTER: ["refusal", "That id is not a character or NPC."],
  BAD_LOCATION: [
    "refusal",
    "A thing can be at a place or held by a character or NPC; others only at a place.",
  ],
  PLACE_REQUIRED: [
    "refusal",
    "Bardo cannot tell where this happens. Pass --at <place> or --who.",
  ],
  TOO_MANY_WITNESSES: [
    "refusal",
    "More than 32 witnesses. Name them with --who.",
  ],
  UNKNOWN_STAT: [
    "refusal",
    "The roller has no fact or counter with that name.",
  ],
  STAT_NOT_NUMBER: [
    "refusal",
    "That fact is not a number, so it cannot be added to a roll.",
  ],
  STAT_NEEDS_WHO: [
    "usage",
    "A named stat (like +STR) needs --who <character>.",
  ],
  UNKNOWN_CHECK: ["refusal", "No rule file defines this check."],
  CHECK_NOT_APPROVED: [
    "refusal",
    "This check is a draft. Ask the player, then approve it (bardo rules approve, milestone 2).",
  ],
  UNKNOWN_CLAIM: ["refusal", "That character holds no claim with this id."],
  TOO_LARGE: ["refusal", "The file would exceed its size or count cap."],
  TOO_MANY_ENTITIES: ["refusal", "A campaign holds at most 2,000 entities."],
  TOO_MANY_CLAIMS: [
    "refusal",
    "A knowledge file holds at most 400 claims (48 KB).",
  ],
  NOTHING_TO_UNDO: ["refusal", "There is no event left that undo can restore."],
  UNDO_CONFLICT: [
    "conflict",
    "A file changed after the event being undone. Undo refuses rather than lose that change.",
  ],
  STALE: [
    "conflict",
    "A file changed while the command ran. Run the command again.",
  ],
  LOCK_TIMEOUT: [
    "conflict",
    "Another bardo command holds the campaign lock. Try again.",
  ],
  LOCK_LOST: [
    "conflict",
    "Another bardo command took over the campaign lock, so this one stopped before changing anything more. Run bardo check, then the command again if it is missing from history.",
  ],
  BAD_JOURNAL: [
    "campaign",
    ".bardo/pending.json (an unfinished command) is damaged or points outside the campaign. Nothing was changed. Check the files, then remove it by hand.",
  ],
  RECOVERY_CONFLICT: [
    "campaign",
    "An unfinished command would overwrite a file that changed since it stopped. Nothing was changed. Keep the version you want, then remove .bardo/pending.json by hand.",
  ],
  PENDING_RECOVERY: [
    "refusal",
    "A command stopped before it finished (.bardo/pending.json). check reports on the campaign, but it cannot change until that command is completed or removed.",
  ],
  CANNOT_REPAIR: [
    "refusal",
    "check --fix repairs only a torn last line of .bardo/events.jsonl or .bardo/dice.jsonl; this damage needs a person.",
  ],
  CHECK_FAILED: [
    "refusal",
    "check found errors; --accept adopts hand edits only when every file is valid.",
  ],
  INTERNAL: ["internal", "Bardo hit an unexpected error. Please report it."],
} as const satisfies Record<string, readonly [ErrorKind, string]>;

export type ErrorCode = keyof typeof ERROR_CODES;

/** A decision core refuses to make. Never thrown across the core boundary: returned. */
export interface Refusal {
  readonly _tag: "Refusal";
  readonly code: ErrorCode;
  readonly message: string;
  readonly hint: string | null;
}

export const refuse = (
  code: ErrorCode,
  message?: string,
  hint?: string,
): Refusal => ({
  _tag: "Refusal",
  code,
  message: message ?? ERROR_CODES[code][1],
  hint: hint ?? null,
});

export const isRefusal = (x: unknown): x is Refusal =>
  typeof x === "object" &&
  x !== null &&
  (x as { _tag?: unknown })._tag === "Refusal";

export const exitCodeFor = (code: ErrorCode) =>
  EXIT_CODES[ERROR_CODES[code][0]];

/** Warnings ride along with a success; they never change the exit code. */
export interface Warning {
  readonly code: string;
  readonly message: string;
  readonly path?: string;
}
