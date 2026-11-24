import { type Refusal, refuse } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { LEGACY_MODULE_IDS } from "../modules/enabled.ts";

/**
 * A campaign's AGENTS.md as a file format: Bardo's text for the core and the modules that are on,
 * a marker line under the title naming those modules and the hash of what Bardo wrote, and the
 * owner's notes section at the end, which Bardo carries over. The prose itself is the CLI's
 * (templates/guide.ts); what Bardo does with the file it finds is decided here.
 */
export const GUIDE_PATH = "AGENTS.md";
/** Where a forced write keeps the hand-edited file it replaces: one copy per event, never overwritten. */
export const guideBackupPath = (seq: number) =>
  `.bardo/guide-before-force-${seq}.md`;

/** The section at the end of a campaign's AGENTS.md that is the owner's: Bardo carries it over. */
export const NOTES_HEADING = "## Your notes";
export const NOTES_HINT =
  "<!-- Your own notes for the GM go below this line. Bardo keeps them when it writes this guide again. -->";
const MARKER =
  /^<!-- bardo:guide v1 modules:([a-z0-9,-]+) sha256:([0-9a-f]{64}) -->$/;
/** The notes heading as an editor may leave it: any case, blanks around it. */
const isNotesHeading = (line: string) =>
  /^##[ \t]+your notes[ \t]*$/i.test(line.trim());

/** The legacy guide this Bardo recognises as its own: the body after the title of the last guide before modules. */
const LEGACY_GUIDE_BODIES: ReadonlySet<string> = new Set([
  "b763ab36ee77bbe58d289a8fd9c60421823a9f354ac613941fe6018a89344d44",
]);

/**
 * What Bardo reads in an AGENTS.md before it writes it again: whether everything outside the
 * owner's notes is still exactly what Bardo wrote (`intact`), the modules it was written for
 * (null when Bardo cannot tell), whether it has a notes section, and the notes, which are carried
 * over. Windows line endings read as the same file.
 */
export interface GuideFile {
  readonly intact: boolean;
  readonly modules: readonly string[] | null;
  /**
   * The hash of the text Bardo wrote, from the marker: a Bardo whose text for the same modules
   * hashes otherwise wrote an older guide (null when there is no marker).
   */
  readonly written: string | null;
  readonly hasNotes: boolean;
  readonly notes: string;
}

export function readGuideFile(raw: string): GuideFile {
  const text = raw.replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  const at = lines.findIndex(isNotesHeading);
  const generated = at < 0 ? lines : lines.slice(0, at);
  const after = at < 0 ? [] : lines.slice(at + 1);
  const notes = after
    .filter(
      (l, i) =>
        !(
          l.trim() === NOTES_HINT &&
          after.slice(0, i).every((x) => x.trim() === "")
        ),
    )
    .join("\n")
    .trim();
  const hasNotes = at >= 0;
  const m = MARKER.exec(generated[1] ?? "");
  if (m) {
    const body = [generated[0], ...generated.slice(2)].join("\n");
    const modules = m[1] === "none" ? [] : (m[1] ?? "").split(",");
    // what Bardo wrote ends with a blank line before the notes heading
    return {
      intact: sha256Hex(body) === m[2],
      modules,
      written: m[2] ?? null,
      hasNotes,
      notes,
    };
  }
  const legacy =
    at < 0 &&
    LEGACY_GUIDE_BODIES.has(sha256Hex(text.slice(text.indexOf("\n") + 1)));
  return {
    intact: legacy,
    modules: legacy ? LEGACY_MODULE_IDS : null,
    written: null,
    hasNotes,
    notes: at < 0 ? "" : notes,
  };
}

/** AGENTS.md from Bardo's text (`body`: the title line, then the guide), the modules it covers and the owner's notes. */
export function renderGuide(
  body: string,
  on: readonly string[],
  notes = "",
): string {
  const nl = body.indexOf("\n");
  const marker = `<!-- bardo:guide v1 modules:${on.length ? on.join(",") : "none"} sha256:${sha256Hex(body)} -->`;
  const own = notes.trim();
  return `${body.slice(0, nl)}\n${marker}${body.slice(nl)}\n${NOTES_HEADING}\n\n${NOTES_HINT}\n${own ? `\n${own}\n` : ""}`;
}

/** Whether AGENTS.md is this Bardo's guide for the modules `on`: written for them, from `body` (not an older Bardo's text). */
export const isCurrentGuide = (
  g: GuideFile,
  on: readonly string[],
  body: string,
) =>
  g.modules !== null &&
  g.modules.length === on.length &&
  g.modules.every((id, i) => id === on[i]) &&
  g.written === sha256Hex(body);

/**
 * What Bardo does with AGENTS.md: leave it (`same`: it is already this Bardo's guide for these
 * modules, or it is exactly the new text), leave it because of hand edits outside the notes (`edited`), or
 * write `text`. A write over hand edits (`force`) keeps a copy of the old file first (`backup`);
 * `notesKept` says whether there were notes to carry over.
 */
export type GuidePlan =
  | { readonly kind: "same" }
  | { readonly kind: "edited" }
  | {
      readonly kind: "write";
      readonly text: string;
      readonly backup: boolean;
      readonly notesKept: boolean;
    };

export function decideGuide(input: {
  /** AGENTS.md as it is now; null when there is none. */
  readonly text: string | null;
  readonly on: readonly string[];
  /** Bardo's text for these modules (see renderGuide). */
  readonly body: string;
  /** Write over hand edits, keeping a copy. */
  readonly force: boolean;
  /** Write it again even when it was written for these modules (`bardo guide --write`). */
  readonly always: boolean;
}): GuidePlan {
  const g = input.text === null ? null : readGuideFile(input.text);
  if (g && !input.always && isCurrentGuide(g, input.on, input.body))
    return { kind: "same" };
  if (g && !g.intact && !input.force) return { kind: "edited" };
  const notes = g?.notes ?? "";
  const text = renderGuide(input.body, input.on, notes);
  if (text === input.text) return { kind: "same" };
  return {
    kind: "write",
    text,
    backup: g !== null && !g.intact,
    notesKept: notes !== "",
  };
}

const moduleList = (on: readonly string[]) =>
  on.length ? on.join(", ") : "the core only";

/**
 * What a guide Bardo left because of hand edits lacks, as far as its marker tells: another
 * modules' text, an older Bardo's text for these modules, or nothing Bardo can name.
 */
export function guideGap(
  raw: string,
  on: readonly string[],
  body: string,
): string {
  const g = readGuideFile(raw);
  if (g.modules === null)
    return `Bardo cannot tell whether it describes the modules that are on now (${moduleList(on)})`;
  if (g.modules.join(",") !== on.join(","))
    return `it was written for ${moduleList(g.modules)}, but ${on.length ? on.join(", ") : "no module"} ${on.length === 1 ? "is" : "are"} on now`;
  return isCurrentGuide(g, on, body)
    ? "the rest is this Bardo's guide for the modules that are on"
    : `it describes the modules that are on (${moduleList(on)}), but an older Bardo wrote it, so it lacks what this Bardo's guide says`;
}

/** The refusal for a command that would leave AGENTS.md out of step because of hand edits. */
export const guideEdited = (what: string): Refusal =>
  refuse(
    "GUIDE_EDITED",
    `${GUIDE_PATH} has hand edits outside its ${NOTES_HEADING} section, so Bardo will not ${what}.`,
    `Move your own text under ${NOTES_HEADING} at the end of ${GUIDE_PATH} and run the command again, or add --force: Bardo writes the guide again and keeps a copy of the old file in .bardo/guide-before-force-<event>.md.`,
  );
