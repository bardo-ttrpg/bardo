// bardo check [--accept] — is the campaign sound? Errors are things Bardo cannot work with
// (a file that does not parse, a broken reference); warnings are things a GM should look at
// (a hand edit, a re-roll, a roll without a reason). --accept adopts hand edits as Bardo's own
// once there are no errors.
import { type CampaignConfig, parseConfig } from "../campaign/config.ts";
import { isValidId } from "../campaign/path.ts";
import {
  EntityFileError,
  type EntityKind,
  folderFor,
  kindForFolder,
  MAX_ENTITIES,
  parseEntityFile,
} from "../entity/entityFile.ts";
import { type Refusal, refuse } from "../errors.ts";
import { type Claim, parseKnowledge } from "../knowledge/knowledge.ts";
import {
  type DiceLine,
  type EventLine,
  expectedHashes,
  findRerolls,
  type ParsedLog,
  voidedRolls,
} from "../log/events.ts";
import { parseRuleFile, ruleApproval } from "../rules/rule.ts";
import { gmOnlyLines } from "../secrets.ts";
import type { CalendarDef } from "../time/calendar.ts";
import { CALENDAR_PATH, parseCalendar } from "../time/calendarFile.ts";
import {
  hasWord,
  idRevealsName,
  nameInShownAs,
  secretFit,
  secretToken,
  shownAsHoldsOtherName,
} from "../views/lens.ts";
import { validateHistory } from "../world/history.ts";
import {
  goodsLacking,
  PACK_PATH,
  packIssueText,
  parsePack,
  type WorldPack,
} from "../world/pack.ts";
import { DEFAULT_PACK } from "../world/packs.ts";
import { routineOf } from "../world/routineText.ts";
import {
  GEOGRAPHY_PATH,
  HISTORY_PATH,
  MARKETS_PATH,
  parseGeography,
  parseHistory,
  parseMarkets,
} from "../world/worldFiles.ts";
import type { CommitContext, Entity } from "../world.ts";
import { type Plan, plan } from "./plan.ts";
import { recordedApprovals } from "./rules.ts";

export interface Issue {
  readonly code: string;
  readonly message: string;
  readonly path?: string;
}

export interface CheckInput {
  readonly configText: string | null;
  // Every tracked file (see isTrackedPath) that exists, with its content hash.
  readonly files: readonly {
    readonly path: string;
    readonly text: string;
    readonly hash: string;
  }[];
  readonly events: ParsedLog<EventLine>;
  readonly dice: ParsedLog<DiceLine>;
  // rules/world/pack.json (not a tracked file: the agent adapts it freely); null: absent.
  readonly packText?: string | null;
}

export interface CheckReport {
  readonly errors: readonly Issue[];
  readonly warnings: readonly Issue[];
  readonly counts: Readonly<Record<string, number>>;
  // Hand-edited files and what they hash to now, for --accept.
  readonly handEdits: readonly {
    readonly path: string;
    readonly hash: string | null;
  }[];
}

/** The folders holding tracked files (with bardo.json at the root). */
export const TRACKED_FOLDERS = [
  "characters",
  "npcs",
  "places",
  "things",
  "knowledge",
  "sessions",
  "rules",
  "rules/world",
] as const;

/** Files whose content is game state, so a change Bardo did not make is a hand edit. */
export const isTrackedPath = (path: string) =>
  path === "bardo.json" ||
  /^(characters|npcs|places|things|knowledge|sessions)\/[^/]+\.md$/.test(
    path,
  ) ||
  /^rules\/(?:world\/)?[^/]+\.md$/.test(path);

// Messages never quote what they found (a secret value, GM-only text, an id or a name the
// party has not learned): only codes, paths and line numbers. The player may read them.
const at = (text: string, re: RegExp) => {
  const i = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .findIndex((l) => re.test(l));
  return i < 0 ? "" : ` (line ${i + 1})`;
};
const exitLine = (to: string) => {
  const t = to.replace(/\./g, "\\."); // ids hold only [a-z0-9_.-]
  return new RegExp(`^(?: {2}- ${t}(?::|\\s|$)|exits:.*[[, ]${t}[\\],])`);
};
/** The file line (1-based) of the first player-visible body line holding `value`, or 0. */
function proseLine(
  e: Entity & { readonly text?: string },
  matches: (line: string) => boolean,
): number {
  const full = (e.text ?? "").replace(/\r\n/g, "\n").split("\n");
  const bodyLines = e.body.replace(/\r\n/g, "\n").split("\n");
  const offset = Math.max(0, full.length - bodyLines.length);
  const gm = gmOnlyLines(bodyLines.join("\n"));
  const i = bodyLines.findIndex((l, n) => !gm[n] && matches(l));
  return i < 0 ? 0 : offset + i + 1;
}

