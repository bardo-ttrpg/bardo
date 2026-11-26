import { hasControl } from "../text.ts";

/**
 * A profile: how the GM plays a person (for a party character, how the player plays them). It is
 * the GM's, never a belief: the party learns about a person through facts, learn and tell. It
 * lives in the entity file's `profile:` block, one quoted line per field.
 */
export const PROFILE_FIELDS = [
  "personality",
  "motive",
  "goal",
  "fear",
  "voice",
  "resources",
  "methods",
] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];
export type Profile = Readonly<Partial<Record<ProfileField, string>>>;
/** The most characters one field holds. */
export const MAX_PROFILE_FIELD = 300;

export const isProfileField = (s: string): s is ProfileField =>
  (PROFILE_FIELDS as readonly string[]).includes(s);

/** Why a field's text is refused, or null: one line of 1 to 300 characters, no control character. */
export const profileFieldError = (text: string): string | null =>
  text.trim() === ""
    ? "a field is never empty (--clear it instead)."
    : text.length > MAX_PROFILE_FIELD
      ? `a field holds at most ${MAX_PROFILE_FIELD} characters.`
      : hasControl(text)
        ? "a field is one line, with no control or invisible character."
        : null;

/** A profile as one line, its fields in order, cut at `max` characters ("" for none). */
export function profileLine(p: Profile | undefined, max = 200): string {
  const text = PROFILE_FIELDS.flatMap((f) =>
    p?.[f] === undefined ? [] : [`${f}: ${p[f]}`],
  ).join("; ");
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
