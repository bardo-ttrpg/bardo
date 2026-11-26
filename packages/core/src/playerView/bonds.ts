/**
 * Bonds: how one person (or faction) feels about another, on a fixed scale. A bond is a fact of
 * its holder, under the reserved key `relationship.<toward>` (its attitude word) and
 * `relationship.<toward>.note` (a short note), so it follows the belief rule every fact follows.
 * `relationship.<faction>.member` is a membership (factions module). The whole party is named
 * `_party`, which is never an id.
 */
export const ATTITUDES = [
  "hostile",
  "unfriendly",
  "wary",
  "neutral",
  "friendly",
  "loyal",
  "devoted",
] as const;
export type Attitude = (typeof ATTITUDES)[number];
/** The scale runs from -3 (hostile) to +3 (devoted). */
export const attitudeValue = (a: Attitude) => ATTITUDES.indexOf(a) - 3;
export const attitudeAt = (n: number): Attitude =>
  ATTITUDES[Math.max(0, Math.min(6, n + 3))] ?? "neutral";
export const isAttitude = (s: unknown): s is Attitude =>
  typeof s === "string" && (ATTITUDES as readonly string[]).includes(s);

/** How a line says someone holds an attitude toward someone: `wary of`, `friendly to`. */
export const ATTITUDE_WORDS: Readonly<Record<Attitude, string>> = {
  hostile: "hostile to",
  unfriendly: "unfriendly to",
  wary: "wary of",
  neutral: "neutral toward",
  friendly: "friendly to",
  loyal: "loyal to",
  devoted: "devoted to",
};

/** The key of the whole party, in a bond's key: `relationship._party`. */
export const PARTY_KEY = "_party";
export const BOND_PREFIX = "relationship.";
/** The most characters a bond's note holds. */
export const MAX_BOND_NOTE = 200;

export type BondPart = "attitude" | "note" | "member";
export const bondKey = (toward: string, part: BondPart = "attitude") =>
  `${BOND_PREFIX}${toward}${part === "attitude" ? "" : `.${part}`}`;

/** A bond key's parts; null for a key that is not one. */
export function parseBondKey(
  key: string,
): { readonly toward: string; readonly part: BondPart } | null {
  const m =
    /^relationship\.([a-z][a-z0-9_-]{0,63}|_party)(?:\.(note|member))?$/.exec(
      key,
    );
  if (!m || m[1] === undefined) return null;
  return {
    toward: m[1],
    part: m[2] === "note" ? "note" : m[2] === "member" ? "member" : "attitude",
  };
}

/** One bond as a view shows it. `toward` is an id, or PARTY_KEY. */
export interface BondView {
  readonly toward: string;
  readonly attitude: Attitude | null;
  readonly note?: string;
}

/**
 * The bonds in a holder's facts (as a view believes them): toward the party first (the party,
 * then `party`'s members), then by id. A fact that is not a bond is not one.
 */
export function bondsIn(
  facts: Readonly<Record<string, string | number | boolean>>,
  party: readonly string[] = [],
  hide: ReadonlySet<string> = new Set(),
): BondView[] {
  const by = new Map<string, { attitude: Attitude | null; note?: string }>();
  for (const [k, v] of Object.entries(facts)) {
    const b = parseBondKey(k);
    if (b === null || b.part === "member" || hide.has(b.toward)) continue;
    const was = by.get(b.toward) ?? { attitude: null };
    if (b.part === "attitude" && isAttitude(v)) was.attitude = v;
    if (b.part === "note" && typeof v === "string") was.note = v;
    by.set(b.toward, was);
  }
  const rank = (t: string) => (t === PARTY_KEY ? 0 : party.includes(t) ? 1 : 2);
  return [...by]
    .filter(([, b]) => b.attitude !== null || b.note !== undefined)
    .sort(([a], [b]) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0))
    .map(([toward, b]) => ({ toward, ...b }));
}

/** A holder's facts without its bonds and memberships. */
export const withoutBonds = <V>(facts: Readonly<Record<string, V>>) =>
  Object.fromEntries(
    Object.entries(facts).filter(([k]) => !k.startsWith(BOND_PREFIX)),
  );

/** One bond in words: `wary of Ide (owes her 30 coins)`; `name` names its toward. */
export const bondText = (b: BondView, name: (toward: string) => string) =>
  `${b.attitude === null ? "about" : ATTITUDE_WORDS[b.attitude]} ${name(b.toward)}${b.note === undefined ? "" : ` (${b.note})`}`;

/**
 * A bond's line, for the GM's summary and for a view (with its names): `Wren is now wary of Ide
 * (an old debt)`; a note's change: `Wren's note on Ide: owes her 30 coins`. Null when nothing
 * reads as a change: every change is to what the view believed already.
 */
export function bondLine(
  holder: string,
  toward: string,
  changes: readonly {
    key: string;
    before: string | number | boolean | null;
    after: string | number | boolean | null;
  }[],
  reason: string | null,
): string | null {
  const parts = changes.flatMap((c) => {
    if (c.before === c.after) return [];
    if (c.key.endsWith(".note"))
      return [
        c.after === null
          ? `${holder}'s note on ${toward} is gone`
          : `${holder}'s note on ${toward}: ${String(c.after)}`,
      ];
    if (c.key.endsWith(".member")) return [];
    return isAttitude(c.after)
      ? [`${holder} is now ${ATTITUDE_WORDS[c.after]} ${toward}`]
      : [];
  });
  if (parts.length === 0) return null;
  return `${parts.join("; ")}${reason ? ` (${reason})` : ""}`;
}

/** Whether a bond's reason is the party's to read: it is held by or toward a party character, or toward the party. */
export const bondReasonPublic = (
  holder: string,
  toward: string | null,
  party: readonly string[],
) => party.includes(holder) || toward === null || party.includes(toward);

/**
 * A membership's line: `Ide joins the Red Hand (as captain)`, `Ide is now captain of the Red
 * Hand`, `Ide leaves the Red Hand`, from the value the view believed (`before`: true or a rank,
 * null for none). Null when it reads as no change.
 */
export function memberLine(
  member: string,
  faction: string,
  before: string | number | boolean | null,
  after: string | number | boolean | null,
): string | null {
  if (before === after) return null;
  if (after === null) return `${member} leaves ${faction}`;
  const rank = typeof after === "string" ? after : null;
  if (before === null)
    return `${member} joins ${faction}${rank === null ? "" : ` (as ${rank})`}`;
  return rank === null
    ? `${member} is a member of ${faction}`
    : `${member} is now ${rank} of ${faction}`;
}

/** The factions a holder's facts (as a view believes them) make them a member of, with the rank. */
export function membershipsIn(
  facts: Readonly<Record<string, string | number | boolean>>,
  hide: ReadonlySet<string> = new Set(),
): { readonly faction: string; readonly rank: string | null }[] {
  return Object.entries(facts)
    .flatMap(([k, v]) => {
      const b = parseBondKey(k);
      return b === null || b.part !== "member" || hide.has(b.toward)
        ? []
        : [{ faction: b.toward, rank: typeof v === "string" ? v : null }];
    })
    .sort((a, b) => (a.faction < b.faction ? -1 : 1));
}
