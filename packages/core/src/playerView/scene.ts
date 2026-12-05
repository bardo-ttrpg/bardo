import type {
  PresentHeld,
  PresentRef,
  PresentScene,
  PresentSight,
  SeenEvent,
} from "../sight/sight.ts";
import { seenConditions } from "./beliefs.ts";
import {
  type BondView,
  bondsIn,
  membershipsIn,
  PARTY_KEY,
  withoutBonds,
} from "./bonds.ts";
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
  /** The campaign's party, whose bonds come first. */
  readonly party?: readonly string[];
  /** The factions it hides (the factions module is off): no bond or membership toward one shows. */
  readonly hide?: readonly string[];
}

/** A thing as a scene or sheet shows it: what lies in it, and of one carried, its gear facts. */
export interface ThingRef {
  readonly id?: string;
  readonly name: string;
  readonly kind: string;
  readonly stackSize?: number;
  readonly contents?: readonly ThingRef[];
  readonly equipped?: string | true;
  readonly value?: number;
  readonly conditions?: readonly string[];
}

/** How many of a present person's bonds a scene shows, toward the party first. */
export const PRESENT_BONDS = 4;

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
  const hide = new Set(view.hide ?? []);
  const ref = (r: PresentRef) => ({
    ...namer.display(r.id),
    kind: r.kind,
    ...(r.stackSize === undefined ? {} : { stackSize: r.stackSize }),
  });
  // a thing and what lies in it, as the view perceives them
  const thing = (r: PresentRef): ThingRef => ({
    ...ref(r),
    ...(r.contents === undefined ? {} : { contents: r.contents.map(thing) }),
  });
  // a thing the view's character carries: worn, its value, its conditions as the view believes them
  const carried = (r: PresentRef): ThingRef => {
    const b = conditionsOf(r.id, undefined);
    return {
      ...ref(r),
      ...(r.contents === undefined
        ? {}
        : { contents: r.contents.map(carried) }),
      ...(r.equipped === undefined ? {} : { equipped: r.equipped }),
      ...(r.value === undefined ? {} : { value: r.value }),
      ...(b.conditions.length ? { conditions: b.conditions } : {}),
    };
  };
  const readBond = (b: BondView) => ({
    toward: b.toward,
    towardName:
      b.toward === PARTY_KEY ? "the party" : namer.display(b.toward).name,
    attitude: b.attitude,
    ...(b.note === undefined ? {} : { note: readLine(b.note, namer) }),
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
        : {
            ...ref(s.place),
            text: readLine(s.place.text, namer),
            // a place's conditions (flooded, on fire), as a person's (#77)
            ...held(s.place.id, s.place),
          },
    exits: s.exits.map((x) => ({
      ...ref(x),
      minutes: x.minutes,
      ...(x.way === undefined ? {} : { waykind: x.way }),
      ...(x.crossing === undefined ? {} : { waycrossing: x.crossing }),
    })),
    present: s.present.map((p) => {
      const bonds = bondsIn(p.bonds ?? {}, view.party ?? [], hide)
        .slice(0, PRESENT_BONDS)
        .map((b) => readBond(b));
      return {
        ...ref(p),
        text: readLine(p.text, namer),
        ...(bonds.length ? { bonds } : {}),
        ...held(p.id, p),
      };
    }),
    things: s.things.map(thing),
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
      facts: withoutBonds(sheet.facts),
      counters: sheet.counters,
      ...(() => {
        const bonds = bondsIn(sheet.facts, view.party ?? [], hide).map(
          readBond,
        );
        const memberOf = membershipsIn(sheet.facts, hide).map((m) => ({
          faction: m.faction,
          factionName: namer.display(m.faction).name,
          rank: m.rank === null ? null : readLine(m.rank, namer),
        }));
        return {
          ...(bonds.length ? { bonds } : {}),
          ...(memberOf.length ? { memberOf } : {}),
        };
      })(),
      carrying: sheet.carrying.map(carried),
      // a party character's own profile, its fields' text alone: a field's name is no word
      // a player view prints (a secret may be "goal")
      ...(sheet.profile === undefined
        ? {}
        : {
            profileNotes: Object.values(sheet.profile).map((v) =>
              readLine(v, namer),
            ),
          }),
      ...held(sheet.id, sheet),
    },
    knowledge: present.knowledge ?? [],
  });
}

/** Of a person's bonds, those toward the party or one of `party`. */
export const towardParty = (
  bonds: readonly BondView[],
  party: readonly string[],
) => bonds.filter((b) => b.toward === PARTY_KEY || party.includes(b.toward));

/**
 * The brief's "Now" of a player view, from the sight of the present and its sight log alone: each
 * of `members` with where they stand, their counters and their conditions as the view believes
 * them (seenConditions), and the people outside the party where they stand, with theirs.
 */
export function playerNow(
  present: PresentSight,
  log: readonly SeenEvent[],
  members: readonly string[],
  party: readonly string[] = members,
) {
  const conditionsOf = seenConditions(log, members);
  const here = new Map<string, PresentScene["present"][number]>();
  for (const s of present.scenes)
    for (const p of s.present) if (p.kind === "npc") here.set(p.id, p);
  return {
    party: present.party
      .filter((p) => members.includes(p.id) && p.counters !== undefined)
      .map((p) => ({
        id: p.id,
        at: p.at,
        counters: p.counters ?? {},
        conditions: conditionsOf(p.id, p.own).conditions,
      })),
    here: [...here]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([id, h]) => ({
        id,
        conditions: conditionsOf(id, h.own).conditions,
        ...(() => {
          const bonds = towardParty(bondsIn(h.bonds ?? {}, party), party);
          return bonds.length ? { bonds } : {};
        })(),
      })),
  };
}
