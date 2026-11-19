// The spoiler-safe views (owner decision 2026-11-18) and review r2 items 2, 4 and 7.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { historyView } from "../src/commands/history.ts";
import { sceneView } from "../src/commands/scene.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import type { Claim } from "../src/knowledge/knowledge.ts";
import type { DiceLine, EventLine } from "../src/log/events.ts";
import { makeLens, type ViewSpec } from "../src/views/lens.ts";
import type { Entity } from "../src/world.ts";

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
const scene = (spec: ViewSpec, claims: Claim[] = []) =>
  JSON.stringify(sceneView({ config, entities, viewerClaims: claims }, spec));

describe("lens redaction (review r2 item 4)", () => {
  it("replaces unlearned names and secret values: whole words, any case, possessives", () => {
    const lens = makeLens({ kind: "party" }, { config, entities, claims: [] });
    expect(lens.redact("Duchess Umbra's cloak; duchess umbra smiles.")).toBe(
      "a masked guest's cloak; a masked guest smiles.",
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
    expect((v.data.events ?? []).map((e) => e.seq)).toEqual([1, 4, 7, 8, 11]);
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
