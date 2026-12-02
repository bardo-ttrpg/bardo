# Bardo

Bardo keeps a tabletop RPG campaign in plain files: the rules, fair dice, the world, what each character knows and what stays secret. A coding agent narrates as Game Master; Bardo is its referee and memory.

## Basics

**Campaign**:
One game kept in one folder: `bardo.json`, a Markdown file for each character, NPC, place, thing and faction, the rules, the story records and Bardo's own log in `.bardo/`. The files are the truth.
_Avoid_: save, project, world (the world is one part of a campaign)

**Party**:
The player characters, the ones the players play. The party's view is what any of them knows.
_Avoid_: team, group, players (a player is a real person)

**NPC**:
A character the GM plays.
_Avoid_: monster, mob

**Fact**:
A named value of a character, place or thing, such as `mood=tired`. A secret fact is the GM's alone until a character learns it.
_Avoid_: attribute, property

**Counter**:
A number of a character, place or thing that goes up and down in play: hit points, stress, ammunition, a purse.
_Avoid_: resource, stat (a stat is a fact a roll can add)

**Condition**:
A state someone or something is in, such as prone or frightened, until it is removed or its duration ends.
_Avoid_: status, effect (an effect is what a check's outcome does)

**Stack**:
Several of the same thing kept as one, shown as "3 × Torch", which can be split.
_Avoid_: pile, quantity

**Check**:
A named roll the player approved, with its dice and its outcome bands. Changing its rule asks for approval again.
_Avoid_: test, skill roll, saving throw

**Band**:
One outcome of a check and the totals that give it, such as 10+ a success and 7 to 9 a success at a cost.
_Avoid_: tier, degree, result

**Re-roll**:
The same roller rolling the same check or dice again with nothing happening in between that the view saw. Bardo flags it, so nobody quietly rolls again for a better result.
_Avoid_: mulligan

**GM roll**:
A roll the GM makes in secret, which no player view shows.
_Avoid_: hidden roll, secret roll

**Event**:
One change Bardo records in the campaign's log, with what each viewer perceived of it. History lists the events; undo takes back the latest.
_Avoid_: action, entry

**Witness**:
Someone where an event happens, who perceives it and learns what it shows.
_Avoid_: observer, bystander

**Knowledge**:
What one character knows: what they saw, were told or learned, each a claim they hold until they forget it.
_Avoid_: memory, notes

**Belief**:
A claim a character holds, true or not. When someone tells another what they believe, it reads just like the truth; only the GM's view says which beliefs are misconceptions.
_Avoid_: rumour (one kind of belief), opinion

**Hidden name**:
An NPC's real name, kept behind a description ("a hooded pilgrim") until a character learns it.
_Avoid_: alias, disguise

**Player view**:
What the party, or one party character, may see: built from what they perceived, without anything only the GM knows. Bardo's plain commands show it.
_Avoid_: public view, safe view

**GM view**:
Everything, secrets included, shown with `--gm`. The agent reads it and never shows it to the player.
_Avoid_: admin view, debug view

**World clock**:
The campaign's one clock, in minutes from the start, shown as dates when the campaign has a calendar. Travel, time passing and fight rounds run it; consequences fire when it passes them.
_Avoid_: timer, game time

**Calendar**:
The setting's own months, weekdays and hours in a day, in `rules/world/calendar.md`.
_Avoid_: date system

**Routine**:
Where an NPC is at each hour of the day, so they are where they should be when the party comes by.
_Avoid_: schedule (a schedule is of consequences)

**Guide**:
The Game Master guide Bardo writes into every campaign (`AGENTS.md`), for the core and the modules that are on; the same guide ships as the `bardo-gm` skill.
_Avoid_: prompt, system prompt

## Naming

**World pack**:
The campaign's word lists in `rules/world/pack.json`: names, terrains, goods, weather, festivals and the calendar, and the kinds of places, ways, climates and history the world is made of, adapted to the campaign's genre.
_Avoid_: theme, setting file

**People**:
A group in the world pack whose names share one sound and one set of name forms: a nation, a culture, or a fantasy kind such as dwarves. In a deep world a people has a homeland and the regions it spread to, and those born there take its names.
_Avoid_: race, ethnicity, species

**Status**:
A character's standing in their people (commoner, noble, outcast and so on), which picks the form of their name.
_Avoid_: class, rank, caste

**Language**:
The tongue of one people, with a word in the people's own sound for each of a few hundred common concepts; the world pack may name a common tongue too. Who speaks which is a fact of each person.
_Avoid_: dialect, script

**Lexicon**:
A language's words, one for each of Bardo's concepts, grown from the campaign's seed and the people, so they are the same every session.
_Avoid_: dictionary, vocabulary

**Name form**:
How a people builds a full name for one status, such as a given name and a family name, a title and a house, or a given name and a trade.
_Avoid_: template, pattern

**Deep world**:
A world generated with lands and seas, regions that border several others, polities, faiths and peoples, and a history dated on the calendar. A world generated before them keeps the way it was made.
_Avoid_: world v2, new world

**Place kind**:
What a place of the generated world is, in the pack's word (a village, a station), at one of the map's levels: region, subregion, settlement or site.
_Avoid_: place type

**Route kind**:
What a way between places is, in the pack's word (a road, a jump lane), with how fast it goes and how much the weather slows it.
_Avoid_: link mode, edge

**Land**:
A continent or an island of a deep world: regions joined by land. Seas lie between lands.
_Avoid_: landmass, plate

**Chokepoint**:
A way between two regions whose loss would cut the world in two: a pass, a strait, a lone lane.
_Avoid_: bridge edge, bottleneck

**Polity**:
A kingdom, or the pack's word for it: regions held by one ruler from a seat, with relations to its neighbours.
_Avoid_: nation-state, country, empire

**Faith**:
A religion, or the pack's word for it: a deity or a principle, a few tenets, holy places and a feast on the calendar.
_Avoid_: religion, cult, church

**Era**:
A span of the calendar's years with its own name, in which history is told.
_Avoid_: age, epoch

## Story

**Session zero**:
The conversation before the first game in which the player answers the setup questions: the game, setting, modules, tone, limits, party, character creation, danger, dice, length and goal, narration style and the opening.
_Avoid_: onboarding, interview, wizard

**Setup**:
The state of a campaign whose session zero is not finished. Play waits until every setup question has an answer; "you decide" is an answer.
_Avoid_: draft campaign, pending

**Quest**:
Something the story is driving toward: a goal, its stakes, who gave it, its steps and, in the end, its outcome.
_Avoid_: mission, objective, task, thread

**Main quest**:
The campaign's purpose: exactly one is open at a time, set during session zero.
_Avoid_: main story, plot

**Side quest**:
An optional quest the party may take up or leave.

**Secret quest**:
A quest hidden from the player's view until a character learns of it.
_Avoid_: hidden quest

**Personal quest**:
A quest that belongs to one character.
_Avoid_: character arc

**Step**:
One stage on the way to a quest's goal, done or not yet done.
_Avoid_: objective, milestone

**Outcome**:
How a quest ended: done, failed or abandoned. A thread ends with an outcome too, in a sentence.
_Avoid_: result, resolution

**Thread**:
An open question, a promise or a piece of foreshadowing in the story that is not a quest: something the story may pick up later. It stays open until the story settles it.
_Avoid_: plot hook, subplot, loose end

**Clue**:
Something the party may find that is evidence of something else: a thread, a quest, a person or a fact. A clue counts for the party once one of them finds it.
_Avoid_: hint, lead

**Play session**:
One sitting of play, numbered from 1, from its start to its end. Session zero comes before them and is not one.
_Avoid_: episode, chapter

**Recap**:
What happened in a play session, told for the player in the agent's words, with nothing only the GM knows.
_Avoid_: summary, log

**Brief**:
The short account of the campaign the agent reads at the start of a session instead of the whole campaign: the limits, where things stand now and what happened lately.
_Avoid_: summary, context dump

**Sight**:
What one viewer (the party, or one party character) perceived of one event, in that viewer's terms: who and what they saw, named as they know them, and nothing only the GM knows. Every player view is built from its viewer's sights.
_Avoid_: record (that is `bardo record`), perception, observation

**Sight log**:
A viewer's sights, event by event: everything that viewer has perceived of the campaign, from which its beliefs follow.
_Avoid_: player log, view log

**Misconception**:
Something a character believes that the truth says otherwise. Only the GM sees which beliefs are misconceptions.
_Avoid_: lie, false claim

## Modules

**Core**:
The part of Bardo every campaign has: session zero, rules and dice, secrets and knowledge, the log, undo and check, the clock, quests, and characters, NPCs, places and things.
_Avoid_: base game, kernel

**Module**:
An optional part of Bardo that a campaign switches on when its game needs it, such as the economy, encounters or combat. Switching a module off hides it and keeps its files.
_Avoid_: system, plugin, feature, add-on

**Game**:
The tabletop RPG a campaign plays and its rules, published or homebrew.
_Avoid_: system (in the sense of a rules system), ruleset

## People

**Profile**:
How the GM plays a person or a faction: their personality, motive, goal, fear and voice, or a faction's goal, resources and methods. It is the GM's, not something the party knows; a player character's profile is the player's own notes.
_Avoid_: personality sheet, character card

**Bond**:
How one person or faction feels about another, or about the whole party, with a short note. A bond runs one way: how Wren feels about Ide may differ from how Ide feels about Wren.
_Avoid_: relationship score, disposition

**Attitude**:
Where a bond stands on its fixed scale: hostile, unfriendly, wary, neutral, friendly, loyal or devoted.
_Avoid_: mood, opinion

**Faction**:
A group in the world that acts as one: a guild, a cult, a noble house, a crown. A faction is the world's and stands nowhere; it is not a side in a fight.
_Avoid_: side, team, party

**Member**:
A person who belongs to a faction, with a rank or without. A secret member is a spy: the party takes them for someone who belongs to no one until it learns otherwise.
_Avoid_: agent, affiliate

**Reputation**:
What a faction thinks of a character or of the whole party: its bond toward them. Word of it gets around.
_Avoid_: standing, fame, renown

**Progress clock**:
A count of segments, from 2 to 12, toward something that will happen when it is full, such as a ritual or a rival's plan. It fills by hand, or by itself as time passes; a GM clock is the GM's alone.
_Avoid_: timer, countdown (a countdown is one use of a clock), tracker

## Safety

**Line**:
Something that never appears in the story, in any form, whatever the rules or the dice say.
_Avoid_: hard limit, ban

**Veil**:
Something that may happen in the story but only off-screen: it can be mentioned, never shown.
_Avoid_: soft limit, fade

**Pause**:
A stop anyone at the table may call at any moment, without saying why. Nothing moves on until the table chooses to go on, after rewinding, skipping past it or adding a limit.
_Avoid_: X-card (one way to call it), break

## Play

**Player**:
A real person at the table. A player plays one or more characters; the agent is never a player. A player's name belongs to the table, never to the story.
_Avoid_: user, PC

**Spotlight**:
How much of a play session each player's characters have had: what they did that the party saw. The quiet player should get the next moment.
_Avoid_: screen time, turn

**Handout**:
Something given to one player alone, such as a letter, a map or a secret: only that player's characters learn what it says; everyone else sees only that it was given.
_Avoid_: note, private message

**Experience**:
What a character earns by playing, counted by the campaign's rules, until it is enough for the next level.
_Avoid_: XP points, score

**Advancement**:
A character growing to the next level once their experience reaches it, gaining what the campaign's rules give for that level.
_Avoid_: level-up, promotion

**Effect**:
What an outcome of a check does, as the rule states it: a change to a counter, a condition and how long it lasts, or a cost.
_Avoid_: consequence, result

**Modifier**:
A number added to a check's total for something in the situation, such as high ground, within the range its rule allows and always with a stated reason.
_Avoid_: bonus, penalty, situational bonus

**Duration**:
How long a condition lasts before it ends by itself: a number of rounds of a fight, or a span of time on the clock.
_Avoid_: timer, expiry

**Side**:
The combatants of a fight who stand together against the others.
_Avoid_: team, faction (a faction is the world's, not the fight's)

**Defeat**:
A combatant taken out of a fight because a counter of theirs reached the threshold the campaign set, such as hit points at 0.
_Avoid_: death, knockout, KO

**Table**:
A list of entries the dice pick from, such as encounters, rumours or loot, kept in the campaign.
_Avoid_: random list, generator

**Encounter table**:
A table with conditions: the terrain, kind of place, region, time of day, season and weather it fits, and the chance of an encounter at each check.
_Avoid_: random encounter list, wandering monster table

**Encounter check**:
A roll of the dice, the GM's alone, at the end of each leg of a journey and every few hours of passing time, that may find an encounter on the table that fits. What it finds is the GM's to narrate or drop.
_Avoid_: encounter trigger, wandering monster roll

**Downtime**:
Days or weeks the story passes over while characters train, craft, study or rest: one step in which the clock runs and an activity's check is rolled each period.
_Avoid_: rest, montage, between-adventures phase

**Activity**:
What characters do in downtime, as a rule file states it: the check rolled each day or week, what each period costs, and what each outcome does.
_Avoid_: downtime action, project

**Puzzle**:
A riddle, a lock or a cipher the party must solve, with a solution only the GM sees, hints given in order and every answer the players try.
_Avoid_: riddle (one kind of puzzle), challenge

**Oracle**:
A yes-or-no question put to the dice at chosen odds when nobody at the table knows the answer; it answers yes, no, or either with an "and" or a "but".
_Avoid_: fate roll, GM emulator

## Things

**Container**:
A thing that holds other things, up to its capacity: a backpack, a chest, a pouch. While it is closed, only whoever carries it sees what is inside.
_Avoid_: bag, inventory, slot

**Equipped**:
Worn, or held ready for use, by the one who carries it, perhaps in a slot the game's rules name (a hand, the body).
_Avoid_: wielded, active, in use

**Value**:
What a thing is worth, in the campaign's base currency, as far as anyone knows.
_Avoid_: price (a price is what a market asks), cost

**Rarity**:
How hard a thing is to come by, on one fixed scale: common, uncommon, rare, very rare, legendary.
_Avoid_: tier, quality, grade

**Durability**:
How much wear a thing can take before it breaks, out of its most. A thing with none left is broken.
_Avoid_: hit points, condition (a condition is something else), health

## Exploration

**Exit**:
A way from one place to another, with how long it takes on foot in fair weather, and what kind of way it is (a road, a trail, a river) and what it crosses (a ford, a bridge, a ferry, a pass).
_Avoid_: link, edge, path (a trail is one kind of exit)

**Hidden way**:
An exit no character knows of until one of them discovers it, such as a secret door.
_Avoid_: secret exit, invisible exit

**Secret place**:
A place no character knows of until one of them discovers it; every way to it is hidden too.
_Avoid_: hidden room, unknown location

**Discovery**:
A character finding a hidden way or a secret place. Everyone there comes to know it, and can tell others.
_Avoid_: reveal (a reveal tells everyone), unlock

**Route**:
The ways a journey would take from one place to another, leg by leg, with how long each would take.
_Avoid_: path, itinerary

**Leg**:
One exit travelled on a journey, from the place it leaves to the place it reaches.
_Avoid_: step, segment

**Supplies**:
What the party carries to live on while travelling, such as rations or water, spent for each day on the road.
_Avoid_: inventory, food (one kind of supply)

**Map**:
The places a character or the party knows and the ways between them they have seen, with how long each takes.
_Avoid_: atlas, world map (the GM's whole map is the world's)

## Economy

**Currency**:
A kind of money in the world, made of coins of fixed value against each other, used by one or more regions or peoples.
_Avoid_: money type, denomination (a coin is one denomination of a currency)

**Coin**:
One unit of a currency with a fixed value in that currency's smallest coin.
_Avoid_: denomination, piece

**Exchange rate**:
How much of one currency's money is worth how much of another's. It can change as the world does.
_Avoid_: conversion, price

**Purse**:
The money a character or NPC holds, by currency.
_Avoid_: wallet, gold, wealth

**Market**:
Where a settlement buys and sells goods, at prices that follow what it produces and needs, the season and the news.
_Avoid_: shop, store, vendor

## Time

**Consequence**:
Something the world will do at a set time on the clock, witnessed by whoever stands where it happens then; the GM's own ones nobody witnesses.
_Avoid_: event (an event is any change Bardo records), trigger

**Recurring consequence**:
A consequence that happens again every so often, until a date or a number of times, each time as if it were scheduled on its own.
_Avoid_: repeat event, cron

**Long jump**:
Time passing by weeks or years in one step: one event, in which everything due on the way happens in order, and which one undo takes back.
_Avoid_: time skip, fast-forward

## Scale

**Entity index**:
Bardo's own note of what each character, place and thing file held when it last read it, so a command reads again only the files that changed. The files are the truth; the index is rebuilt from them whenever it is missing or wrong.
_Avoid_: cache, database

## Simulation

**Tick**:
One step of the world moving on its own, run by Bardo for each day that passes in the game.
_Avoid_: turn, update, cycle

**Result**:
One thing the world did in a tick, such as a faction's clock moving, an NPC going a leg toward their goal, a shortage at a market or a rumour starting. It is the GM's until the party sees or hears of it, and the GM may overrule it with a stated reason.
_Avoid_: outcome (a quest's or a thread's end), event (any change Bardo records), effect (what a check does)

**Personal clock**:
An NPC's progress clock toward their goal, which the world ticks as days pass, perhaps with a place the goal takes them to. It is the GM's alone.
_Avoid_: NPC quest, agenda

**Rumour**:
News of something the world did, spreading from where it started to the places next to it, a place a day or so, until it fades. Whoever is where it arrives hears it, as a rumour.
_Avoid_: gossip, news feed

**Stock**:
How much of a good a market has, against its usual; its prices follow it, and it comes back toward the usual as days pass.
_Avoid_: inventory (a character's things), supply (the party's supplies)

**Chronicle**:
The world's own record of the notable things it did, a line each with its date, kept for the GM in the campaign's files.
_Avoid_: history (the world's generated past, by era), log (Bardo's record of every event)

**Overrule**:
The GM taking back one thing the world did, with a stated reason that Bardo logs, as one event that undo can take back too.
_Avoid_: veto, retcon
