# Quests give the story a purpose

Bardo kept the story consistent (what happened, who knows what, what the world will do) but not purposeful: the agent invented goals from moment to moment, dropped threads and could not answer "what are we doing?". Bardo now keeps **quests**. A quest has a goal, its stakes, who gave it, ordered steps and an outcome; clues and scheduled events can belong to it. There are four kinds: the **main** quest (exactly one open at a time, the campaign's purpose, set during session zero), **side** quests, **secret** quests (hidden from player views until a character learns of them, like any other secret) and **personal** quests (tied to one character). Quests end as done, failed or abandoned, never by being forgotten. Every change is an event, so `bardo undo` covers quests.

To keep the agent on track, scenes show the open quests the viewer knows, `bardo quest list` answers the player's "what are we doing?" without spoilers, and `bardo check` warns about a quest with no next step, one that has not moved for a long stretch of play, and a deadline about to pass.

## Considered options

- **Leave purpose to the agent and the guide.** Rejected: playtests and the owner's own games show agents losing threads; the record must hold them.
- **One flat list of goals.** Rejected: main, side, secret and personal quests behave differently (one is required, one is hidden, one belongs to a character).
- **Quests as plain facts on entities.** Rejected: steps, outcomes, deadlines and secrecy need their own shape and their own checks.

## Consequences

- A secret quest uses the same knowledge rules as other secrets: only the characters who learned of it see it.
- A deadline is a scheduled world event, so it fires on the clock like any other, and its consequence happens whether or not the party arrives.
- Campaigns made before this change have no quests; `bardo check` suggests adding a main quest rather than refusing play.
