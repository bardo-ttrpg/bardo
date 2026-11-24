import {
  CLUES_DIR,
  parseClue,
  parseThread,
  refuse,
  type StoryClue,
  type StoryParse,
  THREADS_DIR,
  type Thread,
} from "@bardo/core";
import { Effect } from "effect";
import { fromRefusal } from "../errors.ts";
import type { Store } from "../store.ts";

/** Every file of a story folder, parsed; a file that does not read refuses the command (BAD_FILE). */
const storyFiles = <T>(
  store: Store,
  folder: string,
  parse: (text: string) => StoryParse<T>,
) =>
  Effect.gen(function* () {
    const out: T[] = [];
    for (const name of yield* store.listMarkdown(folder)) {
      const path = `${folder}/${name}`;
      const text = yield* store.read(path);
      if (text === null) continue;
      const p = parse(text);
      if (!p.ok)
        return yield* fromRefusal(
          refuse(
            "BAD_FILE",
            `${path} cannot be read (${p.issues.join(", ")}).`,
            "Fix it by hand, then run bardo check.",
          ),
        );
      out.push(p.value);
    }
    return out;
  });

export const threadsOf = (store: Store) =>
  storyFiles<Thread>(store, THREADS_DIR, parseThread);
export const cluesOf = (store: Store) =>
  storyFiles<StoryClue>(store, CLUES_DIR, parseClue);
