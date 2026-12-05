// The spoiler-safe views (owner decision 2026-11-18) and review r2 items 2, 4 and 7.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { historyView } from "../src/commands/historyView.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { type Claim, nameStamp } from "../src/knowledge/knowledge.ts";
import {
  type DiceLine,
  type EventLine,
  parseEventLine,
} from "../src/log/events.ts";
import {
  makeLens,
  type Protected,
  protectedOf,
  type ViewSpec,
} from "../src/views/lens.ts";
import type { Entity } from "../src/world.ts";
import { sceneAs } from "./helpers.ts";

const entity = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error("no header");
  return { path: `x/${header.id}.md`, header, body };
};
const entities = new Map<string, Entity>(
  [
    '---\nbardo: place\nid: inn\nname: "The Inn"\n---\nDuchess Umbra\'s cloak hangs by the door; BLUE_SENTINEL is carved above it.\n',
    '---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\n---\n',
    '---\nbardo: character\nid: tamsin\nname: "Tamsin"\nat: inn\n---\n',
    '---\nbardo: npc\nid: stranger\nname: "Duchess Umbra"\nshown_as: "a masked guest"\naliases: ["Umbra"]\nat: inn\nsecret:\n  password: "BLUE_SENTINEL"\n---\nduchess umbra whispers BLUE_SENTINEL. Umbrage is not a name.\n\n## GM only\n\nGM_ONLY_PROSE\n',
  ].map((t) => {
    const e = entity(t);
    return [e.header.id, e];
  }),
);
const config = { ...defaultConfig("T"), party: ["wren", "tamsin"] };
const nameClaim = (holder: string): Claim => ({
  id: `k_${holder}`,
  holder,
  about: { kind: "name", id: "stranger" },
  mode: "told",
  aware: true,
  state: "active",
  asserts: "The guest is Duchess Umbra.",
  source: { kind: "event", ref: "ev-1" },
  sourceRevision: 1,
  at: 1,
  secret: false,
});
// A name claim as `learn --name` writes it now: it keeps the name learned (review r5 P1).
const learnedName = (holder: string, name: string): Claim => ({
  ...nameClaim(holder),
  id: `k_${holder}_${nameStamp(name)}`,
  named: nameStamp(name),
});
const scene = (spec: ViewSpec, claims: Claim[] = []) =>
  JSON.stringify(sceneAs({ config, entities, claims }, spec));

