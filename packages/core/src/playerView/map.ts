import type {
  PresentMap,
  PresentSight,
  SeenEvent,
  SightExit,
} from "../sight/sight.ts";
import type { Namer } from "./history.ts";

/** A map as a view reads it (bardo map): its places and ways, named as the view names them. */
export interface MapView {
  readonly view: "party" | "character" | "gm";
  /** One character's map: whose, as the view names them. */
  readonly viewer?: string;
  readonly mapPlaces: readonly {
    readonly id?: string;
    readonly name: string;
    readonly mapHere: boolean;
    readonly mapVisited: boolean;
    readonly hidden?: true;
  }[];
  readonly mapWays: readonly {
    readonly from: { readonly id?: string; readonly name: string };
    readonly to: { readonly id?: string; readonly name: string };
    readonly minutes: number | null;
    readonly waykind?: string;
    readonly waycrossing?: string;
    readonly hidden?: true;
  }[];
}

/**
 * The ways a view has seen, from its sight log alone (Sight.ways) and the present (where its
 * characters stand now, and the exits they see there): the one answer to "what does the party
 * know of the ways", which the map and the PARTY_KNOWS refusals of `hide` and `exit --gm` read
 * (review m14 P2-1, P2-2). An event the view saw undone gives it nothing.
 */
export function seenWays(
  log: readonly SeenEvent[],
  present?: Pick<PresentSight, "scenes">,
): {
  /** The places one of its characters stood at: on a journey, or now. */
  readonly stood: ReadonlySet<string>;
  /** Where they stand now. */
  readonly here: ReadonlySet<string>;
  /** Each place's exits as the view last saw them. */
  readonly exits: ReadonlyMap<string, ReadonlyMap<string, SightExit>>;
} {
  const undone = new Set(
    log.flatMap((s) => (s.sight.undoes === undefined ? [] : [s.sight.undoes])),
  );
  const stood = new Set<string>();
  const exits = new Map<string, Map<string, SightExit>>();
  for (const s of log) {
    if (undone.has(s.seq)) continue;
    for (const w of s.sight.ways ?? []) {
      if (w.whole) {
        if (!w.through) stood.add(w.at);
        exits.set(w.at, new Map());
      }
      const at = exits.get(w.at) ?? new Map<string, SightExit>();
      exits.set(w.at, at);
      for (const x of w.exits)
        if (x.gone) at.delete(x.to);
        else at.set(x.to, x);
    }
  }
  const here = new Set<string>();
  for (const scene of present?.scenes ?? []) {
    if (scene.place === null) continue;
    here.add(scene.place.id);
    stood.add(scene.place.id);
    exits.set(
      scene.place.id,
      new Map(
        scene.exits.map((x) => [
          x.id,
          {
            to: x.id,
            minutes: x.minutes,
            ...(x.way ? { waykind: x.way } : {}),
            ...(x.crossing ? { waycrossing: x.crossing } : {}),
          },
        ]),
      ),
    );
  }
  return { stood, here, exits };
}

/**
 * A player view's map (bardo map): the places it stood at, the ends of every way it saw, and the
 * places it knows of (`known`: places only, as commands/known.ts lists them), with those ways.
 */
export function playerMap(
  log: readonly SeenEvent[],
  present: Pick<PresentSight, "scenes">,
  known: readonly string[],
): PresentMap {
  const seen = seenWays(log, present);
  const ids = new Set<string>([...seen.stood, ...known]);
  const ways: PresentMap["ways"][number][] = [];
  for (const [from, exits] of seen.exits)
    for (const x of exits.values()) {
      ids.add(from).add(x.to);
      ways.push({
        from,
        to: x.to,
        minutes: x.minutes,
        ...(x.waykind ? { way: x.waykind } : {}),
        ...(x.waycrossing ? { crossing: x.waycrossing } : {}),
      });
    }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    places: [...ids].sort(cmp).map((id) => ({
      id,
      here: seen.here.has(id),
      visited: seen.stood.has(id),
    })),
    ways: ways.sort((a, b) => cmp(a.from, b.from) || cmp(a.to, b.to)),
  };
}

