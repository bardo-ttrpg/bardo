// What a player view of history shows, kind by kind (the old header of commands/history.ts),
// and what a roll's total gives away (m5 no-comments).
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { eventContext, eventFor } from "../src/commands/history.ts";
import { historyView } from "../src/commands/historyView.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import type { DiceLine, EventLine } from "../src/log/events.ts";
import { HIDDEN, makeLens, type ViewSpec } from "../src/views/lens.ts";
import type { Entity } from "../src/world.ts";

const entity = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error("no header");
  return { path: `x/${header.id}.md`, header, body };
};
const entities = (wren: string) =>
  new Map(
    [
      '---\nbardo: place\nid: inn\nname: "Inn"\n---\n',
      wren,
      '---\nbardo: character\nid: tamsin\nname: "Tamsin"\nat: inn\n---\n',
      '---\nbardo: npc\nid: hollis\nname: "Hollis"\nat: inn\n---\n',
    ].map((t) => {
      const e = entity(t);
      return [e.header.id, e] as const;
    }),
  );
const PLAIN_WREN =
  '---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\n---\n';
const config = { ...defaultConfig("T"), party: ["wren", "tamsin"] };
const lens = (spec: ViewSpec, wren = PLAIN_WREN) =>
  makeLens(spec, { config, entities: entities(wren), claims: [] });

const ev = (
  seq: number,
  command: string,
  data: Record<string, unknown>,
  extra: Partial<EventLine> = {},
): EventLine => ({
  v: 1,
  seq,
  id: `ev-${seq}`,
  ts: "",
  minute: 0,
  command,
  summary: `SUMMARY ${command} ${seq}`,
  data,
  files: [],
  rolls: [],
  undoes: null,
  undoable: true,
  ...extra,
});
const party = lens({ kind: "party" });
const seen = (e: EventLine, l = party, all: EventLine[] = [e]) =>
  eventFor(l, e, eventContext(all, []));

describe("a player view of history, by kind of event", () => {
  it("init is always shown", () => {
    expect(seen(ev(1, "init", {}))).toBe("SUMMARY init 1");
  });
  it("add, accept, repair and the other bookkeeping are never shown, even with witnesses", () => {
    for (const command of ["add", "accept", "repair", "world", "check"])
      expect(seen(ev(2, command, { witnesses: ["wren"], who: "wren" }))).toBe(
        null,
      );
  });
  it("a roll shows when a viewer rolled it, on either side of an opposed check", () => {
    expect(seen(ev(3, "roll", { who: "wren" }))).not.toBeNull();
    expect(seen(ev(3, "roll", { who: "hollis", vs: "wren" }))).not.toBeNull();
    expect(seen(ev(3, "roll", { who: "hollis" }))).toBeNull();
    expect(seen(ev(3, "roll", { who: null }))).toBeNull();
  });
  it("rules: an approval is the player's to see, a draft is the GM's", () => {
    expect(seen(ev(4, "rules", { action: "approve" }))).not.toBeNull();
    expect(seen(ev(4, "rules", { action: "add" }))).toBeNull();
  });
  it("a record shows when a viewer witnessed it, and never without witnesses (--gm)", () => {
    const record = (witnesses: string[]) =>
      ev(5, "record", { text: "the bell rings", gm: false, witnesses });
    expect(seen(record(["wren"]))).toBe("the bell rings");
    expect(seen(record(["hollis"]))).toBeNull();
    expect(seen(record([]))).toBeNull();
  });
  it("what a learn taught shows only in the --as view of the character who learned it", () => {
    const learn = ev(6, "learn", { who: "wren" });
    // the party's view holds Wren: it sees that she learned something, never what (review
    // m10-fixes-5 P2-1)
    expect(seen(learn)).toBe("Wren learned something.");
    expect(seen(ev(6, "learn", { who: "wren", forget: "k_1" }))).toBe(
      "Wren forgot something.",
    );
    expect(seen(learn, lens({ kind: "character", id: "wren" }))).toBe(
      "SUMMARY learn 6",
    );
    expect(seen(learn, lens({ kind: "character", id: "tamsin" }))).toBeNull();
  });
  it("time passing is public; so is a public consequence's scheduling and cancelling, never a GM-only one's", () => {
    expect(seen(ev(7, "time", { action: "advance" }))).not.toBeNull();
    for (const action of ["schedule", "cancel"]) {
      expect(seen(ev(7, "time", { action, gm: false }))).toBe("SUMMARY time 7");
      expect(seen(ev(7, "time", { action, gm: true }))).toBeNull();
      // an event that does not say fails closed
      expect(seen(ev(7, "time", { action }))).toBeNull();
    }
  });
  it("move, travel, counter, condition and fight show when a viewer is among the witnesses", () => {
    for (const command of ["move", "travel", "counter", "condition", "fight"]) {
      expect(
        seen(ev(8, command, { witnesses: ["tamsin"] })),
        command,
      ).not.toBeNull();
      expect(
        seen(ev(8, command, { witnesses: ["hollis"] })),
        command,
      ).toBeNull();
      expect(seen(ev(8, command, {})), command).toBeNull();
    }
  });
  it("a move or a journey shows to those who saw it set out or arrive, as a witness line alone (review m10-fixes-6 P1-1)", () => {
    for (const command of ["move", "travel"]) {
      const watched = (sights: unknown, more: Record<string, unknown> = {}) =>
        seen(
          ev(8, command, {
            movers: ["hollis"],
            from: { hollis: "cellar" },
            to: "crypt",
            legs: [{ from: "cellar", to: "crypt" }],
            reason: "the cult calls",
            witnesses: ["hollis"],
            sights,
            ...more,
          }),
        );
      expect(
        watched([{ by: ["tamsin"], movers: ["hollis"], leaves: true }]),
        command,
      ).toBe("Hollis leaves.");
      expect(
        watched([{ by: ["wren", "mira"], movers: ["hollis"], leaves: false }]),
        command,
      ).toBe("Hollis arrives.");
      expect(
        watched(
          [{ by: ["wren"], movers: ["hollis", "tamsin"], leaves: false }],
          { movers: ["hollis", "tamsin"], witnesses: ["hollis", "tamsin"] },
        ),
        command,
      ).toBe(`SUMMARY ${command} 8`);
      expect(
        watched([{ by: ["mira"], movers: ["hollis"], leaves: true }]),
        command,
      ).toBeNull();
      // a move logged before Bardo recorded what anyone saw of it shows to no one but its movers
      expect(watched(undefined, { watchers: ["tamsin"] }), command).toBeNull();
    }
  });
  it("a counter of someone else shows to those there only as a defeat, never its change or reason (review m10-fixes-6 P1-2)", () => {
    const counter = (data: Record<string, unknown>) =>
      seen(
        ev(8, "counter", {
          id: "hollis",
          name: "hp",
          witnesses: ["hollis"],
          present: ["hollis", "wren"],
          ...data,
        }),
      );
    expect(counter({ before: 6, after: 3, reason: "cut" })).toBeNull();
    expect(counter({ before: 3, after: 5, set: true })).toBeNull();
    expect(counter({ before: 3, after: 5, secret: true })).toBeNull();
    expect(
      counter({ before: 1, after: 0, defeated: true, reason: "cut" }),
    ).toBe("Hollis is defeated and out of the fight");
    expect(
      counter({
        before: 1,
        after: 0,
        defeated: true,
        present: ["hollis", "mira"],
      }),
    ).toBeNull();
  });
  it("an undo shows with the shown summary of the event it undid, and only then", () => {
    const shown = ev(9, "roll", { who: "wren" });
    const hidden = ev(10, "add", {});
    const undoShown = ev(11, "undo", {}, { undoes: 9, undoable: false });
    const undoHidden = ev(12, "undo", {}, { undoes: 10, undoable: false });
    const all = [shown, hidden, undoShown, undoHidden];
    expect(seen(undoShown, party, all)).toBe("Undid event 9: SUMMARY roll 9");
    expect(seen(undoHidden, party, all)).toBeNull();
  });
});

