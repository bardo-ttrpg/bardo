import {
  decideProfile,
  hasProfile,
  PROFILE_FIELDS,
  type Profile,
  type ProfileField,
  type ProfileOutput,
} from "@bardo/core";
import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import type { Success } from "../output.ts";
import { GM_REPLY_HINT } from "../usage.ts";
import { peopleView } from "./people.ts";
import { gmMark, gmReplyFlag, many, open, run } from "./shared.ts";

const FIELD_HELP: Readonly<Record<ProfileField, string>> = {
  personality: "How they are: their manner and temper",
  motive: "What drives them",
  goal: "What they want",
  fear: "What they fear",
  voice: "How they sound: their speech and their words",
  resources: "What they have to work with (a faction's people, wealth, hold)",
  methods: "How they go about it",
};

const field = (f: ProfileField) =>
  Flag.String(f).pipe(Flag.withDescription(FIELD_HELP[f]), Flag.optional);

/** A profile as lines, one per field; "No profile yet." for none. */
export const profileLines = (p: Profile) => {
  const rows = PROFILE_FIELDS.flatMap((f) =>
    p[f] === undefined ? [] : [`  ${f}: ${p[f]}`],
  );
  return rows.length ? rows : ["  No profile yet."];
};

/** What a reply shows: the GM's view the profile by field; a party character's view its text alone. */
const shown = (o: ProfileOutput, gm: boolean) => ({
  id: o.id,
  name: o.name,
  party: o.party,
  ...(gm ? { changed: o.changed, profile: o.profile } : {}),
  ...(!gm && o.party
    ? {
        profileNotes: PROFILE_FIELDS.flatMap((f) =>
          o.profile[f] === undefined ? [] : [o.profile[f]],
        ),
      }
    : {}),
});
type Shown = ReturnType<typeof shown>;

export const profile = Command.make(
  "profile",
  {
    id: Argument.String("id").pipe(
      Argument.withDescription("The character, NPC or faction"),
    ),
    personality: field("personality"),
    motive: field("motive"),
    goal: field("goal"),
    fear: field("fear"),
    voice: field("voice"),
    resources: field("resources"),
    methods: field("methods"),
    clear: many("clear", "Remove a field (repeatable)"),
    gm: Flag.Boolean("gm").pipe(
      Flag.withDescription(
        "GM view: show an NPC's or a faction's profile, which is the GM's (never show it to the player). Not on a change: a profile has no secret form",
      ),
      Flag.withDefault(false),
    ),
    gmReply: gmReplyFlag,
  },
  (input) => {
    const changing =
      PROFILE_FIELDS.some((f) => Option.isSome(input[f])) ||
      input.clear.length > 0;
    const gm = changing ? input.gmReply : input.gm;
    return run(
      Effect.gen(function* () {
        const store = yield* open;
        const entity = yield* store.entity(input.id);
        const { party } = yield* store.config;
        const set: Partial<Record<ProfileField, string>> = {};
        for (const f of PROFILE_FIELDS) {
          const v = input[f];
          if (Option.isSome(v)) set[f] = v.value;
        }
        const own = party.includes(input.id);
        const reading = !changing;
        // a profile has no secret form: an NPC's or a faction's is always the GM's, a party
        // character's the party's, so a change takes no --gm (review m11 P2-3)
        if (!reading && input.gm)
          return yield* bardoError(
            "USAGE",
            `A profile has no secret form: an NPC's or a faction's is always the GM's, and a party character's is the party's. ${GM_REPLY_HINT}`,
          );
        const full = gm || own;
        const text = (v: Shown, changed: readonly string[]) =>
          gmMark(
            gm ? "gm" : "party",
            [
              reading
                ? `${v.name} [${v.id}]: profile${v.party ? " (a party character's: the party's to read)" : " (GM only)"}`
                : changed.length
                  ? gm
                    ? `${v.name}'s profile: ${changed.join(", ")} changed.`
                    : `${v.name}'s profile changed.${v.party ? "" : " It is the GM's: no player view shows it (bardo profile <id> --gm does)."}`
                  : `Unchanged: ${v.name}'s profile already holds that.`,
              ...(v.profile ? profileLines(v.profile) : []),
              ...(v.profileNotes ? v.profileNotes.map((t) => `  ${t}`) : []),
            ].join("\n"),
          );
        // a faction the view never heard of reads as an id nothing has, as faction show reads
        // it (review m11 P3-3)
        const unheard =
          reading &&
          !gm &&
          entity?.header.kind === "faction" &&
          !(yield* peopleView(store, { kind: "party" })).knowsOf(input.id);
        if (reading && entity !== null && !full && !unheard)
          return yield* bardoError(
            "PROFILE_GM_ONLY",
            `${entity.header.kind === "faction" ? "A faction's" : "An NPC's"} profile is the GM's.`,
            `Show it with bardo profile ${input.id} --gm, and never show that output to the player.`,
          );
        if (reading) {
          if (entity === null || unheard || !hasProfile(entity.header.kind))
            return yield* bardoError(
              entity === null || unheard ? "UNKNOWN_ENTITY" : "NOT_A_CHARACTER",
              entity === null || unheard
                ? `Nothing has the id “${input.id}”.`
                : `“${input.id}” is a ${entity.header.kind}: only characters, NPCs and factions have a profile.`,
            );
          const h = entity.header;
          const d = shown(
            {
              id: h.id,
              name: h.name,
              kind: h.kind,
              profile: h.profile ?? {},
              changed: [],
              party: own,
            },
            gm,
          );
          return {
            command: "profile",
            revision: (yield* store.state).revision,
            data: d,
            warnings: [],
            text: text(d, []),
          } satisfies Success;
        }
        const r = yield* store.commit((ctx) =>
          decideProfile(
            { id: input.id, set, clear: input.clear },
            { entity, party },
            ctx,
          ),
        );
        const o = "noop" in r ? r.output : r.plan.output;
        // the party's reply names the holder as the party knows it: a faction it never heard of
        // by the id the GM typed, as bond names it (review m11-fixes-1 P2-1)
        const name = gm
          ? o.name
          : (yield* peopleView(store, { kind: "party" })).name(o.id);
        const d = shown({ ...o, name }, gm);
        return {
          command: "profile",
          revision: r.seq,
          data: d,
          warnings: "noop" in r ? [...(r.warnings ?? [])] : r.plan.warnings,
          text: text(d, o.changed),
        } satisfies Success;
      }),
      { gm },
    );
  },
).pipe(
  Command.withDescription(
    "A person's profile: personality, motive, goal, fear, voice; the GM's (a party character's is the party's)",
  ),
);
