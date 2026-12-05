// Review m2 r2: a property over random campaigns. NPCs get random names, shown_as values that
// may hold another NPC's hidden name (chains and cycles), and random secret values, which are
// also repeated in their public prose, in a recorded event and in a party member's fact. The
// party output of scene, history, set, give, table, a check's effects, module, guide and an error must never contain a hidden name, or a secret
// value of at least the minimum length, in text or in --json. In-process runs only.
//
// Review m2 r3: a name may also be one of Bardo's own words (End, Party, Turn: F4), the prose
// may hold the name split by a control or invisible character (F3), and a secret number also
// stands inside a time and an id in the prose (F5). A name that is one of Bardo's words is
// looked for where the campaign put it, since Bardo's own text uses the word too.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROTOCOL_WORDS } from "@bardo/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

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
// Names that are words of Bardo's own output (review m2 r3 F4).
const BARDO_WORDS = [
  "End",
  "Party",
  "Turn",
  "Order",
  "Round",
  "Scene",
  "Fight",
  "Status",
  "Rule",
  "Check",
  "Start",
  "Join",
  "Leave",
  "Kind",
  "View",
].filter((w) => PROTOCOL_WORDS.has(w.toLowerCase()));
// Control and invisible characters a pasted name may hold (review m2 r3 F3).
const SPLITTERS = ["\u001b", "\u0007", "\u0085", "\u200b", "\u202e", "\u00ad"];

const npcSpec = fc.record({
  name: fc.oneof(
    { weight: 3, arbitrary: word.map(cap) },
    { weight: 1, arbitrary: fc.constantFrom(...BARDO_WORDS) },
  ),
  splitter: fc.constantFrom(...SPLITTERS),
  // the index of another NPC whose hidden name the shown_as holds, or none
  holds: fc.option(fc.nat({ max: 3 }), { nil: undefined }),
  secretWord: fc.option(word, { nil: undefined }),
  secretNumber: fc.option(fc.integer({ min: 10_000, max: 999_999 }), {
    nil: undefined,
  }),
});

const wordRe = (s: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}_])${s}(?![\\p{L}\\p{N}_])`, "iu");
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Where the campaign put a name: in its own prose, in the record, in an error. */
const placedRe = (n: string) =>
  new RegExp(
    `\\b${n} (mutters|waits|whispers|is already)\\b|\\bto ${n} about\\b|friend of ${n}\\b`,
    "u",
  );
const isBardoWord = (n: string) => PROTOCOL_WORDS.has(n.toLowerCase());

describe("random campaigns keep every hidden name and secret value out of party views", () => {
  it(
    "scene, history and an error, in text and --json (property)",
    async () => {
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
              const split = (n: { name: string; splitter: string }) =>
                `${n.name.slice(0, 2)}${n.splitter}${n.name.slice(2)}`;
              const numbers = npcs.flatMap((n) =>
                n.secretNumber ? [n.secretNumber] : [],
              );
              npcs.forEach((n, i) => {
                const other =
                  n.holds === undefined ? undefined : names[n.holds];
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
                  `---\nbardo: npc\nid: npc-${i}\nname: "${n.name}"\nshown_as: "${shownAs}"\nat: lantern-inn\n${secret.length ? `secret:\n${secret.join("\n")}\n` : ""}---\n\n${n.name} mutters ${secrets.join(" and ") || "nothing"}.\n\n${split(n)} waits${numbers.map((x) => ` until 00:${x} in room r-${x}`).join(",")}.\n`,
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
              // M7: set and give name the NPC; module and guide print Bardo's own text.
              await run("set", "npc-0", "mood=calm");
              await run("set", "npc-0", "--reveal", "nothing-secret");
              await run(
                "give",
                "brass-key",
                "--to",
                "npc-0",
                "--force",
                "--reason",
                "found",
              );
              // M8: a player table whose entry names them, shown and rolled.
              expect(
                (
                  await bardoIn(
                    dir,
                    "table",
                    "add",
                    "rumours",
                    "--name",
                    "Rumours",
                    "--entry",
                    `${names.join(" whispers to ")} about ${secrets.join(", ") || "rain"}.`,
                    "--entry",
                    "2: nothing new.",
                  )
                ).code,
              ).toBe(0);
              await run("table");
              await run("table", "show", "rumours");
              await run(
                "table",
                "roll",
                "rumours",
                "--who",
                "wren",
                "--count",
                "3",
                "--reason",
                "ear",
              );
              // M9: a check whose effects land on them, applied and shown.
              for (const args of [
                ["counter", "npc-0", "hp", "=5"],
                [
                  "rules",
                  "add",
                  "jab",
                  "--roll",
                  "d6",
                  "--band",
                  "4+:hit",
                  "--band=-3:miss",
                  "--effect",
                  "hit: target hp -1d4",
                  "--effect",
                  "hit: target gains dazed for 10m",
                  "--effect",
                  "miss: target gains wary",
                ],
                ["rules", "approve", "jab"],
              ])
                expect((await bardoIn(dir, ...args)).code, args.join(" ")).toBe(
                  0,
                );
              await run(
                "roll",
                "--check",
                "jab",
                "--who",
                "wren",
                "--target",
                "npc-0",
                "--reason",
                "jab",
              );
              await run("roll", "--check", "jab", "--who", "wren");
              await run("module");
              await run("guide");
              await run("history");
              await run("history", "--as", "wren");
              const all = outs.join("\n");
              for (const n of npcs) {
                if (isBardoWord(n.name))
                  expect(all).not.toMatch(placedRe(n.name));
                else expect(all).not.toMatch(wordRe(n.name));
                expect(all).not.toMatch(placedRe(escapeRe(split(n))));
                expect(all).not.toMatch(
                  new RegExp(
                    escapeRe(JSON.stringify(split(n)).slice(1, -1)),
                    "iu",
                  ),
                );
              }
              // a secret number is never hidden by value (issue #67): only words are searched for,
              // and the party's own equal number shows as it is
              for (const s of secrets)
                if (!/^\d+$/.test(s)) expect(all).not.toMatch(wordRe(s));
              if (luck !== undefined)
                expect(all).toMatch(new RegExp(`luck\\D{0,12}${luck}\\b`));
              expect(all).toMatch(/ALREADY_IN_FIGHT/);
            } finally {
              cleanup(join(dir, ".."));
            }
          },
        ),
        { numRuns: 20 },
      );
    },
    120_000 * SLOW,
  );
});
