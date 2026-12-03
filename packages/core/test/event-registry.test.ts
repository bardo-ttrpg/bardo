// The event registry: one place where each event kind says what it is, what it may write, who
// sees it and whether it waits for session zero.
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { FILE_KINDS } from "../src/campaign/fileKinds.ts";
import { eventContext, eventFor } from "../src/commands/history.ts";
import { parseEventLine } from "../src/log/events.ts";
import { EVENT_SPECS, eventSpecOf, specWrites } from "../src/log/registry.ts";
import { makeLens, PROTOCOL_WORDS } from "../src/views/lens.ts";

// The words as they stood before the registry: moving them must not add or drop one.
const PINNED_WORDS =
  "a accepted action advance after aliases an and answeredcount answerstate answertext approval approved archive arrive as askas at atorbelowzero attacker band bands be before by calendar cancel cancelled carrying changed character characters check checks claim claims cleared clock code command condition conditions counter counters counts current data date day daysuntil defender delta dice dir distrusted draft due duration end error errors event events everyquestion exit exits expr fact factor facts false festival fight files fired folders for forced forgot from givenby gm gmfired gmown gmtext good goods hash heard hidden hint holder home id if ifyoudecide in init is isdone issue it join joined kept kind knowledge learned leave left leg legs limitstext line mainquest message minute minutes mode moon move mover movers name names nextfestival nextquestion nextstep no nomainquest none not notation note nothing npc npcs null of ok on onrecord op openquests or order ownedby pack party path pending pinned place places plain pool present price prices questclues questdeadline questgoal questid questioncount questionid questiontext questlist questoutcome queststakes queststeps questtitle reason regions repaired report reroll rerollof resume revision roll rolls round routine routines rule rules scene scenes schedule season secret secrets secretstat seed seen seq setuppending sheet shown_as shownas sign skipped slots someone somewhere stalemate start stat status stepno summary tally tallytext terms terrains text the thing things tie time to told total travel travelpercent true ts turn turns undefined undid undone unreadable unset value view viewer voided vs warning warnings was weather who whyask window winner with witnesses world yes";

// The words the modules milestone (M7) added, every one a compound key or a module id.
const M7_WORDS =
  "combat core entities factafter factbefore factchanges factkey givecount givenfrom givento goodfor guideforced guidekept guidetext guidewritten ison joinedstack modulechoices moduleid modulelist modulename moduleson noteskept partysaw rerolls sheetbelief splitfrom stacknow stacksize switchedoff switchedon upgraded";
// The words M8 (tables, the oracle, GM rolls and more dice) added, every one a compound key or a module id.
const M8_WORDS =
  "explodedat naturalband naturalbands naturalbottom naturaltop rerolledat entrycount entrykey entrytext picknested pickroll picktext picktotal starterfrom starternames tabledice tableentries tableid tablelist tablename tablepicks tabletext oracle oracleanswer oracleodds oraclequestion oracleroll oracletotal oracletwist twistcopied twistwords tablescopied";

// The words M9 (effects, modifiers, timed conditions and combat) added.
const M9_WORDS =
  "effects effect applied amount lasts defeated target mod modreason modifiers cost ended timeleft damage self side standing dealt taken setvalue gmview";

// The words M10 (threads, clues, telling, play sessions, the brief and search) added: compound keys, and the
// fixed values player text prints (command names, kinds, statuses), reserved since (review m10 P2-5).
const M10_WORDS =
  "thread clue open closed found entity storytext gmonly partyfound cluefinder threadid threadtext threadstatus threadabout threadquest threadoutcome threadclues threadlist clueid cluetext pointsto clueat foundby cluelist tell distrust doubted toldby toldto overheardby partyheard toldtext toldclaims doubtedclaims doubtedteller session running sessionno sessiontitle sessionrecap sessionlist sessionrunning gmrecapkept sinceevent draftevents draftrolls draftvisited draftmet storychanges cluesfound brief search wordcap briefwords briefsections briefsection brieflines omittedlines searchhits hittitle hitsnippet hitmatched unnamed quest history table main personal failed abandoned completed upgrade guide module setup add set give record learn undo accept repair";

// The words M11 (profiles, bonds, factions and progress clocks) added: compound keys, and the
// fixed values player text prints (command names, the attitudes), reserved since.
const M11_WORDS =
  "profile bond bonds toward attitude hostile unfriendly wary neutral friendly loyal devoted faction factions member members rank reputation towardname bondline bondunchanged profilenotes memberof memberline memberunchanged factionlist factionid factionname factionmembers factionbonds factionreputation full clocklist clockid clockname clockvalue clocksegments clockfull clockevery clockquest clockthread clockfaction clockline clockticks questclocks threadclocks factionclocks";

// The words M12 (safety, advancement, creation by rule, and the players module) added.
const M12_WORDS =
  "limits veil pause remove limitlist limitaction limitchanged limitanswerkept limitsfromanswer gamepaused advanceline create placeable madestats pointsspent pointsbudget creationhint player players spotlight handout playeraction playername playerid playscharacters playerlist spotlightlines spotlightcount spotlightleast handoutpath handoutno";