describe("lens redaction (review r2 item 4)", () => {
  it("replaces unlearned names and secret values: whole words, any case, possessives", () => {
    const lens = makeLens({ kind: "party" }, { config, entities, claims: [] });
    // in lower case a capitalised name may be an ordinary word: hidden, never shown as its
    // disguise, which would tell whose name it is (issue #66)
    expect(lens.redact("Duchess Umbra's cloak; duchess umbra smiles.")).toBe(
      "a masked guest's cloak; [hidden] smiles.",
    );
    expect(lens.redact("Umbra waits. Umbrage stays. blue_sentinel!")).toBe(
      "a masked guest waits. Umbrage stays. [hidden]!",
    );
    const gm = makeLens({ kind: "gm" }, { config, entities, claims: [] });
    expect(gm.redact("Duchess Umbra BLUE_SENTINEL")).toBe(
      "Duchess Umbra BLUE_SENTINEL",
    );
    // a party member who learned the name shows it to the party; secrets stay hidden
    const knows = makeLens(
      { kind: "party" },
      { config, entities, claims: [nameClaim("tamsin")] },
    );
    expect(knows.redact("Duchess Umbra BLUE_SENTINEL")).toBe(
      "Duchess Umbra [hidden]",
    );
  });
  it("keeps names and secrets out of every non-GM scene, text and knowledge alike", () => {
    const knowledge: Claim = {
      ...nameClaim("wren"),
      id: "k_seen",
      about: { kind: "event", id: "ev-2" },
      asserts: "Duchess Umbra said BLUE_SENTINEL twice.",
    };
    for (const spec of [
      { kind: "party" } as const,
      { kind: "character", id: "wren" } as const,
    ]) {
      const v = scene(spec, [knowledge]);
      for (const hidden of [
        "Duchess Umbra",
        "duchess umbra",
        "BLUE_SENTINEL",
        "GM_ONLY_PROSE",
        "stranger",
      ])
        expect(v, `${spec.kind} ${hidden}`).not.toContain(hidden);
      expect(v).toContain("a masked guest");
    }
    expect(scene({ kind: "character", id: "wren" }, [knowledge])).toContain(
      "a masked guest said [hidden] twice.",
    );
    const gm = scene({ kind: "gm" });
    for (const shown of ["Duchess Umbra", "BLUE_SENTINEL", "GM_ONLY_PROSE"])
      expect(gm).toContain(shown);
    expect(JSON.parse(gm).view).toBe("gm");
    expect(JSON.parse(scene({ kind: "party" })).view).toBe("party");
  });
  it("never leaks a planted name or secret into a party view, whatever the prose (property)", () => {
    const word = fc.stringMatching(/^[a-z]{1,6}$/);
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            word,
            fc.constantFrom(
              "Duchess Umbra",
              "DUCHESS UMBRA's",
              "umbra",
              "BLUE_SENTINEL",
              "(Umbra)",
              "blue_sentinel.",
            ),
          ),
          { maxLength: 12 },
        ),
        (words) => {
          const lens = makeLens(
            { kind: "party" },
            { config, entities, claims: [] },
          );
          const out = lens.redact(words.join(" ")).toLowerCase();
          expect(out).not.toMatch(/(?<![a-z_])umbra(?![a-z_])/);
          expect(out).not.toContain("blue_sentinel");
        },
      ),
    );
  });
});

const event = (
  seq: number,
  command: string,
  summary: string,
  data: Record<string, unknown>,
  extra: Partial<EventLine> = {},
): EventLine => ({
  v: 1,
  seq,
  id: `ev-${seq}`,
  ts: "",
  minute: 0,
  command,
  summary,
  data,
  files: [],
  rolls: [],
  undoes: null,
  undoable: true,
  ...extra,
});
const roll = (seq: number, who: string | null, reason: string): DiceLine => ({
  v: 1,
  type: "roll",
  id: `r-${seq}`,
  seq,
  ts: "",
  minute: 0,
  expr: "1d6",
  who,
  reason,
  check: null,
  terms: [],
  total: 3,
});

