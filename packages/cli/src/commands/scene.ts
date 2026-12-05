import {
  amountText,
  baseCurrencyOf,
  bondText,
  type Currency,
  currenciesOf,
  currencyOfKey,
  defaultEngine,
  FACTIONS,
  factHistory,
  followersIn,
  type Held,
  heldHistory,
  hiddenFactions,
  isModuleOn,
  isRefusal,
  joinLines,
  knownLanguage,
  lowWarning,
  minutesPerDay,
  moneyText,
  PARTY_KEY,
  parseEngine,
  partyHoldsStock,
  perceivePresent,
  playerScene,
  profileLine,
  QUESTS_PATH,
  type QuestView,
  questLine,
  questList,
  readSessionZero,
  redactStrings,
  type SceneBond,
  type SceneRef,
  type SceneView,
  SESSION_ZERO_PATH,
  sceneView,
  speaksOf,
  standingAt,
  type WorldLineView,
} from "@bardo/core";
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";
import { fromRefusal } from "../errors.ts";
import { lensOf, lensSource } from "../lens.ts";
import { erased, type Success } from "../output.ts";
import { tonguesFor } from "./lang.ts";
import { peopleView } from "./people.ts";
import { questsOf } from "./quest.ts";
import { limitsShown, PAUSED_LINE, pausedNow } from "./safety.ts";
import {
  asFlag,
  gmFlag,
  gmMark,
  open,
  opt,
  run,
  sightLogFor,
  viewSpec,
} from "./shared.ts";
import { suppliesRule } from "./supplies.ts";
import {
  loadWorld,
  packOf,
  placesOf,
  worldLinesAt,
  worldLineText,
} from "./worldLines.ts";

const facts = (o: Record<string, unknown>) =>
  Object.entries(o)
    .map(
      ([k, v]) =>
        `${k}=${typeof v === "string" ? JSON.stringify(v) : String(v)}`,
    )
    .join(", ");

type SceneShown = SceneView & {
  readonly world?: readonly WorldLineView[];
  readonly limitsText?: string;
  readonly gamePaused?: true;
  readonly setupPending?: true;
  readonly openQuests?: readonly QuestView[];
  /** scene --in: who here follows speech in a language, as the view knows. */
  readonly speechIn?: {
    readonly inLanguage: string;
    readonly languageName: string;
    readonly followedBy: readonly string[];
    readonly lostTo: readonly string[];
    /** Those whose languages the view does not know. */
    readonly unsureOf?: readonly string[];
  };
};
/** "bleeding (10m left), prone" for someone's conditions; "" for none. */
const heldText = (h: Held) =>
  (h.conditions ?? [])
    .map((c) => {
      const t = h.timeLeft?.find((x) => x.condition === c);
      return t ? `${c} (${t.left} left)` : c;
    })
    .join(", ");
/** The GM view's " (the party sees: no cursed, poisoned until removed)"; "" when nothing is hidden. */
const partySeesText = (h: Held) =>
  h.partySees?.length
    ? ` (the party sees: ${h.partySees
        .map((p) =>
          !p.held
            ? `no ${p.condition}`
            : `${p.condition} ${p.left ? `(${p.left} left)` : "until removed"}`,
        )
        .join(", ")})`
    : "";

/** Bonds as one line: `wary of Hollis (owes him 30 coins); friendly to the party`. */
export const bondsLine = (bonds: readonly SceneBond[]) =>
  bonds
    .map((b) =>
      bondText(
        {
          toward: b.toward,
          attitude: b.attitude,
          ...(b.note === undefined ? {} : { note: b.note }),
        },
        () => b.towardName,
      ),
    )
    .join("; ");

/** A thing as a scene or sheet line shows it: worn, its value and conditions, and what lies in it. */
const thingLine = (
  r: SceneRef,
  base: Currency,
  ref: (r: SceneRef) => string,
): string => {
  const gear = [
    ...(r.equipped === undefined
      ? []
      : [r.equipped === true ? "equipped" : `equipped: ${r.equipped}`]),
    ...(r.value === undefined ? [] : [`value ${amountText(r.value, base)}`]),
    ...(r.conditions ?? []),
  ];
  const inside = r.contents?.length
    ? [`holding: ${r.contents.map((x) => thingLine(x, base, ref)).join(", ")}`]
    : [];
  const all = [...gear, ...inside];
  return `${ref(r)}${all.length ? ` (${all.join("; ")})` : ""}`;
};

