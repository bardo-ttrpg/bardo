// Review m9-effects P1-1 to P2-4: one visibility rule for counters and conditions, as a property
// over random play. Each run takes the example campaign with a defeat rule and a round length,
// and plays a random sequence of checks with effects (the party's, NPC on NPC elsewhere, --gm on
// a party character), counter and condition changes by hand (some timed), time passing, travel,
// fight rounds, a defeat, the fight's end and undo. After every step, every player view (scene,
// history, the fight, each for the party and each character, in text and --json, and the step's
// own output) must show:
// - no value of an NPC's counter: their hp start at numbers nothing else uses;
// - no value of a party character's counter that only --gm checks changed;
// - exactly the conditions of each person the party witnessed come, go or end (a model of the
//   rule, folded over the steps that stand);
// - no condition ending the party did not see end, of one they knew of;
// - a fight tally that counts only the party's own checks of the fight;
// - nothing of the NPCs at the old mill, where the party never goes.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

const PARTY = ["wren", "tamsin"];
const NAMES: Record<string, string> = {
  wren: "Wren",
  tamsin: "Tamsin",
  hollis: "Hollis",
  vask: "Vask",
  mira: "Mira",
};

const step = fc.oneof(
  { weight: 3, arbitrary: fc.constant({ kind: "jab" as const }) },
  fc.constant({ kind: "far" as const }),
  {
    weight: 2,
    arbitrary: fc.constantFrom(
      { kind: "gm" as const, rule: "jab" },
      { kind: "gm" as const, rule: "hexmark" },
    ),
  },
  fc.record({
    kind: fc.constant("condition" as const),
    holder: fc.constantFrom("hollis", "mira", "vask", "wren"),
    op: fc.constantFrom("add" as const, "remove" as const),
    name: fc.constantFrom("cursed", "prone"),
    for: fc.constantFrom(null, "10m", "1r"),
  }),
  fc.record({
    kind: fc.constant("counter" as const),
    holder: fc.constantFrom("hollis", "mira"),
  }),
  fc.constant({ kind: "frail" as const }),
  fc.constant({ kind: "time" as const }),
  fc.constantFrom(
    { kind: "travel" as const, to: "square" },
    { kind: "travel" as const, to: "lantern-inn" },
  ),
  {
    weight: 3,
    arbitrary: fc.constantFrom(
      { kind: "fight" as const, action: "start" },
      { kind: "fight" as const, action: "turn" },
      { kind: "fight" as const, action: "end" },
    ),
  },
  fc.constant({ kind: "undo" as const }),
);
type Step = typeof step extends fc.Arbitrary<infer S> ? S : never;

interface Ev {
  readonly seq: number;
  readonly command: string;
  readonly summary: string;
  readonly undoes: number | null;
  readonly data: Record<string, unknown>;
}

/** What one standing event taught the party, and where it left them. */
interface Entry {
  readonly seq: number;
  readonly touches: readonly {
    holder: string;
    condition: string;
    held: boolean;
    seen: boolean;
  }[];
  readonly place: string;
  readonly fight: null | { readonly checks: number };
}

const fold = (stack: readonly Entry[]) => {
  const known = new Map<string, Set<string>>();
  for (const e of stack)
    for (const t of e.touches) {
      if (!t.seen) continue;
      const s = known.get(t.holder) ?? new Set<string>();
      if (t.held) s.add(t.condition);
      else s.delete(t.condition);
      known.set(t.holder, s);
    }
  const last = stack.at(-1);
  return {
    known,
    place: last?.place ?? "lantern-inn",
    fight: last ? last.fight : null,
  };
};