describe("consequences that fired in an event", () => {
  const fired = (gm: boolean, witnesses: string[]) => ({
    id: "c1",
    text: "the bell rings",
    gm,
    witnesses,
  });
  it("show to their witnesses even when the event itself is the GM's bookkeeping", () => {
    const e = ev(1, "time", {
      action: "schedule",
      fired: [fired(false, ["wren"])],
    });
    expect(seen(e)).toBe("c1: the bell rings");
  });
  it("never show when GM-only, or when no viewer witnessed them", () => {
    expect(
      seen(
        ev(1, "time", { action: "advance", fired: [fired(true, ["wren"])] }),
      ),
    ).toBe("SUMMARY time 1");
    expect(
      seen(ev(1, "move", { witnesses: [], fired: [fired(false, ["hollis"])] })),
    ).toBeNull();
  });
  it("the GM view lists them all, marking the GM-only ones", () => {
    const e = ev(1, "time", { action: "advance", fired: [fired(true, [])] });
    expect(seen(e, lens({ kind: "gm" }))).toBe(
      "SUMMARY time 1 | c1 [GM]: the bell rings",
    );
  });
});

describe("a roll's total", () => {
  const roll = (
    extra: Partial<Extract<DiceLine, { type: "roll" }>> = {},
  ): DiceLine => ({
    v: 1,
    type: "roll",
    id: "r-1",
    seq: 1,
    ts: "",
    minute: 0,
    expr: "1d6+wits",
    who: "wren",
    reason: "door",
    check: null,
    terms: [{ kind: "stat", sign: 1, name: "wits", value: 4 }],
    total: 9,
    ...extra,
  });
  const totalIn = (d: DiceLine, l = party) =>
    // a roll is listed with the event it was rolled in (a player view reads its sight of it)
    (
      historyView(
        [
          ev(
            1,
            "roll",
            { roll: d.id, who: "wren", expr: "1d6+wits" },
            { rolls: [d.id] },
          ),
        ],
        [d],
        { limit: 10, rolls: true, lens: l },
      ).data as {
        rolls: { total: unknown }[];
      }
    ).rolls[0]?.total;
  const SECRET_WREN =
    '---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\nfacts:\n  wits: 12\nsecret:\n  wits: 12\n---\n';
  it("stays hidden when the roll recorded that a secret stat fed into it, whatever the entity holds now", () => {
    expect(totalIn(roll({ secretStat: true }))).toBe(HIDDEN);
  });
  it("is hidden when a stat it used is secret now, though the line recorded nothing", () => {
    expect(totalIn(roll(), lens({ kind: "party" }, SECRET_WREN))).toBe(HIDDEN);
  });
  it("is shown when no secret stat fed into it, and always to the GM", () => {
    expect(totalIn(roll({ secretStat: false }))).toBe(9);
    expect(totalIn(roll({ secretStat: true }), lens({ kind: "gm" }))).toBe(9);
  });
});
