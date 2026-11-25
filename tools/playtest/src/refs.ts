// The scripted player's references to story material it made earlier: `{{thread:1}}` is the id
// of the first thread the campaign made, `{{clue:2}}` the second clue's. Ids are made from event
// numbers, so a script never hard-codes one.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CLUES_DIR, parseClue, parseThread, THREADS_DIR } from "@bardo/core";

const REF = /^\{\{(thread|clue):([1-9]\d*)\}\}$/;

/** The ids of a story folder's files, in the order they were made. */
function madeIds(campaign: string, kind: "thread" | "clue"): string[] {
  const dir = join(campaign, kind === "thread" ? THREADS_DIR : CLUES_DIR);
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".md"));
  } catch {
    return [];
  }
  return names
    .flatMap((n) => {
      const text = readFileSync(join(dir, n), "utf8");
      const p = kind === "thread" ? parseThread(text) : parseClue(text);
      return p.ok ? [{ id: p.value.id, made: p.value.made }] : [];
    })
    .sort((a, b) => a.made - b.made)
    .map((x) => x.id);
}

/** `args` with each reference replaced by the id it names; one that names nothing stays as it is. */
export function resolveRefs(
  campaign: string,
  args: readonly string[],
): string[] {
  return args.map((a) => {
    const m = REF.exec(a);
    if (!m) return a;
    const id = madeIds(campaign, m[1] as "thread" | "clue")[Number(m[2]) - 1];
    return id ?? a;
  });
}
