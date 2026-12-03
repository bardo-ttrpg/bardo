/**
 * The core and the modules a campaign may switch on (ADR 0004). Data only: what each one is, what
 * it is good for, the commands and event kinds it owns, the views it adds to, its guide section
 * and the words its output is made of. The event registry (log/registry.ts) and the file
 * registry (campaign/fileKinds.ts) name a module by its id.
 */
export interface ModuleSpec {
  readonly id: string;
  readonly name: string;
  /** One plain sentence: what a game gets from switching it on. */
  readonly goodFor: string;
  /** The CLI commands it owns, as typed after `bardo` (a group, or a group and a subcommand). */
  readonly commands: readonly string[];
  /** The event kinds it owns, as `command/action` (`*` for every action). */
  readonly events: readonly string[];
  /** What it adds to views other commands print. */
  readonly views: readonly string[];
  /** The id of its section of the campaign guide. */
  readonly guide: string;
  /** The error codes only its commands give: the guide's error table lists them while it is on. */
  readonly errors: readonly string[];
  /**
   * The words its output is made of (JSON keys and fixed values): a secret value that is one of
   * them cannot be searched for (PROTOCOL_WORDS). Always counted, on or off.
   */
  readonly words: readonly string[];
}

/**
 * The plain words this Bardo prints in player text that an earlier one did not reserve: a secret
 * value that is one of them was hidden in player views before and is not now, so check names it
 * as an upgrade notice (SECRET_NOW_UNHIDEABLE).
 */
export const NEWLY_RESERVED: readonly string[] = [
  "thread",
  "clue",
  "open",
  "closed",
  "found",
  "entity",
  "tell",
  "distrust",
  "doubted",
  "session",
  "running",
  "brief",
  "search",
  "unnamed",
  "quest",
  "history",
  "table",
  "main",
  "personal",
  "failed",
  "abandoned",
  "completed",
  "upgrade",
  "guide",
  "module",
  "setup",
  "add",
  "set",
  "give",
  "record",
  "learn",
  "undo",
  "accept",
  "repair",
  // M11: profiles, bonds and factions (a profile's field names are printed only in GM views)
  "profile",
  "bond",
  "bonds",
  "toward",
  "attitude",
  "hostile",
  "unfriendly",
  "wary",
  "neutral",
  "friendly",
  "loyal",
  "devoted",
  "faction",
  "factions",
  "member",
  "members",
  "rank",
  "reputation",
  "full",
  // M12: the limits and the safety stop
  "limits",
  "veil",
  "pause",
  "remove",
  "create",
  "placeable",
  // M13: gear, items and money (event command names, the rarity scale, the broken condition)
  "equip",
  "unequip",
  "equipped",
  "contents",
  "item",
  "common",
  "uncommon",
  "rare",
  "very",
  "legendary",
  "broken",
  "pay",
  "buy",
  "sell",
  // M17: speech in a language the view does not follow
  "speech",
  // M14: exploration (the kinds of way and crossings, discovery, the map and the route)
  "road",
  "trail",
  "river",
  "ford",
  "bridge",
  "ferry",
  "pass",
  "discover",
  "hide",
  "route",
  "map",
];

const words = (...lines: readonly string[]) =>
  lines
    .join(" ")
    .split(/\s+/)
    .filter((w) => w !== "");

