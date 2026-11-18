// Ported from bardo_old apps/web/tests/unit/entity-file.test.ts (import paths rewritten). The
// owner-edit validator (world/EntityEdit.ts) was not ported: `check` reports hand edits now.
import { describe, expect, it } from "vitest";
import {
  EntityFileError,
  fileNameFor,
  isManagedKey,
  MAX_ENTITY_FILE_BYTES,
  parseEntityFile,
  serializeEntityFile,
} from "../src/entity/entityFile.ts";

const sample = `---
bardo: npc
id: odin
name: "Odin, the Wary"
at: asgard-hall
facts:
  gate_destroyed: true
  hp: 12
  mood: "wary"
managed:
  awareness.ab12: true
secret:
  plan: "betray the player"
---
Odin watches the gate.

He remembers the first war.
`;
const code = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    if (e instanceof EntityFileError) return e.code;
    throw e;
  }
  return "OK";
};

describe("entity file", () => {
  it("round-trips byte for byte, keeping prose and unknown lines", () => {
    const parsed = parseEntityFile(sample);
    expect(parsed.header?.name).toBe("Odin, the Wary");
    expect(parsed.header?.facts).toEqual({
      mood: "wary",
      gate_destroyed: true,
      hp: 12,
    });
    expect(parsed.header?.managed).toEqual({ "awareness.ab12": true });

    expect(serializeEntityFile(parsed.header!, parsed.body)).toBe(sample);
    const withExtra = sample.replace(
      "facts:",
      "tags: [a, b]\nnotes:\n    deep\nfacts:",
    );
    const p2 = parseEntityFile(withExtra);
    expect(p2.header?.extra).toEqual(["tags: [a, b]", "notes:", "    deep"]);

    expect(serializeEntityFile(p2.header!, p2.body)).toContain(
      "tags: [a, b]\nnotes:\n    deep",
    );
  });
  it("treats a file without a header as a plain note", () => {
    expect(parseEntityFile("# Lore\n\nText")).toEqual({
      header: null,
      body: "# Lore\n\nText",
    });
  });
  it("explains broken headers", () => {
    expect(code(() => parseEntityFile("---\nbardo: npc\nid: a\n"))).toBe(
      "UNTERMINATED_HEADER",
    );
    expect(parseEntityFile("---\nid: a\n---\nnote").header).toBeNull();
    expect(code(() => parseEntityFile("---\nbardo: npc\n---\n"))).toBe(
      "MISSING_ID",
    );
    expect(
      code(() => parseEntityFile("---\nbardo: dragon\nid: a\n---\n")),
    ).toBe("BAD_KIND");
    expect(
      code(() =>
        parseEntityFile("---\nbardo: npc\nid: a\nfacts:\n  x: nope\n---\n"),
      ),
    ).toBe("BAD_VALUE");
    expect(
      code(() =>
        parseEntityFile("---\nbardo: npc\nid: a\nfacts:\n  time.now: 3\n---\n"),
      ),
    ).toBe("MANAGED_KEY");
    expect(
      code(() =>
        parseEntityFile(
          "---\nbardo: npc\nid: a\nfacts:\n  x: 1\n  x: 2\n---\n",
        ),
      ),
    ).toBe("DUPLICATE_KEY");
    expect(
      code(() =>
        parseEntityFile(
          `---\nbardo: npc\nid: a\nfacts:\n  x: "${"y".repeat(501)}"\n---\n`,
        ),
      ),
    ).toBe("VALUE_TOO_LONG");
  });
  it("derives a managed-key rule from the key alone", () => {
    for (const k of [
      "awareness.x",
      "time.elapsed",
      "check.latest.success",
      "progress",
      "communication.channel",
      "dialogue.answer.a",
    ])
      expect(isManagedKey(k)).toBe(true);
    for (const k of ["mood", "gate_destroyed", "progressive", "hp"])
      expect(isManagedKey(k)).toBe(false);
  });
  it("makes safe file names", () => {
    expect(fileNameFor("Odin/the:Wary", "odin")).toBe("Odin-the-Wary.md");
    expect(fileNameFor("CON", "x")).toBe("CON-.md");
    expect(fileNameFor("???", "fallback")).toBe("fallback.md");
    expect(fileNameFor("Odin", "odin", 1)).toBe("Odin (2).md");
  });
});

describe("entity file: CLI kinds and fields", () => {
  const place = `---
bardo: place
id: lantern-inn
name: "The Lantern Inn"
exits:
  - square
  - old-mill: 20
---
A low room.
`;
  it("reads and writes block-form exits with optional leg times", () => {
    const p = parseEntityFile(place);
    expect(p.header?.exits).toEqual([
      { to: "square", minutes: null },
      { to: "old-mill", minutes: 20 },
    ]);

    expect(serializeEntityFile(p.header!, p.body)).toBe(place);
    expect(
      parseEntityFile("---\nbardo: place\nid: a\nexits: [b, c]\n---\n").header
        ?.exits,
    ).toEqual([
      { to: "b", minutes: null },
      { to: "c", minutes: null },
    ]);
    expect(
      code(() =>
        parseEntityFile("---\nbardo: place\nid: a\nexits:\n  b: 3\n---\n"),
      ),
    ).toBe("BAD_EXITS");
    expect(
      code(() =>
        parseEntityFile(
          "---\nbardo: place\nid: a\nexits:\n  - b\n  - b\n---\n",
        ),
      ),
    ).toBe("DUPLICATE_KEY");
    expect(
      code(() =>
        parseEntityFile("---\nbardo: npc\nid: a\nexits:\n  - b\n---\n"),
      ),
    ).toBe("BAD_EXITS");
    expect(
      code(() => parseEntityFile("---\nbardo: place\nid: a\nat: b\n---\n")),
    ).toBe("BAD_REFERENCE");
  });
  it("reads shown_as and whole-number counters", () => {
    const npc = `---
bardo: npc
id: ide
name: "Sister Ide"
shown_as: "a hooded pilgrim"
at: lantern-inn
counters:
  hp: 8
---
`;
    const p = parseEntityFile(npc);
    expect(p.header).toMatchObject({
      shownAs: "a hooded pilgrim",
      counters: { hp: 8 },
    });

    expect(serializeEntityFile(p.header!, p.body)).toBe(npc);
    expect(code(() => parseEntityFile(npc.replace("hp: 8", "hp: 1.5")))).toBe(
      "BAD_VALUE",
    );
    expect(code(() => parseEntityFile(npc.replace("hp: 8", 'hp: "x"')))).toBe(
      "BAD_VALUE",
    );
    for (const kind of ["character", "npc", "place", "thing"])
      expect(
        parseEntityFile(`---\nbardo: ${kind}\nid: a\n---\n`).header?.kind,
      ).toBe(kind);
    expect(code(() => parseEntityFile("---\nbardo: pc\nid: a\n---\n"))).toBe(
      "BAD_KIND",
    );
  });
  it("caps a file at 64 KB", () => {
    const big = `---\nbardo: npc\nid: a\n---\n${"x".repeat(MAX_ENTITY_FILE_BYTES)}`;
    expect(code(() => parseEntityFile(big))).toBe("TOO_LARGE");
  });
});
