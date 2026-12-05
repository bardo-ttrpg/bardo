import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type CampaignConfig,
  defaultConfig,
  parseConfig,
} from "../src/campaign/config.ts";
import { validateWrite } from "../src/campaign/fileKinds.ts";
import { decideAdd } from "../src/commands/add.ts";
import { decideLearn } from "../src/commands/learn.ts";
import { isRemoval, type Plan } from "../src/commands/plan.ts";
import { decideRecord } from "../src/commands/record.ts";
import { decideRoll } from "../src/commands/roll.ts";
import { appendSessionLine } from "../src/commands/session.ts";
import { decideUndo } from "../src/commands/undo.ts";
import { MAX_EXITS, parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal, type Refusal } from "../src/errors.ts";
import { sha256Hex } from "../src/hash.ts";
import { parseKnowledge } from "../src/knowledge/knowledge.ts";
import { witnessesOf } from "../src/knowledge/witnesses.ts";
import {
  type DiceLine,
  type EventLine,
  findRerolls,
  type RollLine,
  rerollOf,
  undoTarget,
} from "../src/log/events.ts";
import { seenRerollOf, seenRerolls } from "../src/playerView/rerolls.ts";
import { scriptedRng } from "../src/rng.ts";
import { parseRuleFile } from "../src/rules/rule.ts";
import { reasonPart, type SeenEvent, type Sight } from "../src/sight/sight.ts";
import { idRevealsName } from "../src/views/lens.ts";
import type { CommitContext, Entity, Knowledge } from "../src/world.ts";
import { sceneAs, written } from "./helpers.ts";

const ctx = (seq: number): CommitContext => ({
  seq,
  ts: "2026-11-18T10:00:00.000Z",
  today: "2026-11-18",
  minute: 0,
});
const ok = (r: unknown): Plan => {
  if (isRefusal(r)) throw new Error(`${r.code}: ${r.message}`);
  return r as Plan;
};
const code = (r: unknown) => (isRefusal(r) ? (r as Refusal).code : "OK");

// Builds a world by running `add` decisions, as the CLI would.
function world() {
  let config: CampaignConfig = defaultConfig("Test");
  const entities = new Map<string, Entity>();
  const add = (input: Parameters<typeof decideAdd>[0]) => {
    const p = ok(
      decideAdd(
        input,
        {
          config,
          entities,
          paths: new Set([...entities.values()].map((e) => e.path)),
        },
        ctx(1),
      ),
    );
    for (const c of p.changes) {
      if (c.path === "bardo.json") config = JSON.parse(written(c));
      else {
        const { header, body } = parseEntityFile(written(c));
        if (header) entities.set(header.id, { path: c.path, header, body });
      }
    }
    return p;
  };
  add({
    kind: "place",
    name: "The Lantern Inn",
    exits: ["square:5"],
    text: "A low room.",
    gmText: "The cellar hides the bell.",
  });
  add({ kind: "place", name: "Square", exits: ["the-lantern-inn"] });
  add({
    kind: "character",
    name: "Wren",
    at: "the-lantern-inn",
    facts: ["wits=2"],
  });
  add({ kind: "character", name: "Tamsin", at: "the-lantern-inn" });
  add({
    kind: "npc",
    name: "Sister Ide",
    shownAs: "a hooded pilgrim",
    at: "the-lantern-inn",
    secrets: ["carries=the stolen bell"],
  });
  add({ kind: "npc", name: "Hollis", at: "square" });
  add({ kind: "thing", name: "Lantern", at: "wren" });
  return {
    get config() {
      return config;
    },
    entities,
    add,
  };
}
const empty = (holder: string): Knowledge => ({
  path: `knowledge/${holder}.md`,
  holder,
  text: null,
  claims: [],
});

