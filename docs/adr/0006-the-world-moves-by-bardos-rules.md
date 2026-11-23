# The world moves by Bardo's rules

Bardo's world used to be generated once and then frozen: weather, prices and news came from the seed and the date, and nothing happened unless the party was there. Now the world moves on its own. For each day that passes in the game, Bardo runs a **tick**: factions advance their plans, NPCs pursue their goals, prices react to what was bought, sold and lost, exchange rates drift, rumours travel along the roads and history keeps being written. Bardo decides these by rules and dice, not the agent, because Bardo calls no AI and must be consistent across agents and sessions. What happens becomes GM-only events; the agent narrates them when the party sees or hears of them, and may overrule one with a stated reason, which is logged.

The world stays in plain files at the scale of a region or a small kingdom (about ten thousand characters, places and things), with an index so commands stay fast.

## Considered options

- **The agent decides what the world does each day.** Rejected: it would be inconsistent between agents and sessions, and costly in the agent's effort.
- **A database for a larger world.** Rejected for now: the campaign would stop being readable files; plain files at region scale come first.
- **No simulation, only generation.** Rejected: the owner wants a world that lives without the party.

## Consequences

- A tick is deterministic from the campaign's seed and its log, so the same history gives the same world.
- A long jump in time is one event: one undo takes back everything the world did during it.
- Simulation is a module; a campaign without it keeps today's frozen world.
