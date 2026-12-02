# Player views come from sights

Every player view used to start from the GM's full event and hide what it must: history, `--as`, search, the brief, the session draft, replies, undo lines, the re-roll mark, fight counts and stall counts each did their own hiding, in about a dozen places. M10 took fifteen review rounds, and each found a new leak, because a new field or a new view could slip past one of them, and each patch added code where the next leak could hide.

Now, when an event is decided, one function in core (`perceive`) works out what each viewer perceived of it, in that viewer's terms: its **sights**. They are stored with the event. The player views are built from their viewer's sights (and the campaign's public settings: the clock, the modules, the calendar), and the code that builds them (`packages/core/src/playerView/`) cannot import events, the store, entity files or GM modules; a test enforces that. Where a view is a pure function of sights, noninterference holds by construction: two runs that give a viewer the same sights give it the same views. "The boundary today", below, says which views are, and which are guarded by the twin properties instead. The rules for what a viewer perceives are in `docs/perception.md`.

## Considered options

- **Keep hiding in each view, with more tests.** Rejected: fifteen rounds showed that tests find leaks one at a time and never close the class.
- **One shared filter over the GM's event, applied by every view.** Rejected: views still read the event, so a new field reaches them unless the filter knows of it; the default is a leak.
- **Compute sights on read, never store them.** Rejected for new events: the world before and after the event is at hand only when it is decided, and computing on read means every view must reach GM data again. Old events, which stored none, get theirs on read from what they recorded (`legacySights`), with the safest reading.
- **A sight log in its own file.** Rejected: kept on the event's own line, sights go through the same commit, journal and undo, and an event and its sights can never disagree.

## Consequences

- Each new event line carries `sights`: one per viewer (the party, and each party character) who perceived anything of it. A sight never holds GM free text or a GM-only value. The entities Bardo names in it are ids (name tokens), and so is every name the viewer had not learned at the event inside the text it keeps (a roll's `about <name>`, a fight's start line, campaign text): a sight holds no hidden name. Secret values in that text are still hidden when the view is read.
- Names are resolved when a view is read, so learning a name later changes how a line reads, never whether it names someone. So two viewers' sights may differ in an id behind a shown-as the viewer cannot tell apart; the direct noninterference property compares sights as each viewer reads them.
- A line reads as it was written: a later undo of an earlier event does not reword it.
- Undo is an event with its own sights, built from the sights of the event it undid.
- A token that stands for a hidden name written in text carries a 16-hex stamp of that name (as knowledge claims do), and a sight that taught a name holds that name's stamp. It is not the name, and `events.jsonl` is the GM's side, which already holds every hidden name in full, so the stamp reveals nothing new.
- A viewer's beliefs are folds over its sights: re-roll keys, places visited, people met, counters, conditions (each sight carries the condition news its viewer had: changes witnessed, meetings, what it was told), stall counts and fight counts. Open facts and names learned are still read from the change history and the knowledge store; properties prove their folds over sights (`facts`, `learned`, `forgets`) equal.
- The present is no event: what a viewer perceives now (where its characters stand, the place, its exits, the people and things there, its sheet, the running fight) is a sight of the present, worked out by `perceive` when a view is read and never stored. Scene, the sheets and the fight view render it with the beliefs folded from the sight log.
- Logs written before this change are never rewritten.

## The boundary today

**Pure functions of sights** (`playerView/`, behind the import rule), from the viewer's sight log, the sight of the present (below) and a namer:

- history: its events, `--rolls`, `--json`, the undone marks and the REROLL warnings;
- the player's session draft; the recap's leak check's party texts;
- search's history matches and the entities a view knows from what it saw (scene, the sheets, search);
- the brief's "Since the session began" and its "Now" (where the view's characters stand, their counters and conditions, the people there);
- undo's reply and refusals; check's stall counts and REROLL warnings; the re-roll probes of the roll, table and oracle replies;
- the beliefs folded from sights: re-roll keys, counters, conditions (and the condition reply's `Conditions:` list), stall counts; facts and names are proven equal to their folds, not read from them;
- scene, `scene --as`, the sheet, `bardo fight` and the brief's fight, which render the sight of the present with the folds;
- which of an event's replies is full and which is the unseen reply, the witnesses and giver a full one names, and the firings it lists.

**Built from the present** (`perceivePresent`, `perceiveFight` and, from M14, `perceiveMap` in `sight/perceive.ts`): the sight of the present is worked out from the whole world when a view is read. The map's text and picture (`playerView/map.ts`) render it. What it keeps is guarded by the twin properties and the differential test, not by the import rule.

**Gated, not built**: the full reply of a change the party perceived (`give`, `set`, `record`, `tell`, `distrust`, `learn`, `counter`, `condition`, the fight commands, `time advance`, `move`, `travel`, `roll`, `table roll`) is the GM's plan output, shown through the party's lens once its stored sight says the party read the event's own line, with its witnesses, giver and firings filtered by that sight. The twin properties compare those replies; the import rule cannot. At runtime the namer a player view gets is the whole lens, which a cast could reach past.

`--gm` views and `--gm-reply` replies are the GM's and outside the boundary.

Still open: building the full replies above from the party's sights instead of gating them; giving the sight of the present a narrower input than the whole world; giving a player view a namer that holds only what it needs instead of the whole lens; and folding facts and names from sights instead of proving them equal to their folds.
