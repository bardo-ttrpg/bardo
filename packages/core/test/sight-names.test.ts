// A sight holds no hidden name (ADR 0007, docs/perception.md "Names"): every name Bardo or the
// campaign wrote into a line, a key or a roll that the viewer had not learned at the event is a
// name token, which the view resolves as it knows that entity when it reads the sight.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { eventContext, shownEvent } from "../src/commands/history.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import type { Claim } from "../src/knowledge/knowledge.ts";
import { nameStamp } from "../src/knowledge/knowledge.ts";
import type { DiceLine, EventLine } from "../src/log/events.ts";
import { readLine, readSight } from "../src/playerView/history.ts";
import { perceive } from "../src/sight/perceive.ts";
import { nameToken, PARTY_VIEWER } from "../src/sight/sight.ts";
import { makeLens } from "../src/views/lens.ts";
import type { Entity } from "../src/world.ts";

const SHOWN = "a veiled woman";
const entitiesWith = (name: string): ReadonlyMap<string, Entity> =>
  new Map(
    [
      '---\nbardo: character\nid: wren\nname: "Wren"\nat: inn\n---\n',
      '---\nbardo: character\nid: tamsin\nname: "Tamsin"\nat: inn\n---\n',
      '---\nbardo: npc\nid: hollis\nname: "Hollis"\nat: inn\n---\n',
      `---\nbardo: npc\nid: veiled\nname: "${name}"\nshown_as: "${SHOWN}"\nat: inn\n---\n`,
      '---\nbardo: place\nid: inn\nname: "The Inn"\n---\n',
    ].map((t) => {
      const { header, body } = parseEntityFile(t);
      if (!header) throw new Error("no header");
      return [
        header.id,
        { path: `${header.kind}s/${header.id}.md`, header, body },
      ];
    }),
  );
const config = { ...defaultConfig("T"), party: ["wren", "tamsin"] };
const HERE = ["hollis", "tamsin", "veiled", "wren"];

const nameClaim = (holder: string, name: string): Claim =>
  ({
    id: `c-${holder}`,
    holder,
    about: { kind: "name", id: "veiled" },
    mode: "observed",
    aware: true,
    state: "active",
    source: { kind: "event", ref: "ev-0" },
    sourceRevision: 1,
    at: 1,
    secret: false,
    named: nameStamp(name),
  }) as Claim;

const ev = (
  command: string,
  summary: string,
  data: Record<string, unknown>,
  rolls: string[] = [],
): EventLine => ({
  v: 1,
  seq: 1,
  id: "ev-1",
  ts: "",
  minute: 0,
  command,
  summary,
  data,
  files: [],
  rolls,
  undoes: null,
  undoable: true,
});

const die = (who: string, reason: string, label?: string): DiceLine =>
  ({
    v: 1,
    type: "roll",
    id: "r-1",
    seq: 1,
    ts: "",
    who,
    expr: "1d6",
    terms: [],
    total: 4,
    reason,
    check: null,
    ...(label === undefined ? {} : { label }),
  }) as unknown as DiceLine;

/** Events in front of the party whose text names the hidden woman, with their dice. */
const NAMING: readonly ((n: string) => [EventLine, DiceLine[]])[] = [
  // a roll about her: Bardo writes `about <name>`; the roll is about a party character's sight
  (n) => [
    ev(
      "roll",
      `wren rolled 1d6 about ${n} = 4 (a word with ${n})`,
      {
        roll: "r-1",
        who: "wren",
        target: "veiled",
        targetName: n,
        expr: "1d6",
        reason: `a word with ${n}`,
        seen: HERE,
        whoSeen: HERE,
        targetSeen: HERE,
      },
      ["r-1"],
    ),
    [die("wren", `a word with ${n}`, `${n}'s fate`)],
  ],
  // a fight's start line names its combatants
  (n) => [
    ev("fight", `Fight started: Wren (12), ${n} (9), Hollis (4).`, {
      action: "start",
      combatants: ["wren", "veiled", "hollis"],
      witnesses: HERE,
    }),
    [],
  ],
  // a record's text, the table's to read
  (n) => [
    ev("record", `${n} lights a candle.`, {
      text: `${n} lights a candle.`,
      witnesses: HERE,
    }),
    [],
  ],
  // a telling the party hears
  (n) => [
    ev("tell", `Hollis told ${n} about the Inn`, {
      teller: "hollis",
      listener: "veiled",
      witnesses: HERE,
    }),
    [],
  ],
];