describe("history views (review r2 items 2 and 7)", () => {
  const events: EventLine[] = [
    event(1, "init", "Created campaign T", {}),
    event(2, "add", "Added npc stranger at inn", {}),
    event(3, "record", "[GM] GM_SENTINEL: the guest stole the bell", {
      text: "GM_SENTINEL: the guest stole the bell",
      gm: true,
      witnesses: [],
    }),
    event(4, "record", "Duchess Umbra drops a glove.", {
      text: "Duchess Umbra drops a glove.",
      gm: false,
      witnesses: ["wren", "stranger"],
    }),
    event(5, "record", "The miller counts sacks.", {
      text: "The miller counts sacks.",
      gm: false,
      witnesses: ["stranger"],
    }),
    event(6, "learn", "wren learned: SCOUT_SENTINEL", { who: "wren" }),
    event(
      7,
      "roll",
      "wren rolled 1d6 = 3 (door)",
      { who: "wren" },
      { rolls: ["r-7"] },
    ),
    event(
      8,
      "roll",
      "wren rolled 1d6 = 3 (door)",
      { who: "wren" },
      { rolls: ["r-8"] },
    ),
    event(
      9,
      "roll",
      "GM rolled 1d6 = 3 (ambush)",
      { who: null },
      { rolls: ["r-9"] },
    ),
    event(
      10,
      "undo",
      "Undid event 3: [GM] GM_SENTINEL: the guest stole the bell",
      { undid: 3 },
      { undoes: 3, undoable: false },
    ),
    event(
      11,
      "undo",
      "Undid event 4: Duchess Umbra drops a glove.",
      { undid: 4 },
      { undoes: 4, undoable: false },
    ),
  ];
  const dice = [
    roll(7, "wren", "door"),
    roll(8, "wren", "door"),
    roll(9, null, "ambush"),
  ];
  const view = (spec: ViewSpec, claims: Claim[] = []) =>
    historyView(events, dice, {
      limit: 50,
      rolls: false,
      lens: makeLens(spec, { config, entities, claims }),
    });
  it("the party sees what a party member witnessed or rolled, redacted", () => {
    const v = view({ kind: "party" });
    expect(v.data.view).toBe("party");
    // a party member's private learn: the party sees that it happened, never what (review
    // m10-fixes-5 P2-1)
    expect((v.data.events ?? []).map((e) => e.seq)).toEqual([
      1, 4, 6, 7, 8, 11,
    ]);
    expect((v.data.events ?? []).find((e) => e.seq === 6)?.summary).toBe(
      "Wren learned something.",
    );
    const text = JSON.stringify(v);
    for (const hidden of [
      "GM_SENTINEL",
      "SCOUT_SENTINEL",
      "Duchess Umbra",
      "miller",
      "ambush",
      "stranger",
    ])
      expect(text, hidden).not.toContain(hidden);
    expect((v.data.events ?? []).find((e) => e.seq === 11)?.summary).toBe(
      "Undid event 4: a masked guest drops a glove.",
    );
  });
  it("a private learn shows only to its holder's --as view; the GM sees everything", () => {
    expect(JSON.stringify(view({ kind: "character", id: "wren" }))).toContain(
      "SCOUT_SENTINEL",
    );
    expect(
      JSON.stringify(view({ kind: "character", id: "tamsin" })),
    ).not.toContain("SCOUT_SENTINEL");
    const gm = view({ kind: "gm" });
    expect(gm.data.view).toBe("gm");
    expect(gm.data.events).toHaveLength(events.length);
    expect(JSON.stringify(gm)).toContain("GM_SENTINEL");
  });
  it("flags re-rolls on event entries and as warnings", () => {
    const v = view({ kind: "party" });
    expect((v.data.events ?? []).find((e) => e.seq === 8)).toMatchObject({
      rerollOf: "r-7",
    });
    expect((v.data.events ?? []).find((e) => e.seq === 7)).toMatchObject({
      rerollOf: null,
    });
    expect(v.warnings).toEqual([
      expect.objectContaining({
        code: "REROLL",
        message: expect.stringContaining("r-8"),
      }),
    ]);
    const rolls = historyView(events, dice, {
      limit: 50,
      rolls: true,
      lens: makeLens({ kind: "party" }, { config, entities, claims: [] }),
    });
    expect(rolls.data).toMatchObject({
      rolls: [{ id: "r-7" }, { id: "r-8", rerollOf: "r-7" }],
    });
  });
});

