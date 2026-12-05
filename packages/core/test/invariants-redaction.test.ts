// Redaction invariants of views/lens.ts and text.ts that used to live in comments (m5 no-comments).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { stripControl } from "../src/text.ts";
import {
  HIDDEN,
  MIN_REDACTED,
  makeLens,
  secretFit,
  secretToken,
} from "../src/views/lens.ts";
import type { Entity } from "../src/world.ts";

const npc = (id: string, name: string, shownAs: string, more = ""): Entity => {
  const { header, body } = parseEntityFile(
    `---\nbardo: npc\nid: ${id}\nname: "${name}"\nshown_as: "${shownAs}"\nat: inn\n${more}---\n`,
  );
  if (!header) throw new Error("no header");
  return { path: `npcs/${id}.md`, header, body };
};
const lensOf = (...es: Entity[]) =>
  makeLens(
    { kind: "party" },
    {
      config: { ...defaultConfig("T"), party: [] },
      entities: new Map(es.map((e) => [e.header.id, e])),
      claims: [],
    },
  );

describe("public text next to a replacement can spell a hidden name", () => {
  const rook = npc("rook", "Rook", "grey");
  const wolf = npc("beast", "grey wolf", "a beast");
  it('"Rook wolf" becomes "grey wolf", which is itself hidden, in one call', () => {
    const lens = lensOf(rook, wolf);
    const out = lens.redact("Rook wolf");
    expect(out).not.toMatch(/grey wolf/i);
    expect(out).toBe("a beast");
  });
  it("one call is enough: redacting the result changes nothing (property)", () => {
    const lens = lensOf(rook, wolf);
    const words = fc.constantFrom(
      "Rook",
      "wolf",
      "grey",
      "grey wolf",
      "the",
      "[hidden]",
    );
    fc.assert(
      fc.property(fc.array(words, { maxLength: 8 }), (ws) => {
        const once = lens.redact(ws.join(" "));
        expect(lens.redact(once)).toBe(once);
        expect(once).not.toMatch(
          /(?<![\p{L}\p{N}_])grey\s+wolf(?![\p{L}\p{N}_])/iu,
        );
      }),
    );
  });
});

describe("the [hidden] placeholder is never rewritten", () => {
  it("a name that is the placeholder's own word leaves it whole", () => {
    const lens = lensOf(npc("ghost", "hidden", "a stranger"));
    const out = lens.redact("A secret is [hidden]; hidden walks.");
    expect(out).toContain(HIDDEN);
    expect(out).toBe("A secret is [hidden]; a stranger walks.");
  });
});

describe("secretFit: how a secret value can be hidden", () => {
  it("sorts every value into one of four classes", () => {
    expect(secretFit("")).toBe("empty");
    expect(secretFit(" ​ ")).toBe("empty");
    expect(secretFit("x")).toBe("short");
    expect(secretFit(7)).toBe("unsearchable"); // a number before its length (#67)
    expect(secretFit(true)).toBe("unsearchable");
    expect(secretFit("true")).toBe("unsearchable");
    expect(secretFit("yes")).toBe("unsearchable");
    expect(secretFit("--")).toBe("unsearchable");
    expect(secretFit("XY")).toBe("searchable");
    // a number is not searched for: hiding it by value hid the party's own numbers (issue #67)
    expect(secretFit(42)).toBe("unsearchable");
    expect(secretFit("4471")).toBe("unsearchable");
    expect(secretFit("-3.5")).toBe("unsearchable");
    expect(secretFit("42 marks")).toBe("searchable");
    expect(MIN_REDACTED).toBe(2);
  });
  it("judges length and hideability on the normalized form, and searches by it", () => {
    expect(secretFit("a​")).toBe("short");
    expect(secretToken("  Café ​")).toBe("Café");
    expect(secretToken("yes")).toBeNull();
    expect(secretToken("x")).toBeNull();
  });
});

describe("stripControl removes what output never carries", () => {
  it("C0 but tab and newline, DEL, C1, line and paragraph separators, invisible format characters", () => {
    for (const c of [
      "\u0000",
      "\u001b",
      "\u007f",
      "\u0085",
      " ",
      " ",
      "​",
      "‍",
      "‮",
      "­",
      "﻿",
    ])
      expect(stripControl(`a${c}b`), JSON.stringify(c)).toBe("ab");
    expect(stripControl("a\tb\nc")).toBe("a\tb\nc");
  });
  it("a hidden name split by one cannot join up again (property)", () => {
    const lens = lensOf(npc("ide", "Sister Ide", "a pilgrim"));
    fc.assert(
      fc.property(
        fc.constantFrom("​", "‍", "­", "‮", "﻿", "\u0000"),
        fc.integer({ min: 1, max: 5 }),
        (c, at) => {
          const name = "Sister Ide";
          const split = name.slice(0, at) + c + name.slice(at);
          expect(lens.redact(stripControl(split))).not.toMatch(/Sister Ide/i);
        },
      ),
    );
  });
});