/** The map a view knows (perceive.ts perceiveMap), named as it names things now. */
export function mapView(
  present: PresentMap,
  view: MapView["view"],
  namer: Pick<Namer, "display">,
  viewer?: string,
): MapView {
  return {
    view,
    ...(view === "character" && viewer !== undefined
      ? { viewer: namer.display(viewer).name }
      : {}),
    mapPlaces: present.places.map((p) => ({
      ...namer.display(p.id),
      mapHere: p.here,
      mapVisited: p.visited,
      ...(p.hidden ? { hidden: true as const } : {}),
    })),
    mapWays: present.ways.map((w) => ({
      from: namer.display(w.from),
      to: namer.display(w.to),
      minutes: w.minutes,
      ...(w.way ? { waykind: w.way } : {}),
      ...(w.crossing ? { waycrossing: w.crossing } : {}),
      ...(w.hidden ? { hidden: true as const } : {}),
    })),
  };
}

const label = (r: { readonly id?: string; readonly name: string }) =>
  r.id && r.id !== r.name ? `${r.name} [${r.id}]` : r.name;
const wayWords = (w: MapView["mapWays"][number]) =>
  [
    ...(w.minutes === null ? [] : [`${w.minutes} min`]),
    ...(w.waykind ? [w.waykind] : []),
    ...(w.waycrossing ? [w.waycrossing] : []),
    ...(w.hidden ? ["hidden way"] : []),
  ].join(", ");

/** The map as text: each place, and the ways out of it with their times. */
export function mapText(m: MapView): string {
  const key = (r: { readonly id?: string; readonly name: string }) =>
    r.id ?? r.name;
  const out = [
    `Map${m.view === "gm" ? "" : ` (as ${m.viewer ?? "the party"} knows it)`}: ${m.mapPlaces.length} place(s), ${m.mapWays.length} way(s).`,
  ];
  for (const p of m.mapPlaces) {
    const from = m.mapWays.filter((w) => key(w.from) === key(p));
    const notes = [
      ...(p.mapHere ? ["here"] : []),
      ...(!p.mapVisited && m.view !== "gm" ? ["not visited"] : []),
      ...(p.hidden ? ["secret place"] : []),
    ];
    out.push(
      `- ${label(p)}${notes.length ? ` (${notes.join(", ")})` : ""}${from.length ? `: to ${from.map((w) => `${w.to.name}${wayWords(w) ? ` (${wayWords(w)})` : ""}`).join("; to ")}` : ""}`,
    );
  }
  return out.join("\n");
}

/** A seeded number generator (mulberry32 over an FNV-1a hash of the seed): the same seed, the same map. */
function rngOf(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const xml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

export const MAP_WIDTH = 960;
export const MAP_HEIGHT = 720;
const MARGIN = 70;

/**
 * Where each place stands on the picture: a force layout (Fruchterman and Reingold) from seeded
 * starting points, a fixed number of steps, so the same map and seed always lay out alike.
 */
export function mapLayout(
  m: MapView,
  seed: string,
): Map<string, { x: number; y: number }> {
  const ids = m.mapPlaces.map((p) => p.id ?? p.name);
  const n = ids.length;
  const pos = new Map<string, { x: number; y: number }>();
  if (n === 0) return pos;
  const rnd = rngOf(`${seed}|${ids.join(",")}`);
  for (const id of ids) pos.set(id, { x: rnd(), y: rnd() });
  const edges = m.mapWays.map(
    (w) => [w.from.id ?? w.from.name, w.to.id ?? w.to.name] as const,
  );
  const k = Math.sqrt(1 / n);
  let heat = 0.1;
  for (let step = 0; step < 300; step++) {
    const move = new Map(ids.map((id) => [id, { x: 0, y: 0 }]));
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) {
        const a = pos.get(ids[i] ?? "");
        const b = pos.get(ids[j] ?? "");
        if (!a || !b) continue;
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        if (dx === 0 && dy === 0) {
          dx = 0.001 * (i + 1);
          dy = 0.001 * (j + 1);
        }
        const d = Math.max(Math.hypot(dx, dy), 0.001);
        const f = (k * k) / d;
        const ma = move.get(ids[i] ?? "");
        const mb = move.get(ids[j] ?? "");
        if (ma && mb) {
          ma.x += (dx / d) * f;
          ma.y += (dy / d) * f;
          mb.x -= (dx / d) * f;
          mb.y -= (dy / d) * f;
        }
      }
    for (const [u, v] of edges) {
      const a = pos.get(u);
      const b = pos.get(v);
      const ma = move.get(u);
      const mb = move.get(v);
      if (!a || !b || !ma || !mb || u === v) continue;
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      const d = Math.max(Math.hypot(dx, dy), 0.001);
      const f = (d * d) / k;
      ma.x -= (dx / d) * f;
      ma.y -= (dy / d) * f;
      mb.x += (dx / d) * f;
      mb.y += (dy / d) * f;
    }
    for (const id of ids) {
      const p = pos.get(id);
      const mv = move.get(id);
      if (!p || !mv) continue;
      const d = Math.max(Math.hypot(mv.x, mv.y), 0.000001);
      p.x += (mv.x / d) * Math.min(d, heat);
      p.y += (mv.y / d) * Math.min(d, heat);
    }
    heat = Math.max(0.002, heat * 0.985);
  }
  const xs = [...pos.values()].map((p) => p.x);
  const ys = [...pos.values()].map((p) => p.y);
  const [x0, x1, y0, y1] = [
    Math.min(...xs),
    Math.max(...xs),
    Math.min(...ys),
    Math.max(...ys),
  ];
  const sx = (MAP_WIDTH - 2 * MARGIN) / Math.max(x1 - x0, 1e-9);
  const sy = (MAP_HEIGHT - 2 * MARGIN) / Math.max(y1 - y0, 1e-9);
  const out = new Map<string, { x: number; y: number }>();
  for (const [id, p] of pos)
    out.set(id, {
      x:
        n === 1
          ? MAP_WIDTH / 2
          : Math.round((MARGIN + (p.x - x0) * sx) * 10) / 10,
      y:
        n === 1
          ? MAP_HEIGHT / 2
          : Math.round((MARGIN + (p.y - y0) * sy) * 10) / 10,
    });
  return out;
}

