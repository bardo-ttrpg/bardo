import {
  bondText,
  decideMembership,
  FACTIONS,
  factHistory,
  gmOnlyProse,
  joinLines,
  type MembershipOutput,
  PARTY_KEY,
  PARTY_VIEWER,
  profileLine,
  seenBondReply,
  storedSight,
  stripGmOnly,
} from "@bardo/core";
import { Effect, type Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import type { Success } from "../output.ts";
import type { Store } from "../store.ts";
import { clocksSeen, clockText } from "./clock.ts";
import { type PeopleView, peopleView } from "./people.ts";
import {
  asFlag,
  calendarOf,
  clockNow,
  gmFlag,
  gmMark,
  gmReplyFlag,
  guarded,
  isUnseen,
  open,
  opt,
  requireModule,
  run,
  type Shown,
  type UnseenReply,
  unseenText,
  viewSpec,
} from "./shared.ts";

/** A faction's bonds toward the party and its members: its reputation. */
const reputationOf = (v: PeopleView, id: string) =>
  v
    .bondsOf(id)
    .filter((b) => b.toward === PARTY_KEY || v.config.party.includes(b.toward));

/** A faction as a view shows it: its members, reputation, other bonds; its profile in the GM's. */
export const factionView = (v: PeopleView, id: string) => {
  const e = v.entities.get(id);
  if (e === undefined) return null;
  const shown = v.lens.display(id);
  const members = [...v.entities.values()]
    .filter(
      (p) =>
        (p.header.kind === "character" || p.header.kind === "npc") &&
        v.known.has(p.header.id),
    )
    .flatMap((p) => {
      const m = v.membershipsOf(p.header.id).find((x) => x.faction === id);
      return m === undefined
        ? []
        : [{ id: p.header.id, name: v.name(p.header.id), rank: m.rank }];
    })
    .sort((a, b) => a.name.localeCompare(b.name, "en"))
    // an id the view may not name stays out, as in every view
    .map((m) => ({ ...m, id: v.lens.display(m.id).id ?? null }));
  const reputation = reputationOf(v, id);
  const bonds = v
    .bondsOf(id)
    .filter((b) => !reputation.some((r) => r.toward === b.toward));
  const bond = (b: (typeof bonds)[number]) => ({
    toward: b.toward === PARTY_KEY ? "party" : b.toward,
    towardName: v.name(b.toward),
    attitude: b.attitude,
    ...(b.note === undefined ? {} : { note: b.note }),
  });
  const text = stripGmOnly(e.body).trim();
  return {
    factionId: shown.id ?? null,
    factionName: shown.name,
    ...(text ? { text } : {}),
    ...(v.gm && gmOnlyProse(e.body) ? { gmText: gmOnlyProse(e.body) } : {}),
    factionMembers: members,
    factionReputation: reputation.map(bond),
    factionBonds: bonds.map(bond),
    ...(v.gm && e.header.profile ? { profile: e.header.profile } : {}),
  };
};
type FactionShown = NonNullable<ReturnType<typeof factionView>>;

const bondsLine = (bonds: FactionShown["factionBonds"]) =>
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

const factionText = (f: FactionShown) =>
  [
    `${f.factionId && f.factionId !== f.factionName ? `${f.factionName} [${f.factionId}]` : f.factionName} (faction)`,
    ...(f.text ? [f.text.replace(/\n+/g, " ")] : []),
    ...(f.gmText ? [`GM only: ${joinLines(f.gmText)}`] : []),
    `Members: ${f.factionMembers.map((m) => `${m.name}${m.rank ? ` (${m.rank})` : ""}`).join(", ") || "none known"}`,
    `Reputation: ${bondsLine(f.factionReputation) || "none known"}`,
    ...(f.factionBonds.length ? [`Bonds: ${bondsLine(f.factionBonds)}`] : []),
    ...(f.profile
      ? [
          `Profile (GM only): ${profileLine(f.profile, Number.POSITIVE_INFINITY)}`,
        ]
      : []),
  ].join("\n");

const viewOf = (
  store: Store,
  input: { as: Option.Option<string>; gm: boolean },
) =>
  Effect.gen(function* () {
    yield* requireModule(store, FACTIONS);
    return yield* peopleView(store, yield* viewSpec(input));
  });

const list = (input: { as: Option.Option<string>; gm: boolean }) =>
  run(
    Effect.gen(function* () {
      const store = yield* open;
      const v = yield* viewOf(store, input);
      const factionList = v.factions.map((f) => {
        const shown = v.lens.display(f.header.id);
        return {
          factionId: shown.id ?? null,
          factionName: shown.name,
          factionReputation: reputationOf(v, f.header.id).map((b) => ({
            toward: b.toward === PARTY_KEY ? "party" : b.toward,
            towardName: v.name(b.toward),
            attitude: b.attitude,
          })),
        };
      });
      return {
        command: "faction",
        revision: (yield* store.state).revision,
        data: { factionList },
        warnings: [],
        text: gmMark(
          v.lens.view,
          factionList.length
            ? factionList
                .map(
                  (f) =>
                    `${f.factionName}${f.factionId && f.factionId !== f.factionName ? ` [${f.factionId}]` : ""}${f.factionReputation.length ? `: ${bondsLine(f.factionReputation)}` : ""}`,
                )
                .join("\n")
            : "No faction the view knows of.",
        ),
      } satisfies Success;
    }),
    { gm: input.gm },
  );

const show = Command.make(
  "show",
  {
    id: Argument.String("id").pipe(Argument.withDescription("The faction")),
    as: asFlag,
    gm: gmFlag,
  },
  (input) =>
    run(
      Effect.gen(function* () {
        const store = yield* open;
        const v = yield* viewOf(store, input);
        const f = v.factions.some((x) => x.header.id === input.id)
          ? factionView(v, input.id)
          : null;
        if (f === null)
          return yield* bardoError(
            "UNKNOWN_FACTION",
            `No faction the view knows of has the id “${input.id}”.`,
            "bardo faction lists them.",
          );
        // the clocks attached to it, in the views that see both
        const factionClocks = (yield* clocksSeen(
          store,
          yield* viewSpec(input),
        )).clocks.filter((c) => c.clockFaction === input.id);
        return {
          command: "faction",
          revision: (yield* store.state).revision,
          data: factionClocks.length ? { ...f, factionClocks } : f,
          warnings: [],
          text: gmMark(
            v.lens.view,
            [
              factionText(f),
              ...factionClocks.map((c) => `Clock ${clockText(c)}`),
            ].join("\n"),
          ),
        } satisfies Success;
      }),
      { gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "One faction: its members, reputation and bonds, as the view knows them; --gm its profile too",
  ),
);

const membership = (leave: boolean) =>
  Command.make(
    leave ? "leave" : "join",
    {
      faction: Argument.String("faction").pipe(
        Argument.withDescription("The faction"),
      ),
      member: Argument.String("member").pipe(
        Argument.withDescription("The character or NPC"),
      ),
      ...(leave
        ? {}
        : {
            rank: Flag.String("rank").pipe(
              Flag.withDescription("Their rank or role in it"),
              Flag.optional,
            ),
          }),
      gm: Flag.Boolean("gm").pipe(
        Flag.withDescription(
          leave
            ? "Nobody sees them leave: every view keeps what it knew"
            : "A secret member (a spy): nobody sees it, and every view reads them as no member until it learns it",
        ),
        Flag.withDefault(false),
      ),
      gmReply: gmReplyFlag,
    },
    (input) =>
      guarded(input.gmReply || input.gm, (view) =>
        Effect.gen(function* () {
          const { store, lens } = yield* view;
          yield* requireModule(store, FACTIONS);
          const config = yield* store.config;
          const { map } = yield* store.entities;
          const { calendar } = yield* calendarOf(store);
          const rank =
            "rank" in input ? opt(input.rank as Option.Option<string>) : null;
          const r = yield* store.commitWitnessed(
            ({ ctx, knowledge, events }) =>
              decideMembership(
                {
                  faction: input.faction,
                  member: input.member,
                  leave,
                  rank,
                  gm: input.gm,
                },
                {
                  config,
                  entities: map,
                  calendar,
                  knowledge,
                  facts: factHistory(events),
                },
                ctx,
              ),
            { events: true },
          );
          const noop = "noop" in r;
          const o: MembershipOutput = noop ? r.output : r.plan.output;
          const { events } = yield* store.logs;
          const e = noop
            ? undefined
            : events.lines.find((x) => x.seq === r.seq);
          const sight =
            e === undefined
              ? null
              : (storedSight(e, PARTY_VIEWER, config.party) ?? null);
          const line =
            lens.kind === "gm"
              ? (e?.summary ?? null)
              : seenBondReply(sight, lens, "faction");
          const partySaw = o.present.some((w) => lens.viewers.includes(w));
          const data:
            | UnseenReply
            | { memberLine: string | null; memberUnchanged: boolean } =
            lens.kind !== "gm" && !partySaw
              ? { seen: false, line: null, clock: yield* clockNow(store) }
              : { memberLine: line, memberUnchanged: line === null };
          return {
            command: "faction",
            revision: r.seq,
            data,
            warnings: noop ? r.warnings : r.plan.warnings,
            text: (d) =>
              isUnseen(d) || !("memberUnchanged" in d)
                ? unseenText(d as UnseenReply)
                : d.memberUnchanged
                  ? lens.kind === "gm"
                    ? "Unchanged: that membership already holds."
                    : "Unchanged as far as the party knows. bardo history --gm shows the truth (never to the player)."
                  : `${d.memberLine}${input.gm ? "\nNobody saw it (--gm): every view keeps what it knew." : ""}`,
          } satisfies Shown<typeof data>;
        }),
      ),
  ).pipe(
    Command.withDescription(
      leave
        ? "Someone leaves a faction; whoever is with them sees it"
        : "Someone joins a faction (--rank); whoever is with them sees it; --gm makes a secret member",
    ),
  );

export const faction = Command.make(
  "faction",
  { as: asFlag, gm: gmFlag },
  list,
).pipe(
  Command.withDescription(
    "The factions the view knows of, and what each thinks of the party (factions module)",
  ),
  Command.withSubcommands([show, membership(false), membership(true)]),
);
