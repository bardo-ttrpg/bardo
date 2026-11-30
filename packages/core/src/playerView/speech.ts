import type { PresentSight } from "../sight/sight.ts";
import { speaksOf, type Tongues } from "./tongues.ts";

/**
 * Who of the people the view perceives now would follow speech in `language`, as the view
 * believes it (scene --in): each from the languages and people the view believes they have, with
 * the defaults a person without a languages fact speaks by. Its own character too, from its sheet.
 */
export function followersIn(
  present: PresentSight,
  language: string,
  tongues: Tongues,
): { readonly followedBy: string[]; readonly lostTo: string[] } {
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
  for (const p of people)
    (speaksOf(p.facts, tongues).includes(language) ? followedBy : lostTo).push(
      p.id,
    );
  return { followedBy, lostTo };
}
