// bardo scene [--as <pc>] — where the party is and what is there. The GM view (no --as) shows
// everything, secrets included. The --as view is player-safe: GM-only prose and secret facts
// are stripped, unlearned names show as their shown_as, and only that character's own
// knowledge is listed.
import type { CampaignConfig } from "../campaign/config.ts";
import type { Scalar } from "../entity/entityFile.ts";
import { type Refusal, refuse } from "../errors.ts";
import type { Claim } from "../knowledge/knowledge.ts";
import { visibleClaims } from "../knowledge/knowledge.ts";
import { displayName } from "../knowledge/names.ts";
import { gmOnlyProse, stripGmOnly } from "../secrets.ts";
import type { Entity } from "../world.ts";

export interface SceneRef {
  readonly id?: string; // omitted in a player view when the name is not known
  readonly name: string;
  readonly kind: string;
}

export interface PlaceScene {
  readonly place:
    | (SceneRef & {
        readonly text: string;
        readonly gmText?: string; // GM view only: the GM-only prose
        readonly secret?: Record<string, Scalar>;
      })
    | null;
  readonly exits: readonly (SceneRef & { readonly minutes: number | null })[];
  readonly present: readonly (SceneRef & {
    readonly secret?: Record<string, Scalar>;
    readonly text?: string;
    readonly gmText?: string; // GM view only: the GM-only prose
  })[];
  readonly things: readonly (SceneRef & { readonly holder?: string })[];
}

export interface SceneView {
  readonly viewer: string | null;
  readonly scenes: readonly PlaceScene[];
  readonly party: readonly {
    readonly id: string;
    readonly name: string;
    readonly at: string | null;
  }[];
  // --as only: the viewer's own sheet and knowledge.
  readonly sheet?: {
    readonly id: string;
    readonly name: string;
    readonly facts: Record<string, Scalar>;
    readonly counters: Record<string, number>;
    readonly carrying: readonly SceneRef[];
  };
  readonly knowledge?: readonly {
    readonly id: string;
    readonly text: string;
    readonly mode: string;
    readonly distrusted: boolean;
  }[];
}

const strip = (text: string) => stripGmOnly(text).trim();
// The GM view shows the player-safe description and, apart, the GM-only prose.
const gmPart = (body: string) => {
  const gm = gmOnlyProse(body);
  return gm ? { gmText: gm } : {};
};

function placeScene(
  placeId: string | null,
  entities: ReadonlyMap<string, Entity>,
  viewer: string | null,
  claims: readonly Claim[],
): PlaceScene {
  const ref = (e: Entity): SceneRef => {
    const n = displayName(e.header, viewer, claims);
    return n.known
      ? { id: e.header.id, name: n.name, kind: e.header.kind }
      : { name: n.name, kind: e.header.kind };
  };
  const gm = viewer === null;
  const place = placeId === null ? undefined : entities.get(placeId);
  const sorted = [...entities.values()].sort((a, b) =>
    a.header.id < b.header.id ? -1 : 1,
  );
  const here =
    placeId === null ? [] : sorted.filter((e) => e.header.at === placeId);
  return {
    place: place
      ? {
          ...ref(place),
          text: strip(place.body),
          ...(gm ? gmPart(place.body) : {}),
          ...(gm && Object.keys(place.header.secret).length
            ? { secret: place.header.secret }
            : {}),
        }
      : null,
    exits: (place?.header.exits ?? []).map((x) => {
      const to = entities.get(x.to);
      return to
        ? { ...ref(to), minutes: x.minutes }
        : {
            ...(gm ? { id: x.to } : {}),
            name: x.to,
            kind: "place",
            minutes: x.minutes,
          };
    }),
    present: here
      .filter(
        (e) =>
          (e.header.kind === "character" || e.header.kind === "npc") &&
          e.header.id !== viewer,
      )
      .map((e) => ({
        ...ref(e),
        ...(gm
          ? {
              text: strip(e.body),
              ...gmPart(e.body),
              ...(Object.keys(e.header.secret).length
                ? { secret: e.header.secret }
                : {}),
            }
          : { text: strip(e.body) }),
      })),
    things: here.filter((e) => e.header.kind === "thing").map(ref),
  };
}

export function sceneView(
  world: {
    readonly config: CampaignConfig;
    readonly entities: ReadonlyMap<string, Entity>;
    readonly viewerClaims: readonly Claim[];
  },
  viewer: string | null,
): SceneView | Refusal {
  const { config, entities } = world;
  const party = config.party.map((id) => {
    const e = entities.get(id);
    return { id, name: e?.header.name ?? id, at: e?.header.at ?? null };
  });
  if (viewer === null) {
    const places = [...new Set(party.flatMap((p) => (p.at ? [p.at] : [])))];
    return {
      viewer: null,
      party,
      scenes: places.map((p) => placeScene(p, entities, null, [])),
    };
  }
  const me = entities.get(viewer);
  if (!me)
    return refuse("UNKNOWN_ENTITY", `No character has the id “${viewer}”.`);
  if (me.header.kind !== "character" && me.header.kind !== "npc")
    return refuse("NOT_A_CHARACTER", `“${viewer}” is not a character or NPC.`);
  const claims = world.viewerClaims.filter((c) => c.holder === viewer);
  const ref = (e: Entity): SceneRef => {
    const n = displayName(e.header, viewer, claims);
    return n.known
      ? { id: e.header.id, name: n.name, kind: e.header.kind }
      : { name: n.name, kind: e.header.kind };
  };
  const carrying = [...entities.values()]
    .filter((e) => e.header.kind === "thing" && e.header.at === viewer)
    .sort((a, b) => (a.header.id < b.header.id ? -1 : 1))
    .map(ref);
  return {
    viewer,
    party: party.map((p) => {
      const e = entities.get(p.id);
      return e
        ? {
            id: p.id,
            name: displayName(e.header, viewer, claims).name,
            at: p.at,
          }
        : p;
    }),
    scenes: [placeScene(me.header.at, entities, viewer, claims)],
    sheet: {
      id: viewer,
      name: me.header.name,
      facts: me.header.facts,
      counters: me.header.counters,
      carrying,
    },
    knowledge: visibleClaims(claims, { kind: "player", id: viewer })
      .map(({ claim }) => ({
        id: claim.id,
        text: claim.asserts ?? "",
        mode: claim.mode,
        distrusted: claim.state === "distrusted",
      }))
      .filter((k) => k.text !== ""),
  };
}
