// Review m5-format #3: an entity file whose header does not parse protects nothing the lens can
// read, and its path may hold the name it should hide. A party lens shows that path as a label.
// Odd characters are built from char codes, because Biome rewrites an escape for one into the
// character itself.
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { isRefusal } from "../src/errors.ts";
import { lensFor, tolerantEntities } from "../src/views/viewLens.ts";

const ZWSP = String.fromCharCode(0x200b);
const NFD_CAFE = `Cafe${String.fromCharCode(0x301)}`;
const NFC_CAFE = `Caf${String.fromCharCode(0xe9)}`;

const header = (id: string, extra = "") =>
  `---\nbardo: npc\nid: ${id}\nname: "Sister Ide"\nshown_as: "a hooded pilgrim"\nfacts:\n  grit: 1\n${extra}---\nbody\n`;

const lensOver = (unreadable: readonly string[]) => {
  const lens = lensFor(
    { kind: "party" },
    {
      config: defaultConfig("t"),
      entities: new Map(),
      claims: [],
      retired: [],
      unreadable,
    },
  );
  if (isRefusal(lens)) throw new Error(lens.message);
  return lens;
};

describe("tolerantEntities names the files that do not parse", () => {
  it("lists a broken header's path and nothing else", () => {
    const r = tolerantEntities([
      { path: "npcs/a.md", text: header("a") },
      { path: "npcs/Sister Ide.md", text: header("b", "  oops: nope\n") },
      { path: "npcs/plain.md", text: "no header at all\n" },
    ]);
    expect(r.unreadable).toEqual(["npcs/Sister Ide.md"]);
    expect([...r.entities.keys()]).toEqual(["a"]);
  });
});

describe("a party lens shows an unreadable file's path as a label", () => {
  it("in a path and inside text", () => {
    const path = "npcs/Sister Ide.md";
    const lens = lensOver([path]);
    expect(lens.redact(path, { bookkeeping: true })).toBe(
      "npcs/an unreadable file.md",
    );
    expect(lens.redact(`BAD_FILE (${path})`)).toBe(
      "BAD_FILE (npcs/an unreadable file.md)",
    );
    expect(lens.redact(`x ${path} y ${path}`)).toBe(
      "x npcs/an unreadable file.md y npcs/an unreadable file.md",
    );
  });
  it("also when the path holds a control character or is not in NFC", () => {
    const lens = lensOver([
      `npcs/Sister${ZWSP} Ide.md`,
      `places/${NFD_CAFE}.md`,
    ]);
    for (const text of [
      `npcs/Sister${ZWSP} Ide.md`,
      "npcs/Sister Ide.md",
      `places/${NFD_CAFE}.md`,
      `places/${NFC_CAFE}.md`,
    ])
      expect(lens.redact(text), text).toMatch(/an unreadable file\.md$/);
  });
  it("leaves every other path alone", () => {
    const lens = lensOver(["npcs/Sister Ide.md"]);
    expect(lens.redact("npcs/hollis.md", { bookkeeping: true })).toBe(
      "npcs/hollis.md",
    );
  });
  it("the GM lens shows the real path", () => {
    const lens = lensFor(
      { kind: "gm" },
      {
        config: defaultConfig("t"),
        entities: new Map(),
        claims: [],
        retired: [],
        unreadable: ["npcs/Sister Ide.md"],
      },
    );
    if (isRefusal(lens)) throw new Error(lens.message);
    expect(lens.redact("npcs/Sister Ide.md")).toBe("npcs/Sister Ide.md");
  });
});