function sceneText(
  v: SceneShown,
  base: Currency,
  currencies: readonly Currency[] = [base],
): string {
  const ref = (r: { id?: string; name: string; stackSize?: number }) =>
    `${r.stackSize === undefined ? "" : `${r.stackSize} × `}${r.id && r.id !== r.name ? `${r.name} [${r.id}]` : r.name}`;
  const thingText = (r: SceneRef) => thingLine(r, base, ref);
  const out: string[] = [];
  if (v.gamePaused) out.push(PAUSED_LINE);
  if (v.setupPending)
    out.push(
      "Session zero is not finished: play waits. Run bardo setup and ask the player its next question.",
    );
  if (v.limitsText)
    out.push(`Limits (lines and veils, always): ${v.limitsText}`);
  if (v.viewer !== null && v.sheet) {
    out.push(
      `Viewing as ${v.sheet.name} [${v.sheet.id}] (${v.view === "gm" ? "GM information: the true sheet, and what they know" : "player-safe"}).`,
    );
    // a purse shows as money on its own line, never among the counters (review m13 P3-10)
    const counters = Object.fromEntries(
      Object.entries(v.sheet.counters).filter(
        ([k]) => currencyOfKey(k) === null,
      ),
    );
    const f = facts({ ...v.sheet.facts, ...counters });
    if (f) out.push(`Sheet: ${f}`);
    const purse = Object.entries(v.sheet.counters).flatMap(([k, n]) => {
      const id = currencyOfKey(k);
      if (id === null) return [];
      const c = currencies.find((x) => x.id === id);
      return [
        typeof n === "number" && c ? moneyText(n, c) : `${String(n)} ${id}`,
      ];
    });
    if (purse.length) out.push(`Purse: ${purse.join(", ")}`);
    const belief = "sheetBelief" in v.sheet ? v.sheet.sheetBelief : undefined;
    if (belief)
      out.push(
        `They believe: ${Object.entries(belief)
          .map(([k, b]) => (b === null ? `${k} unknown` : facts({ [k]: b })))
          .join(", ")}`,
      );
    if (v.sheet.conditions?.length || v.sheet.partySees?.length)
      out.push(
        `Conditions: ${heldText(v.sheet) || "none"}${partySeesText(v.sheet)}`,
      );
    if (v.sheet.carrying.length)
      out.push(`Carrying: ${v.sheet.carrying.map(thingText).join(", ")}`);
    const worn = v.sheet.carrying.filter((c) => c.equipped !== undefined);
    if (worn.length)
      out.push(
        `Equipped: ${worn.map((c) => `${ref(c)}${c.equipped === true ? "" : ` (${c.equipped})`}`).join(", ")}`,
      );
    if (v.sheet.bonds?.length) out.push(`Bonds: ${bondsLine(v.sheet.bonds)}`);
    if (v.sheet.memberOf?.length)
      out.push(
        `Member of: ${v.sheet.memberOf.map((m) => `${m.factionName}${m.rank ? ` (${m.rank})` : ""}`).join(", ")}`,
      );
    if (v.sheet.reputation?.length)
      out.push(
        `Reputation: ${v.sheet.reputation.map((r) => `${r.factionName} is ${bondsLine(r.bonds)}`).join("; ")}`,
      );
    if (v.sheet.profile)
      out.push(`Profile: ${profileLine(v.sheet.profile, Infinity)}`);
    if (v.sheet.profileNotes?.length)
      out.push(`Profile: ${v.sheet.profileNotes.join("; ")}`);
  } else
    out.push(
      `${v.view === "gm" ? "GM view" : "Party view (player-safe)"}. Party: ${v.party.map((p) => `${p.name} [${p.id}]${p.at ? ` at ${p.at}` : " (nowhere)"}`).join(", ") || "none"}`,
    );
  if (!v.scenes.length)
    out.push("", "No scene: nobody in the party stands at a place yet.");
  for (const s of v.scenes) {
    out.push("");
    if (!s.place) {
      out.push("Nowhere: this character is not at a place.");
      continue;
    }
    out.push(`== ${ref(s.place)} ==`);
    if (s.place.conditions?.length)
      out.push(`Conditions: ${heldText(s.place)}${partySeesText(s.place)}`);
    if (s.place.text) out.push(s.place.text);
    if (s.place.gmText) out.push(`GM only: ${joinLines(s.place.gmText)}`);
    if (s.place.secret) out.push(`Secret: ${facts(s.place.secret)}`);
    if (s.exits.length)
      out.push(
        `Exits: ${s.exits
          .map((x) => {
            const words = [
              ...(x.minutes !== null ? [`${x.minutes} min`] : []),
              ...(x.waykind ? [x.waykind] : []),
              ...(x.waycrossing ? [x.waycrossing] : []),
            ].join(", ");
            return `${ref(x)}${words ? ` (${words})` : ""}${"hidden" in x && x.hidden ? " [hidden way]" : ""}`;
          })
          .join(", ")}`,
      );
    for (const p of s.present) {
      out.push(
        `Here: ${ref(p)} (${p.kind})${p.conditions?.length ? ` [${heldText(p)}]` : ""}${partySeesText(p)}${p.text ? ` — ${p.text.replace(/\n+/g, " ")}` : ""}`,
      );
      if (p.bonds?.length) out.push(`  Bonds: ${bondsLine(p.bonds)}`);
      if (p.profile) out.push(`  Profile: ${p.profile}`);
      if (p.gmText) out.push(`  GM only: ${joinLines(p.gmText)}`);
      if (p.secret) out.push(`  Secret: ${facts(p.secret)}`);
    }
    if (s.things.length)
      out.push(`Things: ${s.things.map(thingText).join(", ")}`);
  }
  if (v.world?.length) out.push("", ...v.world.map(worldLineText));
  if (v.openQuests?.length)
    out.push("", "Quests:", ...v.openQuests.map((q) => `- ${questLine(q)}`));
  if (v.knowledge) {
    out.push("", v.knowledge.length ? "Knows:" : "Knows nothing yet.");
    for (const k of v.knowledge)
      out.push(`- ${k.text}${k.distrusted ? " (doubted)" : ""} [${k.id}]`);
  }
  if (v.misconceptions?.length) {
    out.push("", "Misconceptions (GM only: the truth says otherwise):");
    for (const m of v.misconceptions)
      out.push(
        `- ${m.text} [${m.claim}] (the truth: ${m.fact} = ${typeof m.truth === "string" ? JSON.stringify(m.truth) : String(m.truth)})`,
      );
  }
  if (v.withoutTruth?.length) {
    out.push(
      "",
      "Beliefs with no truth to hold them against (GM only: set the fact with --gm, or no view can call them false):",
    );
    for (const b of v.withoutTruth)
      out.push(`- ${b.text} [${b.claim}] (${b.fact} has no value)`);
  }
  if (v.speechIn) {
    const { languageName, followedBy, lostTo, unsureOf } = v.speechIn;
    out.push(
      `Speech in ${languageName}: ${followedBy.length ? `followed by ${followedBy.join(", ")}` : "followed by no one here"}${lostTo.length ? `; not by ${lostTo.join(", ")}` : ""}${unsureOf?.length ? `; unknown for ${unsureOf.join(", ")}` : ""}.`,
    );
  }
  return gmMark(v.view, out.join("\n"));
}

