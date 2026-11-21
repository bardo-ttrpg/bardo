# Names come from the campaign's peoples, by place, status and family

Playtests showed agents naming NPCs from a few habits of their own (Garrick, Brant and Dunmore again and again; the same two player characters in every run), while Bardo's own syllable generator only ever ran inside `world seed`. So `bardo name` suggests names: the agent asks for a few, picks one and registers it with `bardo add` as before. A name is shaped by the **people** it comes from (its sound), the **place** (whose people it takes when none is given), the **status** (which name form: a house and title for a noble, a trade or a place byname for a commoner) and the **family** (a shared family name, or the parent's name where the people names children after them). The peoples, their sounds and their name forms live in the campaign's world pack, so a campaign of any genre adapts them, and a pack without peoples still names from its old syllables.

## Considered options

- **Names by appearance (skin colour, looks).** Rejected: in life and in fiction a name follows language, culture, family and standing, never appearance, and tying the two would build stereotypes into Bardo. A fantasy "race" is modelled as a people, with its own culture and sound.
- **Let the agent keep inventing names.** Rejected: the playtests show it repeats itself and ignores the setting's sound.
- **Record each suggestion as an event.** Rejected: a suggestion changes nothing in the campaign. `bardo name` only reads; the name becomes campaign state when `bardo add` records it, hidden behind `shown_as` like any other.

## Consequences

- `world seed` keeps its own generator unchanged, so a world already seeded, or seeded again with the same seed, keeps the same names.
- A suggestion is drawn with Bardo's random source and is not repeatable; it never offers a name the campaign already uses.
- `bardo name` needs `--gm`, like `scene --gm`: the player can see what commands print, and the candidates for a hidden NPC's name must not reach them.