describe("add", () => {
  it("writes the entity file and puts a character in the party", () => {
    const w = world();
    expect(w.config.party).toEqual(["wren", "tamsin"]);
    expect(w.entities.get("hooded-pilgrim")?.header.shownAs).toBe(
      "a hooded pilgrim",
    );
    expect(w.entities.get("the-lantern-inn")?.header.exits).toEqual([
      { to: "square", minutes: 5 },
    ]);
  });
  // Review r4 P2 (supervisor's decision): a secret value under 2 characters cannot be hidden
  // in player views, so add refuses it with BAD_INPUT and a hint, and stores nothing.
  it("refuses a secret value shorter than 2 characters", () => {
    const w = world();
    const d = (secrets: string[]) =>
      decideAdd(
        { kind: "npc", name: "Keeper", id: "keeper", secrets },
        { config: w.config, entities: w.entities, paths: new Set() },
        ctx(9),
      );
    // a one-digit number is not short: numbers are never searched for, only hidden by key (#67)
    for (const bad of [["code=Q"], ["code= Q "], ["ok=XY", "b=z"]]) {
      const r = d(bad);
      expect(code(r), bad.join(" ")).toBe("BAD_INPUT");
      expect((r as Refusal).hint).toMatch(/longer value|GM only/);
    }
    for (const fine of [["code=XY"], ["pin=42"], ["pin=7"], ["is-spy=true"]])
      expect(code(d(fine)), fine.join(" ")).toBe("OK");
  });
  it("refuses taken ids, bad places and reserved names", () => {
    const w = world();
    const d = (i: Parameters<typeof decideAdd>[0]) =>
      decideAdd(
        i,
        { config: w.config, entities: w.entities, paths: new Set() },
        ctx(9),
      );
    expect(code(d({ kind: "npc", name: "Wren" }))).toBe("ID_TAKEN");
    expect(code(d({ kind: "npc", name: "X", at: "hollis" }))).toBe(
      "BAD_LOCATION",
    );
    expect(code(d({ kind: "npc", name: "X", at: "nowhere" }))).toBe(
      "UNKNOWN_ENTITY",
    );
    expect(code(d({ kind: "place", name: "X", at: "square" }))).toBe(
      "BAD_LOCATION",
    );
    expect(code(d({ kind: "npc", name: "Con", id: "con" }))).toBe("BAD_ID");
    expect(code(d({ kind: "npc", name: "../etc", id: "../etc" }))).toBe(
      "BAD_ID",
    );
    expect(code(d({ kind: "npc", name: "X", facts: ["time.now=3"] }))).toBe(
      "USAGE",
    );
    expect(code(d({ kind: "npc", name: "Bad\u001b[31m" }))).toBe("BAD_INPUT");
    expect(d({ kind: "place", name: "Moor", exits: ["fen"] })).toMatchObject({
      warnings: [{ code: "DANGLING_EXIT" }],
    });
  });
});

