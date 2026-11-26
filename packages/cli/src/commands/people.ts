import {
  believedFacts,
  bondsIn,
  type Claim,
  defaultEngine,
  eventContext,
  factHistory,
  hiddenFactions,
  knownSets,
  membershipsIn,
  PARTY_KEY,
  parseEngine,
  seenBondFacts,
  sightLogOf,
  standingAt,
  type ViewSpec,
} from "@bardo/core";
import { Effect } from "effect";
import { viewLens } from "../lens.ts";
import type { Store } from "../store.ts";
import { calendarOf } from "./shared.ts";

/**
 * What a view believes of people and factions: each holder's bonds and memberships (the truth in
 * the GM's view; else the fold of its sight log over what was first made: playerView/bondView.ts),
 * the entities it knows of, and how it names them. While the factions module is off, factions
 * and every bond and membership toward one are hidden.
 */
export const peopleView = (store: Store, spec: ViewSpec) =>
  Effect.gen(function* () {
    const { lens, claims } = yield* viewLens(store, spec, "fail-closed");
    const config = yield* store.config;
    const { map } = yield* store.entities;
    const { events, dice } = yield* store.logs;
    const { calendar } = yield* calendarOf(store);
    const engine = parseEngine(yield* store.state) ?? defaultEngine;
    const gm = lens.kind === "gm";
    const hide = hiddenFactions(config, map);
    const history = factHistory(events.lines);
    const log = gm
      ? []
      : sightLogOf(lens, {
          events: events.lines,
          dice: dice.lines,
          claims: claims as readonly Claim[],
        });
    const known = gm
      ? new Set(map.keys())
      : knownSets(
          {
            entities: standingAt(map, calendar, engine.clock),
            events: events.lines,
            log,
            context: eventContext(events.lines, claims as readonly Claim[]),
            claims: claims as readonly Claim[],
          },
          lens,
        ).known;
    // a faction is there for a player view once it has heard of it, as faction show reads it: one
    // it never heard of reads as an id nothing has, named by the id the GM typed (review m11 P2-1)
    const knowsOf = (id: string) =>
      map.has(id) &&
      (gm || map.get(id)?.header.kind !== "faction" || known.has(id));
    const facts = (id: string) => {
      const e = map.get(id);
      if (e === undefined || hide.has(id)) return {};
      return gm
        ? e.header.facts
        : seenBondFacts(log, id, believedFacts(e, [], history, []));
    };
    return {
      lens,
      claims: claims as readonly Claim[],
      config,
      entities: map,
      gm,
      hide,
      known,
      knowsOf,
      /** A known faction, or none while the module is off. */
      factions: [...map.values()]
        .filter(
          (e) =>
            e.header.kind === "faction" &&
            !hide.has(e.header.id) &&
            knowsOf(e.header.id),
        )
        .sort((a, b) => (a.header.id < b.header.id ? -1 : 1)),
      bondsOf: (id: string) => bondsIn(facts(id), config.party, hide),
      membershipsOf: (id: string) => membershipsIn(facts(id), hide),
      name: (id: string) =>
        id === PARTY_KEY
          ? "the party"
          : map.has(id) && !knowsOf(id)
            ? id
            : lens.display(id).name,
    };
  });
export type PeopleView = Effect.Success<ReturnType<typeof peopleView>>;