/** The part every campaign has. */
export const CORE: ModuleSpec = {
  id: "core",
  name: "Core",
  goodFor:
    "Every campaign: session zero, rules and dice, secrets and knowledge, the log, undo and check, the clock, quests, and characters, NPCs, places and things.",
  commands: [],
  events: [],
  views: [],
  guide: "core",
  errors: [],
  words: words(
    "view gm party character characters npc npcs place places thing things kind viewer",
    "id name names aliases shown_as shownas text gmtext secret secrets facts fact counters",
    "counter conditions condition sheet scenes scene present exits exit carrying minutes at",
    "knowledge claim claims mode distrusted told heard seen learned forgot holder",
    "events event rolls roll seq ts expr who reason check voided rerollof reroll summary",
    "undone undid total terms dice value sign notation pool stat band bands files folders",
    "dir repaired cleared accepted counts line archive kept",
    "rules rule draft approved status changed tie unreadable roll attacker defender winner",
    "stalemate vs checks plain issue",
    "time clock calendar day text due in pending cancel cancelled fired gmfired witnesses",
    "duration advance schedule movers mover to legs leg arrive forced factor by from move",
    "travel action init",
    "who before after delta atorbelowzero minute op",
    "approval hash was secretstat",
    // Bardo's story output keys are compounds, so no plain word becomes unhideable for them.
    "questid questlist openquests questtitle questgoal queststakes givenby ownedby queststeps",
    "stepno isdone nextstep questoutcome questclues questdeadline nomainquest",
    "onrecord mainquest answeredcount questioncount nextquestion questionid questiontext whyask",
    "askas ifyoudecide limitstext everyquestion answerstate answertext gmown setuppending",
    // `bardo module` and the modules question; the module ids are its values.
    "modulelist moduleid modulename goodfor ison switchedon switchedoff modulechoices",
    "upgraded core combat moduleson guidetext guideforced guidekept noteskept guidewritten guidetopic geminiwritten",
    // check's counts, printed since check --fix ran in the leak test.
    "entities rerolls",
    // set and give
    "partysaw factchanges factkey factbefore factafter givenfrom givento givecount stacknow",
    "splitfrom joinedstack stacksize sheetbelief",
    // M15: how a recurring consequence repeats
    "repeatplan summedtimes",
    // M8: dice and rules
    "naturalband naturalbands naturaltop naturalbottom rerolledat explodedat",
    // M8: tables
    "tableid tablename tabledice entrycount starterfrom tablelist starternames tabletext",
    "tableentries entrykey entrytext tablepicks pickroll picktotal picktext picknested",
    // M8: the starter tables switching the oracle on copies in
    "tablescopied",
    // M9: a rule's effects and modifiers, and what a check applied
    "effects effect applied amount lasts defeated target mod modreason modifiers cost ended timeleft damage self side standing dealt taken",
    // M9 fixes: whose counter it is, and a counter set with =n
    "setvalue",
    // M9 fixes, second round: where the GM reads an NPC's counters
    "gmview",
    // M10: threads and clues. Keys only GM views print are no protocol words (a player view never
    // shows them), and every key a player view prints is a compound.
    "thread clue open closed found entity storytext gmonly partyfound cluefinder",
    "threadid threadtext threadstatus threadabout threadquest threadoutcome threadclues threadlist",
    "clueid cluetext pointsto clueat foundby cluelist",
    // M10: telling and doubting ((doubted) marks a claim in player text)
    "tell distrust doubted toldby toldto overheardby partyheard toldtext toldclaims doubtedclaims doubtedteller",
    // M10: play sessions and recaps ((running) marks a session in player text)
    "session running sessionno sessiontitle sessionrecap sessionlist sessionrunning gmrecapkept sinceevent",
    "draftevents draftrolls draftvisited draftmet storychanges cluesfound",
    // M10: the brief and search
    "brief search wordcap briefwords briefsections briefsection brieflines omittedlines searchhits hittitle hitsnippet hitmatched unnamed",
    // M11: profiles and bonds (their plain words are in NEWLY_RESERVED)
    "towardname bondline bondunchanged profilenotes memberof memberline memberunchanged",
    // M11: progress clocks
    "clocklist clockid clockname clockvalue clocksegments clockfull clockevery clockquest",
    "clockthread clockfaction clockline clockticks questclocks threadclocks factionclocks",
    // M12: the limits and the safety stop
    "limitlist limitaction limitchanged limitanswerkept limitsfromanswer gamepaused",
    // M12: advancement and creation by rule
    "advanceline madestats pointsspent pointsbudget creationhint",
    // M13: containers, equipment and a thing's history
    "intocontainer equipline thingname thingid thingnow thinglines",
    // M10 fixes: the fixed values player text prints. History names each event's command, search
    // each result's kind, and quest views each quest's kind and status.
    ...NEWLY_RESERVED,
  ),
};