// Review r2 item 5: what add accepts, the parser reads back.
describe("add writes only what parses", () => {
  it("refuses more exits than a place may hold (TOO_LARGE)", () => {
    const w = world();
    const exits = Array.from({ length: MAX_EXITS + 1 }, (_, i) => `room-${i}`);
    const d = decideAdd(
      { kind: "place", name: "Maze", exits },
      { config: w.config, entities: w.entities, paths: new Set() },
      ctx(9),
    );
    expect(code(d)).toBe("TOO_LARGE");
    const fits = decideAdd(
      { kind: "place", name: "Maze", exits: exits.slice(1) },
      { config: w.config, entities: w.entities, paths: new Set() },
      ctx(9),
    );
    expect(code(fits)).toBe("OK");
  });
  it("refuses a shown_as that holds the hidden name (the counterexample of seed 1319338937)", () => {
    const w = world();
    const d = decideAdd(
      { kind: "npc", name: "sw", shownAs: "sw aa" },
      { config: w.config, entities: w.entities, paths: new Set() },
      ctx(9),
    );
    expect(code(d)).toBe("SHOWN_AS_REVEALS_NAME");
  });
  // Review r3 F5: without --id, a shown_as entity's id comes from what players see.
  it("makes a unique id from shown_as that never gives the hidden name away (property)", () => {
    const w = world();
    const word = fc.stringMatching(/^[a-z]{2,8}$/);
    const phrase = fc
      .array(word, { minLength: 1, maxLength: 3 })
      .map((ws) => ws.join(" "));
    fc.assert(
      fc.property(phrase, phrase, (name, shownAs) => {
        const taken = new Map(w.entities);
        const ids: string[] = [];
        for (let i = 0; i < 3; i++) {
          const p = decideAdd(
            { kind: "npc", name, shownAs },
            { config: w.config, entities: taken, paths: new Set() },
            ctx(9),
          );
          if (isRefusal(p)) {
            // A shown_as that holds the name is refused on purpose; only other refusals are bugs.
            fc.pre(p.code !== "SHOWN_AS_REVEALS_NAME");
            throw new Error(p.message);
          }
          const id = (p.output as { id: string }).id;
          expect(idRevealsName({ id, name, shownAs })).toBe(false);
          expect(taken.has(id)).toBe(false);
          ids.push(id);
          const { header, body } = parseEntityFile(written(p.changes[0]));
          if (!header) throw new Error("no header");
          taken.set(id, { path: `npcs/${id}.md`, header, body });
        }
        expect(new Set(ids).size).toBe(3);
      }),
      { numRuns: 300 },
    );
    expect(
      (
        decideAdd(
          { kind: "npc", name: "Sister Ide", shownAs: "a hooded pilgrim" },
          { config: w.config, entities: new Map(), paths: new Set() },
          ctx(9),
        ) as Plan
      ).output,
    ).toMatchObject({ id: "hooded-pilgrim" });
  });
  it("every file an accepted add writes parses back to the same header (property)", () => {
    const w = world();
    const id = fc.stringMatching(/^[a-z][a-z0-9_-]{0,20}$/);
    const text = fc.string({ maxLength: 40 });
    const kv = fc
      .tuple(fc.stringMatching(/^[a-z][a-z0-9_.-]{0,10}$/), text)
      .map(([k, v]) => `${k}=${v}`);
    fc.assert(
      fc.property(
        fc.record({
          kind: fc.constantFrom("character", "npc", "place", "thing"),
          name: fc.string({ minLength: 1, maxLength: 130 }),
          shownAs: fc.option(text, { nil: undefined }),
          exits: fc.array(
            fc
              .tuple(id, fc.option(fc.nat(200_000)))
              .map(([x, m]) => (m === null ? x : `${x}:${m}`)),
            { maxLength: 70 },
          ),
          facts: fc.array(kv, { maxLength: 4 }),
          counters: fc.array(
            fc
              .tuple(fc.stringMatching(/^[a-z]{1,6}$/), fc.integer())
              .map(([k, v]) => `${k}=${v}`),
            { maxLength: 3 },
          ),
          secrets: fc.array(kv, { maxLength: 3 }),
          text: fc.option(fc.string({ maxLength: 200 }), { nil: undefined }),
          gmText: fc.option(fc.string({ maxLength: 200 }), { nil: undefined }),
        }),
        (input) => {
          const p = decideAdd(
            input as Parameters<typeof decideAdd>[0],
            { config: w.config, entities: w.entities, paths: new Set() },
            ctx(9),
          );
          if (isRefusal(p)) return;
          for (const c of p.changes) {
            if (isRemoval(c)) continue;
            if (c.path === "bardo.json") {
              expect(parseConfig(c.content).ok).toBe(true);
              continue;
            }
            const { header } = parseEntityFile(c.content);
            expect(header?.kind).toBe(input.kind);
            expect(validateWrite(c.path, c.content)).toBeNull();
          }
        },
      ),
      { numRuns: 500 },
    );
  });
  it("validateWrite refuses an entity, knowledge or config file that does not parse", () => {
    expect(
      validateWrite(
        "npcs/x.md",
        "---\nbardo: npc\nid: x\nfacts:\n  a: b\n---\n",
      ),
    ).toMatchObject({ code: "BAD_INPUT" });
    expect(
      validateWrite("npcs/x.md", "---\nbardo: npc\nid: y\n---\n"),
    ).toMatchObject({
      code: "BAD_INPUT",
    });
    expect(
      validateWrite("places/x.md", "---\nbardo: npc\nid: x\n---\n"),
    ).toMatchObject({
      code: "BAD_INPUT",
    });
    expect(validateWrite("knowledge/wren.md", "nonsense\n")).toMatchObject({
      code: "BAD_INPUT",
    });
    expect(
      validateWrite(
        "bardo.json",
        JSON.stringify({ bardo: 1, name: "A".repeat(201) }),
      ),
    ).toMatchObject({ code: "BAD_INPUT" });
    expect(
      validateWrite(
        "npcs/x.md",
        `---\nbardo: npc\nid: x\n---\n${"x".repeat(70_000)}`,
      ),
    ).toMatchObject({ code: "TOO_LARGE" });
    expect(validateWrite("sessions/2026-11-18.md", "anything")).toBeNull();
    expect(
      validateWrite("npcs/x.md", '---\nbardo: npc\nid: x\nname: "X"\n---\n'),
    ).toBeNull();
  });
});

