export interface Tally {
  readonly checks: number;
  readonly bands: Readonly<Record<string, number>>;
  readonly plain: number;
}

export function tally(
  rolls: readonly { readonly band?: string | null }[],
): Tally {
  const bands: Record<string, number> = {};
  let plain = 0;
  for (const r of rolls) {
    if (typeof r.band === "string") bands[r.band] = (bands[r.band] ?? 0) + 1;
    else plain++;
  }
  return { checks: rolls.length, bands, plain };
}

/** "3 checks: 2 prevail, 1 falter" (bands in the order first seen). */
export function tallyText(t: Tally): string {
  if (t.checks === 0) return "no checks";
  const parts = [
    ...Object.entries(t.bands).map(([b, n]) => `${n} ${b}`),
    ...(t.plain ? [`${t.plain} without a band`] : []),
  ];
  return `${t.checks} check${t.checks === 1 ? "" : "s"}: ${parts.join(", ")}`;
}

/** Who may have seen a check: its sides (who, vs, target) and whoever was there (none for --gm). */
export interface SeenCheck {
  readonly gm: boolean;
  readonly sides: readonly string[];
  /** Whoever was where its sides were; absent in an older log, where its sides stand in. */
  readonly seen?: readonly string[];
}

/** A check's roll in a fight, for the tally of its bands. */
export interface FightCheck extends SeenCheck {
  readonly band?: string | null;
}

/** One counter decrease a check's effect made: by `from` (its self) on `to`. */
export interface Hit extends SeenCheck {
  readonly from: string;
  readonly to: string;
  readonly counter: string;
  readonly amount: number;
  /** A secret counter: no player view counts it. */
  readonly secret: boolean;
  /**
   * Who perceived its holder as it was dealt (`seen` is who perceived both): a view that saw the
   * holder take it but not who dealt it counts what the holder took alone. Absent in older logs.
   */
  readonly holderSeen?: readonly string[];
}

/**
 * Whether a view whose viewers are `viewers` (null: the GM's) saw a check: the GM sees every one;
 * a player view one that was not --gm and that one of its viewers witnessed.
 */
export const sawCheck = (w: SeenCheck, viewers: readonly string[] | null) =>
  viewers === null ||
  (!w.gm && (w.seen ?? w.sides).some((id) => viewers.includes(id)));

/**
 * The hits a view (`viewers`; null: the GM) counts: those it saw dealt, whose dealer and holder it
 * perceived, and those it saw only taken, whose holder alone it perceived (docs/perception.md,
 * "Fights"). A player view counts no secret counter.
 */
export function hitsSeen(
  hits: readonly Hit[],
  viewers: readonly string[] | null,
): { readonly shown: Hit[]; readonly tookOnly: Hit[] } {
  const open = hits.filter((h) => viewers === null || !h.secret);
  const shown = open.filter((h) => sawCheck(h, viewers));
  const tookOnly =
    viewers === null
      ? []
      : open.filter(
          (h) =>
            !h.gm &&
            !shown.includes(h) &&
            (h.holderSeen ?? []).some((w) => viewers.includes(w)),
        );
  return { shown, tookOnly };
}

/** Per combatant, what the checks' effects took from others and what they lost, by counter. */
export function aggregateDamage<N>(
  shown: readonly Hit[],
  display: (id: string) => N,
  /** Hits the view saw taken, but not who dealt them: counted as taken alone. */
  tookOnly: readonly Hit[] = [],
) {
  const ids = [
    ...new Set([
      ...shown.flatMap((h) => [h.from, h.to]),
      ...tookOnly.map((h) => h.to),
    ]),
  ];
  const add = (m: Record<string, number>, k: string, n: number) => {
    m[k] = (m[k] ?? 0) + n;
  };
  return ids.map((id) => {
    const dealt: Record<string, number> = {};
    const taken: Record<string, number> = {};
    for (const h of shown) {
      if (h.from === id) add(dealt, h.counter, h.amount);
      if (h.to === id) add(taken, h.counter, h.amount);
    }
    for (const h of tookOnly) if (h.to === id) add(taken, h.counter, h.amount);
    return { who: display(id), dealt, taken };
  });
}

const mapText = (m: Readonly<Record<string, number>>) =>
  Object.entries(m)
    .map(([k, n]) => `${n} ${k}`)
    .join(", ");

/** "Ana dealt 7 hp and took 3 hp; Gob took 7 hp" from per-combatant damage. */
export const damageText = (
  d: readonly {
    readonly who: { readonly name: string };
    readonly dealt: Readonly<Record<string, number>>;
    readonly taken: Readonly<Record<string, number>>;
  }[],
) =>
  d
    .map((x) =>
      [
        Object.keys(x.dealt).length ? `dealt ${mapText(x.dealt)}` : "",
        Object.keys(x.taken).length ? `took ${mapText(x.taken)}` : "",
      ]
        .filter(Boolean)
        .join(" and "),
    )
    .map((t, i) => `${d[i]?.who.name ?? "?"} ${t}`)
    .join("; ");

/**
 * A fight's end in words, as a view whose viewers are `viewers` (null: the GM) saw it: the
 * checks of the fight it saw, and what their effects dealt and took, secret counters left out
 * of a player view.
 */
export function fightEndText(
  o: {
    readonly rounds: number;
    readonly turns: number;
    readonly note: string | null;
    readonly checks: readonly FightCheck[];
    readonly hits: readonly Hit[];
  },
  viewers: readonly string[] | null,
  name: (id: string) => string,
): string {
  const t = tally(o.checks.filter((c) => sawCheck(c, viewers)));
  const { shown, tookOnly } = hitsSeen(o.hits, viewers);
  const damage = aggregateDamage(shown, (id) => ({ name: name(id) }), tookOnly);
  return `Fight ended after ${o.rounds} round(s), ${o.turns} turn(s); ${tallyText(t)}${damage.length ? `; ${damageText(damage)}` : ""}${o.note ? ` (${o.note})` : ""}`;
}
