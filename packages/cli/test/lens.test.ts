// The lens module (src/lens.ts): one builder for every view, and its three modes for when the
// store data does not read.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ViewSpec } from "@bardo/core";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import type { BardoError } from "../src/errors.ts";
import {
  type LensMode,
  type LensOptions,
  type LensRead,
  lensOf,
  lensSource,
  viewLens,
} from "../src/lens.ts";
import { openStore, type Store } from "../src/store.ts";
import { cleanup, copyExample } from "./helpers.ts";

const made: string[] = [];
const campaign = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});
const put = (dir: string, rel: string, text: string) => {
  mkdirSync(join(dir, rel, ".."), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const BROKEN_KNOWLEDGE = "---\nbardo: knowledge\nholder: [\n---\n";
const BROKEN_ENTITY = "---\nbardo: npc\nid: [\n---\n";

/** What viewLens gives in `dir`: the viewing, or the error code it failed with. */
const viewIn = (
  dir: string,
  spec: ViewSpec,
  mode: LensMode,
  options?: LensOptions,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* openStore(dir);
      const r = yield* Effect.result(
        mode === "optional"
          ? viewLens(store, spec, mode, options)
          : mode === "fail-closed"
            ? viewLens(store, spec, mode, options)
            : viewLens(store, spec, mode),
      );
      return r._tag === "Success"
        ? { ok: true as const, view: r.success }
        : { ok: false as const, code: r.failure.code };
    }).pipe(Effect.provide(NodeServices.layer)),
  );
const party: ViewSpec = { kind: "party" };

describe("viewLens on a sound campaign", () => {
  it("every mode builds the same party lens", async () => {
    const dir = campaign();
    const text = "Sister Ide waits by the fire with the cellar key.";
    const shown: string[] = [];
    for (const mode of ["fail-closed", "tolerant", "optional"] as const) {
      const r = await viewIn(dir, party, mode);
      if (!r.ok || r.view === null) throw new Error(mode);
      shown.push(r.view.lens.redact(text));
      expect(r.view.lens.viewers).toEqual(["wren", "tamsin"]);
    }
    expect(new Set(shown).size).toBe(1);
    expect(shown[0]).toBe("a hooded pilgrim waits by the fire with [hidden].");
  });
  it("returns what the lens was built from", async () => {
    const dir = campaign();
    const r = await viewIn(dir, party, "fail-closed");
    if (!r.ok || r.view === null) throw new Error("no view");
    expect(r.view.config.party).toEqual(["wren", "tamsin"]);
    expect(r.view.entities.has("hooded-pilgrim")).toBe(true);
  });
  it("a refused view fails with the refusal, and an optional one is null", async () => {
    const dir = campaign();
    const spec: ViewSpec = { kind: "character", id: "hollis" };
    expect(await viewIn(dir, spec, "fail-closed")).toEqual({
      ok: false,
      code: "USAGE",
    });
    expect(await viewIn(dir, spec, "optional")).toEqual({
      ok: true,
      view: null,
    });
  });
});

describe("viewLens when a party member's knowledge does not read", () => {
  it("fail-closed fails, optional is null, tolerant builds the lens without it", async () => {
    const dir = campaign();
    put(dir, "knowledge/wren.md", BROKEN_KNOWLEDGE);
    expect(await viewIn(dir, party, "fail-closed")).toEqual({
      ok: false,
      code: "BAD_FILE",
    });
    expect(await viewIn(dir, party, "optional")).toEqual({
      ok: true,
      view: null,
    });
    const t = await viewIn(dir, party, "tolerant");
    if (!t.ok || t.view === null) throw new Error("no tolerant view");
    expect(t.view.claims).toEqual([]);
    expect(t.view.lens.redact("Sister Ide")).toBe("a hooded pilgrim");
  });
});

describe("viewLens when an entity file does not parse", () => {
  it("only tolerant builds a player lens, and it leaves the file out", async () => {
    const dir = campaign();
    put(dir, "npcs/broken.md", BROKEN_ENTITY);
    expect(await viewIn(dir, party, "fail-closed")).toEqual({
      ok: false,
      code: "BAD_FILE",
    });
    expect(await viewIn(dir, party, "optional")).toEqual({
      ok: true,
      view: null,
    });
    const t = await viewIn(dir, party, "tolerant");
    if (!t.ok || t.view === null) throw new Error("no tolerant view");
    expect(t.view.entities.has("hooded-pilgrim")).toBe(true);
    expect(t.view.lens.redact("Sister Ide")).toBe("a hooded pilgrim");
  });
  it("a GM lens that reads only the config reads no entity file", async () => {
    const dir = campaign();
    put(dir, "npcs/broken.md", BROKEN_ENTITY);
    const gm: ViewSpec = { kind: "gm" };
    for (const reads of [undefined, "entities", "log"] as const)
      expect(
        await viewIn(dir, gm, "fail-closed", reads ? { gm: reads } : {}),
        String(reads),
      ).toEqual({ ok: false, code: "BAD_FILE" });
    for (const mode of ["fail-closed", "optional"] as const) {
      const r = await viewIn(dir, gm, mode, { gm: "config" });
      if (!r.ok || r.view === null) throw new Error("no GM view");
      expect(r.view.entities.size).toBe(0);
      expect(r.view.lens.view).toBe("gm");
    }
    // A player view always needs the entities.
    expect(await viewIn(dir, party, "fail-closed", { gm: "config" })).toEqual({
      ok: false,
      code: "BAD_FILE",
    });
  });
});