const NAME = fc
  .tuple(
    fc.constantFrom("", "Sister ", "Old "),
    fc.stringMatching(/^[a-z]{4,9}$/),
  )
  .filter(
    ([, w]) =>
      !/wren|tamsin|hollis|inn|veil|woman|word|candle|fate|fight|about/.test(w),
  )
  .map(([pre, w]) => `${pre}Zq${w}`);

describe("a sight holds no hidden name", () => {
  it("no sight's text or JSON holds a hidden real name, unless that viewer had learned it at the event (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: NAMING.length - 1 }),
        NAME,
        fc.subarray(["wren", "tamsin"]),
        (k, name, learners) => {
          const make = NAMING[k];
          if (!make) return;
          const [e, dice] = make(name);
          const entities = entitiesWith(name);
          const claims = learners.map((h) => nameClaim(h, name));
          const stored = perceive(e, {
            config,
            entities,
            claimsOf: (h) => claims.filter((c) => c.holder === h),
            retired: [],
            events: [e],
            dice,
          });
          const word = name.split(" ").at(-1) ?? name;
          let seen = 0;
          for (const [viewer, sight] of Object.entries(stored.by)) {
            const viewers =
              viewer === PARTY_VIEWER ? ["wren", "tamsin"] : [viewer];
            const knew = viewers.some((v) => learners.includes(v));
            const json = JSON.stringify(sight);
            if (!knew) {
              expect(json).not.toContain(word);
              expect(json.toLowerCase()).not.toContain(word.toLowerCase());
            }
            // read now, it reads as the old reading of the same event did: shown-as until learned
            const lens = makeLens(
              viewer === PARTY_VIEWER
                ? { kind: "party" }
                : { kind: "character", id: viewer },
              {
                config,
                entities,
                claims: claims.filter((c) => viewers.includes(c.holder)),
              },
            );
            const old = shownEvent(lens, e, eventContext([e], []));
            if (sight.line !== null && old !== null) {
              seen++;
              expect(readLine(sight.line, lens)).toBe(old.summary);
            }
            expect(JSON.stringify(readSight(sight, lens)).includes(word)).toBe(
              knew,
            );
          }
          expect(seen).toBeGreaterThan(0);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("learning the name later renames the line; not learning it reads the shown-as", () => {
    const name = "Sister Zqmaud";
    const [e, dice] = NAMING[2]?.(name) ?? [];
    if (!e || !dice) throw new Error("no event");
    const entities = entitiesWith(name);
    const sight = perceive(e, {
      config,
      entities,
      claimsOf: () => [],
      retired: [],
      events: [e],
      dice,
    }).by.wren;
    // the token carries the stamp of the name it stands for, never the name
    expect(sight?.line).toBe(
      `${nameToken("veiled", nameStamp(name))} lights a candle.`,
    );
    const before = makeLens(
      { kind: "character", id: "wren" },
      {
        config,
        entities,
        claims: [],
      },
    );
    const after = makeLens(
      { kind: "character", id: "wren" },
      {
        config,
        entities,
        claims: [nameClaim("wren", name)],
      },
    );
    expect(readLine(sight?.line ?? "", before)).toBe(
      "a veiled woman lights a candle.",
    );
    expect(readLine(sight?.line ?? "", after)).toBe(
      "Sister Zqmaud lights a candle.",
    );
  });
});