/** The same map as an SVG picture: places as dots with their names, ways as lines with their times. */
export function mapSvg(m: MapView, seed: string): string {
  const at = mapLayout(m, seed);
  const key = (r: { readonly id?: string; readonly name: string }) =>
    r.id ?? r.name;
  const lines: string[] = [];
  const drawn = new Set<string>();
  for (const w of m.mapWays) {
    const a = at.get(key(w.from));
    const b = at.get(key(w.to));
    if (!a || !b) continue;
    const pair = [key(w.from), key(w.to)].sort().join("|");
    const back = m.mapWays.find(
      (x) => key(x.from) === key(w.to) && key(x.to) === key(w.from),
    );
    const words = wayWords(w);
    if (drawn.has(pair)) continue;
    drawn.add(pair);
    const dash = w.hidden || back?.hidden ? ' stroke-dasharray="6 4"' : "";
    const arrow = back ? "" : ' marker-end="url(#arrow)"';
    lines.push(
      `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" class="way${w.hidden ? " hidden" : ""}"${dash}${arrow}/>`,
    );
    if (words)
      lines.push(
        `<text x="${Math.round(((a.x + b.x) / 2) * 10) / 10}" y="${Math.round(((a.y + b.y) / 2 - 4) * 10) / 10}" class="time">${xml(words)}</text>`,
      );
  }
  for (const p of m.mapPlaces) {
    const q = at.get(key(p));
    if (!q) continue;
    const cls = [
      "place",
      ...(p.mapHere ? ["here"] : []),
      ...(p.mapVisited ? ["visited"] : []),
      ...(p.hidden ? ["hidden"] : []),
    ].join(" ");
    lines.push(
      `<circle cx="${q.x}" cy="${q.y}" r="${p.mapHere ? 9 : 6}" class="${cls}"/>`,
      `<text x="${q.x}" y="${Math.round((q.y + 22) * 10) / 10}" class="name">${xml(p.name)}</text>`,
    );
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${MAP_WIDTH} ${MAP_HEIGHT}" width="${MAP_WIDTH}" height="${MAP_HEIGHT}">`,
    "<defs>",
    '<marker id="arrow" viewBox="0 0 10 10" refX="16" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#7a6a55"/></marker>',
    "<style>",
    ".way{stroke:#7a6a55;stroke-width:2}.way.hidden{stroke:#b03a2e}",
    ".place{fill:#fffdf7;stroke:#4a3f33;stroke-width:2}.place.visited{fill:#d9c9a8}.place.here{fill:#2e6b4f}.place.hidden{stroke:#b03a2e}",
    "text{font-family:Georgia,serif;text-anchor:middle;fill:#2b241c}.name{font-size:14px}.time{font-size:11px;fill:#5c5045}",
    "</style>",
    "</defs>",
    `<rect width="${MAP_WIDTH}" height="${MAP_HEIGHT}" fill="#f4ecd8"/>`,
    ...lines,
    "</svg>",
    "",
  ].join("\n");
}
