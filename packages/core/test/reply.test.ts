// A command's reply shows a player view only what its sight of the event holds
// (docs/perception.md, "Replies"): in full under the event's own command, naming only those its
// line names; the line read in its place under another; nothing without a line.
import { describe, expect, it } from "vitest";
import { seenEventReply } from "../src/playerView/reply.ts";
import { nameToken, type Sight } from "../src/sight/sight.ts";

const namer = {
  display: (id: string) => ({ id, name: id.toUpperCase() }),
  redact: (t: string) => t,
  textName: (id: string) => id,
};
const sight = (over: Partial<Sight>): Sight => ({
  command: "record",
  line: "A pact",
  names: [{ id: "wren", kind: "character" }],
  rolls: [],
  ...over,
});

describe("seenEventReply", () => {
  it("no sight, or one with no line: nothing", () => {
    expect(seenEventReply(null, "record", namer)).toEqual({
      full: false,
      line: null,
    });
    expect(seenEventReply(sight({ line: null }), "record", namer)).toEqual({
      full: false,
      line: null,
    });
  });
  it("a line read under another command stands in for the event: that line alone", () => {
    expect(
      seenEventReply(
        sight({ command: "time", line: `${nameToken("hollis")} waits` }),
        "fight",
        namer,
      ),
    ).toEqual({ full: false, line: "HOLLIS waits" });
  });
  it("the event's own line: in full, naming only those the line names", () => {
    const r = seenEventReply(sight({}), "record", namer);
    expect(r.full).toBe(true);
    if (r.full) {
      expect(r.names.has("wren")).toBe(true);
      expect(r.names.has("orla")).toBe(false);
    }
  });
});
