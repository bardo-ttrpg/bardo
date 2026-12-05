// Invariants the review of m5 no-comments found unpinned: the bookkeeping exemption, an exit to a
// deleted place, the latest protection of a removed entity, and the scene sheet's secret handling.
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { HIDDEN, makeLens, type Protected } from "../src/views/lens.ts";
import type { Entity } from "../src/world.ts";
import { sceneAs } from "./helpers.ts";

const entity = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error("no header");
  return { path: `${header.kind}s/${header.id}.md`, header, body };
};
const world = (...texts: string[]) =>
  new Map(
    texts.map((t) => {
      const e = entity(t);
      return [e.header.id, e] as const;
    }),
  );
const config = { ...defaultConfig("T"), party: ["wren"] };

describe("bookkeeping mode leaves only a NUMBER inside an id, date or time alone", () => {
  const rook = entity(
    '---\nbardo: npc\nid: rook\nname: "Rook"\nshown_as: "grey"\nat: inn\nsecret:\n  true_name: "Malachar"\n  hour: 12\n---\n',
  );
  const lens = makeLens(
    { kind: "party" },
    { config, entities: new Map([["rook", rook]]), claims: [] },
  );
  const bk = (text: string) => lens.redact(text, { bookkeeping: true });

  it("a hidden name or secret word glued to x-, ev- or -x is still hidden", () => {
    expect(bk("met x-Rook today")).toBe("met x-grey today");
    expect(bk("the ev-Malachar sign")).toBe(`the ev-${HIDDEN} sign`);
    expect(bk("Rook-1 and Malachar-ev")).not.toMatch(/Rook|Malachar/);
    expect(bk("ev-Malachar:12")).not.toContain("Malachar");
  });
  it("a secret number inside an id, a date or a time is left alone", () => {
    expect(bk("ev-12")).toBe("ev-12");
    expect(bk("r-12 and 2026-11-12")).toBe("r-12 and 2026-11-12");
    expect(bk("at 00:12")).toBe("at 00:12");
    expect(bk("at 12:30")).toBe("at 12:30");
    expect(bk("12-ab")).toBe("12-ab");
  });
  // a secret number is never searched for, in bookkeeping or prose (issue #67)
  it("the same number standing alone, or in campaign prose, is shown too", () => {
    expect(bk("12 coins")).toBe("12 coins");
    expect(lens.redact("ev-12")).toBe("ev-12");
    expect(lens.redact("at 12:30")).toBe("at 12:30");
  });
});

describe("an exit to a place that is gone is named as the view may name it", () => {
  const wren = '---\nbardo: character\nid: wren\nname: "Wren"\nat: hall\n---\n';
  const hall = (exits: string) =>
    `---\nbardo: place\nid: hall\nname: "Hall"\nexits:\n${exits}---\n`;
  const vault: Protected = {
    id: "vault",
    names: ["Old Vault"],
    shownAs: "a locked door",
    secrets: [],
  };
  const exitsOf = (retired: Protected[], exits: string) =>
    sceneAs(
      {
        config,
        entities: world(wren, hall(exits)),
        claims: [],
        retired,
      },
      { kind: "party" },
    ).scenes[0]?.exits;

  it("a protection recorded for it names it by its shown_as, with no id", () => {
    expect(exitsOf([vault], "  - vault: 5\n")).toEqual([
      { name: "a locked door", kind: "place", minutes: 5 },
    ]);
  });
  it("with no protection it is named by its id", () => {
    expect(exitsOf([], "  - cellar: 3\n")).toEqual([
      { id: "cellar", name: "cellar", kind: "place", minutes: 3 },
    ]);
  });
});

describe("a removed entity is hidden under its latest name protection", () => {
  const older: Protected = {
    id: "ghost",
    names: ["Old Name"],
    shownAs: "a figure",
    secrets: [],
  };
  const newer: Protected = {
    id: "ghost",
    names: ["New Name"],
    shownAs: "a cloaked one",
    secrets: [],
  };
  const lens = makeLens(
    { kind: "party" },
    {
      config,
      entities: world('---\nbardo: character\nid: wren\nname: "Wren"\n---\n'),
      claims: [],
      retired: [older, newer],
    },
  );
  it("display shows the newest shown_as, never the oldest", () => {
    expect(lens.display("ghost")).toEqual({ name: "a cloaked one" });
  });
  it("it is not known until its latest name is learned", () => {
    expect(lens.knows("ghost")).toBe(false);
  });
});

describe("the --as sheet hides what the character keeps secret", () => {
  const as = (wren: string, other = "") =>
    sceneAs(
      {
        config,
        entities: world(wren, ...(other ? [other] : [])),
        claims: [],
      },
      { kind: "character", id: "wren" },
    ).sheet;

  it("leaves out every fact or counter key the character keeps under secret, whatever its value", () => {
    const sheet = as(
      '---\nbardo: character\nid: wren\nname: "Wren"\nfacts:\n  mood: "wary"\n  vow: "none"\ncounters:\n  hp: 5\n  doom: 9\nsecret:\n  vow: "revenge"\n  doom: 9\n---\n',
    );
    expect(sheet?.facts).toEqual({ mood: "wary" });
    expect(sheet?.counters).toEqual({ hp: 5 });
  });
  // the party's own number stays theirs: hiding it gave the other entity's secret away (issue #67)
  it("a counter equal to another entity's secret number shows as it is", () => {
    const sheet = as(
      '---\nbardo: character\nid: wren\nname: "Wren"\ncounters:\n  gold: 4321\n  hp: 5\n---\n',
      '---\nbardo: npc\nid: stranger\nname: "Turn"\nshown_as: "a stranger"\nsecret:\n  debt: 4321\n---\n',
    );
    expect(sheet?.counters).toEqual({ gold: 4321, hp: 5 });
  });
  // a 1-letter secret is still hidden whole; a 1-digit number is a number, never hidden by value
  it("a value equal to a 1-letter secret is hidden whole; one equal to a 1-digit secret shows", () => {
    const sheet = as(
      '---\nbardo: character\nid: wren\nname: "Wren"\ncounters:\n  luck: 7\n  hp: 5\nfacts:\n  mark: "x"\n---\n',
      '---\nbardo: npc\nid: stranger\nname: "Turn"\nshown_as: "a stranger"\nsecret:\n  digit: 7\n  letter: "x"\n---\n',
    );
    expect(sheet?.counters).toEqual({ luck: 7, hp: 5 });
    expect(sheet?.facts).toEqual({ mark: HIDDEN });
  });
});