/** M15: how a recurring consequence repeats (a compound, so no plain word becomes unhideable). */
const M15_WORDS = "repeatplan summedtimes";
const M14_ENCOUNTERS_WORDS =
  "chance encounter encounterat encounterlist encounters entry hit offscreen region terrain activity activityname doers downtime every periods attempt puzzle puzzleattempts puzzlehints puzzleid puzzlelist puzzles puzzlestatus puzzletext solved puzzleaction puzzleanswer puzzlesolution solvednow hintno hinttext solve reveal puzzlesmet";

// The words M13 (containers, equipment, items and the economy) added.
const M13_WORDS =
  "equip unequip equipped contents item common uncommon rare very legendary broken pay buy sell intocontainer equipline thingname thingid thingnow thinglines itemline purseof purseknown purselines currencyid currencyname purseamount pursetext payline tradeline marketlist marketid marketname marketcurrency marketgoods marketgood marketprice marketwhen marketnow quoteto quotestages quotebuy quotesell quotetransport quotemargin";
// The words M17 (the languages module) added.
const M17_WORDS =
  "speech inlanguage languagename partyfollowed speechin followedby lostto unsureof";
// The words M14 (exploration: hidden ways, travel by road and weather, supplies and the map)
// added: the kinds of way and crossings, the commands' names, and compound keys.
const M14_WORDS =
  "road trail river ford bridge ferry pass discover hide route map waykind waycrossing wayback weatherunknown weatherdays supplyspent supplystock supplydays foundway foundplace learnedby mapplaces mapways maphere mapvisited mapsvg";

// The words M16 (the world moves on its own) added: its commands, the overrule mark, the world log.
const M16_WORDS = "tick overrule overruled worldlog";
// The words the guide topics (issue #9) added: compound keys of `bardo guide`.
const GUIDE_TOPIC_WORDS = "guidetopic geminiwritten";
// The words M17 (a deep world) added: each moon's phase in the date.
const M17_WORLD_WORDS = "moons";

describe("protocol words", () => {
  it("are the pinned set and the words added since, none dropped", () => {
    expect([...PROTOCOL_WORDS].sort()).toEqual(
      [
        ...PINNED_WORDS.split(" "),
        ...M7_WORDS.split(" "),
        ...M8_WORDS.split(" "),
        ...M9_WORDS.split(" "),
        ...M10_WORDS.split(" "),
        ...M11_WORDS.split(" "),
        ...M12_WORDS.split(" "),
        ...M13_WORDS.split(" "),
        ...M15_WORDS.split(" "),
        ...M17_WORDS.split(" "),
        ...M14_WORDS.split(" "),
        ...M17_WORLD_WORDS.split(" "),
        ...M14_ENCOUNTERS_WORDS.split(" "),
        ...M16_WORDS.split(" "),
        ...GUIDE_TOPIC_WORDS.split(" "),
      ].sort(),
    );
  });
});