describe("witnesses", () => {
  it("are the characters and NPCs at the place, none for --gm, exactly --who", () => {
    const { entities } = world();
    const h = (r: ReturnType<typeof witnessesOf>) =>
      "holders" in r ? r.holders : r.code;
    expect(
      h(
        witnessesOf(entities, {
          place: "the-lantern-inn",
          gm: false,
          who: null,
        }),
      ),
    ).toEqual(["hooded-pilgrim", "tamsin", "wren"]);
    expect(
      h(witnessesOf(entities, { place: "square", gm: false, who: null })),
    ).toEqual(["hollis"]);
    expect(
      h(
        witnessesOf(entities, {
          place: "the-lantern-inn",
          gm: true,
          who: null,
        }),
      ),
    ).toEqual([]);
    expect(
      h(
        witnessesOf(entities, {
          place: null,
          gm: true,
          who: ["hollis", "hollis"],
        }),
      ),
    ).toEqual(["hollis"]);
    expect(
      h(witnessesOf(entities, { place: null, gm: false, who: null })),
    ).toBe("PLACE_REQUIRED");
    expect(
      h(witnessesOf(entities, { place: null, gm: false, who: ["lantern"] })),
    ).toBe("NOT_A_CHARACTER");
  });
});

describe("record and learn", () => {
  it("teaches the witnesses, logs the session, and keeps --gm lines under GM only", () => {
    const w = world();
    const p = ok(
      decideRecord(
        { text: "The pilgrim drops a coin.", who: null, gm: false, at: null },
        {
          config: w.config,
          entities: w.entities,
          knowledge: empty,
          session: null,
        },
        ctx(8),
      ),
    );
    expect(p.changes.map((c) => c.path)).toEqual([
      "knowledge/hooded-pilgrim.md",
      "knowledge/tamsin.md",
      "knowledge/wren.md",
      "sessions/2026-11-18.md",
    ]);
    const k = parseKnowledge(written(p.changes[2]));
    expect(k.ok && k.claims[0]).toMatchObject({
      holder: "wren",
      mode: "observed",
      asserts: "The pilgrim drops a coin.",
      at: 8,
    });
    const gm = ok(
      decideRecord(
        { text: "Ide hides the bell.", who: null, gm: true, at: null },
        {
          config: w.config,
          entities: w.entities,
          knowledge: empty,
          session: written(p.changes[3]),
        },
        ctx(9),
      ),
    );
    expect(gm.changes.map((c) => c.path)).toEqual(["sessions/2026-11-18.md"]);
    expect(written(gm.changes[0])).toBe(
      "# Session 2026-11-18\n\n- The pilgrim drops a coin. <!-- ev-8 -->\n\n## GM only\n\n- Ide hides the bell. <!-- ev-9 -->\n",
    );
    expect(
      code(
        decideRecord(
          { text: "two\nlines", who: null, gm: false, at: null },
          {
            config: w.config,
            entities: w.entities,
            knowledge: empty,
            session: null,
          },
          ctx(9),
        ),
      ),
    ).toBe("BAD_TEXT");
  });
  it("keeps public session lines above the GM section", () => {
    let s = appendSessionLine(null, "d", "- a", true);
    s = appendSessionLine(s, "d", "- b", false);
    s = appendSessionLine(s, "d", "- c", true);
    s = appendSessionLine(s, "d", "- e", false);
    expect(s).toBe("# Session d\n\n- b\n- e\n\n## GM only\n\n- a\n- c\n");
  });
  it("learn is private, --name reveals a name only to the learner, --forget hides a claim", () => {
    const w = world();
    const learn = (
      input: Partial<Parameters<typeof decideLearn>[0]>,
      k = empty(input.who ?? "wren"),
      seq = 10,
    ) =>
      decideLearn(
        {
          who: "wren",
          fact: null,
          from: null,
          name: null,
          forget: null,
          secret: null,
          ...input,
        },
        { entities: w.entities, knowledge: k },
        ctx(seq),
      );
    const p = ok(
      learn({ fact: "The pilgrim is Sister Ide.", name: "hooded-pilgrim" }),
    );
    expect(p.changes.map((c) => c.path)).toEqual(["knowledge/wren.md"]);
    const k = parseKnowledge(written(p.changes[0]));
    if (!k.ok) throw new Error("bad");
    const wrenK: Knowledge = {
      path: "knowledge/wren.md",
      holder: "wren",
      text: "",
      claims: k.claims,
    };
    const view = (viewer: string, claims: Knowledge["claims"]) =>
      sceneAs(
        { config: w.config, entities: w.entities, claims },
        { kind: "character", id: viewer },
      );
    const wrenView = JSON.stringify(view("wren", wrenK.claims));
    const tamsinView = JSON.stringify(view("tamsin", []));
    expect(wrenView).toContain("Sister Ide");
    expect(tamsinView).not.toContain("Sister Ide");
    expect(tamsinView).not.toContain("hooded-pilgrim");
    expect(tamsinView).toContain("a hooded pilgrim");
    // GM-only prose and secret facts never reach a player view
    expect(tamsinView).not.toContain("cellar");
    expect(tamsinView).not.toContain("stolen bell");
    expect(JSON.stringify(view("wren", wrenK.claims))).not.toContain(
      "stolen bell",
    );
    expect(
      JSON.stringify(
        sceneAs(
          { config: w.config, entities: w.entities, claims: [] },
          { kind: "gm" },
        ),
      ),
    ).toContain("stolen bell");
    const told = ok(
      learn({ fact: "Hollis waters the ale.", from: "tamsin" }, wrenK, 11),
    );
    expect(told.output).toMatchObject({ mode: "told" });
    expect(
      learn(
        { fact: "The pilgrim is Sister Ide.", name: "hooded-pilgrim" },
        wrenK,
        12,
      ),
    ).toMatchObject({ noop: true });
    const claimId = wrenK.claims[0]?.id as string;
    const forgot = ok(learn({ forget: claimId }, wrenK, 13));
    expect(written(forgot.changes[0])).toContain("forgotten");
    expect(code(learn({ forget: "k_nope" }, wrenK))).toBe("UNKNOWN_CLAIM");
    expect(code(learn({ who: "lantern", fact: "x" }))).toBe("NOT_A_CHARACTER");
    expect(code(learn({ fact: "x", from: "wren" }))).toBe("USAGE");
  });
});