describe("counters and conditions in random play follow the visibility rule", () => {
  it("every player view shows only what the party witnessed (property)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(step, { minLength: 4, maxLength: 14 }),
        fc.integer({ min: 0, max: 99_999 }),
        fc.boolean(),
        async (rest, salt, fightFirst) => {
          const steps: Step[] = fightFirst
            ? [{ kind: "fight", action: "start" }, ...rest]
            : rest;
          const dir = copyExample();
          const H0 = 300_000 + salt;
          const V0 = 500_000 + salt;
          const M0 = 700_000 + salt;
          const W0 = 900_000 + salt;
          try {
            const must = async (...args: string[]) => {
              const r = await bardoIn(dir, ...args);
              expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(
                0,
              );
            };
            await must(
              "fight",
              "settings",
              "--round",
              "1m",
              "--defeat",
              "hp<=0",
            );
            for (const [name, hp] of [
              ["Vask", V0],
              ["Mira", M0],
            ] as const)
              await must(
                "add",
                "npc",
                name,
                "--at",
                "old-mill",
                "--counter",
                `hp=${hp}`,
                "--fact",
                "pow=20",
              );
            await must("set", "wren", "pow=20");
            await must("set", "hollis", "pow=20");
            await must("counter", "hollis", "hp", `=${H0}`);
            await must("counter", "wren", "mark", `=${W0}`);
            const rule = async (id: string, ...effects: string[]) => {
              await must(
                "rules",
                "add",
                id,
                "--roll",
                "1d6+POW",
                "--band",
                "21+:hit",
                "--band=-20:miss",
                ...effects.flatMap((e) => ["--effect", e]),
              );
              await must("rules", "approve", id);
            };
            await rule(
              "jab",
              "hit: target hp -1d4",
              "hit: target gains dazed for 10m",
            );
            await rule(
              "hexmark",
              "hit: target mark -1d3",
              "hit: target gains hexed",
            );

            const eventsNow = (): Ev[] =>
              readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
                .trim()
                .split("\n")
                .map((l) => JSON.parse(l));
            const placeOf = (id: string, partyAt: string) =>
              PARTY.includes(id)
                ? partyAt
                : id === "vask" || id === "mira"
                  ? "old-mill"
                  : "lantern-inn";
            const stack: Entry[] = [];
            const forbiddenEnds: { seq: number; text: string }[] = [];

            const argsOf = (s: Step) => {
              switch (s.kind) {
                case "jab":
                  return [
                    "roll",
                    "--check",
                    "jab",
                    "--who",
                    "wren",
                    "--target",
                    "hollis",
                    "--reason",
                    "jab",
                  ];
                case "far":
                  return [
                    "roll",
                    "--check",
                    "jab",
                    "--who",
                    "vask",
                    "--target",
                    "mira",
                    "--reason",
                    "far",
                  ];
                case "gm":
                  return [
                    "roll",
                    "--gm",
                    "--check",
                    s.rule,
                    "--who",
                    "hollis",
                    "--target",
                    "wren",
                    "--reason",
                    "trap",
                  ];
                case "condition":
                  return [
                    "condition",
                    s.holder,
                    s.op,
                    s.name,
                    ...(s.op === "add" && s.for ? ["--for", s.for] : []),
                  ];
                case "counter":
                  return ["counter", s.holder, "hp", "-1"];
                case "frail":
                  return ["counter", "hollis", "hp", "=1"];
                case "time":
                  return ["time", "advance", "15m"];
                case "travel":
                  return ["travel", "wren", "tamsin", "--to", s.to];
                case "fight":
                  return s.action === "start"
                    ? [
                        "fight",
                        "start",
                        "wren",
                        "hollis",
                        "--order",
                        "wren,hollis",
                      ]
                    : ["fight", s.action];
                case "undo":
                  return ["undo"];
              }
            };

            for (const [i, s] of steps.entries()) {
              const model = fold(stack);
              if (s.kind === "undo" && stack.length === 0) continue;
              const before = eventsNow().length;
              const json = i % 2 === 0 ? ["--json"] : [];
              const r = await bardoIn(dir, ...argsOf(s), ...json);
              const own = r.stdout + r.stderr;
              const evs = eventsNow();
              const ev = evs.length > before ? evs.at(-1) : undefined;
              if (ev && ev.undoes !== null) stack.pop();
              else if (ev) {
                const d = ev.data;
                const place =
                  ev.command === "travel" && typeof d.to === "string"
                    ? d.to
                    : model.place;
                const seenAt = (holder: string) =>
                  PARTY.includes(holder) || placeOf(holder, place) === place;
                const touches: Entry["touches"][number][] = [];
                if (ev.command === "condition")
                  touches.push({
                    holder: String(d.id),
                    condition: String(d.name),
                    held: d.op === "add",
                    seen: seenAt(String(d.id)),
                  });
                if (ev.command === "counter" && d.defeated === true)
                  touches.push({
                    holder: String(d.id),
                    condition: "defeated",
                    held: true,
                    seen: seenAt(String(d.id)),
                  });
                const fx = d.effects as
                  | {
                      applied: {
                        kind: string;
                        who: string;
                        condition?: string;
                        op?: string;
                      }[];
                      defeated: string[];
                    }
                  | undefined;
                if (ev.command === "roll" && fx) {
                  const sides = [d.who, d.vs, d.target].filter(
                    (x): x is string => typeof x === "string",
                  );
                  const seen = (holder: string) =>
                    d.gm !== true &&
                    (sides.some((x) => PARTY.includes(x)) ||
                      sides.some((x) => placeOf(x, place) === place) ||
                      seenAt(holder));
                  for (const a of fx.applied)
                    if (a.kind === "condition" && a.condition)
                      touches.push({
                        holder: a.who,
                        condition: a.condition,
                        held: a.op === "add",
                        seen: seen(a.who),
                      });
                  for (const id of fx.defeated)
                    touches.push({
                      holder: id,
                      condition: "defeated",
                      held: true,
                      seen: seen(id),
                    });
                }
                for (const x of (Array.isArray(d.ended) ? d.ended : []) as {
                  holder: string;
                  condition: string;
                }[]) {
                  const seen = seenAt(x.holder);
                  if (!(seen && model.known.get(x.holder)?.has(x.condition)))
                    forbiddenEnds.push({
                      seq: ev.seq,
                      text: `${NAMES[x.holder] ?? x.holder} is no longer ${x.condition}`,
                    });
                  touches.push({
                    holder: x.holder,
                    condition: x.condition,
                    held: false,
                    seen,
                  });
                }
                let fight = model.fight;
                if (ev.command === "fight" && d.action === "start")
                  fight = { checks: 0 };
                if (ev.command === "fight" && d.action === "end") {
                  // the tally counts the party's own checks of this fight, never a --gm one
                  const out = JSON.parse(
                    (json.length
                      ? r.stdout
                      : (await bardoIn(dir, "history", "--json", "-n", "1"))
                          .stdout
                    )
                      .trim()
                      .split("\n")
                      .at(-1) ?? "{}",
                  );
                  const text = json.length
                    ? String(out.data.tallyText)
                    : String(out.data.events.at(-1)?.summary);
                  const n = fight?.checks ?? 0;
                  expect(text).toContain(
                    n === 0 ? "no checks" : `${n} check${n === 1 ? "" : "s"}`,
                  );
                  fight = null;
                }
                if (
                  ev.command === "roll" &&
                  d.who === "wren" &&
                  d.gm !== true &&
                  fight
                )
                  fight = { checks: fight.checks + 1 };
                stack.push({ seq: ev.seq, touches, place, fight });
              }

              // every player view after the step
              const views: string[] = [];
              const sceneJson: { as: string | null; data: unknown }[] = [];
              for (const as of [null, "wren", "tamsin"]) {
                const a = as ? ["--as", as] : [];
                for (const j of [[], ["--json"]]) {
                  const sc = await bardoIn(dir, "scene", ...a, ...j);
                  views.push(sc.stdout + sc.stderr);
                  if (j.length) sceneJson.push({ as, data: sc.json?.data });
                  const h = await bardoIn(
                    dir,
                    "history",
                    "-n",
                    "200",
                    ...a,
                    ...j,
                  );
                  views.push(h.stdout + h.stderr);
                  if (j.length)
                    for (const f of forbiddenEnds) {
                      const line = (
                        (h.json?.data ?? { events: [] }) as {
                          events: { seq: number; summary: string }[];
                        }
                      ).events.find((e) => e.seq === f.seq);
                      expect(
                        line?.summary ?? "",
                        `${as}: ${f.text}`,
                      ).not.toContain(f.text);
                    }
                }
              }
              for (const j of [[], ["--json"]]) {
                const f = await bardoIn(dir, "fight", ...j);
                views.push(f.stdout + f.stderr);
              }
              const elsewhere =
                s.kind === "far" ||
                ((s.kind === "condition" || s.kind === "counter") &&
                  (s.holder === "vask" || s.holder === "mira"));
              const all = [
                ...views,
                ...(elsewhere || s.kind === "gm" ? [] : [own]),
              ].join("\n");
              // a --gm step's own output is the GM's view
              const ownAndAll = [
                ...views,
                ...(s.kind === "gm" ? [] : [own]),
              ].join("\n");
              // nothing of the NPCs at the old mill, but the step that named them
              expect(all).not.toMatch(/\bVask\b|\bMira\b/);
              if (s.kind === "far") expect(own).not.toMatch(/Mira|dazed|takes/);
              // no NPC counter value, and no value of wren's mark only --gm checks changed
              for (const n of ownAndAll.match(/\d{6}/g) ?? []) {
                const v = Number(n);
                for (const base of [H0, V0, M0])
                  expect(v > base - 1000 && v <= base, `NPC value ${v}`).toBe(
                    false,
                  );
                expect(v > W0 - 1000 && v < W0, `--gm mark ${v}`).toBe(false);
              }
              // each person's conditions are exactly those the party witnessed
              const known = fold(stack).known;
              for (const { as, data } of sceneJson) {
                const v = data as {
                  scenes: {
                    present: { id?: string; conditions?: string[] }[];
                  }[];
                  sheet?: {
                    id: string;
                    conditions?: string[];
                    counters: Record<string, unknown>;
                  };
                };
                const people = [
                  ...v.scenes.flatMap((p) => p.present),
                  ...(v.sheet ? [v.sheet] : []),
                ];
                for (const p of people) {
                  const want = p.id ? [...(known.get(p.id) ?? [])].sort() : [];
                  expect(
                    [...(p.conditions ?? [])].sort(),
                    `${as ?? "party"} sees ${p.id ?? "someone"}`,
                  ).toEqual(want);
                }
                // wren's counters only --gm checks changed stay as the party knew them
                if (as === "wren") {
                  expect(v.sheet?.counters.mark).toBe(W0);
                  expect(v.sheet?.counters.hp).toBe(8);
                }
              }
            }
          } finally {
            cleanup(join(dir, ".."));
          }
        },
      ),
      {
        numRuns: Number(process.env.HELD_RUNS ?? 12),
        examples: [
          // the tally leaves a --gm check out, and a check of NPCs elsewhere
          [
            [
              { kind: "gm", rule: "jab" },
              { kind: "fight", action: "end" },
              { kind: "jab" },
              { kind: "jab" },
            ],
            0,
            true,
          ],
          [
            [
              { kind: "far" },
              { kind: "jab" },
              { kind: "fight", action: "end" },
              { kind: "undo" },
            ],
            7,
            true,
          ],
          // a condition added where the party was not, seen later; one that ends where they are not
          [
            [
              { kind: "travel", to: "square" },
              {
                kind: "condition",
                holder: "hollis",
                op: "add",
                name: "cursed",
                for: "10m",
              },
              { kind: "travel", to: "lantern-inn" },
              { kind: "time" },
            ],
            3,
            false,
          ],
        ],
      },
    );
  }, 600_000);
});
