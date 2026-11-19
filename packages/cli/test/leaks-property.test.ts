// Review m2 r2: a property over random campaigns. NPCs get random names, shown_as values that
// may hold another NPC's hidden name (chains and cycles), and random secret values, which are
// also repeated in their public prose, in a recorded event and in a party member's fact. The
// party output of scene, history and an error must never contain a hidden name, or a secret
// value of at least the minimum length, in text or in --json. In-process runs only.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROTOCOL_WORDS } from "@bardo/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const C = "bdfgklmnprstvz";
const V = "aeiou";
/** A made-up word: two or three syllables, never a word Bardo's output uses. */
const word = fc
  .array(
    fc.tuple(
      fc.constantFrom(...C),
      fc.constantFrom(...V),
      fc.constantFrom(...C),
    ),
    { minLength: 2, maxLength: 3 },
  )
  .map((ss) => ss.map((s) => s.join("")).join(""))
  .filter((w) => !PROTOCOL_WORDS.has(w));
const cap = (w: string) => w[0]?.toUpperCase() + w.slice(1);

const npcSpec = fc.record({
  name: word.map(cap),
  // the index of another NPC whose hidden name the shown_as holds, or none
  holds: fc.option(fc.nat({ max: 3 }), { nil: undefined }),
  secretWord: fc.option(word, { nil: undefined }),
  secretNumber: fc.option(fc.integer({ min: 10_000, max: 999_999 }), {
    nil: undefined,
  }),
});

const wordRe = (s: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}_])${s}(?![\\p{L}\\p{N}_])`, "iu");

describe("random campaigns keep every hidden name and secret value out of party views", () => {
  it("scene, history and an error, in text and --json (property)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(npcSpec, {
          minLength: 1,
          maxLength: 4,
          selector: (n) => n.name.toLowerCase(),
        }),
        async (npcs) => {
          const dir = copyExample();
          try {
            const names = npcs.map((n) => n.name);
            const secrets = npcs.flatMap((n) => [
              ...(n.secretWord ? [n.secretWord] : []),
              ...(n.secretNumber ? [String(n.secretNumber)] : []),
            ]);
            npcs.forEach((n, i) => {
              const other = n.holds === undefined ? undefined : names[n.holds];
              const shownAs =
                other !== undefined && other !== n.name
                  ? `a friend of ${other}`
                  : `a quiet stranger ${i}`;
              const secret = [
                ...(n.secretWord ? [`  word: "${n.secretWord}"`] : []),
                ...(n.secretNumber ? [`  number: ${n.secretNumber}`] : []),
              ];
              writeFileSync(
                join(dir, `npcs/npc-${i}.md`),
                `---\nbardo: npc\nid: npc-${i}\nname: "${n.name}"\nshown_as: "${shownAs}"\nat: lantern-inn\n${secret.length ? `secret:\n${secret.join("\n")}\n` : ""}---\n\n${n.name} mutters ${secrets.join(" and ") || "nothing"}.\n`,
              );
            });
            const luck = npcs.find((n) => n.secretNumber)?.secretNumber;
            if (luck !== undefined) {
              const p = join(dir, "characters/wren.md");
              writeFileSync(
                p,
                readFileSync(p, "utf8").replace(
                  "facts:\n",
                  `facts:\n  luck: ${luck}\n`,
                ),
              );
            }
            const outs: string[] = [];
            const run = async (...args: string[]) => {
              for (const json of [false, true]) {
                const r = await bardoIn(
                  dir,
                  ...args,
                  ...(json ? ["--json"] : []),
                );
                outs.push(r.stdout + r.stderr);
              }
            };
            await run("scene");
            await run("scene", "--as", "wren");
            await bardoIn(
              dir,
              "record",
              `${names.join(" whispers to ")} about ${secrets.join(", ") || "rain"}.`,
            );
            expect(
              (await bardoIn(dir, "fight", "start", "wren", "npc-0")).code,
            ).toBe(0);
            await run("fight", "join", "npc-0"); // ALREADY_IN_FIGHT names her
            await run("fight");
            await run("history");
            await run("history", "--as", "wren");
            const all = outs.join("\n");
            for (const n of names) expect(all).not.toMatch(wordRe(n));
            for (const s of secrets) expect(all).not.toMatch(wordRe(s));
            expect(all).toMatch(/ALREADY_IN_FIGHT/);
          } finally {
            cleanup(join(dir, ".."));
          }
        },
      ),
      { numRuns: 20 },
    );
  }, 120_000);
});