const SNEAK =
  "---\nbardo: rule\nid: sneak\nstatus: draft\nroll: 2d6\n---\nSneak.\n";

describe("roll", () => {
  it("reads named stats from the roller and refuses unapproved checks", () => {
    const w = world();
    const wren = w.entities.get("wren") ?? null;
    const roll = (
      expr: string,
      extra: Partial<Parameters<typeof decideRoll>[0]> = {},
      roller = wren,
    ) =>
      decideRoll(
        {
          expr,
          who: roller?.header.id ?? null,
          reason: "test",
          check: null,
          ...extra,
        },
        {
          roller,
          rule: (c) =>
            c === "sneak"
              ? {
                  text: SNEAK,
                  parse: parseRuleFile(SNEAK),
                }
              : null,
          recorded: new Set(),
        },
        ctx(5),
        scriptedRng([3, 4]),
      );
    expect(ok(roll("2d6+WITS")).output).toMatchObject({
      id: "r-5",
      expr: "2d6+WITS",
      total: 4 + 5 + 2,
    });
    expect(code(roll("d6+STR"))).toBe("UNKNOWN_STAT");
    expect(code(roll("d6+WITS", { who: null }, null))).toBe("STAT_NEEDS_WHO");
    expect(code(roll("2d6", { check: "sneak" }))).toBe("CHECK_NOT_APPROVED");
    expect(code(roll("2d6", { check: "fly" }))).toBe("UNKNOWN_CHECK");
    expect(code(roll("2d6;rm -rf"))).toBe("BAD_DICE");
    expect(ok(roll("2d6", { reason: null })).warnings).toMatchObject([
      { code: "ROLL_WITHOUT_REASON" },
    ]);
  });
  // Review item 7: a total the dice log cannot store must be refused, not logged.
  it("refuses stats so large the total would overflow (BAD_DICE)", () => {
    const w = world();
    const wren = w.entities.get("wren") as Entity;
    const big: Entity = {
      ...wren,
      header: {
        ...wren.header,
        facts: { ...wren.header.facts, wits: Number.MAX_SAFE_INTEGER },
        counters: { luck: -Number.MAX_SAFE_INTEGER },
      },
    };
    const roll = (expr: string) =>
      decideRoll(
        { expr, who: "wren", reason: "test", check: null },
        { roller: big, rule: () => null, recorded: new Set() },
        ctx(5),
        scriptedRng([3, 4]),
      );
    expect(code(roll("2d6+WITS+WITS"))).toBe("BAD_DICE");
    expect(code(roll("2d6+WITS"))).toBe("BAD_DICE");
    expect(code(roll("2d6-LUCK-LUCK"))).toBe("BAD_DICE");
    const fine: Entity = {
      ...wren,
      header: { ...wren.header, facts: { wits: 1_000_000 } },
    };
    expect(
      code(
        decideRoll(
          { expr: "2d6+WITS", who: "wren", reason: "test", check: null },
          { roller: fine, rule: () => null, recorded: new Set() },
          ctx(5),
          scriptedRng([3, 4]),
        ),
      ),
    ).toBe("OK");
  });
});

