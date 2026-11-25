// While the player views move onto sights (ADR 0007), the view each builds from the viewer's
// sights must print what the old view, built from the GM's events, printed. This plays random
// plays and the transcripts' kinds of event, and after every step compares, for the party and
// each character, history and history --rolls built the new way (from the stored sights) and the
// old way (from the same log with no sights). A difference must follow docs/perception.md and be
// listed in the report.
import { cpSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Claim,
  type DiceLine,
  type Entity,
  type EventLine,
  historyView,
  historyViewBefore,
  makeLens,
  parseConfig,
  parseDiceLine,
  parseEntityFile,
  parseEventLine,
  parseKnowledge,
} from "@bardo/core";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bardoIn, cleanup, copyExample, tempDir } from "./helpers.ts";

const dice = vi.hoisted(() => ({ n: 1 }));
vi.mock("node:crypto", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:crypto")>();
  return {
    ...real,
    randomInt: (max: number) => {
      dice.n = (dice.n * 48271) % 2147483647;
      return dice.n % max;
    },
  };
});

const RUNS = Number(process.env.SIGHT_DIFF_RUNS ?? 6);

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});

const lines = <T>(text: string, parse: (l: string) => T | null) =>
  text
    .split("\n")
    .filter((l) => l.trim())
    .flatMap((l) => {
      const x = parse(l);
      return x === null ? [] : [x];
    });

/** The campaign as the views read it: its log, dice, config, entities and the party's knowledge. */
function load(dir: string) {
  const read = (rel: string) => {
    try {
      return readFileSync(join(dir, rel), "utf8");
    } catch {
      return "";
    }
  };
  const events = lines(read(".bardo/events.jsonl"), parseEventLine);
  const rolls = lines(read(".bardo/dice.jsonl"), parseDiceLine);
  const c = parseConfig(read("bardo.json"));
  if (!c.ok) throw new Error("bardo.json");
  const entities = new Map<string, Entity>();
  for (const folder of ["characters", "npcs", "places", "things"]) {
    let names: string[] = [];
    try {
      names = readdirSync(join(dir, folder)).filter((n) => n.endsWith(".md"));
    } catch {}
    for (const n of names) {
      const { header, body } = parseEntityFile(read(`${folder}/${n}`));
      if (header)
        entities.set(header.id, { path: `${folder}/${n}`, header, body });
    }
  }
  const claimsOf = (id: string): Claim[] => {
    const k = parseKnowledge(read(`knowledge/${id}.md`));
    return k.ok ? [...k.claims] : [];
  };
  return { events, dice: rolls, config: c.config, entities, claimsOf };
}

const strip = (events: readonly EventLine[]): EventLine[] =>
  events.map(({ sights: _, ...e }) => e);

/** Every player view's history, new and old, for each viewer, events and rolls. */
function compare(dir: string, step: string) {
  const w = load(dir);
  const specs: (
    | { readonly kind: "party" }
    | { readonly kind: "character"; readonly id: string }
  )[] = [
    { kind: "party" },
    ...w.config.party.map((id) => ({ kind: "character" as const, id })),
  ];
  for (const spec of specs) {
    const viewers = spec.kind === "party" ? w.config.party : [spec.id];
    const claims = viewers.flatMap((id) => w.claimsOf(id));
    const lens = makeLens(spec, {
      config: w.config,
      entities: w.entities,
      claims,
    });
    for (const rolls of [false, true]) {
      const opts = { limit: 1000, rolls, lens, claims };
      const now = historyView(w.events, w.dice as DiceLine[], opts);
      const was = historyViewBefore(
        strip(w.events),
        w.dice as DiceLine[],
        opts,
      );
      expect(
        JSON.stringify(now),
        `${step}: ${spec.kind === "party" ? "party" : spec.id} ${rolls ? "--rolls" : ""}`,
      ).toBe(JSON.stringify(was));
    }
  }
}

const STEPS: readonly (readonly string[])[] = [
  ["roll", "1d20", "--who", "wren", "--reason", "pick the lock"],
  ["roll", "1d20", "--who", "wren", "--reason", "pick the lock"],
  ["roll", "2d6", "--who", "hollis", "--reason", "a secret grudge"],
  ["roll", "1d6", "--reason", "the GM's open dice"],
  ["roll", "1d6", "--who", "tamsin", "--gm", "--reason", "a peek"],
  ["roll", "--check", "notice", "--who", "tamsin", "--reason", "the cellar"],
  [
    "roll",
    "--check",
    "struggle",
    "--who",
    "hollis",
    "--vs",
    "hooded-pilgrim",
    "--reason",
    "an old feud",
  ],
  [
    "roll",
    "1d20",
    "--who",
    "hollis",
    "--target",
    "wren",
    "--label",
    "second swing",
  ],
  ["condition", "wren", "add", "dazed", "--for", "10m"],
  ["condition", "hollis", "add", "drunk"],
  ["condition", "wren", "remove", "dazed"],
  ["counter", "wren", "hp", "-1", "--reason", "a cut"],
  ["counter", "hollis", "hp", "-1", "--reason", "a cut"],
  ["set", "hollis", "mood=grim", "--reason", "news"],
  ["time", "advance", "15m", "--reason", "they wait"],
  ["move", "hollis", "--to", "square", "--reason", "an errand"],
  ["move", "hollis", "--to", "lantern-inn"],
  ["move", "wren", "--to", "square"],
  ["move", "wren", "--to", "lantern-inn"],
  ["record", "Hollis wipes the bar.", "--who", "hollis"],
  [
    "learn",
    "hollis",
    "The pilgrim hides a key.",
    "--believes",
    "hooded-pilgrim:key=hidden",
  ],
  ["tell", "hollis", "wren", "--about", "hooded-pilgrim", "--reason", "drink"],
  ["undo"],
];

beforeAll(() => {
  dice.n = 1;
});

describe("the player views from sights print what the old views printed", () => {
  it("on the transcripts' kinds of event, step by step", async () => {
    const dir = join(tempDir(), "campaign");
    made.push(join(dir, ".."));
    cpSync(copyExample(), dir, { recursive: true });
    await bardoIn(dir, "setup", "done");
    for (const args of STEPS) {
      await bardoIn(dir, ...args);
      compare(dir, args.join(" "));
    }
  }, 300_000);

  it("on random plays", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 0, max: STEPS.length - 1 }), {
          minLength: 4,
          maxLength: 14,
        }),
        fc.integer({ min: 1, max: 1_000_000 }),
        async (picks, seed) => {
          dice.n = seed;
          const dir = join(tempDir(), "campaign");
          made.push(join(dir, ".."));
          cpSync(copyExample(), dir, { recursive: true });
          await bardoIn(dir, "setup", "done");
          for (const [i, k] of picks.entries()) {
            const args = STEPS[k] ?? [];
            await bardoIn(dir, ...args);
            compare(dir, `step ${i}: ${args.join(" ")}`);
          }
        },
      ),
      { numRuns: RUNS },
    );
  }, 600_000);
});