export function checkCampaign(input: CheckInput): CheckReport {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const err = (code: string, message: string, path?: string) =>
    errors.push({ code, message, ...(path ? { path } : {}) });
  const warn = (code: string, message: string, path?: string) =>
    warnings.push({ code, message, ...(path ? { path } : {}) });

  let config: CampaignConfig | null = null;
  if (input.configText === null)
    err("BAD_CAMPAIGN", "bardo.json is missing.", "bardo.json");
  else {
    const c = parseConfig(input.configText);
    if (c.ok) config = c.config;
    else err("BAD_CAMPAIGN", c.message, "bardo.json");
  }

  // Entities.
  const entities = new Map<string, Entity>();
  const texts = new Map<string, string>();
  const text = (e: Entity) => texts.get(e.header.id) ?? "";
  for (const f of input.files) {
    const folder = f.path.split("/")[0] as string;
    const kind = kindForFolder(folder);
    if (!kind) continue;
    try {
      const { header, body } = parseEntityFile(f.text);
      if (!header) {
        warn(
          "NOT_AN_ENTITY",
          "This file has no bardo: header, so Bardo ignores it.",
          f.path,
        );
        continue;
      }
      if (header.kind !== kind)
        err(
          "WRONG_FOLDER",
          `A ${header.kind} belongs in ${folderFor(header.kind)}/.`,
          f.path,
        );
      if (!isValidId(header.id))
        err("BAD_ID", `The id is not valid${at(f.text, /^id:/)}.`, f.path);
      if (f.path !== `${folder}/${header.id}.md`)
        warn(
          "ID_MISMATCH",
          `The file name does not match its id${at(f.text, /^id:/)}.`,
          f.path,
        );
      const dup = entities.get(header.id);
      if (dup)
        err("DUPLICATE_ID", `Its id is also used by ${dup.path}.`, f.path);
      else {
        entities.set(header.id, { path: f.path, header, body });
        texts.set(header.id, f.text);
      }
    } catch (e) {
      if (e instanceof EntityFileError)
        err(
          "BAD_FILE",
          `${e.message}${e.line ? ` (line ${e.line})` : ""} [${e.code}]`,
          f.path,
        );
      else throw e;
    }
  }
  if (entities.size > MAX_ENTITIES)
    err("TOO_MANY_ENTITIES", "More than 2,000 entities.");
  const kindOf = (id: string): EntityKind | undefined =>
    entities.get(id)?.header.kind;
  for (const e of entities.values()) {
    const h = e.header;
    if (h.at !== null) {
      const k = kindOf(h.at);
      const line = at(text(e), /^at:/);
      if (!k)
        err("UNKNOWN_REFERENCE", `Its at: names no entity${line}.`, e.path);
      else if (
        !(
          k === "place" ||
          (h.kind === "thing" && (k === "character" || k === "npc"))
        )
      )
        err("BAD_LOCATION", `Its at: names a ${k}${line}.`, e.path);
    }
    for (const x of h.exits) {
      const k = kindOf(x.to);
      const line = at(text(e), exitLine(x.to));
      if (!k) warn("DANGLING_EXIT", `An exit leads nowhere${line}.`, e.path);
      else if (k !== "place")
        err("BAD_EXIT", `An exit leads to a ${k}, not a place${line}.`, e.path);
    }
    // A secret value repeated in prose players can see is no longer secret.
    // The messages give only the line: the value itself may be the secret.
    // Any type: a string from 2 characters on as a whole word, a number or boolean as a whole
    // token, as the player views redact them. A 1-character value cannot be redacted, so it is
    // an error.
    let tooShort = false;
    let unsearchable = false;
    let inProse = 0;
    for (const value of Object.values(h.secret)) {
      const fit = secretFit(value);
      if (fit === "short") tooShort = true;
      if (fit === "unsearchable") unsearchable = true;
      const token = secretToken(value);
      if (token === null) continue;
      const n = proseLine({ ...e, text: text(e) }, (l) => hasWord(l, token));
      if (n && (inProse === 0 || n < inProse)) inProse = n;
    }
    if (inProse)
      warn(
        "SECRET_IN_PROSE",
        `A secret: value appears in player-visible prose (line ${inProse}); player views show [hidden] there.`,
        e.path,
      );
    // An error, not a warning: player views cannot hide the value, so the agent must fix it
    // (review r4 P2).
    if (tooShort)
      err(
        "SECRET_TOO_SHORT",
        "A secret: value is a single character, which player views cannot hide (it would match ordinary text). Use a longer value or move it into the GM-only section.",
        e.path,
      );
    // A warning: a boolean, a word of Bardo's own output or pure punctuation cannot be searched
    // for, so player views hide it by its key only (review m2 r2 R7). The message quotes no value.
    if (unsearchable)
      warn(
        "SECRET_NOT_HIDEABLE",
        "A secret: value is true, false, a word Bardo's own output uses (such as order or name) or only punctuation, so player views cannot hide it where it appears; they hide only the secret field itself. Use a more distinctive value if it must stay hidden in prose.",
        e.path,
      );
    // An error, like SECRET_TOO_SHORT: a shown_as that holds the name hides nothing, and bardo
    // add refuses one (playtest finding 10a). The message quotes neither.
    if (nameInShownAs(h))
      err(
        "SHOWN_AS_REVEALS_NAME",
        "Its shown_as holds the name (or an alias) it should hide, so player views hide nothing. Pick a shown_as that does not name it, or remove shown_as.",
        e.path,
      );
    else if (
      [...entities.values()].some((o) => shownAsHoldsOtherName(h, o.header))
    )
      err(
        "SHOWN_AS_REVEALS_NAME",
        "Its shown_as holds the name (or an alias) another entity hides behind its own shown_as, so player views would show one name in place of the other. Pick a shown_as that names nobody.",
        e.path,
      );
    if (idRevealsName(h))
      warn(
        "ID_REVEALS_NAME",
        "Its id holds a word of the name hidden behind shown_as. Player views hide that id, but prefer a neutral one (bardo add makes it from shown_as).",
        e.path,
      );
    if (h.shownAs !== undefined && h.name.length >= 3) {
      const name = h.name.toLowerCase();
      const n = proseLine({ ...e, text: text(e) }, (l) =>
        l.toLowerCase().includes(name),
      );
      if (n)
        warn(
          "NAME_IN_PROSE",
          `The real name appears in player-visible prose (line ${n}); player views show shown_as there.`,
          e.path,
        );
    }
  }
  if (config)
    for (const id of config.party) {
      const k = kindOf(id);
      if (k !== "character")
        err(
          "BAD_PARTY",
          `Party member ${config.party.indexOf(id) + 1} is not a character.`,
          "bardo.json",
        );
    }

  // Knowledge.
  let claims = 0;
  const allClaims: Claim[] = [];
  for (const f of input.files) {
    if (!f.path.startsWith("knowledge/")) continue;
    const holder = f.path.slice("knowledge/".length, -".md".length);
    const k = parseKnowledge(f.text);
    if (!k.ok) {
      err(
        "BAD_FILE",
        `The knowledge file does not parse: ${k.issues.join(", ")}.`,
        f.path,
      );
      continue;
    }
    if (k.holder !== holder)
      err(
        "BAD_FILE",
        "Its holder marker does not match its file name.",
        f.path,
      );
    const hk = kindOf(holder);
    if (hk !== "character" && hk !== "npc")
      warn("UNKNOWN_HOLDER", "Its holder is not a character or NPC.", f.path);
    claims += k.claims.length;
    allClaims.push(...k.claims);
  }
  for (const c of allClaims)
    if (c.about.kind === "name" && !entities.has(c.about.id))
      warn(
        "UNKNOWN_REFERENCE",
        `A name claim (${c.id}) points at an entity that does not exist.`,
        `knowledge/${c.holder}.md`,
      );

  // Rules: a named check that does not read, or that changed since the player approved it.
  const recorded = recordedApprovals(input.events.lines);
  const ruleIds = new Set<string>();
  for (const f of input.files) {
    const m = /^rules\/([^/]+)\.md$/.exec(f.path);
    if (!m) continue;
    const r = parseRuleFile(f.text);
    if (!r.ok) {
      err(
        "BAD_RULE",
        `The rule does not read [${r.issue}]${r.line ? ` (line ${r.line})` : ""}.`,
        f.path,
      );
      continue;
    }
    if (!r.rule) continue;
    ruleIds.add(r.rule.id);
    if (r.rule.id !== m[1])
      warn(
        "ID_MISMATCH",
        `The file name does not match its id${at(f.text, /^id:/)}; bardo roll --check reads rules/<id>.md.`,
        f.path,
      );
    if (ruleApproval(r.rule, f.text, recorded) === "changed")
      err(
        "CHECK_CHANGED",
        "The rule is marked approved, but it changed after bardo rules approve (or was never approved with it). Show it to the player and approve it again only after a yes.",
        f.path,
      );
  }
  const calendar = input.files.find((f) => f.path === CALENDAR_PATH);
  let calendarDef: CalendarDef | null = null;
  if (calendar) {
    const c = parseCalendar(calendar.text);
    if (!c.ok)
      err(
        "BAD_CALENDAR",
        `The calendar does not read (${c.issues.join(", ")}); time shows as Day N, HH:MM until it is fixed.`,
        CALENDAR_PATH,
      );
    else calendarDef = c.calendar;
  }

  // The world: its pack, its files, and the NPCs' routines.
  let pack: WorldPack = DEFAULT_PACK;
  let packBroken = false;
  if (input.packText !== undefined && input.packText !== null) {
    const p = parsePack(input.packText);
    if (p.ok) pack = p.pack;
    else {
      packBroken = true;
      err(
        "BAD_PACK",
        `The world pack does not read: ${packIssueText(p.issues)}. Fix it, or run bardo world pack use default.`,
        PACK_PATH,
      );
    }
  }
  const worldFile = (path: string) => input.files.find((f) => f.path === path);
  const settlements = new Set<string>();
  const geoText = worldFile(GEOGRAPHY_PATH);
  if (geoText) {
    const g = parseGeography(geoText.text);
    if (!g.ok)
      err(
        "BAD_WORLD_FILE",
        `The world geography does not read (${g.issues.join(", ")}).`,
        GEOGRAPHY_PATH,
      );
    else {
      const ids = new Set(g.doc.places.map((p) => p.id));
      for (const p of g.doc.places) {
        if (p.kind === "settlement") settlements.add(p.id);
        if (!Object.hasOwn(pack.terrains, p.terrain))
          warn(
            "UNKNOWN_TERRAIN",
            "A place's terrain is not in the world pack, so its weather is mild.",
            GEOGRAPHY_PATH,
          );
        if (p.parent !== null && !ids.has(p.parent))
          err(
            "UNKNOWN_REFERENCE",
            "A place's parent is not in the file.",
            GEOGRAPHY_PATH,
          );
        if (
          (p.kind === "settlement" || p.kind === "landmark") &&
          kindOf(p.id) !== "place"
        )
          warn(
            "WORLD_PLACE_MISSING",
            "A settlement or site of the world map has no place file under places/.",
            GEOGRAPHY_PATH,
          );
      }
    }
  }
  const histText = worldFile(HISTORY_PATH);
  if (histText) {
    const h = parseHistory(histText.text);
    if (!h.ok)
      err(
        "BAD_WORLD_FILE",
        `The world history does not read (${h.issues.join(", ")}).`,
        HISTORY_PATH,
      );
    else if (validateHistory(settlements, h.doc).length)
      warn(
        "BAD_HISTORY",
        "The world history contradicts itself or names a settlement the geography does not hold.",
        HISTORY_PATH,
      );
  }
  const marketText = worldFile(MARKETS_PATH);
  if (marketText) {
    // Read without the pack first, so a pack that lost a good the markets name is reported
    // at the pack (the markets file is fine; the views leave the world out until it is fixed).
    const m = parseMarkets(marketText.text);
    if (!m.ok)
      err(
        "BAD_WORLD_FILE",
        `The world markets do not read (${m.issues.join(", ")}).`,
        MARKETS_PATH,
      );
    else {
      const lacking = goodsLacking(pack, m.doc);
      if (lacking.length && !packBroken)
        err(
          "PACK_LACKS_GOOD",
          `The world pack lacks goods the world markets name (${lacking.slice(0, 8).join(", ")}${lacking.length > 8 ? ", ..." : ""}), so the world is left out of the views. Add them back to the pack's goods (any price); the generated files keep the words they were made with.`,
          PACK_PATH,
        );
    }
    if (m.ok && m.doc.some((p) => !settlements.has(p.settlementId)))
      warn(
        "UNKNOWN_REFERENCE",
        "A market names a settlement the world geography does not hold.",
        MARKETS_PATH,
      );
  }
  for (const e of entities.values()) {
    const r = e.header.routine;
    if (!r) continue;
    for (const id of [r.home, ...r.slots.map((s) => s.place)])
      if (kindOf(id) !== "place")
        err(
          "UNKNOWN_REFERENCE",
          `Its routine names ${kindOf(id) ? `a ${kindOf(id)}` : "no entity"} where a place belongs${at(text(e), /^routine:/)}.`,
          e.path,
        );
    const c = routineOf(e.header.id, r, calendarDef);
    if (!c.ok)
      err(
        "BAD_ROUTINE",
        `Its routine cannot be used (${c.code})${at(text(e), /^routine:/)}: slots must fit the day, not overlap, and name the calendar's weekdays.`,
        e.path,
      );
  }
  if (
    config &&
    typeof config.combat === "string" &&
    config.combat !== "none" &&
    !ruleIds.has(config.combat)
  )
    warn(
      "UNKNOWN_RULE",
      '"combat" names a rule that has no file under rules/.',
      "bardo.json",
    );

  // Logs.
  for (const n of input.events.bad)
    err(
      "BAD_LOG",
      `Line ${n} of the event log does not parse. If it is the torn last line of an interrupted command, bardo check --fix repairs it.`,
      ".bardo/events.jsonl",
    );
  for (const n of input.dice.bad)
    err(
      "BAD_LOG",
      `Line ${n} of the dice log does not parse. If it is the torn last line of an interrupted command, bardo check --fix repairs it.`,
      ".bardo/dice.jsonl",
    );
  const seqs = input.events.lines.map((e) => e.seq);
  if (seqs.some((s, i) => i > 0 && s <= (seqs[i - 1] as number)))
    err("BAD_LOG", "Event numbers are not increasing.", ".bardo/events.jsonl");
  // Every roll an event made is in the dice log, and every roll in the dice log was made by
  // the event it names.
  const rollLines = new Map(
    input.dice.lines.flatMap((d) => (d.type === "roll" ? [[d.id, d]] : [])),
  );
  const madeBy = new Map<string, number>();
  for (const e of input.events.lines)
    for (const id of e.rolls) {
      madeBy.set(id, e.seq);
      if (!rollLines.has(id))
        err(
          "ROLL_NOT_LOGGED",
          `Event ${e.seq} made roll ${id}, which is not in the dice log.`,
          ".bardo/dice.jsonl",
        );
    }
  for (const d of rollLines.values())
    if (madeBy.get(d.id) !== d.seq)
      err(
        "ROLL_WITHOUT_EVENT",
        `Roll ${d.id} is in the dice log, but event ${d.seq} did not make it.`,
        ".bardo/dice.jsonl",
      );
  const voided = voidedRolls(input.dice.lines);
  const rerolls = findRerolls(input.dice.lines, input.events.lines);
  let rolls = 0;
  for (const d of input.dice.lines) {
    if (d.type !== "roll") continue;
    rolls++;
    if (d.reason === null && d.check === null && !voided.has(d.id))
      warn(
        "ROLL_WITHOUT_REASON",
        `Roll ${d.id} has no reason.`,
        ".bardo/dice.jsonl",
      );
    const of = rerolls.get(d.id);
    if (of)
      warn(
        "REROLL",
        `Roll ${d.id} repeats ${of} with nothing happening in between.`,
        ".bardo/dice.jsonl",
      );
  }

  // Hand edits: a tracked file whose content is not what Bardo last wrote. Until the first
  // event, nothing has been written yet: the files as they are (a copied example, files made
  // by hand before play) are the baseline, which the first event adopts (see the store).
  const baseline =
    input.events.lines.length === 0 && input.events.bad.length === 0;
  const expected = expectedHashes(input.events.lines);
  const handEdits: { path: string; hash: string | null }[] = [];
  const present = new Map(input.files.map((f) => [f.path, f.hash]));
  for (const f of input.files) {
    if (!isTrackedPath(f.path) || baseline) continue;
    const want = expected.get(f.path);
    if (want === f.hash) continue;
    handEdits.push({ path: f.path, hash: f.hash });
    warn(
      "HAND_EDIT",
      want === undefined || want === null
        ? "Bardo did not write this file."
        : "This file changed outside Bardo.",
      f.path,
    );
  }
  for (const [path, want] of expected)
    if (want !== null && !present.has(path) && isTrackedPath(path)) {
      handEdits.push({ path, hash: null });
      warn("HAND_EDIT", "This file was deleted outside Bardo.", path);
    }

  return {
    errors,
    warnings,
    counts: {
      entities: entities.size,
      claims,
      events: input.events.lines.length,
      rolls,
      voided: voided.size,
      rerolls: rerolls.size,
    },
    handEdits,
  };
}

export function decideAccept(
  report: CheckReport,
  ctx: CommitContext,
): Plan | Refusal {
  if (report.errors.length)
    return refuse(
      "CHECK_FAILED",
      `check found ${report.errors.length} error(s).`,
      "Fix them, then run check --accept.",
    );
  return plan({
    command: "accept",
    summary: `Accepted ${report.handEdits.length} hand-edited file(s)`,
    data: { files: report.handEdits.map((h) => h.path) },
    adopt: report.handEdits,
    undoable: false,
    output: { accepted: report.handEdits.map((h) => h.path), seq: ctx.seq },
  });
}
