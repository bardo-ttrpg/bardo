# Modules are chosen in session zero

Bardo is growing parts that only some games need: an economy, encounters, combat effects, exploration, downtime, languages, factions and a simulated world. Switching all of them on for every campaign would bury a light story game under commands and guide text it never uses. So Bardo has a small **core** that every campaign has (session zero, rules and dice, secrets and knowledge, the log, undo and check, the clock, quests, and characters, NPCs, places and things) and **modules** that a campaign switches on. Session zero asks which modules the game needs: Bardo lists each one with what it is good for, the agent suggests a set from the game and its rulebook, and the player confirms. "You decide" lets the agent choose and say what it chose. The campaign's guide covers only the core and the modules that are on.

## Considered options

- **Everything always on, with a guide that shortens itself.** Rejected: unused commands still confuse agents, and nothing stops them being used by mistake.
- **Bardo picks the modules from the player's answer.** Rejected: Bardo calls no AI and cannot read a free-text answer about the game; the agent can.
- **Everything optional, even quests and secrets.** Rejected: the core is what makes Bardo a referee and a memory; a campaign without it is not a Bardo campaign.
- **Modules fixed after session zero.** Rejected: stories change; a party that opens a shop needs the economy then, not at the start.

## Consequences

- A module can be switched on at any time. Switching one off hides its commands and its guide section but keeps its files, so switching it back on restores everything. Both are events, so `bardo undo` covers them.
- A command of a module that is off refuses with an error that says how to switch it on.
- Campaigns made before modules keep switched on everything they have today, so nothing they use stops working.
- The campaign format gets a version, and Bardo upgrades older campaigns itself.