export const scene = Command.make(
  "scene",
  {
    as: asFlag,
    gm: gmFlag,
    in: Flag.String("in").pipe(
      Flag.withDescription(
        "A language (languages module): who here follows speech in it, as the view knows",
      ),
      Flag.optional,
    ),
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const spec = yield* viewSpec(input);
        const store = yield* open;
        const language = opt(input.in);
        const tongues = yield* tonguesFor(store, language);
        if (language !== null && tongues !== null) {
          const known = knownLanguage(language, tongues);
          if (isRefusal(known)) return yield* fromRefusal(known);
        }
        const read = yield* lensSource(store, spec, { gm: "log" });
        const st = yield* store.state;
        const engine = parseEngine(st) ?? defaultEngine;
        const { clock } = engine;
        const w = yield* loadWorld(store, store.readRaw, { history: false });
        const pack = yield* packOf(store, true);
        const base = baseCurrencyOf(pack);
        const money = currenciesOf(pack);
        const { lens, config, entities, claims } = yield* lensOf(read);
        const standing = standingAt(entities, w.world.calendar, clock);
        const gate = yield* store.setupWorld;
        const sceneWorld = {
          config,
          entities: standing,
          claims,
          facts: factHistory(gate.events),
          held: heldHistory(gate.events),
          timing: {
            engine,
            minutesPerDay: minutesPerDay(w.world.calendar),
          },
          supplies: yield* suppliesRule(store),
        };
        // a player view's scene is its sight of the present and its sight log (ADR 0007)
        const present =
          lens.view === "gm" ? null : perceivePresent(sceneWorld, lens);
        const v: SceneView =
          present === null
            ? sceneView(sceneWorld, lens)
            : playerScene(
                present,
                yield* sightLogFor(store, lens, claims),
                {
                  view: lens.view,
                  members: lens.viewers,
                  party: config.party,
                  hide: [...hiddenFactions(config, entities)],
                },
                { ...lens, redactView: (x) => redactStrings(lens, x) },
              );
        const world = worldLinesAt(
          w,
          standing,
          placesOf(
            spec.kind === "character" ? [spec.id] : config.party,
            standing,
          ),
          clock,
          lens,
          engine.weather,
          isModuleOn(config, "exploration"),
        );
        const quests = yield* Effect.result(questsOf(store));
        const known =
          quests._tag === "Success"
            ? questList(
                quests.success,
                lens,
                {
                  claims,
                  engine: parseEngine(st) ?? defaultEngine,
                  calendar: w.world.calendar,
                },
                { open: true },
              )
            : [];
        const zero = readSessionZero(gate.sessionZeroText, gate.phase);
        const limits = yield* limitsShown(store);
        const paused = yield* pausedNow(store);
        // what the factions the view knows think of the sheet's character and of the party
        const own = v.sheet;
        const sheet: Pick<SceneView, "sheet"> | Record<string, never> =
          own && isModuleOn(config, FACTIONS)
            ? yield* Effect.gen(function* () {
                const people = yield* peopleView(store, spec);
                const me = own.id;
                const reputation = people.factions.flatMap((f) => {
                  const bonds = people
                    .bondsOf(f.header.id)
                    .filter((b) => b.toward === PARTY_KEY || b.toward === me)
                    .map((b) => ({
                      toward: b.toward,
                      towardName: people.name(b.toward),
                      attitude: b.attitude,
                      ...(b.note === undefined ? {} : { note: b.note }),
                    }));
                  return bonds.length
                    ? [
                        {
                          faction: f.header.id,
                          factionName: people.name(f.header.id),
                          bonds,
                        },
                      ]
                    : [];
                });
                return reputation.length
                  ? { sheet: { ...own, reputation } }
                  : {};
              })
            : {};
        // who here follows a language: the truth for the GM; else as the view believes (its sight of the present)
        const speechIn =
          language === null || tongues === null
            ? null
            : (() => {
                const f =
                  present !== null
                    ? followersIn(present, language, tongues)
                    : (() => {
                        const viewers =
                          spec.kind === "character" ? [spec.id] : config.party;
                        const places = new Set(
                          viewers.flatMap((id) => {
                            const at = standing.get(id)?.header.at;
                            return at ? [at] : [];
                          }),
                        );
                        const here = [...standing.values()]
                          .filter(
                            (e) =>
                              (e.header.kind === "character" ||
                                e.header.kind === "npc") &&
                              typeof e.header.at === "string" &&
                              places.has(e.header.at),
                          )
                          .sort((a, b) => (a.header.id < b.header.id ? -1 : 1));
                        const out = {
                          followedBy: [] as string[],
                          lostTo: [] as string[],
                        };
                        for (const e of here)
                          (speaksOf(e.header.facts, tongues).includes(language)
                            ? out.followedBy
                            : out.lostTo
                          ).push(e.header.id);
                        return out;
                      })();
                const name = (id: string) => lens.display(id).name;
                const unsure = "unknown" in f ? f.unknown : [];
                return {
                  inLanguage: language,
                  languageName: tongues.names.get(language) ?? language,
                  followedBy: f.followedBy.map(name),
                  lostTo: f.lostTo.map(name),
                  ...(unsure.length ? { unsureOf: unsure.map(name) } : {}),
                };
              })();
        const shown: SceneShown = {
          ...(paused === null ? {} : { gamePaused: true as const }),
          ...(gate.phase === "setup" ? { setupPending: true as const } : {}),
          ...(limits === null ? {} : { limitsText: limits }),
          ...v,
          ...sheet,
          ...(world.length ? { world } : {}),
          ...(known.length ? { openQuests: known } : {}),
          ...(speechIn === null ? {} : { speechIn }),
        };
        // supplies running low: the party's as it believes them, the GM's the truth
        const rule = sceneWorld.supplies;
        const stock = rule ? entities.get(rule.stock) : undefined;
        const low =
          rule && stock
            ? present === null
              ? lowWarning(
                  rule,
                  stock.header.counters,
                  stock.header.name,
                  partyHoldsStock(stock, standing, config.party),
                )
              : present.supplies
                ? lowWarning(
                    rule,
                    present.supplies.counters,
                    lens.display(stock.header.id).name,
                    true,
                  )
                : null
            : null;
        return {
          command: "scene",
          revision: st.revision,
          warnings: [
            ...(low ? [low] : []),
            ...w.warnings,
            ...(isRefusal(zero)
              ? [
                  {
                    code: "BAD_FILE",
                    message: zero.message,
                    path: SESSION_ZERO_PATH,
                  },
                ]
              : []),
            ...(quests._tag === "Failure"
              ? [
                  {
                    code: "BAD_FILE",
                    message: quests.failure.message,
                    path: QUESTS_PATH,
                  },
                ]
              : []),
          ],
          ...erased<SceneShown>(shown, (d) => sceneText(d, base, money)),
        } satisfies Success;
      }),
      { gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "Show where the party is, as the party knows it; --as <character> for one character, --gm for everything",
  ),
);
