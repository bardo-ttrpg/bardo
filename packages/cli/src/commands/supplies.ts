import {
  isModuleOn,
  parseSupplies,
  ruleKindOf,
  type SuppliesRule,
} from "@bardo/core";
import { Effect } from "effect";
import { bardoError } from "../errors.ts";
import type { Store } from "../store.ts";
import { loadWorld } from "./worldLines.ts";

/** The campaign's one supplies rule (rules/supplies.ts); null when it has none or exploration is off. A broken one is BAD_FILE. */
export const suppliesRule = (store: Store) =>
  Effect.gen(function* () {
    if (!isModuleOn(yield* store.config, "exploration")) return null;
    const found: { id: string; text: string }[] = [];
    for (const name of yield* store.listMarkdown("rules")) {
      const text = yield* store.read(`rules/${name}`);
      if (text !== null && ruleKindOf(text) === "supplies")
        found.push({ id: name.slice(0, -".md".length), text });
    }
    const [first] = found;
    if (first === undefined) return null;
    if (found.length > 1)
      return yield* bardoError(
        "BAD_FILE",
        `The campaign has ${found.length} supplies rules (${found.map((r) => r.id).join(", ")}): it keeps one.`,
        "Merge them into one, or remove one, then run bardo check --accept.",
      );
    const p = parseSupplies(first.text);
    if (!p.ok)
      return yield* bardoError(
        "BAD_FILE",
        `rules/${first.id}.md does not read [${p.issue}].`,
        "bardo check names the problem. Fix it by hand, then run bardo check --accept.",
      );
    return p.rule satisfies SuppliesRule;
  });

/** What a journey needs of the world with exploration on: its weather and travel factors, and the supplies rule. */
export const travelWorld = (store: Store) =>
  Effect.gen(function* () {
    if (!isModuleOn(yield* store.config, "exploration")) return {};
    const w = yield* loadWorld(store, store.readRaw, { history: false });
    return {
      skies: w.world,
      supplies: yield* suppliesRule(store),
    };
  });
