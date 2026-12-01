import type { PresentSight } from "../sight/sight.ts";
import { LANGUAGES_KEY, speaksOf, type Tongues } from "./tongues.ts";

/**
 * Who of the people the view perceives now would follow speech in `language`, as the view
 * believes it (scene --in). The party's own characters (the sheet's, and those present) by what
 * they speak, defaults included: the party knows its own. Anyone else by the languages the view
 * believes they have, and, when it has seen no languages fact of theirs, as unknown: the
 * defaults are a guess about them, not something the view knows.
 */
export function followersIn(
  present: PresentSight,
  language: string,
  tongues: Tongues,
): {
  readonly followedBy: string[];
  readonly lostTo: string[];
  readonly unknown: string[];
} {
  const party = new Set(present.party.map((p) => p.id));
  const people = [
    ...(present.sheet
      ? [{ id: present.sheet.id, facts: present.sheet.facts }]
      : []),
    ...present.scenes.flatMap((s) =>
      s.present.map((p) => ({ id: p.id, facts: p.tongues ?? {} })),
    ),
  ];
  const followedBy: string[] = [];
  const lostTo: string[] = [];
  const unknown: string[] = [];
  for (const p of people)
    (!party.has(p.id) && !Object.hasOwn(p.facts, LANGUAGES_KEY)
      ? unknown
      : speaksOf(p.facts, tongues).includes(language)
        ? followedBy
        : lostTo
    ).push(p.id);
  return { followedBy, lostTo, unknown };
}
