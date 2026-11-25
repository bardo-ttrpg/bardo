# Player views come from sights

Every player view used to start from the GM's full event and hide what it must: history, `--as`, search, the brief, the session draft, replies, undo lines, the re-roll mark, fight counts and stall counts each did their own hiding, in about a dozen places. M10 took fifteen review rounds, and each found a new leak, because a new field or a new view could slip past one of them, and each patch added code where the next leak could hide.

Now, when an event is decided, one function in core (`perceive`) works out what each viewer perceived of it, in that viewer's terms: its **sights**. They are stored with the event. Every player view is a pure function of its viewer's sights (and the campaign's public settings: the clock, the modules, the calendar), and the code that builds player views cannot import events, the store, entity files or GM modules; a lint rule enforces that. Noninterference then holds by construction: two runs that give a viewer the same sights give it the same views. The rules for what a viewer perceives are in `docs/perception.md`.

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
- A viewer's beliefs are folds over its sights: re-roll keys, places visited and people met first; conditions, counters, facts, names learned and fight state as their views move onto sights.
- Logs written before this change are never rewritten.