describe("the event registry", () => {
  const COMMANDS = [
    "init",
    "setup",
    "quest",
    "add",
    "rules",
    "world",
    "move",
    "travel",
    "time",
    "fight",
    "counter",
    "condition",
    "record",
    "learn",
    "roll",
    "undo",
    "accept",
    "repair",
  ];
  it("knows every command an event names, once per action, each writing only known file kinds", () => {
    const keys = EVENT_SPECS.map((k) => `${k.command}/${k.action}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const c of COMMANDS)
      expect(eventSpecOf({ command: c, data: {} }), c).not.toBeNull();
    const files = new Set(FILE_KINDS.map((f) => f.id));
    for (const k of EVENT_SPECS)
      if (k.writes !== "*")
        for (const w of k.writes)
          expect(files.has(w), `${k.command}: ${w}`).toBe(true);
  });
  it("finds an action's own kind, else its command's, else none", () => {
    expect(
      eventSpecOf({ command: "quest", data: { action: "deadline" } })?.gate,
    ).toBe("play");
    expect(
      eventSpecOf({ command: "quest", data: { action: "add" } })?.gate,
    ).toBe("build");
    expect(
      eventSpecOf({ command: "quest", data: { action: "renamed-later" } })
        ?.action,
    ).toBe("*");
    expect(eventSpecOf({ command: "quest", data: { action: 3 } })?.action).toBe(
      "*",
    );
    expect(eventSpecOf({ command: "dance", data: {} })).toBeNull();
  });
  it("a write is allowed only to the file kinds the event names", () => {
    const record = eventSpecOf({ command: "record", data: {} });
    if (!record) throw new Error("record");
    expect(specWrites(record, "knowledge")).toBe(true);
    expect(specWrites(record, "npcs")).toBe(false);
    expect(specWrites(record, null)).toBe(false);
    const undo = eventSpecOf({ command: "undo", data: {} });
    if (!undo) throw new Error("undo");
    expect(specWrites(undo, "npcs")).toBe(true);
  });
  it("an unknown or damaged line still reads: the GM sees its summary, a player view nothing", () => {
    const line = (command: string, data: Record<string, unknown>) =>
      parseEventLine(
        JSON.stringify({
          v: 1,
          seq: 1,
          id: "ev-1",
          ts: "2026-01-01T00:00:00.000Z",
          minute: 0,
          command,
          summary: "Something old",
          data,
          files: [],
          rolls: [],
          undoes: null,
          undoable: true,
        }),
      );
    for (const e of [
      line("dance", {}),
      line("record", { text: 3, witnesses: ["wren"] }),
      line("move", { witnesses: "wren" }),
    ]) {
      if (!e) throw new Error("parse");
      const world = {
        config: { ...defaultConfig("X"), party: ["wren"] },
        entities: new Map(),
        claims: [],
      };
      expect(
        eventFor(makeLens({ kind: "party" }, world), e, eventContext([], [])),
      ).toBeNull();
      expect(
        eventFor(makeLens({ kind: "gm" }, world), e, eventContext([], [])),
      ).toBe("Something old");
    }
  });
});

describe("what consumers ask the registry instead of an event's command (review m7 P3-10)", () => {
  const having = (has: (k: (typeof EVENT_SPECS)[number]) => boolean) =>
    [
      ...new Set(
        EVENT_SPECS.filter(has).map(
          (k) => `${k.command}/${k.action === "*" ? "*" : k.action}`,
        ),
      ),
    ].sort();
  it("names the events that write AGENTS.md or switch modules", () => {
    expect(having((k) => k.guide === "write")).toEqual([
      "guide/*",
      "guide/write",
    ]);
    expect(having((k) => k.guide === "switch")).toEqual([
      "module/*",
      "module/off",
      "module/on",
      "setup/answer",
    ]);
  });
  it("names the events a format-1 campaign is not upgraded before", () => {
    expect(having((k) => k.upgradesFirst === false)).toEqual([
      "undo/*",
      "upgrade/*",
    ]);
  });
  it("names the events that change facts and the ones that take people places", () => {
    expect(having((k) => k.facts !== undefined)).toEqual([
      // M12: an advance changes stats and abilities, which are facts
      "advance/*",
      "bond/*",
      "clock/add",
      "clock/tick",
      // M12: placing rolled values changes the stats, which are facts
      "create/assign",
      "faction/join",
      "faction/leave",
      // M13: an item rolled comes with its rarity and value, which are facts
      "item/*",
      "item/roll",
      // M14: what the party knows of a puzzle is facts of it
      "puzzle/*",
      "puzzle/add",
      "puzzle/attempt",
      "puzzle/hint",
      "puzzle/reveal",
      "puzzle/solve",
      "set/*",
    ]);
    expect(having((k) => k.visits === true)).toEqual(["move/*", "travel/*"]);
  });
});

describe("M10 fixes: reserved words", () => {
  it("reserve every fixed value player text prints: event commands, search kinds, quest kinds and statuses, thread statuses", async () => {
    const { SEARCH_KINDS } = await import("../src/commands/brief.ts");
    const { QUEST_KINDS } = await import("../src/story/quests.ts");
    const { questStatusLabel } = await import("../src/commands/quest.ts");
    const fixed = [
      ...new Set(EVENT_SPECS.map((s) => s.command)),
      ...SEARCH_KINDS,
      ...QUEST_KINDS,
      "quest",
      ...(["open", "done", "failed", "abandoned"] as const).map(
        questStatusLabel,
      ),
      "open",
      "closed",
      "event",
      "running",
      "doubted",
      "unnamed",
    ];
    expect(fixed.filter((w) => !PROTOCOL_WORDS.has(w))).toEqual([]);
  });
  it("reserve every word of the session summaries party history prints (review m10-fixes P3-1)", async () => {
    const { sessionSummary } = await import("../src/commands/playSession.ts");
    for (const s of [
      sessionSummary("start", 3, "Xqz"),
      sessionSummary("start", 3, null),
      sessionSummary("end", 3, "Xqz"),
    ]) {
      const words = (s.toLowerCase().match(/[a-z]+/g) ?? []).filter(
        (w) => w !== "xqz",
      );
      expect(
        words.filter((w) => !PROTOCOL_WORDS.has(w)),
        s,
      ).toEqual([]);
    }
  });
  it("NEWLY_RESERVED holds no word main already reserved (review m10-fixes P3-2)", async () => {
    const { NEWLY_RESERVED } = await import("../src/modules/modules.ts");
    const main = new Set(
      [PINNED_WORDS, M7_WORDS, M8_WORDS, M9_WORDS].flatMap((w) => w.split(" ")),
    );
    expect(NEWLY_RESERVED.filter((w) => main.has(w))).toEqual([]);
  });
  it("reserve no key only GM views print, and no plain word as a key", () => {
    for (const w of [
      "truth",
      "misconceptions",
      "gmrecap",
      "unseenevents",
      "finder",
      "teller",
      "listener",
      "overheard",
      "recap",
      "visited",
      "met",
      "sessions",
      "threads",
      "clues",
      "title",
      "done",
    ])
      expect(PROTOCOL_WORDS.has(w), w).toBe(false);
  });
});
