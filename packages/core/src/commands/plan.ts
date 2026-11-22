import { parseConfig } from "../campaign/config.ts";
import type { RolledTerm } from "../dice/expr.ts";
import {
  EntityFileError,
  kindForFolder,
  parseEntityFile,
} from "../entity/entityFile.ts";
import { type Refusal, refuse, type Warning } from "../errors.ts";
import type { Sha256 } from "../hash.ts";
import { parseKnowledge } from "../knowledge/knowledge.ts";
import { parseRuleFile } from "../rules/rule.ts";
import { defaultEngine, type EngineState } from "../state.ts";
import { parseQuests, QUESTS_PATH } from "../story/quests.ts";
import { parseSessionZero, SESSION_ZERO_PATH } from "../story/sessionZero.ts";
import { COMMENT_MARK, LINE_CONTROL, PROSE_CONTROL } from "../text.ts";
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
  readonly band?: string | null;
  readonly secretStat?: boolean;
}

/** A file a command writes: the text it will hold afterwards. */
export interface FileSet {
  readonly path: string;
  readonly content: string;
}

/** A file a command deletes. Only undo does, for a file that did not exist before the undone event. */
export interface FileRemoval {
  readonly path: string;
  readonly remove: true;
}

export type FileWrite = FileSet | FileRemoval;

export const isRemoval = (w: FileWrite): w is FileRemoval =>
  "remove" in w && w.remove === true;

/** What the file holds after the write: its text, or null when it is gone. The stored formats say null for gone. */
export const contentOf = (w: FileWrite): string | null =>
  isRemoval(w) ? null : w.content;

/** `Output` is the decision's answer, the envelope's `data` before a player view shapes it. */
export interface Plan<Output = unknown> {
  readonly command: string;
  readonly summary: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly changes: readonly FileWrite[];
  readonly adopt: readonly {
    readonly path: string;
    readonly hash: Sha256 | null;
  }[];
  readonly rolls: readonly RollDraft[];
  readonly voids: readonly string[];
  readonly undoes: number | null;
  readonly undoable: boolean;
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

export const engineOf = (ctx: CommitContext): EngineState =>
  ctx.state ?? { ...defaultEngine, clock: ctx.minute };

export const validLine = (s: string, max = 500) =>
  s.length > 0 &&
  s.length <= max &&
  s === s.trim() &&
  !LINE_CONTROL.test(s) &&
  !COMMENT_MARK.test(s);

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
    const [, folder = "", name] = entity;
    try {
      const { header } = parseEntityFile(content);
      if (!header) return bad("it has no bardo: header");
      if (header.kind !== kindForFolder(folder))
        return bad("its kind does not match its folder");
      if (header.id !== name) return bad("its id does not match its name");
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
  if (path === SESSION_ZERO_PATH) {
    const z = parseSessionZero(content);
    return z.ok
      ? null
      : z.issues.includes("TOO_LARGE")
        ? refuse("TOO_LARGE", `${path} would be larger than 64 KB.`)
        : bad(z.issues.join(", "));
  }
  if (path === QUESTS_PATH) {
    const q = parseQuests(content);
    if (q.ok) return null;
    return q.issues.includes("TOO_LARGE")
      ? refuse("TOO_LARGE", `${path} would be larger than 256 KB.`)
      : bad(q.issues.join(", "));
  }
  const rule = /^rules\/([^/]+)\.md$/.exec(path);
  if (rule) {
    const r = parseRuleFile(content);
    if (!r.ok)
      return r.issue === "TOO_LARGE"
        ? refuse("TOO_LARGE", `${path} would be larger than 64 KB.`)
        : bad(`[${r.issue}]`);
    if (!r.rule) return bad("it has no bardo: rule header");
    if (r.rule.id !== rule[1]) return bad("its id does not match its name");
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
