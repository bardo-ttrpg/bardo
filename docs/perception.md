# What a viewer perceives

Bardo keeps one truth, the GM's, and gives each player view only what its characters perceived. This document is the rule for that. Every player view (history, scene, the sheets, search, the brief, the session draft, the fight view, the player's `check`, quests, threads, clues, tables, the oracle, and every command's reply) follows it.

When an event is decided, Bardo works out once what each viewer perceived of it: the event's **sights**. A player view is built from its viewer's sights (ADR 0007). So the rules below are rules for that one step, not for each view. Most player views are pure functions of sights; the sight of the present (scene, the sheets, the fight, the brief's "Now") is worked out from the world when the view is read, and a full reply is the GM's output gated by the party's sight. ADR 0007, "The boundary today", lists which is which.

The examples use the test campaign's people: Wren and Tamsin are the party; Hollis is an NPC at the inn; Orla and Bram are NPCs far off at the moor; Sister Ide is an NPC shown as "a veiled woman" until her name is learned.

## Viewers

- A **party character** is a viewer: `--as wren` is Wren's view.
- The **party** is a viewer: it perceives whatever any party character perceives. `history`, `scene` and the brief without `--as` are the party's view.
- A view's line names someone when one of its viewers perceived them, so the party's view can name a roller where Wren's view reads "someone" (Tamsin saw the roller, Wren did not).
- The **GM** is not a viewer. Every `--gm` view shows the truth, as it does today, and no rule here limits it.

## Presence

Who perceives what is decided as people stand at the event's minute, routines included (`world/perception.ts`).

- A **place**: those standing there.
- A **person**: those where they stand, and themself.
- A **thing lying at a place**: those there.
- A **thing a party character carries** (in hand, or inside something they hold): those where that character stands, and the character.
- A **thing anyone else carries**, at any depth: that carrier alone. Nobody sees into an NPC's pack.
- A **container** is a thing with a capacity. It is **closed** while it has the condition `closed` (`bardo condition chest add closed`; `remove closed` opens it). A **thing inside a closed container**, at any depth: its carrier alone, or nobody when the container lies at a place. Opening it is a condition change those there see, and from then on they perceive what it holds.
- A **thing inside open containers lying at a place**: those there.
- A **thing inside something else lying at a place** (a thing with no capacity holding others, as an older campaign nested them by hand), or in no place: nobody.
- Passing through a place in the middle of a journey is not being there.

Example: Hollis carries the Cult Amulet at the inn, where Wren stands. `condition amulet add glowing` reaches Hollis alone; no party view shows it.

Example: Wren's backpack is closed, with a letter inside. Tamsin, beside her, perceives the backpack but not the letter; Wren's own sheet lists it. A give into or out of a container is seen by those who perceive where the thing was and the container, as any give is.

## Events in front of a viewer, and out of sight

- A viewer sees an event when it perceives what the event is about: its actor, its subject, or the place where it happens, as the event kind says (below).
- An event no viewer of a view perceived is not in that view at all: no line, no count, no name, no roll.
- An event a viewer perceived only part of reads as a **witness line**, built from what the viewer perceived alone. It never reuses the GM's summary.
  - Someone outside the party sets out from where a party member stands: `Orla leaves.`
  - Someone arrives where a party member stands: `Orla arrives.`
  - Several at once: `Orla and Bram leave.`, `Orla, Bram and Vask arrive.`
  - A witness line names no origin, destination, route, leg, duration of the journey or `--reason`, and reads `move` whether it was a move or a journey.
  - When the move ran the clock, the line goes on with the time passed, as `time advance` words it: `Orla leaves. Time passed: 4m, to …`.
- Those who went on a move or journey read the whole of it. Only a place a viewer went to counts as visited.
- A defeat by hand seen without its cause reads `fight: Hollis is defeated and out of the fight`.

## Names

- A person, place or thing is named by its **shown-as** until the viewer learns its name: "a veiled woman".
- A line names a person only if a viewer perceived them at that event. Otherwise the line reads `someone` in their place (a roller, an opponent, a winner), or leaves them out (whom a roll is about, an effect's holder).
- Learning a name later changes **how** a named person reads (Wren learns Sister Ide's name, and every line that named "a veiled woman" now reads "Sister Ide"). It never changes **whether** a line names them: a line that named no one still names no one.
- A sight holds no hidden name: a name the viewer had not learned at the event, wherever Bardo or the campaign wrote it in the line (a roll's `about <name>`, a fight's start line, a record), is kept as a token of its entity and the stamp of that name, and reads as the view knows that entity when it reads it, even after another entity takes the id.
- An id never reveals a hidden name. Where an id would (`ID_REVEALS_NAME`), the view shows the shown-as in its place.
- A hidden person's shown-as makes no one known: the view cannot tell two people shown alike apart.
- What a line names is what the view comes to know of. A line that leaves someone out makes them known to no one.
- A sight names only whom its viewer perceived at the event. Someone the event records only as a witness, or as where something came from (a give's giver, a learn's teller), is named to a viewer only if one of its characters perceived them then: they stood where one of them stood at the event's minute, the line itself names them, or they stood where a consequence fired in front of them. So a witness at the far end of a forced give or fight start, a far giver and a far teller are known to no one: `Silver Ring went to Bram [forced]` makes Bram known, never Vask, who carried it at the mill, or Ula beside him.

## The GM's free text

- **The GM's notes** reach no player view:
  - `--reason` on every command (a roll, a check, a move, a give, a tell, a counter, a set, a fight start, join or leave, a time advance, a clue found);
  - `--mod-reason`: the modifier's amount shows, its reason does not;
  - a forced reason: `[forced: <reason>]` reads `[forced]`;
  - `time advance --reason`: every player view reads `Time passed: <span>, to <clock>`;
  - `--gm` text of any kind: `--gm-text`, `--secret`, `--gm-recap`, `--gm` threads, unfound clues, secret quests.
- **One exception, by design.** On an event about a party character, the GM's `--reason` is the party's to read: a party character's own check, move, give, or a fight start or join with one of them in it, shows the reason (`[forced: <why>]` for story fiat). A forced roll or check keeps its reason from every player view, whoever it is about.
- **Public by design** (the `free-text-sweep` list): what the GM writes for the table. Each shows to every view that sees its event:
  - the campaign's name, session-zero questions and answers;
  - session titles and recaps (leak-checked);
  - quests the party sees, their steps, deadlines, clues and outcomes;
  - threads without `--gm`, their outcomes, and found clues;
  - entity names (as shown-as until learned), `--shown-as`, `--text`, open facts;
  - `roll --label` (leak-checked);
  - rules, their bands and effects, which the player approves;
  - tables without `--gm`, the oracle's questions without `--gm`;
  - `time schedule` text without `--gm`;
  - `fight turn --note` and `fight end --note`, to those who see the fight;
  - `record` text, to its witnesses;
  - `learn` facts and beliefs, in the learner's own view.
- Public text is still redacted: a hidden name in it reads as its shown-as, and a secret value as `[hidden]`, until the view learns it.

## Things a character carries

- A sheet lists what its character carries, with what lies inside each container they perceive (a closed one's too: they carry it), what is equipped and in which slot, each thing's conditions as the view believes them, and a thing's **value** only as the view knows it: an open `value` fact it saw set, or a secret value one of its characters learned. A `--gm` value is a secret change, as any fact's.
- `bardo thing <id>` lists the lines of the events the view saw that name the thing: who held it and where it went, as it read them then. A thing the view never saw and does not perceive reads as an id nothing has.

## Money

- A **purse** is counters (`purse.<currency>`), under the rule for counters: a party character's are the party's, an NPC's the GM's. `bardo purse` of an NPC in a player view says it is not the party's to know, whatever it holds.
- A **payment** (`pay`) is seen by those who perceive the payer or the payee. One of the two the view did not perceive reads `someone` (`someone paid Hollis 1g (Marks) [forced]`), and is made known to no one. Its `--reason` is the GM's, but where a party character pays or is paid.
- A **trade** (`buy`, `sell`) is seen by those who perceive the trader. The goods' stack is a thing like any other; a stack sold whole lies in no place.
- **Market prices** in a player view (`bardo market`) are those of the markets its characters stand at, today; and of the markets they went to (the visits of their sights) or were told of (a claim about the place), at the minute of that sight. The prices are worked out from the world's files at that minute when the view is read, so an edit to the world files since changes them; nothing a `--gm` command does reaches them.
- **Items rolled** (`item roll`) are seen by those who perceive the one who gets the item, or the place it lies at, who learn its rarity and value as facts; a `--gm` one by nobody, and it never goes to a party character. A thing worn to **broken** is a condition, seen by those who perceive the thing: a thing lying where the party stands that breaks reads `Club is now broken`, with no counter, as a defeat does; a thing an NPC carries is perceived by its carrier alone, so its wear shows to nobody else. An NPC equipping a thing in front of the party is seen, the thing named, but the party does not perceive the thing afterwards, as any thing an NPC carries.
- **Lines of gear and money** (`give`, `equip`, `buy`, `sell`, `item roll`, `pay`) are built from what the view perceived, never from the GM's summary: a container a give came out of or went into is named only when one of the view's characters perceived it then (otherwise the thing went `away`), and a payer or payee it did not perceive reads `someone`.
- **Ids Bardo makes** (a split stack, a bought stack, a rolled item, a clock with no `--id`) are the name and the making event, `torch-e12`: they depend on the event alone, never on which ids are taken, so they tell no view of an entity it cannot see. The GM's own ids never end so (`add` and `clock add` refuse `-e<number>`).
- **Refusals** never print what an NPC holds: `NOT_ENOUGH_MONEY` gives the gap only for a party character's purse (and in `--gm-reply`), `CONTAINER_FULL` never says how much a container holds now, and `SLOT_TAKEN` names what is worn only for a party character.

## Speech in a language

- With the languages module on, `record`, `tell` and the scene take `--in <language>`. Who follows speech in a language is decided when it is spoken, from each hearer's `languages` fact (without one: their people's tongue and the common tongue), and recorded with the event.
- A viewer none of whose characters follows it perceives that someone spoke, in which tongue if one of them knows of it (speaks it, has heard of it, or it is the common tongue), and not a word: `Someone spoke in the tongue of the Hill folk, in words they could not follow.`, `Hollis spoke to Wren in a tongue they did not know, in words they could not follow.` The line is built from that alone, so two runs whose speech differs only in its words read alike.
- Only those who follow it learn what was said: a telling in a tongue the listener does not speak teaches them nothing, and a record teaches its words to those of its witnesses who follow it.
- Who follows it decides only what each hearer learns; nothing a player view reads is decided from an NPC's languages, which may be a `--gm` fact. A telling in a language is an event whatever is new to its hearers (a teller with nothing to tell is still heard speaking when no party member follows), and it, like a record in one, writes every hearer's knowledge file, as it was for one who does not follow, so undo lists the same files whoever followed. No fact that decides what a party character follows (`languages`, `languages.*`, `people`: one list, `decidesFollowing`, which is all `speaksOf` reads) takes `--gm` or `--secret` on a party character, with the module on or off, since it may be switched on later: what they follow is what the party reads. Only open facts decide it; `check --gm` notes a secret one written by hand (`SECRET_TONGUE`).
- The recap's leak check counts the words of speech a view did not follow as the GM's prose.
- `scene --in <language>` names who here follows it, as the view believes their languages: the party's own characters by what they speak; anyone else by a languages fact the view has seen, and as unknown without one (a `--gm` change of an NPC's languages is the GM's until the party sees one).

## Counters, conditions and facts

- **A party character's own counters**, and those of a thing one of them carries, are the party's: the party sees every change to them but a `--gm` one, worded from the value it believed (`Wren: hp 6 to 4`).
- **An NPC's counters**, or a thing's not held by the party, are the GM's: a change by hand shows no line, not even to those there. The one exception: a change that takes its holder out of the fight in front of a viewer reads `Hollis is defeated and out of the fight`, with no amount and no reason.
- A **secret counter** shows that it changed, never its value.
- A public `condition add` makes the truth what the party now sees: over a condition a `--gm` change gave a hidden end, it holds with the end the party knows (none, when it saw none), so no hidden timer ends it out of the party's sight.
- A **condition** is learned only by a viewer who perceives its holder as it comes, goes, ends, or comes with a defeat. It is worded from what the viewer believed before: `is now dazed`, `is still dazed`, `is no longer dazed`, `is not dazed`.
- An **end** of a timed condition shows to a viewer who knew of it and sees the holder when it ends.
- A **fact** change (`bardo set`) shows to those who perceive its holder, from the value they believed; a change to what they believed already is none to them; a secret change shows to nobody.
- A **`--gm` change** of any of these reaches no player view. The party keeps the value it last saw until a change it sees.
- **Meetings on arrival.** When a viewer comes to perceive someone or something it did not before (it arrives, or they arrive), it meets them: it learns what conditions they have now, not how long they last. It meets no thing an NPC carries and nothing inside a box.

## People, factions and clocks

- A **profile** is the GM's: no player view shows an NPC's or a faction's. A party character's profile is the party's to read, its text alone.
- A **bond** (`relationship.<toward>` on its holder), a **membership** (`relationship.<faction>.member` on its member) and a **progress clock's value** (`<clock>#progress`) are facts, under the rule for facts: those who perceive the holder learn a change; `--gm` teaches nobody, and the party keeps what it last saw; `learn --secret` passes the value on, `learn --believes` makes a misconception about a bond or a membership, and `tell` passes on what the teller was told as it passes any fact. A clock's value moves only by its ticks, so `learn --believes <clock>:progress=…` is refused: no truth stands behind such a belief. A rumour about a clock is a plain `learn`.
- A secret member reads in every player view exactly as someone who is no member, until a party character learns it.
- A **faction** stands nowhere: it is never present and witnesses nothing. A change to a bond a faction holds is heard of by the party (word gets around), but a `--gm` one.
- A bond change the party sees names its attitude: a step (`+1`, `-1`) moves the bond from where it truly stands, so it is a `--gm` change alone, and a public one is refused whatever the truth. A `--gm` step past the end of the scale records nothing.
- A party character's own bonds are the party's, but a `--gm` change. A bond's reason shows when it is held by or toward a party character, or toward the party; an NPC's reason is the GM's.
- A **public clock** shows its name and value; its ticks show to the party, but a `--gm` tick. The next tick the party sees after a `--gm` one shows the true value, as a counter's next change does, and so does a tick made by time passing (`--every`): a `--gm` tick of a public countdown shows at its next tick. A secret speed-up is a GM clock of its own. A **GM clock** is no player view's: no line, no count, no deferral warning, no reply.
- A change to a value a view believed already, from a change it saw, is no news: its sight holds none, so it reads as if the change never was (a set or a bond that differs only from a truth the view never saw).
- A deep world's polities, made factions by `bardo world seed` with the factions module on, are known to no player view until a character learns of one (as a `--gm` faction). Their ids name nothing, and their relations stay in the atlas: a faction file holds no bond the seed wrote, so a view that comes to know a polity knows none of its relations until a bond change it perceives. The atlas (lands, polities, faiths, peoples) is the GM's: no player view reads it. A faith's feast joins the festival calendar only where the faith is practised: a view reads it where its characters stand in a region whose polity follows the faith, or once they have been to one of its holy places.
- With the factions module off, factions and every bond and membership toward one are hidden from the views that show bonds; their files are kept, and they come back when it is switched on. History keeps its lines.

## Hidden ways

- A **hidden way** (an exit marked hidden) and every exit into a **secret place** are in no player view until one of the view's characters holds a live claim that discovered it: `link:<from>.<to>` for the exit, `place:<id>` for the place. Not in the scene's exits, the sheets, search, the brief, a route, a travel option or the map; the entities a view knows (commands/known.ts) leave them out too.
- A **discovery** (`bardo discover`) teaches everyone standing where it is found, characters and NPCs, as claims: the way, and every secret place at either end of it. Its line shows to those there; the sight of each viewer whose characters learned something names what (`discovered`). `tell` passes a discovery on as it passes any claim, and the listener's views then show the way. A secret place is known once discovered; standing in one makes it no less secret to anyone else.
- An exit's change (`bardo exit`) is seen by those standing where it leaves from. A write to a hidden way, before or after it (a hidden exit, or any exit into a secret place: added, changed, removed, with the way back), is seen by nobody, and so is its undo (`world/ways.ts hiddenWrite`, the one answer every exit decision reads). `hide` and `add place --gm` are seen by nobody. Hiding what the party's map holds is refused: a view never loses what it saw.
- `move` and `travel` take a party character only by ways every party character on the move has discovered. The party's refusal reads as if the way were not there (no exit, no route, no such place); the GM's (`--gm-reply`) is `HIDDEN_WAY`. A command that names a place (`move`, `travel`, `route`) resolves it for the view right after the movers and before any other check, so a secret place refuses exactly as an id nothing has, whatever else is wrong. NPCs may take any way, and run the one clock on it as on any other.
- Hidden flags in the files are read whether or not the exploration module is on: hiding is secrecy, and secrecy is the core's.

## Travel, weather and supplies

- The weather is seen by those who stand under it. One reader gives it (`world/view.ts weatherAt`): what the GM set there, else the world's own; the scene's world line, `world`, the GM's report, `weather`, route and travel all read it. A change of the weather (`bardo weather set`) shows to those at the places it changes; one where no party character stands is in no player view, route or reply, until they stand there.
- `bardo route` plans a party journey over the party's map (below), never today's world: a way nobody in the party saw is no way to it, and a place beyond its map has no route yet. It plans by the weather the party can see: where it stands, now; later legs read "weather ahead unknown" and are timed in fair weather. `route --gm` plans over the world, in each leg's true weather. `travel` makes the journey in the world, by the shortest route there is; its reply shows each leg's weather as they lived it.
- The party's **supplies** are counters of the stock the supplies rule names: a party character's, or a thing one of them carries, are the party's, under the rule for counters. A stock someone else carries changes counters that are the GM's: no player line, reply or warning shows them. That the party set out without its stock it knows.
- **The map** (`bardo map`) is a fold over the view's sight log and its sight of the present (`playerView/map.ts playerMap`): each sight keeps the ways its viewer saw (`Sight.ways`: every exit at each place its characters stood on a move or journey, where they set out included; an exit's change it read; a hidden way it was taught), and the present adds the exits where they stand now. A place passed in the middle of a journey shows its exits but is not visited. A change no party character saw reaches the map only when one of them stands there again. A hidden way or a secret place is on it only while one of the view's characters holds a live claim to it, by the rule scene, route and move read (`sight/perceive.ts mapSeen`), or stands in it: what the party stands in it sees. A discovery forgotten elsewhere leaves the map with it. The places it knows of (commands/known.ts) are on it too. `hide`'s and `exit --gm`'s PARTY_KNOWS read the same map. Its picture (`--svg`) is drawn from the same view and seeded from the campaign, so it holds nothing the text does not. Old events, read in today's world, saw no ways (the safest reading): an older campaign's map starts from where the party stands.

## The table

- The **limits** (lines and veils) are the table's: every view shows them, first, and every view reads each change to them.
- A **pause** shows to every view as `The game is paused: a safety stop.` and its end as `The game resumes.`; its reason is the GM's alone and reaches no player view.
- A **player** is a person at the table, not someone in the story: no view of the story names a player. History reads `A player joined the table, playing Wren.` The table's own views (`bardo player`, `bardo spotlight`, the brief's spotlight) name them.
- A **handout** shows its text only in the own views of the characters its player plays (`Tamsin got a handout: <text>`), who learn it as a claim; every other view, the party's included, reads `Tamsin got a handout.` The party's view does not hold the claim a handout teaches (its source is the handout), so its `search`, `brief` and `scene` never show the text: the party's view is the shared screen.
- The **spotlight** is a fold over the party's sight log: each event the party saw, no undo having taken it back, counts once for each player whose characters it names as acting (a roll's roller or opponent, who moved, a giver, a teller). An event the party did not see, a `--gm` roll among them, counts for nothing.
- **Experience** is a counter, and an **advance** changes counters and facts: a party character's level and abilities are the party's; an NPC's counters are the GM's, and its stats and abilities show to those who perceive it, as facts do.

