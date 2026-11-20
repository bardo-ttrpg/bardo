// What a command decided: the files to write, the event to log, the rolls to append. The CLI
// store commits a Plan as one unit (lock, journal, undo image, atomic writes, logs).
import { parseConfig } from "../campaign/config.ts";
import type { RolledTerm } from "../dice/expr.ts";
import {
  EntityFileError,
  kindForFolder,
  parseEntityFile,
} from "../entity/entityFile.ts";
import { type Refusal, refuse, type Warning } from "../errors.ts";
import { parseKnowledge } from "../knowledge/knowledge.ts";
import { parseRuleFile } from "../rules/rule.ts";
import { defaultEngine, type EngineState } from "../state.ts";
import { PACK_PATH, packIssueText, parsePack } from "../world/pack.ts";
import {
  GEOGRAPHY_PATH,
  HISTORY_PATH,
  MARKETS_PATH,
  parseGeography,
  parseHistory,
  parseMarkets,
} from "../world/worldFiles.ts";
import type { CommitContext } from "../world.ts";

export interface RollDraft {
  readonly id: string;
  readonly expr: string;
  readonly who: string | null;
  readonly reason: string | null;
  readonly check: string | null;
  readonly terms: readonly RolledTerm[];
  readonly total: number;
  // The outcome band, for a check whose rule has bands.
  readonly band?: string | null;
  // Whether a secret stat of the roller fed into it: player views then hide its total, in the
  // roll's own output and in history, whatever the entity holds later (review m2 r2 R5).
  readonly secretStat?: boolean;
}

export interface FileWrite {
  readonly path: string;
  readonly content: string | null; // null deletes the file
}

/** `Output` is the decision's answer, the envelope's `data` before a player view shapes it. */
export interface Plan<Output = unknown> {
  readonly command: string;
  readonly summary: string;
  // Stored in the event line. Keep it small: the files hold the state.
  readonly data: Readonly<Record<string, unknown>>;
  readonly changes: readonly FileWrite[];
  // Files whose current content is adopted as Bardo's own without writing them (check --accept).
  readonly adopt: readonly {
    readonly path: string;
    readonly hash: string | null;
  }[];
  readonly rolls: readonly RollDraft[];
  readonly voids: readonly string[];
  readonly undoes: number | null;
  readonly undoable: boolean;
  // The new engine state (.bardo/state.json: clock, fight, schedule); absent: unchanged.
  readonly state?: EngineState;
  readonly output: Output;
  readonly warnings: readonly Warning[];
}

/** A decision with nothing to do: the answer to show, and nothing to write. */
export interface Noop<Output = unknown> {
  readonly noop: true;
  readonly output: Output;
  readonly warnings?: readonly Warning[];
}

export const plan = <Output>(
  p: Partial<Plan<Output>> &
    Pick<Plan<Output>, "command" | "summary" | "output">,
): Plan<Output> => ({
  data: {},
  changes: [],
  adopt: [],
  rolls: [],
  voids: [],
  undoes: null,
  undoable: true,
  warnings: [],
  ...p,
});

/** The engine state a decision starts from. */
export const engineOf = (ctx: CommitContext): EngineState =>
  ctx.state ?? { ...defaultEngine, clock: ctx.minute };

/** One line of text a command stores: a name, a reason, a recorded sentence. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
export const validLine = (s: string, max = 500) =>
  s.length > 0 &&
  s.length <= max &&
  s === s.trim() &&
  !CONTROL.test(s) &&
  !/<!--|-->/.test(s);

/** Free prose for an entity body: several lines, no other control characters. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
const PROSE_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
export const validProse = (s: string, max = 8000) =>
  s.trim().length > 0 && s.length <= max && !PROSE_CONTROL.test(s);

/**
 * Whether Bardo can read back a file a command is about to write, with the same parser every
 * later command uses. Null when it can (or the file has no parser, like a session log); a
 * refusal otherwise: the cap code when a cap is passed, BAD_INPUT for anything else.
 */
export function validateWrite(
  path: string,
  content: string | null,
): Refusal | null {
  if (content === null) return null;
  const bad = (why: string) =>
    refuse("BAD_INPUT", `${path} would not read back: ${why}.`);
  if (path === "bardo.json") {
    const c = parseConfig(content);
    return c.ok ? null : bad(c.message.replace(/\.$/, ""));
  }
  const entity = /^(characters|npcs|places|things)\/([^/]+)\.md$/.exec(path);
  if (entity) {
    try {
      const { header } = parseEntityFile(content);
      if (!header) return bad("it has no bardo: header");
      if (header.kind !== kindForFolder(entity[1] as string))
        return bad("its kind does not match its folder");
      if (header.id !== entity[2]) return bad("its id does not match its name");
      return null;
    } catch (e) {
      if (!(e instanceof EntityFileError)) throw e;
      if (e.code === "TOO_LARGE")
        return refuse("TOO_LARGE", `${path} would be larger than 64 KB.`);
      return bad(`[${e.code}]${e.line ? ` (line ${e.line})` : ""}`);
    }
  }
  if (path === PACK_PATH) {
    const p = parsePack(content);
    return p.ok ? null : bad(packIssueText(p.issues));
  }
  const worldFile =
    path === GEOGRAPHY_PATH
      ? parseGeography(content)
      : path === HISTORY_PATH
        ? parseHistory(content)
        : path === MARKETS_PATH
          ? parseMarkets(content)
          : null;
  if (worldFile && !worldFile.ok)
    return worldFile.issues.includes("TOO_LARGE")
      ? refuse("TOO_LARGE", `${path} would be larger than 1 MB.`)
      : bad(worldFile.issues.join(", "));
  const rule = /^rules\/([^/]+)\.md$/.exec(path);
  if (rule) {
    const r = parseRuleFile(content);
    if (!r.ok)
      return r.issue === "TOO_LARGE"
        ? refuse("TOO_LARGE", `${path} would be larger than 64 KB.`)
        : bad(`[${r.issue}]`);
    if (r.rule && r.rule.id !== rule[1])
      return bad("its id does not match its name");
    return null;
  }
  const knowledge = /^knowledge\/([^/]+)\.md$/.exec(path);
  if (knowledge) {
    const k = parseKnowledge(content);
    if (!k.ok)
      return k.issues.some((i) => i === "TOO_LARGE" || i === "TOO_MANY_CLAIMS")
        ? refuse("TOO_MANY_CLAIMS", `${path} would pass its cap.`)
        : bad(k.issues.join(", "));
    if (k.holder !== knowledge[1]) return bad("its holder does not match");
  }
  return null;
}
