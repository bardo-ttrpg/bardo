/**
 * The players module: the real people at the table, which characters each plays, and handouts
 * for one player alone. A player's name is table information, not a game entity: the fiction's
 * views (history, scene, the sheets, search, recaps) never print it; the table's do (`bardo
 * player`, `bardo spotlight`, the brief's spotlight, the handout's path). Named "players", not
 * "table": a table is a list the dice pick from (GLOSSARY).
 */

import { isForeignFile, notBardosFileText } from "../campaign/path.ts";
import { type FileWrite, type Plan, plan } from "../commands/plan.ts";
import type { RecapLeak } from "../commands/recap.ts";
import { knowledgeWrite } from "../commands/record.ts";
import { type Refusal, refuse } from "../errors.ts";
import type { Claim } from "../knowledge/knowledge.ts";
import { claimId, eventId, MAX_ASSERTS } from "../knowledge/knowledge.ts";
import { stripGmOnly } from "../secrets.ts";
import {
  COMMENT_MARK,
  LINE_CONTROL,
  PROSE_CONTROL,
  utf8Length,
} from "../text.ts";
import type { CommitContext, Entity, Knowledge } from "../world.ts";

export const PLAYERS = "players";
export const PLAYERS_PATH = "story/players.md";
export const HANDOUTS_DIR = "handouts";
export const MAX_PLAYERS = 12;
export const MAX_PLAYER_NAME = 40;
export const MAX_HANDOUT = 4000;
export const MAX_HANDOUTS = 999;
export const MAX_PLAYERS_FILE_BYTES = 16 * 1024;
export const MAX_HANDOUT_FILE_BYTES = 16 * 1024;

export interface Player {
  /** Made from the name: the handouts' folder. */
  readonly id: string;
  readonly name: string;
  /** The party characters they play. */
  readonly plays: readonly string[];
}

const MARKER = "<!-- bardo:players v1 -->";
const ITEM = /^- ([a-z][a-z0-9-]{0,39}): (.+) \(plays ([a-z0-9_ ,-]+)\)$/;
const ID = /^[a-z][a-z0-9_-]{0,63}$/;

/** A player's id: their name, lower-cased, each run of other characters a hyphen. */
export const playerIdOf = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");

export const validPlayerName = (s: string) =>
  s.length > 0 &&
  s.length <= MAX_PLAYER_NAME &&
  s === s.trim() &&
  !LINE_CONTROL.test(s) &&
  !COMMENT_MARK.test(s) &&
  !/[()]/.test(s) &&
  /^[a-z]/.test(playerIdOf(s));

export function serializePlayers(players: readonly Player[]): string {
  return [
    "# Players",
    MARKER,
    "",
    "The people at the table and the characters each plays. This is table information: no view of the story names a player.",
    "",
    ...players.map((p) => `- ${p.id}: ${p.name} (plays ${p.plays.join(", ")})`),
    "",
  ].join("\n");
}

export type PlayersParse =
  | { readonly ok: true; readonly players: readonly Player[] }
  | {
      readonly ok: false;
      readonly issues: readonly string[];
      /** No marker line (a hand edit dropped it, or Bardo never wrote the file: isForeignFile). */
      readonly unmarked: boolean;
    };

/** What the players file holds, for the notice of a file Bardo did not write. */
export const PLAYERS_WHAT = "the people at the table (the players module)";

/** What is wrong with an unreadable players file, and exactly how to fix it by hand. */
export const playersIssueText = (p: {
  issues: readonly string[];
  foreign: boolean;
}) =>
  p.foreign
    ? notBardosFileText(PLAYERS_PATH, PLAYERS_WHAT)
    : `${PLAYERS_PATH} cannot be read (${p.issues.join(", ")}): each player is one line such as - ana: Ana (plays wren, tamsin), under the bardo:players v1 marker line, which is there once (put it back if it is gone). Fix it by hand, then run bardo check --accept.`;

