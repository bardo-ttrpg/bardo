# Play waits for session zero

Agents start a game from whatever the player happened to say first, guess the rest and only learn the player's wishes when they get it wrong. Tabletop groups solve this with a "session zero": before the first game they agree on the game, the setting, the tone, the limits, the party and how the story begins. Bardo now holds that conversation for the agent. A new campaign starts in **setup**: `bardo setup` hands the agent one question at a time with a suggested answer, the agent asks the player, and records the answer. Until every question has an answer, Bardo refuses the commands that play (rolls, moves, records, time), so the agent cannot skip ahead. "You decide" is a valid answer and is recorded as the player's choice. The answers stay in the campaign and every session's agent reads them.

The questions, in order: the game and its rules; setting and genre; the modules the game needs (ADR 0004); tone; limits (lines that never appear, veils that stay off-screen); the party; character creation; difficulty and danger; dice visibility; length and the campaign's goal; narration style; the opening scene. The agent may add questions of its own.

## Considered options

- **Guide-only (the guide tells the agent to ask).** Rejected: agents skip instructions they find inconvenient, and the owner wants the questions asked every time.
- **A form the player fills in before starting the agent.** Rejected: the player talks to the agent, not to Bardo; the agent must hear the answers and can explain each question.
- **Ask everything at once.** Rejected: one question at a time, each with a suggested answer, gets better answers and lets each answer shape the next.

## Consequences

- Campaigns made before this change count as set up and keep playing; their agent can run `bardo setup` later.
- Building the world (`bardo add`, `bardo world`, `bardo name`) stays allowed during setup, so the world can grow from the answers.
- The campaign's main quest comes from the length-and-goal answer, so play cannot start without a purpose (see ADR 0003).