## The one clock

- There is one clock, and everyone lives through it.
- Time a viewer lives through without seeing its cause (an NPC's journey, a far fight's round) reads exactly as a reasonless `time advance` of the same span: `time: Time passed: 16m, to …`, followed by what ended in front of them.
- A forced move spends no time and shows nothing to those who did not see it.
- A long jump (`time advance` of weeks or years) is one event: what fires on the way fires in time order, each with those standing there at its own minute. A recurring consequence fires each time as a one-off would, with that time's witnesses; a `--gm` one, each time, to nobody. Past 100 times in one advance in a schedule, the rest of its times are one firing at the last of them, witnessed by those there then. Nothing due waits for a later event.

## Fights

- A viewer sees a fight while it **takes part**: it is a combatant, or it perceives someone still in it.
- A fight no viewer of a view sees is no fight in that view: `bardo fight` answers `NO_FIGHT`, the brief shows none, and no line shows its start, turns, joins, leaves or end. `bardo fight --gm` shows it.
- **Round and turn counts** come from what the viewer was shown:
  - its first round is 1, and its turns are the turn events it was shown;
  - its round goes up when what it saw tells it a new round began: it saw the turn pass into a new round, or came back to find the turn with someone earlier in the order than the last turn it saw;
  - whole rounds it did not see count for nothing;
  - a line's count is read as the log stood when the line was written, so a later undo never rewrites a count it read.
