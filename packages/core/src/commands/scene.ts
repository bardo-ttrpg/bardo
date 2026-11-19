// bardo scene [--as <pc> | --gm] — where the party is and what is there, through a lens (see
// views/lens.ts). The default party view and the --as view are player-safe: GM-only prose and
// secret facts are left out, unlearned names show as their shown_as, and what is left is
// redacted. Only --as lists a character's sheet and own knowledge. --gm shows everything.
import type { CampaignConfig } from "../campaign/config.ts";
import type { Scalar } from "../entity/entityFile.ts";
import type { Refusal } from "../errors.ts";
import type { Claim } from "../knowledge/knowledge.ts";
import { visibleClaims } from "../knowledge/knowledge.ts";
import { gmOnlyProse, stripGmOnly } from "../secrets.ts";
import {
  HIDDEN,
  type Lens,
  makeLens,
  type Protected,
  redactKeys,
  redactStrings,
  secretFit,
  type ViewSpec,
  viewRefusal,
} from "../views/lens.ts";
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
  readonly view: ViewSpec["kind"];
  readonly viewer: string | null; // --as only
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
    // A counter equal to a secret value shows as [hidden] in a player view.
    readonly counters: Record<string, Scalar>;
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
// Numbers are not strings, so redactStrings leaves them alone: a number equal to a secret
// value is hidden here. Fact and counter keys come from the campaign: they are redacted too.
const values = (lens: Lens, o: Readonly<Record<string, Scalar>>) =>
  redactKeys(
    lens,
    Object.fromEntries(
      Object.entries(o).map(([k, v]) => [k, lens.redactValue(v)]),
    ),
  );
const byId = (a: Entity, b: Entity) => (a.header.id < b.header.id ? -1 : 1);

const refOf =
  (lens: Lens) =>
  (e: Entity): SceneRef =>
    lens.knows(e.header.id)
      ? { id: e.header.id, name: e.header.name, kind: e.header.kind }
      : {
          name: e.header.shownAs ?? e.header.name,
          kind: e.header.kind,
        };

function placeScene(
  placeId: string | null,
  entities: ReadonlyMap<string, Entity>,
  lens: Lens,
  viewer: string | null,
): PlaceScene {
  const ref = refOf(lens);
  const gm = lens.kind === "gm";
  const secretOf = (e: Entity) =>
    gm && Object.keys(e.header.secret).length
      ? { secret: e.header.secret }
      : {};
  const place = placeId === null ? undefined : entities.get(placeId);
  const here =
    placeId === null
      ? []
      : [...entities.values()]
          .sort(byId)
          .filter((e) => e.header.at === placeId);
  return {
    place: place
      ? {
          ...ref(place),
          text: strip(place.body),
          ...(gm ? gmPart(place.body) : {}),
          ...secretOf(place),
        }
      : null,
    exits: (place?.header.exits ?? []).map((x) => {
      const to = entities.get(x.to);
      // An exit to a place that is gone is named as the view may name it.
      return to
        ? { ...ref(to), minutes: x.minutes }
        : { ...lens.display(x.to), kind: "place", minutes: x.minutes };
    }),
    present: here
      .filter(
        (e) =>
          (e.header.kind === "character" || e.header.kind === "npc") &&
          e.header.id !== viewer,
      )
      .map((e) => ({
        ...ref(e),
        text: strip(e.body),
        ...(gm ? gmPart(e.body) : {}),
        ...secretOf(e),
      })),
    things: here.filter((e) => e.header.kind === "thing").map(ref),
  };
}

export function sceneView(
  world: {
    readonly config: CampaignConfig;
    readonly entities: ReadonlyMap<string, Entity>;
    // The knowledge of the viewers: the party's for the party view, the character's for --as.
    readonly viewerClaims: readonly Claim[];
    // What the event log says entities hid (see views/lens.ts).
    readonly retired?: readonly Protected[];
  },
  spec: ViewSpec,
): SceneView | Refusal {
  const { config, entities } = world;
  const refused = viewRefusal(spec, world);
  if (refused) return refused;
  const me = spec.kind === "character" ? entities.get(spec.id) : undefined;
  const viewers =
    spec.kind === "character"
      ? [spec.id]
      : spec.kind === "party"
        ? config.party
        : [];
  const claims = world.viewerClaims.filter((c) => viewers.includes(c.holder));
  const lens = makeLens(spec, {
    config,
    entities,
    claims,
    ...(world.retired ? { retired: world.retired } : {}),
  });
  const ref = refOf(lens);
  const party = config.party.map((id) => {
    const e = entities.get(id);
    const at = e?.header.at ?? null;
    return {
      id,
      name: e ? ref(e).name : id,
      at: at !== null && lens.knows(at) ? at : null,
    };
  });
  if (!me) {
    const places = [
      ...new Set(
        config.party.flatMap((id) => {
          const at = entities.get(id)?.header.at;
          return at ? [at] : [];
        }),
      ),
    ];
    return redactStrings(lens, {
      view: lens.view,
      viewer: null,
      party,
      scenes: places.map((p) => placeScene(p, entities, lens, null)),
    });
  }
  const id = me.header.id;
  // Outside --gm the sheet leaves out every key the entity keeps under secret:, whatever its
  // value, and hides whole a value equal to a 1-character secret, which text redaction cannot
  // hide (check refuses one; review r4 P2).
  // A secret value Bardo cannot search for (a boolean, a protocol word) is hidden by its key
  // only, never by its value: a hidden value must not read as a yes (review m2 r2 R7).
  const norm = (v: Scalar) => String(v).trim().normalize("NFC").toLowerCase();
  const short = new Set(
    [...entities.values()]
      .flatMap((e) => Object.values(e.header.secret))
      .filter((v) => secretFit(v) === "short")
      .map(norm),
  );
  const sheetValues = (o: Readonly<Record<string, Scalar>>) =>
    lens.view === "gm"
      ? values(lens, o)
      : redactKeys(
          lens,
          Object.fromEntries(
            Object.entries(o)
              .filter(([k]) => !Object.hasOwn(me.header.secret, k))
              .map(([k, v]) => [
                k,
                typeof v !== "boolean" && short.has(norm(v))
                  ? HIDDEN
                  : lens.redactValue(v),
              ]),
          ),
        );
  const carrying = [...entities.values()]
    .filter((e) => e.header.kind === "thing" && e.header.at === id)
    .sort(byId)
    .map(ref);
  return redactStrings(lens, {
    view: lens.view,
    viewer: id,
    party,
    scenes: [placeScene(me.header.at, entities, lens, id)],
    sheet: {
      id,
      name: me.header.name,
      facts: sheetValues(me.header.facts),
      counters: sheetValues(me.header.counters),
      carrying,
    },
    knowledge: visibleClaims(claims, { kind: "player", id })
      .map(({ claim }) => ({
        id: claim.id,
        text: claim.asserts ?? "",
        mode: claim.mode,
        distrusted: claim.state === "distrusted",
      }))
      .filter((k) => k.text !== ""),
  });
}