describe("which GM lens reads the event log (review m5-lens P2-2)", () => {
  it("only gm: log fails on an unreadable log; a player lens always reads it", async () => {
    const dir = campaign();
    mkdirSync(join(dir, ".bardo/events.jsonl"), { recursive: true });
    const gm: ViewSpec = { kind: "gm" };
    expect(await viewIn(dir, gm, "fail-closed", { gm: "log" })).toEqual({
      ok: false,
      code: "INTERNAL",
    });
    for (const reads of ["config", "entities"] as const)
      expect((await viewIn(dir, gm, "fail-closed", { gm: reads })).ok).toBe(
        true,
      );
    expect(await viewIn(dir, party, "fail-closed", { gm: "config" })).toEqual({
      ok: false,
      code: "INTERNAL",
    });
  });
});

/** lensOf of what `read` gives, in `dir`: the lens's view and entity count, or the error. */
const twoSteps = (
  dir: string,
  read: (store: Store) => Effect.Effect<LensRead, BardoError>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* openStore(dir);
      const r = yield* Effect.result(lensOf(yield* read(store)));
      return r._tag === "Success"
        ? {
            ok: true as const,
            view: r.success.lens.view,
            entities: r.success.entities.size,
            shown: r.success.lens.redact("Sister Ide carries the cellar key."),
          }
        : { ok: false as const, code: r.failure.code };
    }).pipe(Effect.provide(NodeServices.layer)),
  );

describe("lensSource then lensOf: viewLens in two steps (scene)", () => {
  it("reads first and refuses only when the lens is built", async () => {
    const dir = campaign();
    expect(
      await twoSteps(dir, (s) =>
        lensSource(s, { kind: "character", id: "hollis" }),
      ),
    ).toEqual({ ok: false, code: "USAGE" });
    expect(await twoSteps(dir, (s) => lensSource(s, party))).toEqual({
      ok: true,
      view: "party",
      entities: 9,
      shown: "a hooded pilgrim carries [hidden].",
    });
  });
  it("a read keeps the spec it was read for (review m5-lens P3-4)", async () => {
    const dir = campaign();
    // A GM read that names nothing builds the GM lens it was read for, never a party lens.
    expect(
      await twoSteps(dir, (s) =>
        lensSource(s, { kind: "gm" }, { gm: "config" }),
      ),
    ).toEqual({
      ok: true,
      view: "gm",
      entities: 0,
      shown: "Sister Ide carries the cellar key.",
    });
    const pairings = (read: LensRead) => [
      // @ts-expect-error lensOf takes the read alone: its spec cannot be swapped
      lensOf({ kind: "party" }, read),
      // @ts-expect-error a read is made only by lensSource
      lensOf({ spec: { kind: "party" }, source: {} }),
    ];
    expect(typeof pairings).toBe("function");
  });
  it("lensOf refuses a read lensSource did not make", async () => {
    const dir = campaign();
    const forged = (spread: boolean) => (s: Store) =>
      Effect.map(lensSource(s, { kind: "gm" }, { gm: "config" }), (r) =>
        // Forging needs a cast; even a copy of a real read is refused.
        spread ? ({ ...r } as LensRead) : ({} as LensRead),
      );
    for (const spread of [false, true])
      expect(await twoSteps(dir, forged(spread))).toEqual({
        ok: false,
        code: "INTERNAL",
      });
  });
});

describe("tolerant mode takes no options (review m5-lens P3-1)", () => {
  it("the types refuse a tolerant lens with options", () => {
    const typed = (store: Store) => [
      // @ts-expect-error tolerant mode reads whatever it can, so it takes no options
      viewLens(store, { kind: "gm" }, "tolerant", { gm: "config" }),
      viewLens(store, { kind: "gm" }, "tolerant"),
    ];
    expect(typeof typed).toBe("function");
  });
});

describe("tolerant viewLens without a readable bardo.json", () => {
  it("has no viewers, so it hides every protected name and secret", async () => {
    const dir = campaign();
    put(dir, "bardo.json", "{");
    expect(await viewIn(dir, party, "fail-closed")).toEqual({
      ok: false,
      code: "BAD_CAMPAIGN",
    });
    const t = await viewIn(dir, party, "tolerant");
    if (!t.ok || t.view === null) throw new Error("no tolerant view");
    expect(t.view.lens.viewers).toEqual([]);
    expect(t.view.lens.redact("Sister Ide has the cellar key.")).toBe(
      "a hooded pilgrim has [hidden].",
    );
  });
});