- A **duration in rounds** belongs to the fight. It ends with its rounds, with the fight, or in the event that takes its holder out of the fight (a person leaves or is defeated; a thing is no longer at a place where someone in the fight stands, nor carried by someone in it; no one in the fight stands at a place any more). Those who see the holder read the end.
- A duration in rounds needs its holder to take part in a running fight the viewer sees; otherwise the refusal is the same whether no fight runs or one runs out of sight.
- **The tally** at a fight's end counts the checks and hits the view saw: a hit counts as dealt and taken when the view perceived both its dealer and its holder, and as taken alone when it perceived only the holder (`Wren took 2 hp`).
- **The order** shows a combatant as out of the fight only when the view saw them leave or fall; one it did not see go reads as it last saw them.

## Rolls and checks

- A roll by someone shows to those who perceive its roller, and to its sides. A `--gm` roll shows to none.
- A roll by no one is the GM's open dice: it has no line in a player view's history, but every view weighs it for re-rolls, by its reason, which is the table's.
- **Who is named**: a roll's line names its roller, its opponent, whom it is about (`about <name>`) and each effect's holder only in the views of characters who perceived them as the roll was made. Nothing the view knew before or learns later changes that.
- An unperceived roller or opponent reads `someone`: `someone rolled curse (1d20+30) about Wren = 14: hit; Wren stress 0 to 1 [forced]`.
- An **effect on a holder no viewer perceived** shows no line, makes them known to no one, and adds nothing to the view's beliefs.
- **The re-roll key** is the line as the view shows it: who rolled as shown, the check or table, the dice, the sides as shown, the public label, and the reason only where the view shows it. A forced roll, and a roll about no party character, key without the reason.
- What parts two rolls is an event the view saw happen. A change by hand that puts back, at the values the view believed, what a check did does not part them; a change to a secret counter always does.
- A plain roll forced out of its target's reach (`far`) shows only to those who perceive its roller.

