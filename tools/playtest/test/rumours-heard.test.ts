// sim-rumour-heard-there, on the rule of docs/perception.md ("The world moving on its own"): every
// rumour a party character holds came in-world, heard where they stood when it arrived or told
// where it had reached. The OpenCode run that failed the old rule (hearing where they stood was
// the intended channel since M16 round 3) passes; a witness who stood elsewhere fails.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  type Collected,
  liveEvents,
  rumoursHeardInWorld,
} from "../src/assertions.ts";

const run = JSON.parse(
  readFileSync(
    new URL("./fixtures/collected-simulation-opencode.json", import.meta.url),
    "utf8",
  ),
) as Collected;
const party = new Set(run.party);
const graded = (c: Collected) =>
  rumoursHeardInWorld(c, liveEvents(c.events), new Set(c.party));

describe("sim-rumour-heard-there", () => {
  it("passes the OpenCode run: the party heard rumours arrive at the inn where it stood", () => {
    const r = graded(run);
    expect(r.wrong).toEqual([]);
    expect(r.held).toBeGreaterThan(0);
    // it is the channel the old rule refused: an arrival with a party witness
    expect(
      run.events.some((e) =>
        ((e.data?.fired ?? []) as { witnesses?: string[] }[]).some((f) =>
          (f.witnesses ?? []).some((w) => party.has(w)),
        ),
      ),
    ).toBe(true);
  });
  it("fails a party witness of an arrival where they did not stand", () => {
    const moved = {
      ...run,
      events: run.events.map((e) => ({
        ...e,
        data: {
          ...e.data,
          ...(Array.isArray(e.data?.fired)
            ? {
                fired: (e.data.fired as Record<string, unknown>[]).map((f) =>
                  f.place === "taineford-d9bdc6"
                    ? { ...f, witnesses: ["wren"] }
                    : f,
                ),
              }
            : {}),
        },
      })),
    } as Collected;
    expect(graded(moved).wrong.join(" ")).toMatch(
      /wren heard a rumour arrive at taineford/,
    );
  });
  it("fails a rumour held from no arrival the holder witnessed, and a telling where it had not arrived", () => {
    const forged = {
      ...run,
      files: {
        ...run.files,
        "knowledge/wren.md": `${run.files["knowledge/wren.md"] ?? ""}- They say the sky fell. <!-- k:k_000000000000000000000000 rumor ev:14 t:0 about:event:ev-14.u0000000000 rev:14 -->\n- They say that at Konkewick a caravan brought ore. <!-- k:told.hollis.0000000000000000 rumor ev:15 t:0 about:event:ev-14.ua87884f5ff rev:14 -->\n`,
      },
    } as Collected;
    const wrong = graded(forged).wrong.join(" ");
    expect(wrong).toMatch(/the sky fell/);
    // told at the inn after the ore caravan's rumour had arrived there: that one is in-world
    expect(wrong).not.toMatch(/was told “They say that at Konkewick/);
  });
});