export function parsePlayers(text: string): PlayersParse {
  if (utf8Length(text) > MAX_PLAYERS_FILE_BYTES)
    return { ok: false, issues: ["TOO_LARGE"], unmarked: false };
  const issues = new Set<string>();
  const players: Player[] = [];
  let marked = false;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (line === MARKER) {
      if (marked) issues.add("BAD_HEADER");
      marked = true;
      continue;
    }
    if (!line.startsWith("- ")) {
      if (COMMENT_MARK.test(line)) issues.add("UNKNOWN_LINE");
      continue;
    }
    const m = ITEM.exec(line);
    const name = m?.[2]?.trim() ?? "";
    const plays = (m?.[3] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== "");
    if (
      !m ||
      !validPlayerName(name) ||
      playerIdOf(name) !== m[1] ||
      plays.length === 0 ||
      !plays.every((c) => ID.test(c))
    ) {
      issues.add("BAD_PLAYER");
      continue;
    }
    if (players.some((p) => p.id === m[1])) issues.add("DUPLICATE_PLAYER");
    players.push({ id: m[1] ?? "", name, plays });
  }
  if (!marked) issues.add("BAD_HEADER");
  if (players.length > MAX_PLAYERS) issues.add("TOO_MANY_PLAYERS");
  return issues.size
    ? { ok: false, issues: [...issues].sort(), unmarked: !marked }
    : { ok: true, players };
}

/** The players, from their file; none when the campaign has no file. */
export function playersNow(
  text: string | null,
  /** Bardo's record says it wrote the file (log/events.ts bardoWrote). */
  bardoWrote: boolean,
): readonly Player[] | Refusal {
  if (text === null) return [];
  const p = parsePlayers(text);
  return p.ok
    ? p.players
    : refuse(
        "BAD_FILE",
        playersIssueText({
          issues: p.issues,
          foreign: isForeignFile(p.unmarked, bardoWrote),
        }),
      );
}

/** The player `who` names: by name or by id, case-blind. */
export const findPlayer = (players: readonly Player[], who: string) => {
  const id = playerIdOf(who);
  return players.find((p) => p.id === id) ?? null;
};

const unknownPlayer = (who: string) =>
  refuse(
    "UNKNOWN_PLAYER",
    `No player is named “${who}”.`,
    "bardo player lists them.",
  );

/** Characters as a player view names the party's own: by name (a party character's is never hidden). */
const charNames = (
  ids: readonly string[],
  entities: ReadonlyMap<string, Entity>,
) => ids.map((id) => entities.get(id)?.header.name ?? id);
const andList = (xs: readonly string[]) =>
  xs.length <= 1
    ? (xs[0] ?? "")
    : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;

export interface PlayerOutput {
  readonly playerAction: "add" | "remove";
  readonly playerName: string;
  readonly playerId: string;
  readonly playsCharacters: readonly string[];
  readonly playerList: readonly Player[];
}

