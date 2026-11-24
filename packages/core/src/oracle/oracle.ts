// Bardo's yes-or-no oracle, its own design: one d100 for the answer at the chosen odds, and one
// d20 for a rare twist.

export const ODDS = [
  "certain",
  "likely",
  "even",
  "unlikely",
  "impossible",
] as const;
export type Odds = (typeof ODDS)[number];

/** The chance of a yes at each odds, in percent: a d100 at or under it is a yes. */
export const YES_CHANCE: Readonly<Record<Odds, number>> = {
  certain: 90,
  likely: 70,
  even: 50,
  unlikely: 30,
  impossible: 10,
};

export const ANSWERS = [
  "yes, and",
  "yes",
  "yes, but",
  "no, but",
  "no",
  "no, and",
] as const;
export type OracleAnswer = (typeof ANSWERS)[number];

/** The twist die: a d20 showing this face adds a twist (a 5% chance). */
export const TWIST_DIE = "1d20";
export const TWIST_FACE = 20;

/** The d100 totals each answer takes at these odds, lowest first: [answer, first, last]. */
export function answerBands(
  odds: Odds,
): readonly (readonly [OracleAnswer, number, number])[] {
  const yes = YES_CHANCE[odds];
  const no = 100 - yes;
  const yesEdge = Math.round(yes / 5);
  const noEdge = Math.round(no / 5);
  return [
    ["yes, and", 1, yesEdge],
    ["yes", yesEdge + 1, yes - yesEdge],
    ["yes, but", yes - yesEdge + 1, yes],
    ["no, but", yes + 1, yes + noEdge],
    ["no", yes + noEdge + 1, 100 - noEdge],
    ["no, and", 100 - noEdge + 1, 100],
  ];
}

/**
 * The answer a d100 total gives at these odds. Within the yes side (1 to the yes chance) the
 * lowest fifth is "yes, and" and the fifth next to the no side "yes, but"; within the no side
 * the fifth next to the yes side is "no, but" and the highest fifth "no, and".
 */
export function answerFor(total: number, odds: Odds): OracleAnswer {
  for (const [answer, first, last] of answerBands(odds))
    if (total >= first && total <= last) return answer;
  throw new Error(`answerFor: ${total} is not a d100 total`);
}
