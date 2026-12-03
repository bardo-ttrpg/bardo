// Facts and names from sights (ADR 0007): a view's sights carry what each event told it of open
// facts (Sight.facts) and the names it taught it (Sight.learned, Sight.forgets). On random plays
// of sets, reveals, secrets and names learned and forgotten, moves away and back, and undos, the
// fold of each viewer's sight log must equal what the old store says it believes: the open facts
// of every entity (commands/set.ts believedFacts over beliefsOf) and the hidden names it knows
// (views/lens.ts, from the knowledge store).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  believedFacts,
  type Claim,
  type Entity,
  factHistory,
  makeLens,
  nameStamp,
  parseConfig,
  parseDiceLine,
  parseEntityFile,
  parseEventLine,
  parseKnowledge,
  seenFacts,
  seenNames,
  sightLogOf,
} from "@bardo/core";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});

const read = (dir: string, rel: string) => {
  try {
    return readFileSync(join(dir, rel), "utf8");
  } catch {
    return "";
  }
};
const lines = <T>(text: string, parse: (l: string) => T | null) =>
  text
    .split("\n")
    .filter((l) => l.trim())
    .flatMap((l) => {
      const x = parse(l);
      return x === null ? [] : [x];
    });

function load(dir: string) {
  const c = parseConfig(read(dir, "bardo.json"));
  if (!c.ok) throw new Error("bardo.json");
  const entities = new Map<string, Entity>();
  for (const folder of ["characters", "npcs", "places", "things"]) {
    let names: string[] = [];
    try {
      names = readdirSync(join(dir, folder)).filter((n) => n.endsWith(".md"));
    } catch {}
    for (const n of names) {
      const { header, body } = parseEntityFile(read(dir, `${folder}/${n}`));
      if (header)
        entities.set(header.id, { path: `${folder}/${n}`, header, body });
    }
  }
  const claimsOf = (id: string): Claim[] => {
    const k = parseKnowledge(read(dir, `knowledge/${id}.md`));
    return k.ok ? [...k.claims] : [];
  };
  return {
    events: lines(read(dir, ".bardo/events.jsonl"), parseEventLine),
    dice: lines(read(dir, ".bardo/dice.jsonl"), parseDiceLine),
    config: c.config,
    entities,
    claimsOf,
  };
}

const counts = { facts: 0, names: 0 };

function compare(dir: string, step: string) {
  const w = load(dir);
  const history = factHistory(w.events);
  for (const spec of [
    { kind: "party" as const },
    ...w.config.party.map((id) => ({ kind: "character" as const, id })),
  ]) {
    const viewers = spec.kind === "party" ? w.config.party : [spec.id];
    const claims = viewers.flatMap((id) => w.claimsOf(id));
    const lens = makeLens(spec, {
      config: w.config,
      entities: w.entities,
      claims,
    });
    const who = spec.kind === "party" ? "party" : spec.id;
    const log = sightLogOf(lens, { events: w.events, dice: w.dice, claims });
    const facts = seenFacts(log);
    const names = seenNames(log);
    for (const e of w.entities.values()) {
      const believed = believedFacts(e, viewers, history, claims);
      for (const [k, list] of history) {
        if (!k.startsWith(`${e.header.id}#`) || list.length === 0) continue;
        const key = k.slice(e.header.id.length + 1);
        const folded = facts.has(k)
          ? (facts.get(k) ?? null)
          : (list[0]?.before ?? null);
        expect(folded ?? undefined, `${step}: ${who} believes ${k}`).toEqual(
          believed[key],
        );
        counts.facts++;
      }
      if (e.header.shownAs === undefined) continue;
      const own = viewers.includes(e.header.id);
      expect(
        own || (names.get(e.header.id)?.has(nameStamp(e.header.name)) ?? false),
        `${step}: ${who} knows the name of ${e.header.id}`,
      ).toBe(lens.knows(e.header.id));
      if (lens.knows(e.header.id)) counts.names++;
    }
  }
}

const lastClaim = (dir: string, who: string) =>
  [...read(dir, `knowledge/${who}.md`).matchAll(/\bk_[0-9a-f]{24}\b/g)].at(
    -1,
  )?.[0] ?? "k_000000000000000000000000";

const STEPS: readonly (readonly string[])[] = [
  ["set", "hollis", "mood=grim", "--reason", "news"],
  ["set", "hollis", "mood=calm", "--gm"],
  ["set", "wren", "role=spy"],
  ["set", "tamsin", "oath=kept"],
  ["set", "hooded-pilgrim", "--reveal", "carries"],
  ["set", "hooded-pilgrim", "--secret", "plan=flee"],
  ["learn", "wren", "Her plan.", "--secret", "hooded-pilgrim:plan"],
  ["learn", "tamsin", "Her name.", "--name", "hooded-pilgrim"],
  ["learn", "wren", "Her name.", "--name", "hooded-pilgrim"],
  ["learn", "wren", "--forget", "<last wren>"],
  ["learn", "tamsin", "--forget", "<last tamsin>"],
  ["move", "wren", "--to", "square"],
  ["move", "wren", "--to", "lantern-inn"],
  ["move", "hollis", "--to", "square"],
  ["move", "hollis", "--to", "lantern-inn"],
  ["set", "hollis", "mood=wary"],
  ["undo"],
];

const run = async (dir: string, args: readonly string[]) =>
  bardoIn(
    dir,
    ...args.map((a) =>
      a === "<last wren>"
        ? lastClaim(dir, "wren")
        : a === "<last tamsin>"
          ? lastClaim(dir, "tamsin")
          : a,
    ),
  );

describe("facts and names from sights equal the old store's", () => {
  it(
    "on the steps in order",
    async () => {
      const dir = copyExample();
      made.push(join(dir, ".."));
      await bardoIn(dir, "setup", "done");
      counts.facts = counts.names = 0;
      for (const args of STEPS) {
        await run(dir, args);
        compare(dir, args.join(" "));
      }
      expect(counts.facts).toBeGreaterThan(0);
      expect(counts.names).toBeGreaterThan(0);
    },
    300_000 * SLOW,
  );

  it(
    "on random plays (property)",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.integer({ min: 0, max: STEPS.length - 1 }), {
            minLength: 4,
            maxLength: 16,
          }),
          async (picks) => {
            const dir = copyExample();
            made.push(join(dir, ".."));
            await bardoIn(dir, "setup", "done");
            for (const [i, k] of picks.entries()) {
              const args = STEPS[k] ?? [];
              await run(dir, args);
              compare(dir, `step ${i}: ${args.join(" ")}`);
            }
          },
        ),
        { numRuns: Number(process.env.SIGHT_DIFF_RUNS ?? 6) },
      );
    },
    600_000 * SLOW,
  );
});