export function decidePlayerAdd(
  input: { readonly name: string; readonly plays: readonly string[] },
  world: {
    readonly players: readonly Player[];
    readonly party: readonly string[];
    readonly entities: ReadonlyMap<string, Entity>;
  },
): Plan<PlayerOutput> | Refusal {
  const name = input.name.replace(/\s+/g, " ").trim();
  if (!validPlayerName(name))
    return refuse(
      "BAD_TEXT",
      `A player's name is one line of 1 to ${MAX_PLAYER_NAME} characters that starts with a letter, without parentheses.`,
    );
  const id = playerIdOf(name);
  if (world.players.some((p) => p.id === id))
    return refuse(
      "PLAYER_EXISTS",
      `A player is already named “${name}” (or a name that reads the same).`,
      "bardo player lists them.",
    );
  if (world.players.length >= MAX_PLAYERS)
    return refuse("TOO_LARGE", `A table seats at most ${MAX_PLAYERS} players.`);
  const plays = [
    ...new Set(
      input.plays
        .flatMap((s) => s.split(","))
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (plays.length === 0)
    return refuse(
      "USAGE",
      "Name the characters they play: --plays <character>.",
    );
  for (const c of plays) {
    if (!world.party.includes(c))
      return refuse(
        "NOT_A_CHARACTER",
        `“${c}” is not a party character: a player plays the party's characters.`,
      );
    const other = world.players.find((p) => p.plays.includes(c));
    if (other)
      return refuse(
        "PLAYER_EXISTS",
        `${charNames([c], world.entities)[0]} is played by ${other.name} already.`,
        `Remove that player first (bardo player remove "${other.name}"), or name another character.`,
      );
  }
  const player: Player = { id, name, plays };
  const after = [...world.players, player];
  return plan({
    command: "player",
    summary: `${name} joined the table, playing ${andList(charNames(plays, world.entities))}`,
    data: { action: "add", id, name, plays },
    changes: [{ path: PLAYERS_PATH, content: serializePlayers(after) }],
    output: {
      playerAction: "add",
      playerName: name,
      playerId: id,
      playsCharacters: plays,
      playerList: after,
    },
  });
}

export function decidePlayerRemove(
  input: { readonly name: string },
  world: {
    readonly players: readonly Player[];
    readonly entities: ReadonlyMap<string, Entity>;
  },
): Plan<PlayerOutput> | Refusal {
  const p = findPlayer(world.players, input.name);
  if (p === null) return unknownPlayer(input.name);
  const after = world.players.filter((x) => x !== p);
  return plan({
    command: "player",
    summary: `${p.name} left the table (played ${andList(charNames(p.plays, world.entities))})`,
    data: { action: "remove", id: p.id, name: p.name, plays: p.plays },
    changes: [{ path: PLAYERS_PATH, content: serializePlayers(after) }],
    output: {
      playerAction: "remove",
      playerName: p.name,
      playerId: p.id,
      playsCharacters: p.plays,
      playerList: after,
    },
  });
}

/** The handout's text as it reads in the claim it teaches: one line, cut to a claim's length. */
export const handoutClaimText = (text: string) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= MAX_ASSERTS
    ? one
    : `${one.slice(0, MAX_ASSERTS - 1).trimEnd()}…`;
};

export const validHandout = (s: string) =>
  s.trim().length > 0 &&
  s.length <= MAX_HANDOUT &&
  !PROSE_CONTROL.test(s) &&
  !COMMENT_MARK.test(s);

export const handoutPath = (player: string, n: number) =>
  `${HANDOUTS_DIR}/${player}/${n}.md`;
const HANDOUT_PATH = /^handouts\/([a-z][a-z0-9-]{0,39})\/([1-9]\d{0,2})\.md$/;
export const isHandoutPath = (p: string) => HANDOUT_PATH.test(p);

const HANDOUT_MARK =
  /^<!-- bardo:handout v1 player:([a-z][a-z0-9-]{0,39}) n:([1-9]\d{0,2}) -->$/;

export function serializeHandout(
  player: Player,
  n: number,
  text: string,
): string {
  return `# Handout ${n} for ${player.name}\n<!-- bardo:handout v1 player:${player.id} n:${n} -->\n\n${text.trim()}\n`;
}

/** A handout file read back: its player and number, and its text; null when it does not read. */
export function parseHandout(text: string): {
  readonly player: string;
  readonly n: number;
  readonly text: string;
} | null {
  if (utf8Length(text) > MAX_HANDOUT_FILE_BYTES) return null;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const m = HANDOUT_MARK.exec(lines[1] ?? "");
  if (!m || !(lines[0] ?? "").startsWith("# Handout ")) return null;
  const body = lines.slice(2).join("\n").trim();
  return validHandout(body)
    ? { player: m[1] ?? "", n: Number(m[2]), text: body }
    : null;
}

export interface HandoutOutput {
  readonly handoutPath: string;
  readonly handoutNo: number;
  readonly playerName: string;
  readonly playsCharacters: readonly string[];
  /** The claim it taught each of the player's characters. */
  readonly claims: readonly string[];
}

/**
 * A handout for one player: written to their file, and taught to each of their characters as a
 * claim. Every view reads that it was given; only those characters' own views read its text.
 */
export function decideHandout(
  input: { readonly player: string; readonly text: string },
  world: {
    readonly players: readonly Player[];
    /** The handout numbers the player has had already. */
    readonly given: (player: string) => readonly number[];
    readonly knowledge: (holder: string) => Knowledge;
    readonly entities: ReadonlyMap<string, Entity>;
    /** The recap leak check (recap.ts), through the party lens. */
    readonly leaks?: (text: string) => RecapLeak | null;
    /** The same check through one character's own view, for each character a player plays. */
    readonly leaksOf?: (
      holder: string,
    ) => ((text: string) => RecapLeak | null) | undefined;
  },
  ctx: CommitContext,
): Plan<HandoutOutput> | Refusal {
  const p = findPlayer(world.players, input.player);
  if (p === null) return unknownPlayer(input.player);
  const text = input.text.replace(/\r\n?/g, "\n").trim();
  if (!validHandout(text))
    return refuse(
      "BAD_TEXT",
      `A handout is 1 to ${MAX_HANDOUT} characters of text, without control characters or HTML comment markers.`,
    );
  // the file is what the GM shows the player as it is: no view masks it, so a secret value or a
  // name the party has not learned is refused, not written (#68). Words from GM notes, and
  // places the party has not been, may be the point of a handout (a letter, a map).
  // a GM-only section is the GM's: the file would show it to the player (PR #89 review)
  if (stripGmOnly(text) !== text)
    return refuse(
      "BAD_TEXT",
      "A handout cannot hold a GM-only section: the player reads the file as it is.",
      "Leave the GM-only part out of the handout.",
    );
  // checked as the player's own characters know it: what only another party member learned is
  // not this player's to read (PR #89 review). Known to one of their characters is enough.
  const hides = (check?: (t: string) => RecapLeak | null) =>
    check?.(text)?.hidden === true;
  const own = p.plays.map((h) => world.leaksOf?.(h));
  if (
    own.length > 0 && own.every((c) => c !== undefined)
      ? own.every(hides)
      : hides(world.leaks)
  )
    return refuse(
      "HANDOUT_REVEALS",
      "The handout holds a secret value or a name this player's characters have not learned (bardo scene --gm shows them).",
      "Write it without them, or teach them first (bardo learn), then hand it out.",
    );
  const n = Math.max(0, ...world.given(p.id)) + 1;
  if (n > MAX_HANDOUTS)
    return refuse(
      "TOO_LARGE",
      `A player keeps at most ${MAX_HANDOUTS} handouts.`,
    );
  const ev = eventId(ctx.seq);
  const asserts = handoutClaimText(text);
  const path = handoutPath(p.id, n);
  const writes: FileWrite[] = [];
  const claims: string[] = [];
  for (const holder of p.plays) {
    const about = { kind: "event" as const, id: ev };
    const claim: Claim = {
      id: claimId(ev, holder, about),
      holder,
      about,
      mode: "observed",
      aware: true,
      state: "active",
      asserts,
      // the handout taught it: the party's view leaves it out (isHandoutClaim)
      source: { kind: "handout", ref: `${p.id}.${n}` },
      sourceRevision: ctx.seq,
      at: ctx.seq,
      time: ctx.minute,
      secret: false,
    };
    const w = knowledgeWrite(world.knowledge(holder), [claim]);
    if ("_tag" in w) return w;
    writes.push(w);
    claims.push(claim.id);
  }
  const names = andList(charNames(p.plays, world.entities));
  return plan({
    command: "handout",
    summary: `${names} got a handout: ${asserts}`,
    data: {
      player: p.id,
      characters: p.plays,
      n,
      path,
      text: asserts,
    },
    changes: [{ path, content: serializeHandout(p, n, text) }, ...writes],
    output: {
      handoutPath: path,
      handoutNo: n,
      playerName: p.name,
      playsCharacters: p.plays,
      claims,
    },
  });
}
