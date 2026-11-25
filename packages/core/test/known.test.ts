// What a player view knows of (commands/named.ts, known.ts): a move's `from` names the places the viewers
// left, and no one else's (review m10-fixes P3-3).
import { describe, expect, it } from "vitest";
import { namedIn } from "../src/commands/named.ts";
import type { EventLine } from "../src/log/events.ts";

const move = (from: unknown): EventLine => ({
  v: 1,
  seq: 4,
  id: "ev-4",
  ts: "2026-11-24T00:00:00.000Z",
  minute: 0,
  command: "move",
  summary: "Moved",
  data: {
    movers: ["wren", "hollis"],
    witnesses: ["wren", "hollis"],
    to: "square",
    from,
  },
  files: [],
  rolls: [],
  undoes: null,
  undoable: true,
});

describe("namedIn", () => {
  it("names the places the viewers left from a move's per-mover map, and only theirs", () => {
    const e = move({ wren: "lantern-inn", hollis: "cellar" });
    expect([...new Set(namedIn(e, ["wren", "tamsin"]))].sort()).toEqual(
      ["hollis", "lantern-inn", "square", "wren"].sort(),
    );
    expect(namedIn(e, ["wren"])).not.toContain("cellar");
  });
  it("still names a travel's single start", () => {
    expect(namedIn(move("ford"), ["wren"])).toContain("ford");
  });
  it("a move none of the viewers went on names its movers alone (review m10-fixes-6 P1-1)", () => {
    const e = move({ wren: "lantern-inn", hollis: "cellar" });
    expect(namedIn(e, ["tamsin"]).sort()).toEqual(["hollis", "wren"]);
    expect(namedIn(e).sort()).toEqual(["hollis", "wren"]);
    expect(
      namedIn({ ...e, data: { ...e.data, legs: [{ to: "crypt" }] } }, [
        "tamsin",
      ]),
    ).not.toContain("crypt");
  });
});