## Encounters

- An **encounter check** (each leg of `travel`, every few hours of `time advance`) is the GM's alone: its dice are GM-only, its table and what it found reach no player view, and the time event's line, rolls and reply read exactly as they would without it. `--gm-reply` shows it.
- A check of a journey no party character went on is off screen: the GM's alone, as any check is.
- `encounter roll` is a roll by no one, the GM's open dice, as `table roll` without `--who` is; without `--gm` it weighs only the tables a player view may show, and reads the place as the party believes it (a terrain or region set with `--gm` is unknown to it), so which table fits never depends on what only the GM knows. It reads the whole party's beliefs, and its roll, the GM's open dice, shows in every party view, so with the party split one character's view may read a table picked by what another knows of the place (accepted, as every open roll is shared).

## Puzzles

- A puzzle's **solution** is the GM's alone: it is in no event, sight, reply or player view, and the recap check counts each answer of an unsolved puzzle as a GM value.
- A puzzle is at a place: its riddle, hints, answers tried and solve are perceived by the party characters standing there (and the one who answers), as anything at a place is; the one who answers must be one of them. Whoever perceives any event of a puzzle comes upon all of it in that event (its riddle, every hint so far, its attempts and whether it is solved), and so does a party character who arrives there (in the move's or journey's own event). A reply about a puzzle shows it as the party's sight log has it, never hints written where nobody stood. Undo of an event lists an entity's file only when the view's sight holds that entity's change or its line names it: those a seen firing names are its witnesses, not changed. `puzzle reveal` shows it to those there now. A puzzle made before puzzles had a place is the whole party's. A telling does not pass a puzzle on yet.
- A **GM-only puzzle** is in no player view until it is revealed; its changes take `--gm`, and without it its id answers as no puzzle.

