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
import { gmMark, many, open, run } from "./shared.ts";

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
        "GM view: show an NPC's profile, which is the GM's (never show it to the player)",
      ),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    run(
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
        const full = input.gm || own;
        const reading = Object.keys(set).length === 0 && !input.clear.length;
        const text = (v: Shown, changed: readonly string[]) =>
          gmMark(
            input.gm ? "gm" : "party",
            [
              reading
                ? `${v.name} [${v.id}]: profile${v.party ? " (a party character's: the party's to read)" : " (GM only)"}`
                : changed.length
                  ? input.gm
                    ? `${v.name}'s profile: ${changed.join(", ")} changed.`
                    : `${v.name}'s profile changed.${v.party ? "" : " It is the GM's: no player view shows it (bardo profile <id> --gm does)."}`
                  : `Unchanged: ${v.name}'s profile already holds that.`,
              ...(v.profile ? profileLines(v.profile) : []),
              ...(v.profileNotes ? v.profileNotes.map((t) => `  ${t}`) : []),
            ].join("\n"),
          );
        if (reading && entity !== null && !full)
          return yield* bardoError(
            "PROFILE_GM_ONLY",
            "An NPC's profile is the GM's.",
            `Show it with bardo profile ${input.id} --gm, and never show that output to the player.`,
          );
        if (reading) {
          if (entity === null || !hasProfile(entity.header.kind))
            return yield* bardoError(
              entity === null ? "UNKNOWN_ENTITY" : "NOT_A_CHARACTER",
              entity === null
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
            input.gm,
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
        const d = shown(o, input.gm);
        return {
          command: "profile",
          revision: r.seq,
          data: d,
          warnings: "noop" in r ? [...(r.warnings ?? [])] : r.plan.warnings,
          text: text(d, o.changed),
        } satisfies Success;
      }),
      { gm: input.gm },
    ),
).pipe(
  Command.withDescription(
    "A person's profile: personality, motive, goal, fear, voice; the GM's (a party character's is the party's)",
  ),
);
