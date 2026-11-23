# Rules may state their effects

Bardo used to track the numbers and never decide what a hit does: the agent read each outcome and applied damage, conditions and costs by hand, and agents forget, misread or soften them. Now an approved rule may also state the **effect** of each outcome: a change to a counter (which may roll its own dice, such as `hp -1d8`), a condition and how long it lasts (rounds of a fight or time on the clock), or a cost. When a check with effects is rolled, Bardo applies them to the named target and logs them with the roll, so undo takes them back and nobody re-rolls damage quietly. A rule without effects works as before. Effects are part of the rule, so the player approves them with it, and changing them needs approval again.

## Considered options

- **Keep effects with the agent.** Rejected: combat, downtime and the simulated world all need outcomes applied the same way every time, and the agent cannot be relied on for that.
- **Built-in mechanics for known games (such as d20 damage).** Rejected: Bardo is game-agnostic and must not carry any rulebook's text or system.
- **Effects in a separate file from the rule.** Rejected: the player's approval must cover the whole rule, including what it does.

## Consequences

- Conditions can expire: at the end of a number of rounds in a fight, or when the clock passes a time.
- The agent still chooses when a check applies and who the target is; Bardo applies what the rule says.
