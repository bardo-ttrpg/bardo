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
// - a fight tally that counts the public checks of the fight the party saw (a side in the fight);
// - nothing of the NPCs at the old mill, where the party never goes.
// Review m9-fixes P2-A: the party learns the conditions of those it arrives beside, one character
// learns one with learn --condition, and a condition added or removed in front of a party that
// believes otherwise teaches them; each view's model is folded from what its own viewers learned.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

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
  // review m17 fixes-1 P2-1: public effects over what a --gm one did, both ways: an untimed daze
  // over a timed hidden one, a timed hex over an untimed hidden one
  {
    weight: 2,
    arbitrary: fc.constantFrom(
      { kind: "pub" as const, rule: "stun" },
      { kind: "pub" as const, rule: "hexfor" },
    ),
  },
  fc.record({
    kind: fc.constant("condition" as const),
    holder: fc.constantFrom("hollis", "mira", "vask", "wren"),
    op: fc.constantFrom("add" as const, "remove" as const),
    name: fc.constantFrom("cursed", "prone", "dazed", "hexed"),
    for: fc.constantFrom(null, "10m", "1r"),
  }),
  fc.record({
    kind: fc.constant("counter" as const),
    holder: fc.constantFrom("hollis", "mira"),
  }),
  fc.record({
    kind: fc.constant("learn" as const),
    who: fc.constantFrom("wren", "tamsin"),
    holder: fc.constantFrom("hollis", "wren"),
    name: fc.constantFrom("cursed", "dazed", "hexed", "defeated"),
  }),
  fc.constant({ kind: "frail" as const }),
  fc.constant({ kind: "time" as const }),
  // a shorter wait, which a told time can end inside of (review m10-fixes-4 P2-2)
  fc.constant({ kind: "wait" as const }),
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

/** Every condition the steps can give anyone. */
const CONDITIONS = ["cursed", "prone", "dazed", "hexed", "defeated"];

/** What one standing event taught whom, and where it left the party. */
interface Entry {
  readonly seq: number;
  readonly touches: readonly {
    holder: string;
    condition: string;
    held: boolean;
    /** The party members who learned it: both, or none, but for learn and a told time's end. */
    by: readonly string[];
    /** Seen or told, not changed: an arrival, learn --condition, a told time's end. */
    observed?: true;
    /** What learn --condition told. */
    told?: true;
    /** The end of a told time: news to a view only while that time is its latest news. */
    toldEnd?: true;
  }[];
  readonly place: string;
  readonly fight: null | { readonly checks: number };
}

type Touch = Entry["touches"][number];
const touchKey = (t: { holder: string; condition: string }) =>
  `${t.holder}#${t.condition}`;
/** Whether a told time's end is news to `viewers`: that time is their latest news of it. */
const toldCounts = (
  last: Touch | undefined,
  end: Touch,
  viewers: readonly string[],
) =>
  last?.told === true &&
  last.by.some((b) => viewers.includes(b) && end.by.includes(b));
/**
 * Whether `member`'s latest news of a condition is a told time no change has followed: a meeting
 * leaves them that news.
 */
const toldStill = (
  stack: readonly Entry[],
  member: string,
  holder: string,
  condition: string,
) => {
  const list = stack
    .flatMap((e) => e.touches)
    .filter((t) => t.holder === holder && t.condition === condition);
  const i = list.findLastIndex((t) => t.by.includes(member));
  return (
    i >= 0 &&
    list[i]?.told === true &&
    list.slice(i + 1).every((t) => t.observed === true)
  );
};

/** What `viewers` (the party, or one character) believe of each person's conditions. */
const fold = (stack: readonly Entry[], viewers: readonly string[] = PARTY) => {
  const known = new Map<string, Set<string>>();
  const last = new Map<string, Touch>();
  for (const e of stack)
    for (const t of e.touches) {
      if (!t.by.some((b) => viewers.includes(b))) continue;
      if (t.toldEnd && !toldCounts(last.get(touchKey(t)), t, viewers)) continue;
      last.set(touchKey(t), t);
      const s = known.get(t.holder) ?? new Set<string>();
      if (t.held) s.add(t.condition);
      else s.delete(t.condition);
      known.set(t.holder, s);
    }
  const top = stack.at(-1);
  return {
    known,
    last,
    place: top?.place ?? "lantern-inn",
    fight: top ? top.fight : null,
  };
};

