import {
  type LexiconEntry,
  languageOf,
  languageSeed,
  languagesOf,
  lexiconOf,
  type PhraseWord,
  renderPhrase,
  tonguesOf,
  validLine,
} from "@bardo/core";
import { Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bardoError } from "../errors.ts";
import { gmFlag, guarded, opt, requireModule, type Shown } from "./shared.ts";
import { loadWorld } from "./worldLines.ts";

/** The languages of this campaign's world, and the seed their words grow from. */
export const worldTongues = (store: Parameters<typeof requireModule>[0]) =>
  Effect.gen(function* () {
    const config = yield* store.config;
    const w = yield* loadWorld(store, store.readRaw, { history: false });
    return {
      pack: w.world.pack,
      seed: languageSeed(config),
      warnings: w.warnings,
    };
  });

interface LangData {
  readonly view: "gm";
  readonly language: string;
  readonly languageName: string;
  readonly lexicon?: readonly LexiconEntry[];
  readonly phrase?: string;
  readonly english?: string;
  readonly words?: readonly PhraseWord[];
}

const langText = (d: LangData) =>
  d.lexicon
    ? [
        `The words of ${d.languageName} (${d.lexicon.length}):`,
        ...d.lexicon.map((e) => `- ${e.concept}: ${e.word}`),
      ].join("\n")
    : [
        `In ${d.languageName}: ${d.phrase ?? ""}`,
        `English: ${d.english ?? ""}`,
        `Word by word: ${(d.words ?? []).map((w) => `${w.word} (${w.english}${w.known || w.name ? "" : ", made up"})`).join(" · ") || "none"}`,
      ].join("\n");

/** `--in <language>` on speech: record and tell. */
export const inFlag = Flag.String("in").pipe(
  Flag.withDescription(
    "The language it is said in (languages module): only those who speak it follow it",
  ),
  Flag.optional,
);

/** The world's languages when `--in` names one (the languages module must be on), else null. */
export const tonguesFor = (
  store: Parameters<typeof requireModule>[0],
  language: string | null,
) =>
  Effect.gen(function* () {
    if (language === null) return null;
    yield* requireModule(store, "languages");
    return tonguesOf((yield* worldTongues(store)).pack);
  });

export const lang = Command.make(
  "lang",
  {
    gm: gmFlag,
    language: Argument.String("language").pipe(
      Argument.withDescription("The language: a people's id, or common"),
    ),
    phrase: Argument.String("phrase").pipe(
      Argument.withDescription("An English phrase to render in it"),
      Argument.optional,
    ),
    words: Flag.Boolean("words").pipe(
      Flag.withDescription("List the language's whole lexicon"),
      Flag.withDefault(false),
    ),
  },
  (input) =>
    guarded(input.gm, (view) =>
      Effect.gen(function* () {
        if (!input.gm)
          return yield* bardoError(
            "USAGE",
            "bardo lang gives the GM a language's words: run it with --gm.",
          );
        const { store } = yield* view;
        yield* requireModule(store, "languages");
        const phrase = opt(input.phrase);
        if ((phrase === null) === !input.words)
          return yield* bardoError(
            "USAGE",
            'Give a phrase (bardo lang <language> "<phrase>") or --words, not both.',
          );
        const t = yield* worldTongues(store);
        const language = languageOf(t.pack, input.language);
        if (language === undefined)
          return yield* bardoError(
            "UNKNOWN_LANGUAGE",
            `The world has no language “${input.language}”. Its languages: ${languagesOf(
              t.pack,
            )
              .map((l) => l.id)
              .join(", ")}.`,
          );
        const revision = (yield* store.state).revision;
        const head = {
          view: "gm" as const,
          language: language.id,
          languageName: language.name,
        };
        if (phrase === null)
          return {
            command: "lang",
            revision,
            data: { ...head, lexicon: lexiconOf(language, t.seed) },
            warnings: t.warnings,
            text: langText,
          } satisfies Shown<LangData>;
        if (!validLine(phrase))
          return yield* bardoError(
            "BAD_TEXT",
            "The phrase must be one line of up to 500 characters.",
          );
        const r = renderPhrase(language, t.seed, phrase);
        return {
          command: "lang",
          revision,
          data: { ...head, phrase: r.text, english: phrase, words: r.words },
          warnings: t.warnings,
          text: langText,
        } satisfies Shown<LangData>;
      }),
    ),
).pipe(
  Command.withDescription(
    "GM only: a people's language: render an English phrase in its words, or list them (--words)",
  ),
);
