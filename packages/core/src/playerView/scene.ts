import type {
  PresentHeld,
  PresentRef,
  PresentScene,
  PresentSight,
  SeenEvent,
} from "../sight/sight.ts";
import { seenConditions } from "./beliefs.ts";
import { type Namer, readLine } from "./history.ts";

/** How a scene names and redacts: the view's Namer, and the output's last pass over every string. */
export interface SceneNamer extends Namer {
  /** The whole view with every string redacted as the output shows it (views/lens.ts redactStrings). */
  readonly redactView: <T>(view: T) => T;
}

/** The view a scene is for: its label, and its characters (the party's, or the one). */
export interface SceneFor {
  readonly view: "party" | "character" | "gm";
  readonly members: readonly string[];
}

/**
 * A player view's scene, from the sight of the present and its sight log alone
 * (docs/perception.md, "Presence"): where its characters stand, the place, its exits, the people
 * and things there as it names them now, each person's conditions as it believes them (the fold
 * of its sights: seenConditions) with the time each has left where it knows it; for one
 * character's view, its sheet and what it knows. The shape of commands/scene.ts SceneView.
 */
export function playerScene(
  present: PresentSight,
  log: readonly SeenEvent[],
  view: SceneFor,
  namer: SceneNamer,
) {
  const conditionsOf = seenConditions(log, view.members);
  const ref = (r: PresentRef) => ({
    ...namer.display(r.id),
    kind: r.kind,
    ...(r.stackSize === undefined ? {} : { stackSize: r.stackSize }),
  });
  const held = (id: string, h: PresentHeld) => {
    const b = conditionsOf(id, h.own);
    if (!b.conditions.length) return {};
    const left = b.conditions.flatMap((c) => {
      const t = h.left?.find((x) => x.condition === c);
      return t === undefined ? [] : [{ condition: c, left: t.left }];
    });
    return {
      conditions: b.conditions,
      ...(left.length ? { timeLeft: left } : {}),
    };
  };
  const scene = (s: PresentScene) => ({
    place:
      s.place === null
        ? null
        : { ...ref(s.place), text: readLine(s.place.text, namer) },
    exits: s.exits.map((x) => ({ ...ref(x), minutes: x.minutes })),
    present: s.present.map((p) => ({
      ...ref(p),
      text: readLine(p.text, namer),
      ...held(p.id, p),
    })),
    things: s.things.map(ref),
  });
  const party = present.party.map((p) => ({
    id: p.id,
    name: namer.display(p.id).name,
    at: p.at,
  }));
  const sheet = present.sheet;
  if (sheet === undefined)
    return namer.redactView({
      view: view.view,
      viewer: null,
      party,
      scenes: present.scenes.map(scene),
    });
  return namer.redactView({
    view: view.view,
    viewer: sheet.id,
    party,
    scenes: present.scenes.map(scene),
    sheet: {
      id: sheet.id,
      name: namer.display(sheet.id).name,
      facts: sheet.facts,
      counters: sheet.counters,
      carrying: sheet.carrying.map(ref),
      ...held(sheet.id, sheet),
    },
    knowledge: present.knowledge ?? [],
  });
}