## Undo

- A viewer sees an undo only of an event it saw, and reads it as it saw that event: `Undid event 12: Orla leaves.`
- What the undo gives back, to a viewer, is what its sight of the event held: the rolls its sight showed (never a GM-only die in an event it saw, such as an encounter check), the files of those it saw change, and of any other file what its sight shows of it: of an event that runs the clock, what time passing writes (the session journal) only when its sight shows a consequence firing; of any other event, only when it read the event's own line. So the undo of a stand-in reads as the undo of what it stands in for: an NPC's journey or downtime as `time advance` of its span, a journey seen leaving as a move.
- An undo of an event the viewer did not see is nothing to it: no line, and it parts no rolls.
- What the undo takes back of the viewer's beliefs is what that event's sights gave them.
- A refusal or reply of `undo` shown to a player view names the undone event only as that view saw it, or as "an event hidden from the party".

## Replies

- What a command prints is a player view: the party's sight of the event it made. It never names, counts or quotes what no party character perceived.
  - A roll's reply names its roller, opponent, target and each effect's holder only as the party's line does, reads `someone` in their place, and leaves out the GM's `--reason` and `--mod-reason` where the party's line does.
  - A move or journey no party character went on replies with the party's line of it alone (`Hollis leaves.`, `Time passed: …`), or with nothing but the clock: never where to, by what way, or why.
  - A reply's re-roll warning is the party's: a roll the party saw no line of repeats nothing in its reply (a GM-only roll's reply is the GM's).
  - Any other event no party character perceived (a far fight's start, turn, join, leave or end; what an NPC learns, is told or doubts; an NPC's or a thing's counter; a set, give, record or condition away from the party) replies with the line the party read in its place (time passing, a defeat), or nothing but the clock: not even what the GM typed, and no warning about it. A no-op the party would not have seen replies the same way.
  - A reply names a witness only if the party's line of the event names them, and a give's giver only if its line names them.
  - The replies of `time advance`, `move`, `travel` and the fight commands list only the consequences that fired in front of the party (its line's `c1: The bell tolls`), with those who stood there; one that fired far off, and who witnessed it, is in no player reply. `time advance`'s reply never holds the GM's `--reason`.
- The GM's full feedback:
  - the `--gm` views show the truth: `bardo history --gm` shows the event as the GM made it, and `bardo scene --gm`, `bardo fight --gm` and `bardo check --gm`;
  - on a command that changes something, `--gm` means only that the change is the GM's secret and nobody sees it (`roll`, `table roll`, `set`, `record`, `thread add`, `clue add`, `quest clue`, `table add`, `oracle`, `time schedule`); a change with no secret form takes no `--gm`;
  - `--gm-reply` asks for the GM's whole reply, and changes nothing anyone sees: `move`, `travel`, `time advance` (every consequence that fired, far and GM-only ones included), `fight start`, `turn`, `join`, `leave` and `end`, `counter`, `condition`, `give`, `learn`, `tell`, `distrust`, `roll`, `table roll`, `set`, `record` and `undo`; `condition hollis add poisoned --gm-reply` in front of the party is a condition the party sees;
  - a `--gm` event (a GM-only roll, thread or clue) replies as the GM's view.
  - `test/gm-flags.test.ts` lists each command's flags.
- A refusal names only what the GM typed (an id), never where a far person is or what they hold.

## Story records

- A quest shows to the party unless it is secret; a personal quest shows to its owner's views.
- A thread without `--gm` shows to every party view; a `--gm` thread, its close and reopen, to none.
- A clue shows only once a party character finds it, and what it points to only if the party knows that target.
- A telling shows to the teller, the listener and everyone where the teller stands, with what was told; the GM's reason only when it is about a party character.
- `learn` shows in full to the learner's own view; the party's view reads only that they learned or forgot something.
- A recap is player-facing and refused when it holds GM-only words.

## Old events

- An event written before Bardo stored sights gets them on read, from what it recorded then (who saw it, `seen`, `witnesses`, `forced`, `sights`), with the safest reading:
  - where it recorded who saw it, that decides;
  - where it did not, it shows in no player view, and it parts rolls in every view, as it did then;
  - an old check that recorded `seen` but not who perceived each side names those sides to the viewers in `seen` only when it cannot have been forced: no `forced` and no reason, which a forced check needs (main before M10 left `forced` off a forced check without effects);
  - one that may have been forced names no one but a viewer: `someone vs someone: glare 11 to 19, someone wins`;
  - a forced old check with effects shows `[forced]`, never its reason;
  - someone it records only as a witness, or as a giver or teller, is named only when its line shows them or they are one of the view's characters: where anyone stood then is not at hand, so one who stood with the party then is no longer met through it.
- No log is ever rewritten.

## The world moving on its own

- With the simulation module on, the world's ticks (one a day crossed, inside the event that moves the clock) are the GM's: their dice are GM-only rolls, what they did is the event's `sim` data, which no sight holds, and a reply shows it only as the GM's digest (`--gm-reply`). `bardo tick --dry-run` and `bardo world log` are `--gm` views alone, and an overrule is perceived by nobody.
- The party perceives what the world did only as anything is perceived:
  - **a rumour arriving** where one of its characters stands is a firing at that place, witnessed by whoever is there (NPCs too, who learn it as a rumour, and may `tell` it on); its line reads as any firing (`u3f…: They say …`), and its id is made from the rumour and the place, so it counts nothing;
  - **being there**: a place where an NPC now stands, a market's prices and the exchange rates, read from the world when the view is read, where the view's characters stand. While the world simulates, a player view knows no market's prices but where its characters stand: the prices it saw elsewhere have moved since, by the GM's ticks;
  - **being told**, by `tell`, of what an NPC heard.
- No tick moves anyone into or out of a place where a party character stands as the event begins or ends; such a move waits. So the party meets what the world did where it goes, never by seeing it happen.
- The ticks move only the GM's clocks (a faction's or an NPC's `--gm` goal clock): a public clock's value is the party's to see, so the GM ticks it by hand.
- **The rule for what the GM's secrets may do (owner's decision, review m16):** what the world does from what only the GM knows may reach the party **through a perceived, in-world channel**, because that is what a living world is: hearing a rumour where they stand, being told it, meeting an NPC who walked there, finding a market's prices changed, and, as before, a far NPC's journey running the one clock. It **never** reaches them out of band: not through an id, a roll id or roll number, a count, a refusal, a cap, the coupling of dice streams, or a true name. One exception is accepted for now (SECURITY.md, "Small accepted leaks"): event numbers, and the revision and ids made from them, count every event, so a gap in them shows that some unseen event happened, never which. So:
  - each rule rolls for each subject from its own stream (the seed, the day, the rule and the subject), and each rumour rolls for each place it may reach from a stream of its own (`rumour:<id>:<place>`): a hidden clock, goal, way or place never shifts the dice of anything else;
  - the world's dice have ids of their own (`r-<event>-w<n>`), so no roll id the party reads counts them;
  - a rumour's arrival is fired, and logged, only where someone stands when it arrives (a place nobody stands at hears nothing, and loses nothing), and where it has reached is never stored: the state keeps where and when it started, and the day it reaches each place is worked out from a delay drawn for that rumour and that way alone;
  - a rumour's id comes from what it tells of; no cap cuts it short or drops it: it is bounded in the world, by its days (a hop a day at most from where it started), so a hidden place or way changes whether a public place hears it only when the rumour truly travels through it;
  - the world's rumours never refuse time passing and are bounded by what a view can show, never by what it cannot: a holder hears the same words once, keeps the 50 latest rumours of the world (the oldest, in the order the party perceives claims, are forgotten), and a rumour that does not fit a full file is not written; GM-only lines count for none of this. No witness's file ever stops time: any other claim (a scheduled consequence witnessed) that does not fit a full file is not written, the GM's reply says so, and `check --gm` warns `KNOWLEDGE_FULL`; no player reply names the holder;
  - a faction's news starts at the place its clock names (`--toward`), never where a member stands, which a secret membership would decide; it names the faction as the party knows it (its shown-as until learned), "a faction" when the party knows none such, and a place as the party's view shows it: no true name is put into a rumour's words.
- The twin tests assert exactly this: twins that differ only in a faction's GM-only resources or an NPC's hidden goal read alike in every party view where no in-world channel reaches the party, once event numbers are set aside (the accepted leak above); where a rumour does reach them, the views differ in that rumour's own lines alone, never in an id, a roll, a count or a refusal.

## Accepted limits

- After leaves and joins again that a viewer did not see, its round count can differ from the fight's by a round, ahead or behind: that is what it saw, not a fault.
- An NPC's journey runs the one clock for everyone: unseen time reads as a reasonless `time advance`.
- A party member's `--as` view can read "someone" where the party's view names the roller.
- A seen departure carries the journey's minutes, though the viewer did not go, even by a hidden way: the party that sees Hollis leave and lives through 3 minutes no visible exit takes may guess a hidden way. The one clock runs for every journey; hiding the time would make the world's time depend on what the party knows.