// Review r3 F4: a secret of 2 or more characters is redacted as a whole word. A number or a
// boolean is never searched for (issue #67, review m2 r2 R7): only its secret field is hidden.
// A 1-character secret cannot be redacted sensibly (check warns).
describe("short, numeric and boolean secrets (review r3 F4)", () => {
  const world = new Map(entities);
  for (const t of [
    '---\nbardo: npc\nid: short\nname: "Short"\nat: inn\nsecret:\n  code: "XY"\n  pin: 42\n  is-spy: true\n  initial: "Q"\n---\n',
    '---\nbardo: character\nid: numeric\nname: "Numeric"\nat: inn\nfacts:\n  safe: 123456\n  pin: 42\n  alive: true\n  word: "XY"\n  other: 7\nsecret:\n  pin: 123456\n---\n',
  ]) {
    const e = entity(t);
    world.set(e.header.id, e);
  }
  const party = { ...config, party: ["wren", "tamsin", "numeric"] };
  it("redacts them as whole tokens, and leaves longer words and numbers alone", () => {
    const lens = makeLens(
      { kind: "party" },
      { config: party, entities: world, claims: [] },
    );
    // A number or boolean secret cannot be searched for: it is hidden by its key only.
    expect(lens.redact("The code is XY, pin 42, and answer true.")).toBe(
      "The code is [hidden], pin 42, and answer true.",
    );
    expect(lens.redact("xy 123456 TRUE")).toBe("[hidden] 123456 TRUE");
    expect(lens.redact("XYZ 420 4.42 42.5 -42x truely Q")).toBe(
      "XYZ 420 4.42 42.5 -42x truely Q",
    );
  });
  it("hides a fact value equal to a secret word in the sheet, but not one equal to a secret number", () => {
    const v = sceneAs(
      { config: party, entities: world, claims: [] },
      { kind: "character", id: "numeric" },
    );
    // pin is also a secret: key, so the sheet leaves it out (review r4 P2). safe holds the same
    // number as the secret pin: a number is never hidden by value (issue #67), and check warns
    // SECRET_NOT_HIDEABLE about it. alive: true stays (review m2 r2 R7).
    expect(v.sheet?.facts).toEqual({
      safe: 123456,
      alive: true,
      word: "[hidden]",
      other: 7,
    });
    expect(v.sheet?.facts).not.toHaveProperty("pin");
  });
});