describe("counters and conditions in random play follow the visibility rule", () => {
  it(
    "every player view shows only what the party witnessed (property)",
    async () => {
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
                expect(
                  r.code,
                  `${args.join(" ")}: ${r.stdout}${r.stderr}`,
                ).toBe(0);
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
              await rule("stun", "hit: target gains dazed");
              await rule("hexfor", "hit: target gains hexed for 10m");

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
              // the truth of someone's conditions, from their file
              const truthOf = (id: string) => {
                const f = readFileSync(
                  join(
                    dir,
                    PARTY.includes(id) ? "characters" : "npcs",
                    `${id}.md`,
                  ),
                  "utf8",
                );
                const m = /\nconditions:\n((?: {2}- .*\n)+)/.exec(f);
                return m?.[1]
                  ? m[1]
                      .trim()
                      .split("\n")
                      .map((l) => l.replace(/^\s*- /, "").trim())
                  : [];
              };
              const forbiddenEnds: {
                seq: number;
                text: string;
                /** The views it must not show in: "party", or a character's id. */
                views: string[];
              }[] = [];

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
                  case "pub":
                    return [
                      "roll",
                      "--check",
                      s.rule,
                      "--who",
                      "hollis",
                      "--target",
                      "wren",
                      "--reason",
                      "shove",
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
                  case "wait":
                    return ["time", "advance", "5m"];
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
                  case "learn":
                    return [
                      "learn",
                      s.who,
                      `told of ${s.holder}`,
                      "--condition",
                      `${s.holder}:${s.name}`,
                    ];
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
                  const by = (seen: boolean) => (seen ? PARTY : []);
                  const touches: Entry["touches"][number][] = [];
                  if (ev.command === "condition")
                    touches.push({
                      holder: String(d.id),
                      condition: String(d.name),
                      held: d.op === "add",
                      by: by(seenAt(String(d.id))),
                    });
                  if (ev.command === "counter" && d.defeated === true)
                    touches.push({
                      holder: String(d.id),
                      condition: "defeated",
                      held: true,
                      by: by(seenAt(String(d.id))),
                    });
                  if (ev.command === "learn" && s.kind === "learn")
                    touches.push({
                      holder: s.holder,
                      condition: s.name,
                      held: truthOf(s.holder).includes(s.name),
                      by: [s.who],
                      observed: true,
                      told: true,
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
                          by: by(seen(a.who)),
                        });
                    for (const id of fx.defeated)
                      touches.push({
                        holder: id,
                        condition: "defeated",
                        held: true,
                        by: by(seen(id)),
                      });
                  }
                  const ended = (Array.isArray(d.ended) ? d.ended : []) as {
                    holder: string;
                    condition: string;
                    told?: boolean;
                    witnesses?: string[];
                  }[];
                  // each view hears of an end it knew of and saw, or of a told time that was its
                  // latest news; the end of one told time, where the view had later news, it does not
                  const allowed = new Map<string, Set<string>>();
                  const endTouches = ended.map((x): Touch => {
                    const seen = seenAt(x.holder);
                    return x.told
                      ? {
                          holder: x.holder,
                          condition: x.condition,
                          held: false,
                          by: (x.witnesses ?? []).filter((w) =>
                            PARTY.includes(w),
                          ),
                          observed: true,
                          toldEnd: true,
                        }
                      : {
                          holder: x.holder,
                          condition: x.condition,
                          held: false,
                          by: by(seen),
                        };
                  });
                  for (const t of endTouches) {
                    const ok = allowed.get(touchKey(t)) ?? new Set<string>();
                    for (const v of ["party", ...PARTY]) {
                      const viewers = v === "party" ? PARTY : [v];
                      const f = fold(stack, viewers);
                      if (!t.by.some((b) => viewers.includes(b))) continue;
                      if (!f.known.get(t.holder)?.has(t.condition)) continue;
                      if (
                        t.toldEnd &&
                        !toldCounts(f.last.get(touchKey(t)), t, viewers)
                      )
                        continue;
                      ok.add(v);
                    }
                    allowed.set(touchKey(t), ok);
                  }
                  for (const [key, ok] of allowed) {
                    const [holder = "", condition = ""] = key.split("#");
                    const views = ["party", ...PARTY].filter((v) => !ok.has(v));
                    if (views.length)
                      forbiddenEnds.push({
                        seq: ev.seq,
                        text: `${NAMES[holder] ?? holder} is no longer ${condition}`,
                        views,
                      });
                  }
                  touches.push(...endTouches);
                  // arriving where someone is, the party sees their conditions as they are
                  if (ev.command === "travel" && place !== model.place)
                    for (const holder of ["hollis", "vask", "mira"])
                      if (placeOf(holder, place) === place) {
                        const now = truthOf(holder);
                        for (const condition of CONDITIONS)
                          touches.push({
                            holder,
                            condition,
                            held: now.includes(condition),
                            by: PARTY.filter(
                              (p) => !toldStill(stack, p, holder, condition),
                            ),
                            observed: true,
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
                  // a check of the fight (fight.ts: a side in its order) that the party saw: any
                  // public one with Wren or Hollis on a side, whoever rolls it (Hollis's public stun
                  // and hex too, review m17 fixes-1); a --gm one never, nor the far one at the mill
                  if (
                    ev.command === "roll" &&
                    d.gm !== true &&
                    typeof d.check === "string" &&
                    [d.who, d.vs, d.target].some(
                      (x) => x === "wren" || x === "hollis",
                    ) &&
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
                        if (!f.views.includes(as ?? "party")) continue;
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
                if (s.kind === "far")
                  expect(own).not.toMatch(/Mira|dazed|takes/);
                // no NPC counter value, and no value of wren's mark only --gm checks changed
                // a whole number, never six digits inside an id's hex (a claim id such as
                // k_198ab0ab9e52ef9005197a70, seed 622704666)
                for (const n of ownAndAll.match(
                  /(?<![0-9a-z_])\d{6}(?![0-9a-z])/gi,
                ) ?? []) {
                  const v = Number(n);
                  for (const base of [H0, V0, M0])
                    expect(v > base - 1000 && v <= base, `NPC value ${v}`).toBe(
                      false,
                    );
                  expect(v > W0 - 1000 && v < W0, `--gm mark ${v}`).toBe(false);
                }
                // each person's conditions are exactly those the view's viewers learned
                for (const { as, data } of sceneJson) {
                  const known = fold(stack, as ? [as] : PARTY).known;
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
                    const want = p.id
                      ? [...(known.get(p.id) ?? [])].sort()
                      : [];
                    expect(
                      [...(p.conditions ?? [])].sort(),
                      `${as ?? "party"} sees ${p.id ?? "someone"}`,
                    ).toEqual(want);
                    // a condition added or removed in front of them is then as they believe it,
                    // whatever they believed before (a change, or none, that teaches them)
                    if (
                      s.kind === "condition" &&
                      r.code === 0 &&
                      p.id === s.holder &&
                      (PARTY.includes(s.holder) ||
                        placeOf(s.holder, fold(stack).place) ===
                          fold(stack).place)
                    )
                      expect(
                        (p.conditions ?? []).includes(s.name),
                        `${as ?? "party"} after ${s.op} ${s.name}`,
                      ).toBe(s.op === "add");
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
          numRuns: Number(process.env.HELD_RUNS ?? 12) + 7,
          examples: [
            // a claim id whose hex holds six digits in the range of Wren's mark (seed 622704666)
            [
              [
                { kind: "far" },
                {
                  kind: "learn",
                  who: "tamsin",
                  holder: "hollis",
                  name: "cursed",
                },
                { kind: "travel", to: "square" },
                { kind: "frail" },
                { kind: "jab" },
              ],
              520,
              true,
            ] as never,
            // review m17 fixes-1: Hollis's public stun in a fight counts in its tally (seed 498104465)
            [
              [
                { kind: "pub", rule: "stun" },
                {
                  kind: "learn",
                  who: "wren",
                  holder: "hollis",
                  name: "cursed",
                },
                { kind: "fight", action: "end" },
                { kind: "wait" },
                { kind: "gm", rule: "jab" },
              ],
              0,
              true,
            ] as never,
            // review m17 fixes-1 P2-1: a public effect over a --gm one, both ways
            [
              [
                { kind: "gm", rule: "jab" },
                { kind: "pub", rule: "stun" },
                { kind: "time" },
                { kind: "frail" },
              ],
              0,
              false,
            ] as never,
            [
              [
                { kind: "gm", rule: "hexmark" },
                { kind: "pub", rule: "hexfor" },
                { kind: "time" },
                { kind: "frail" },
              ],
              0,
              false,
            ] as never,
            // review m17: a public daze over one a --gm jab timed, then the timer's minute: the
            // party saw it added with no end, so the truth keeps it with none
            [
              [
                { kind: "gm", rule: "jab" },
                { kind: "wait" },
                { kind: "undo" },
                {
                  kind: "condition",
                  holder: "wren",
                  op: "add",
                  name: "dazed",
                  for: null,
                },
                { kind: "time" },
                { kind: "frail" },
              ],
              0,
              false,
            ] as never,
            // review m10-fixes-4 P2-2: Tamsin is told a --gm daze's time, then Wren a later, longer
            // one. The party's latest news is Wren's, so the end of Tamsin's told time (minute 10)
            // ends the daze for Tamsin alone: the party and Wren still see it, until minute 15
            [
              [
                { kind: "gm", rule: "jab" },
                { kind: "learn", who: "tamsin", holder: "wren", name: "dazed" },
                { kind: "wait" },
                { kind: "gm", rule: "jab" },
                { kind: "learn", who: "wren", holder: "wren", name: "dazed" },
                { kind: "wait" },
                { kind: "wait" },
              ],
              0,
              false,
            ],
            // learn --condition reveals a --gm timed condition with its time left: the learner's
            // belief ends when that time runs out (seed 1447519616)
            [
              [
                { kind: "gm", rule: "jab" },
                { kind: "learn", who: "wren", holder: "wren", name: "dazed" },
                { kind: "time" },
                { kind: "gm", rule: "jab" },
              ],
              0,
              false,
            ],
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
            // review m9-fixes P2-A: a timed condition that ended while the party was away, then
            // their return; a --gm condition taught by a re-add and by learn, to one of them
            [
              [
                {
                  kind: "condition",
                  holder: "hollis",
                  op: "add",
                  name: "cursed",
                  for: "10m",
                },
                { kind: "travel", to: "square" },
                { kind: "time" },
                { kind: "travel", to: "lantern-inn" },
              ],
              11,
              false,
            ],
            [
              [
                { kind: "gm", rule: "hexmark" },
                { kind: "learn", who: "wren", holder: "wren", name: "hexed" },
                {
                  kind: "condition",
                  holder: "wren",
                  op: "remove",
                  name: "hexed",
                  for: null,
                },
                { kind: "gm", rule: "hexmark" },
                {
                  kind: "condition",
                  holder: "wren",
                  op: "add",
                  name: "hexed",
                  for: null,
                },
                { kind: "undo" },
                {
                  kind: "condition",
                  holder: "wren",
                  op: "add",
                  name: "hexed",
                  for: "10m",
                },
              ],
              5,
              false,
            ],
          ],
        },
      );
    },
    600_000 * SLOW,
  );
});
