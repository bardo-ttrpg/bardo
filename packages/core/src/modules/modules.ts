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
  /**
   * The words its output is made of (JSON keys and fixed values): a secret value that is one of
   * them cannot be searched for (PROTOCOL_WORDS). Always counted, on or off.
   */
  readonly words: readonly string[];
}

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
    "travel fight action start turn turns round current order init left join leave end",
    "note tally tallytext who before after delta atorbelowzero minute op",
    "approval hash was secretstat",
    "world weather festival prices good price travelpercent date season moon nextfestival",
    "daysuntil regions files joined routines skipped pack npc home slots pinned window",
    "seed resume routine",
    "goods terrains",
    // Bardo's story output keys are compounds, so no plain word becomes unhideable for them.
    "questid questlist openquests questtitle questgoal queststakes givenby ownedby queststeps",
    "stepno isdone nextstep questoutcome questclues questdeadline nomainquest",
    "onrecord mainquest answeredcount questioncount nextquestion questionid questiontext whyask",
    "askas ifyoudecide limitstext everyquestion answerstate answertext gmown setuppending",
  ),
};

/** The modules a campaign may switch on. */
export const MODULES: readonly ModuleSpec[] = [];