// Review r3 F3: what the log recorded keeps a removed entity hidden.
describe("retired entities (review r3 F3)", () => {
  const umbra = entities.get("stranger") as Entity;
  const gone = new Map(entities);
  gone.delete("stranger");
  const retired = [protectedOf(umbra.header) as Protected];
  it("records the names, shown_as and secret tokens of an entity that hides something", () => {
    expect(retired[0]).toEqual({
      id: "stranger",
      names: ["Duchess Umbra", "Umbra"],
      shownAs: "a masked guest",
      secrets: ["BLUE_SENTINEL"],
    });
    expect(protectedOf((entities.get("wren") as Entity).header)).toBeNull();
  });
  it("keeps hiding a removed entity's names and secrets, unless a viewer learned the name", () => {
    const text = "Duchess Umbra uses BLUE_SENTINEL";
    const without = makeLens(
      { kind: "party" },
      { config, entities: gone, claims: [] },
    );
    expect(without.redact(text)).toBe(text); // the leak the log closes
    for (const spec of [
      { kind: "party" } as const,
      { kind: "character", id: "wren" } as const,
    ]) {
      const lens = makeLens(spec, {
        config,
        entities: gone,
        claims: [],
        retired,
      });
      expect(lens.redact(text)).toBe("a masked guest uses [hidden]");
      expect(lens.knows("stranger")).toBe(false);
    }
    const learned = makeLens(
      { kind: "party" },
      {
        config,
        entities: gone,
        claims: [learnedName("wren", "Duchess Umbra")],
        retired,
      },
    );
    expect(learned.redact(text)).toBe("Duchess Umbra uses [hidden]");
    expect(learned.display("stranger")).toEqual({
      id: "stranger",
      name: "Duchess Umbra",
    });
    // a claim written before stamps stands for the current name only; with the entity gone it
    // unlocks nothing (fail closed)
    const legacy = makeLens(
      { kind: "party" },
      { config, entities: gone, claims: [nameClaim("wren")], retired },
    );
    expect(legacy.redact(text)).toBe("a masked guest uses [hidden]");
    expect(legacy.knows("stranger")).toBe(false);
  });
  // Review r4 P1: an entity that reuses the id cannot lift what the log protected for the old
  // one, whatever it hides itself and whatever the viewers learned about it.
  it("keeps an old identity hidden when a later entity reuses its id", () => {
    const text = "Duchess Umbra uses BLUE_SENTINEL; A Public Visitor waves.";
    const visitor = entity(
      '---\nbardo: npc\nid: stranger\nname: "A Public Visitor"\nat: inn\n---\n',
    );
    const reused = new Map(gone).set("stranger", visitor);
    for (const claims of [[], [nameClaim("wren")]])
      for (const spec of [
        { kind: "party" } as const,
        { kind: "character", id: "wren" } as const,
      ]) {
        const lens = makeLens(spec, {
          config,
          entities: reused,
          claims,
          retired,
        });
        expect(lens.redact(text)).toBe(
          "a masked guest uses [hidden]; A Public Visitor waves.",
        );
        expect(lens.knows("stranger")).toBe(true); // the visitor is public
        expect(lens.display("stranger")).toEqual({
          id: "stranger",
          name: "A Public Visitor",
        });
      }
    // the same identity, learned, is shown again
    const back = makeLens(
      { kind: "party" },
      { config, entities, claims: [nameClaim("wren")], retired },
    );
    expect(back.redact(text)).toContain("Duchess Umbra uses [hidden]");
    // review r5 P1: the party learned the visitor's name, then the visitor is gone too. The
    // claim names the visitor, so the old identity stays hidden.
    for (const spec of [
      { kind: "party" } as const,
      { kind: "character", id: "wren" } as const,
    ]) {
      const lens = makeLens(spec, {
        config,
        entities: gone,
        claims: [learnedName("wren", "A Public Visitor")],
        retired,
      });
      expect(lens.redact(text)).toBe(
        "a masked guest uses [hidden]; A Public Visitor waves.",
      );
      expect(lens.knows("stranger")).toBe(false);
      expect(lens.display("stranger")).toEqual({ name: "a masked guest" });
    }
    // while the visitor is there, a claim that names the duchess shows the duchess
    const both = makeLens(
      { kind: "party" },
      {
        config,
        entities: reused,
        claims: [learnedName("wren", "Duchess Umbra")],
        retired,
      },
    );
    expect(both.redact(text)).toBe(
      "Duchess Umbra uses [hidden]; A Public Visitor waves.",
    );
    // each identity behind the id is lifted by its own name only
    const two = (claims: Claim[]) =>
      makeLens(
        { kind: "party" },
        {
          config,
          entities: gone,
          claims,
          retired: [
            ...retired,
            {
              id: "stranger",
              names: ["Lady Other"],
              shownAs: "a veiled guest",
              secrets: [],
            },
          ],
        },
      ).redact("Duchess Umbra and Lady Other");
    expect(two([nameClaim("wren")])).toBe("a masked guest and a veiled guest");
    expect(two([learnedName("wren", "Lady Other")])).toBe(
      "a masked guest and Lady Other",
    );
    expect(two([learnedName("tamsin", "Duchess Umbra")])).toBe(
      "Duchess Umbra and a veiled guest",
    );
  });
  it("never shows a protected name to a viewer who has not learned it, whatever reuses the id (property)", () => {
    const names = ["Duchess Umbra", "Lady Other", "A Public Visitor"];
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...names), { minLength: 1, maxLength: 4 }),
        fc.option(fc.constantFrom(...names), { nil: undefined }),
        fc.boolean(),
        (history, now, nowHidden) => {
          const records: Protected[] = history.map((n, i) => ({
            id: "stranger",
            names: [n],
            shownAs: `guest ${i}`,
            secrets: [],
          }));
          const map = new Map(gone);
          if (now !== undefined)
            map.set(
              "stranger",
              entity(
                `---\nbardo: npc\nid: stranger\nname: "${now}"\n${nowHidden ? 'shown_as: "someone"\n' : ""}at: inn\n---\n`,
              ),
            );
          // nobody learned anything: every name ever hidden stays hidden
          const lens = makeLens(
            { kind: "party" },
            { config, entities: map, claims: [], retired: records },
          );
          const out = lens.redact(names.join(" | "));
          for (const n of new Set(history)) expect(out).not.toContain(n);
        },
      ),
    );
  });
  // Review r5 P1: a name claim unlocks exactly the name it learned, whatever held the id
  // before or holds it now.
  it("shows a protected name only when a viewer's claim names that same name (property)", () => {
    const names = ["Duchess Umbra", "Lady Other", "A Public Visitor"];
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...names), { minLength: 1, maxLength: 4 }),
        fc.option(fc.constantFrom(...names), { nil: undefined }),
        fc.boolean(),
        fc.subarray(names),
        fc.constantFrom("wren", "tamsin"),
        (history, now, nowHidden, learnedNames, holder) => {
          const records: Protected[] = history.map((n, i) => ({
            id: "stranger",
            names: [n],
            shownAs: `guest ${i}`,
            secrets: [],
          }));
          const map = new Map(gone);
          if (now !== undefined)
            map.set(
              "stranger",
              entity(
                `---\nbardo: npc\nid: stranger\nname: "${now}"\n${nowHidden ? 'shown_as: "someone"\n' : ""}at: inn\n---\n`,
              ),
            );
          for (const spec of [
            { kind: "party" } as const,
            { kind: "character", id: holder } as const,
          ]) {
            const lens = makeLens(spec, {
              config,
              entities: map,
              claims: learnedNames.map((n) => learnedName(holder, n)),
              retired: records,
            });
            const out = lens.redact(names.join(" | "));
            for (const n of names) {
              const hidden =
                history.includes(n) || (now === n && nowHidden === true);
              expect(out.includes(n), n).toBe(
                !hidden || learnedNames.includes(n),
              );
            }
          }
        },
      ),
    );
  });
  it("refuses an event line whose protect list does not read", () => {
    const line = {
      v: 1,
      seq: 1,
      id: "ev-1",
      ts: "t",
      minute: 0,
      command: "add",
      summary: "s",
      data: {},
      files: [],
      rolls: [],
      undoes: null,
      undoable: true,
    };
    expect(parseEventLine(JSON.stringify(line))).not.toBeNull();
    expect(
      parseEventLine(JSON.stringify({ ...line, protect: retired })),
    ).not.toBeNull();
    for (const bad of [{}, [{ id: 1 }], [{ id: "x", names: "n", secrets: [] }]])
      expect(
        parseEventLine(JSON.stringify({ ...line, protect: bad })),
      ).toBeNull();
  });
});