describe("re-rolls and undo targets", () => {
  const ev = (
    seq: number,
    command: string,
    over: Partial<EventLine> = {},
  ): EventLine => ({
    v: 1,
    seq,
    id: `ev-${seq}`,
    ts: "",
    minute: 0,
    command,
    summary: command,
    data: {},
    files: [],
    rolls: command === "roll" ? [`r-${seq}`] : [],
    undoes: null,
    undoable: command !== "undo",
    ...over,
  });
  const roll = (
    seq: number,
    reason: string | null,
    who: string | null = "wren",
  ): DiceLine => ({
    v: 1,
    type: "roll",
    id: `r-${seq}`,
    seq,
    ts: "",
    minute: 0,
    expr: "1d20",
    who,
    reason,
    check: null,
    terms: [],
    total: 1,
  });
  it("flags a repeat with nothing in between, including after undo", () => {
    const dice = [
      roll(1, "Sneak past"),
      roll(2, "sneak  PAST"),
      roll(4, "Sneak past"),
      roll(6, "Sneak past"),
      roll(7, "Climb"),
    ];
    const events = [
      ev(1, "roll"),
      ev(2, "roll"),
      ev(3, "record"),
      ev(4, "roll"),
      ev(5, "undo", { undoes: 4 }),
      ev(6, "roll"),
      ev(7, "roll"),
    ];
    expect([...findRerolls(dice, events)]).toEqual([
      ["r-2", "r-1"],
      ["r-6", "r-4"],
    ]);
    // an undone story event does not reset the count
    const events2 = [
      ev(1, "roll"),
      ev(2, "record"),
      ev(3, "undo", { undoes: 2 }),
      ev(4, "roll"),
    ];
    expect([...findRerolls([roll(1, "x"), roll(4, "x")], events2)]).toEqual([
      ["r-4", "r-1"],
    ]);
    expect([
      ...findRerolls(
        [roll(1, "x", "wren"), roll(2, "x", "tamsin")],
        [ev(1, "roll"), ev(2, "roll")],
      ),
    ]).toEqual([]);
  });
  // A player view reads its re-rolls from its sight log (playerView/rerolls.ts): these were
  // findRerolls and rerollOf with a player view's `shows`, re-expressed as the sights that view
  // has: an event it does not show is one it has no sight of.
  const sightOf = (
    seq: number,
    sight: Partial<Sight> & Pick<Sight, "command">,
  ): SeenEvent => ({
    seq,
    id: `ev-${seq}`,
    ts: "",
    minute: 0,
    sight: { line: `${sight.command} ${seq}`, names: [], rolls: [], ...sight },
  });
  const rolled = (seq: number, reason: string) =>
    sightOf(seq, {
      command: "roll",
      rolls: [`r-${seq}`],
      keys: [{ id: `r-${seq}`, key: `wren||why:${reasonPart(reason)}` }],
      bookkeeping: true,
    });
  const read = (t: string) => t;
  it("a player view is parted only by an event it shows (review m10-fixes-4 P2-1)", () => {
    const events = [ev(1, "roll"), ev(2, "add"), ev(3, "roll")];
    const dice = [roll(1, "x"), roll(3, "x")];
    expect([...findRerolls(dice, events)]).toEqual([]);
    // a view that shows the add: it parts the rolls
    const all = [
      rolled(1, "x"),
      sightOf(2, { command: "add" }),
      rolled(3, "x"),
    ];
    expect([...seenRerolls(all, read)]).toEqual([]);
    // a view that does not show the add: no sight of it, and nothing in between
    const butTheAdd = [rolled(1, "x"), rolled(3, "x")];
    expect(
      [...seenRerolls(butTheAdd, read)].map(([id, r]) => [id, r.of]),
    ).toEqual([["r-3", "r-1"]]);
    expect(seenRerollOf(butTheAdd, "r-3", read)).toEqual({
      of: "r-1",
      reverted: false,
      blind: false,
    });
    // the GM's own roll reads every event
    const draft = { who: "wren", reason: "x", expr: "1d20", check: null };
    expect(
      rerollOf([roll(1, "x")], [ev(1, "roll"), ev(2, "add")], {
        ...draft,
        seq: 3,
        id: "r-3",
        gm: true,
      }),
    ).toBe(null);
  });
  it("a GM-only roll and a party roll of the same thing flag each other for the GM, never for the party", () => {
    const gm = (seq: number, reason: string): DiceLine => ({
      ...(roll(seq, reason) as RollLine),
      gm: true,
    });
    const events = [ev(1, "roll"), ev(2, "roll"), ev(3, "roll")];
    // the party has no sight of a GM-only roll
    const party = (...seqs: number[]) =>
      [
        ...seenRerolls(
          seqs.map((n) => rolled(n, "x")),
          read,
        ),
      ].map(([id, r]) => [id, r.of]);
    // GM, then party: the GM sees the re-roll; to the party it is a first roll.
    expect([...findRerolls([gm(1, "x"), roll(2, "x")], events)]).toEqual([
      ["r-2", "r-1"],
    ]);
    expect(party(2)).toEqual([]);
    // party, then GM: the GM sees it; the party never sees the GM's roll.
    expect([...findRerolls([roll(1, "x"), gm(2, "x")], events)]).toEqual([
      ["r-2", "r-1"],
    ]);
    expect(party(1)).toEqual([]);
    // party, GM, party: the party sees its second roll repeat its first.
    const three = [roll(1, "x"), gm(2, "x"), roll(3, "x")];
    expect([...findRerolls(three, events)]).toEqual([
      ["r-2", "r-1"],
      ["r-3", "r-2"],
    ]);
    expect(party(1, 3)).toEqual([["r-3", "r-1"]]);
    // A new roll's own output is the GM's view when it is GM-only, the party's otherwise.
    expect(seenRerollOf([rolled(2, "x")], "r-2", read)).toBe(null);
    const draft = { who: "wren", reason: "x", expr: "1d20", check: null };
    expect(
      rerollOf([roll(1, "x")], [ev(1, "roll")], {
        ...draft,
        seq: 2,
        id: "r-2",
        gm: true,
      }),
    ).toEqual({ of: "r-1", reverted: false });
    expect(
      rerollOf([gm(1, "x")], [ev(1, "roll")], {
        ...draft,
        seq: 2,
        id: "r-2",
        gm: true,
      }),
    ).toEqual({ of: "r-1", reverted: false });
  });
  it("undo walks back past undone events and refuses a changed file", () => {
    const h1 = sha256Hex("h1");
    const events = [
      ev(1, "add", { files: [{ path: "a.md", before: null, after: h1 }] }),
      ev(2, "roll"),
      ev(3, "undo", { undoes: 2 }),
    ];
    expect(undoTarget(events)?.seq).toBe(1);
    const blob = {
      v: 1 as const,
      seq: 1,
      files: [{ path: "a.md", before: null, after: h1 }],
    };
    expect(
      ok(
        decideUndo(
          {
            events,
            blob: () => blob,
            currentHash: () => h1,
            shows: () => true,
          },
          ctx(4),
        ),
      ).changes,
    ).toEqual([{ path: "a.md", remove: true }]);
    expect(
      code(
        decideUndo(
          {
            events,
            blob: () => blob,
            currentHash: () => "h2",
            shows: () => true,
          },
          ctx(4),
        ),
      ),
    ).toBe("UNDO_CONFLICT");
    expect(
      code(
        decideUndo(
          {
            events: [...events, ev(4, "undo", { undoes: 1 })],
            blob: () => blob,
            currentHash: () => null,
            shows: () => true,
          },
          ctx(5),
        ),
      ),
    ).toBe("NOTHING_TO_UNDO");
    expect(
      code(
        decideUndo(
          {
            events,
            blob: () => null,
            currentHash: () => "h1",
            shows: () => true,
          },
          ctx(4),
        ),
      ),
    ).toBe("NOTHING_TO_UNDO");
  });
  it("an UNDO_CONFLICT never names a GM-only table, nor any file of a GM-only event (review m8 fixes P3-A)", () => {
    const h1 = sha256Hex("h1");
    const files = [
      { path: "tables/zqsecret.md", before: null, after: h1 },
      { path: "tables/open.md", before: null, after: h1 },
    ];
    const blob = { v: 1 as const, seq: 1, files };
    const message = (data: EventLine["data"]) => {
      const r = decideUndo(
        {
          events: [ev(1, "table", { data, files })],
          blob: () => blob,
          currentHash: () => "h2",
          // the party's view, which shows no --gm event
          shows: (e) => e.data.gm !== true,
          gmTablePaths: new Set(["tables/zqsecret.md"]),
        },
        ctx(2),
      );
      if (!isRefusal(r) || r.code !== "UNDO_CONFLICT")
        throw new Error(JSON.stringify(r));
      return `${r.message} ${r.hint ?? ""}`;
    };
    const party = message({ action: "add" });
    expect(party).toContain("tables/open.md");
    expect(party).toContain("a GM-only table");
    expect(party).not.toContain("zqsecret");
    const gm = message({ action: "add", gm: true });
    expect(gm).not.toContain("tables/");
    expect(gm).toContain("an event hidden from the party");
    expect(gm).toContain("bardo check --gm");
  });
});