/** The modules a campaign may switch on, in the order Bardo lists them. */
export const MODULES: readonly ModuleSpec[] = [
  {
    id: "world",
    name: "World",
    goodFor:
      "A generated, living backdrop: seeded regions and settlements, the world pack's words, weather, festivals, prices and news, and daily routines made for NPCs (a routine an NPC has keeps moving it with the module off).",
    commands: [
      "world",
      "world seed",
      "world pack",
      "world routine",
      "world npc",
    ],
    events: ["world/*"],
    views: ["scene: the world line", "time: the world line", "world"],
    guide: "world",
    errors: [
      "WORLD_CONFLICT",
      "TOO_MANY_FILES",
      "NO_WORLD",
      "PACK_IN_USE",
      "NO_ROUTINE",
      "NO_REALM",
      "UNKNOWN_REALM",
    ],
    words: words(
      "world weather festival prices good price travelpercent date season moon moons nextfestival",
      "daysuntil regions files joined routines skipped pack npc home slots pinned window",
      "seed resume routine",
      "goods terrains",
    ),
  },
  {
    id: "calendar",
    name: "Calendar",
    goodFor:
      "A calendar of the setting's own (months, weekdays, hours in a day) from rules/world/calendar.md, so the clock shows dates.",
    commands: [],
    events: [],
    views: ["the clock: dates instead of Day N, HH:MM"],
    guide: "calendar",
    errors: [],
    words: [],
  },
  {
    id: "combat",
    name: "Combat",
    goodFor:
      "Fights with a turn order and rounds (bardo fight), resolved by the combat rule bardo.json names.",
    commands: ["fight"],
    events: ["fight/*"],
    views: ["check: the combat rule's warnings"],
    guide: "combat",
    errors: [
      "FIGHT_ACTIVE",
      "NO_FIGHT",
      "NOT_IN_FIGHT",
      "ALREADY_IN_FIGHT",
      "NOT_HERE",
    ],
    words: words(
      "fight start turn turns round current order left join leave end note tally tallytext",
    ),
  },
  {
    id: "factions",
    name: "Factions",
    goodFor:
      "Good for intrigue and politics: the world's factions, who belongs to which (spies too), what each thinks of the party and of the others, and what they are working toward.",
    commands: ["faction", "faction join", "faction leave", "faction show"],
    events: ["faction/*"],
    views: [
      "scene, the sheets and the brief: memberships and reputation",
      "bond: bonds held by or toward a faction",
      "search: factions",
    ],
    guide: "factions",
    errors: ["UNKNOWN_FACTION", "NOT_A_MEMBER"],
    words: words(
      "faction factions member members rank reputation factionlist factionid factionname",
      "memberof factionmembers factionbonds factionreputation",
    ),
  },
  {
    id: "players",
    name: "Players",
    goodFor:
      "Good when more than one person plays: who plays which characters, a spotlight that names who has had the least of the session, and handouts for one player alone.",
    commands: ["player", "player add", "player remove", "spotlight", "handout"],
    events: ["player/*", "handout/*"],
    views: ["brief: the spotlight"],
    guide: "players",
    errors: ["UNKNOWN_PLAYER", "PLAYER_EXISTS"],
    words: words(
      "player players spotlight handout playeraction playername playerid playscharacters",
      "playerlist spotlightlines spotlightcount spotlightleast handoutpath handoutno",
    ),
  },
  {
    id: "items",
    name: "Items",
    goodFor:
      "Good for loot and gear that matters: rarity, durability that wears down to broken, and items rolled from tables (bardo item roll).",
    commands: ["item", "item roll"],
    events: ["item/*"],
    views: ["counter and rule effects: durability wears down to broken"],
    guide: "items",
    errors: ["BAD_ITEM_ENTRY"],
    words: words("itemline"),
  },
  {
    id: "economy",
    name: "Economy",
    goodFor:
      "Good when money matters: the setting's currencies and their coins, a purse for each character, paying, and buying and selling at a market's prices (bardo buy, bardo sell).",
    commands: ["purse", "pay", "buy", "sell", "market"],
    events: ["pay/*", "buy/*", "sell/*"],
    views: ["purse", "market"],
    guide: "economy",
    errors: [
      "UNKNOWN_CURRENCY",
      "BAD_AMOUNT",
      "NOT_ENOUGH_MONEY",
      "NO_MARKET",
      "NOT_SOLD_HERE",
      "PRICE_REQUIRED",
    ],
    words: words(
      "purseof purseknown purselines currencyid currencyname purseamount pursetext payline tradeline",
      "marketlist marketid marketname marketcurrency marketgoods marketgood marketprice marketwhen marketnow",
      "quoteto quotestages quotebuy quotesell quotetransport quotemargin",
    ),
  },
  {
    id: "languages",
    name: "Languages",
    goodFor:
      "Good when tongues matter in the story: each people's own words for flavour (bardo lang), who speaks which language, and speech the party cannot follow.",
    commands: ["lang"],
    events: [],
    views: [
      "record, tell: --in <language>, followed only by those who speak it",
      "scene: --in <language>, who present follows it",
    ],
    guide: "languages",
    errors: ["UNKNOWN_LANGUAGE", "NOT_SPOKEN"],
    words: words(
      // the lexicon's keys are printed only in GM views (bardo lang --gm)
      "speech inlanguage languagename partyfollowed speechin followedby lostto unsureof",
    ),
  },
  {
    id: "exploration",
    name: "Exploration",
    goodFor:
      "Good for journeys, wilderness and dungeons: hidden ways and secret places the party discovers, travel slowed by the kind of road and the weather, supplies spent on the road, and a map of what the party knows.",
    commands: ["discover", "hide", "map", "weather", "weather set"],
    events: ["discover/*", "hide/*", "weather/*"],
    views: [
      "route and travel: the kind of way, crossings and the weather in each leg's time",
      "scene and travel: a warning when supplies run low",
    ],
    guide: "exploration",
    errors: [
      "HIDDEN_WAY",
      "NOTHING_HIDDEN",
      "PARTY_KNOWS",
      "NOT_SVG",
      "UNKNOWN_WEATHER",
      "UNKNOWN_WAY_KIND",
    ],
    words: words(
      "road trail river ford bridge ferry pass discover hide route map",
      "waykind waycrossing wayback weatherunknown weatherdays supplyspent supplystock supplydays",
      "foundway foundplace learnedby mapplaces mapways maphere mapvisited mapsvg",
    ),
  },
  {
    id: "oracle",
    name: "Oracle",
    goodFor:
      "Good for solo play, or when nobody at the table knows the answer: a yes-or-no question put to the dice at odds chosen from the fiction (bardo oracle).",
    commands: ["oracle"],
    events: ["oracle/*"],
    views: [],
    guide: "oracle",
    errors: [],
    words: words(
      "oracle oraclequestion oracleodds oracleroll oracletotal oracleanswer oracletwist",
      "twistwords twistcopied",
    ),
  },
  {
    id: "encounters",
    name: "Encounters",
    goodFor:
      "Good for journeys and dangerous places: encounter tables that fit the terrain, region, time of day, season and weather, rolled by hand (bardo encounter roll) or checked by chance on each leg of travel and as time passes, for the GM alone.",
    commands: ["encounter", "encounter add", "encounter roll"],
    events: [],
    views: [
      "travel and time advance: encounter checks, in the GM's reply alone (--gm-reply)",
    ],
    guide: "encounters",
    errors: ["NO_ENCOUNTER_TABLE"],
    words: words(
      "encounter encounters encounterat offscreen chance hit entry terrain region weather season",
      "conditions encounterlist",
    ),
  },
  {
    id: "downtime",
    name: "Downtime",
    goodFor:
      "Good for games with time between adventures: a week of training, crafting or recovery as one step (bardo downtime), its check rolled each day or week, its cost paid and its results applied as the activity's rule states.",
    commands: ["downtime"],
    events: ["downtime/*"],
    views: [],
    guide: "downtime",
    errors: ["UNKNOWN_ACTIVITY"],
    words: words("downtime activity activityname doers every periods"),
  },
  {
    id: "puzzles",
    name: "Puzzles",
    goodFor:
      "Good for riddles, locks and ciphers: a puzzle with its solution kept from the players, hints given in order, every answer they try logged and checked, and a quest step it can complete when solved.",
    commands: [
      "puzzle",
      "puzzle add",
      "puzzle list",
      "puzzle show",
      "puzzle reveal",
      "puzzle hint add",
      "puzzle attempt",
      "puzzle solve",
    ],
    events: ["puzzle/*"],
    views: [],
    guide: "puzzles",
    errors: ["UNKNOWN_PUZZLE", "PUZZLE_EXISTS", "PUZZLE_SOLVED"],
    words: words(
      "puzzle puzzles puzzleid puzzletext puzzlestatus puzzlehints puzzleattempts puzzlelist",
      "puzzleaction puzzleanswer puzzlesolution solvednow hintno hinttext solved attempt solve reveal",
      "puzzlesmet",
    ),
  },
  {
    id: "simulation",
    name: "Simulation",
    goodFor:
      "Good for a sandbox or a long campaign: the world moves on its own as days pass, by Bardo's rules and dice. Factions work toward their goals, NPCs pursue theirs, prices follow stock, exchange rates drift, and rumours travel the roads; the GM sees it all, and the party learns of it by being there or hearing it.",
    commands: ["tick", "world log", "overrule"],
    events: ["overrule/*"],
    views: [
      "time advance, move, travel, downtime and fight turn: the world's ticks, a digest in the GM's reply",
      "market and the world line: prices follow stock",
    ],
    guide: "simulation",
    errors: [
      "UNKNOWN_RESULT",
      "ALREADY_OVERRULED",
      "OVERRULE_SEEN",
      "RESULT_GONE",
    ],
    words: words("tick overrule overruled worldlog"),
  },
];