// Review r4 P2: a fact or counter under a `secret:` key never reaches a player view, and a
// sheet value equal to a 1-character secret (hand-written; check refuses it) is hidden too.
describe("secret keys and 1-character secrets on a sheet (review r4 P2)", () => {
  const single = entity(
    '---\nbardo: character\nid: single\nname: "Single"\nat: inn\nfacts:\n  safe: 7\n  pin: 7\n  grade: "Q"\n  open: "plain"\ncounters:\n  code: 3\n  hp: 9\nsecret:\n  pin: 7\n  code: "Q"\n---\n',
  );
  const map = new Map(entities).set("single", single);
  const cfg = { ...config, party: [...config.party, "single"] };
  const view = (spec: ViewSpec) =>
    sceneAs({ config: cfg, entities: map, claims: [] }, spec) as {
      sheet: { facts: object; counters: object };
    };
  it("leaves secret keys out of the sheet outside --gm, whatever their value", () => {
    const v = view({ kind: "character", id: "single" });
    // safe is a public fact equal to the secret pin 7: a number is never hidden by value (#67)
    expect(v.sheet.facts).toEqual({
      safe: 7,
      grade: "[hidden]",
      open: "plain",
    });
    expect(v.sheet.counters).toEqual({ hp: 9 });
    expect(JSON.stringify(v)).not.toMatch(/"pin"|"code"|"Q"/);
  });
  it("shows them with --gm --as", () => {
    const v = view({ kind: "character", id: "single", gm: true });
    expect(v.sheet.facts).toEqual({
      safe: 7,
      pin: 7,
      grade: "Q",
      open: "plain",
    });
    expect(v.sheet.counters).toEqual({ code: 3, hp: 9 });
  });
});
