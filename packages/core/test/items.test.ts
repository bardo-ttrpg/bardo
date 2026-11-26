// M13 part 2: the items module's entries, rarity and wear.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  itemEntryIssue,
  RARITIES,
  readItemEntry,
} from "../src/commands/item.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { BROKEN, wear } from "../src/entity/inventory.ts";
import { STARTER_NAMES, starterTableText } from "../src/tables/starter.ts";
import { parseTableFile } from "../src/tables/table.ts";

describe("an item entry", () => {
  it("names an item, with an optional rarity, value and durability", () => {
    expect(
      itemEntryIssue("Iron Sword; rarity: rare; value: {2d6}; durability: 8"),
    ).toBeNull();
    expect(itemEntryIssue("Rope")).toBeNull();
    expect(itemEntryIssue("; value: 3")).toMatch(/names no item/);
    expect(itemEntryIssue("Rope; weight: 3")).toMatch(/not rarity/);
    expect(itemEntryIssue("Rope; rarity: shiny")).toMatch(/rarity: is one of/);
    expect(itemEntryIssue("Rope; value: lots")).toMatch(/whole number/);
    expect(itemEntryIssue("Rope; value: 1; value: 2")).toMatch(/twice/);
    expect(
      readItemEntry("Iron Sword; rarity: rare; value: 12; durability: 8", "x"),
    ).toEqual({
      name: "Iron Sword",
      rarity: "rare",
      value: 12,
      durability: 8,
    });
    expect(readItemEntry("A; B; value: -2", "x")).toEqual({
      name: "A; B",
      value: 0,
    });
  });
  it("Bardo's item starter tables each describe items", () => {
    for (const name of STARTER_NAMES.filter((n) => n.startsWith("items-"))) {
      const p = parseTableFile(starterTableText(name) ?? "");
      expect(p.ok).toBe(true);
      if (p.ok)
        for (const e of p.table.entries)
          expect(itemEntryIssue(e.text), e.text).toBeNull();
    }
  });
});

describe("wear", () => {
  const sword = (d: number, broken = false) => {
    const { header } = parseEntityFile(
      `---\nbardo: thing\nid: s\nname: "S"\ncounters:\n  durability: ${d}\n  durability_max: 5\n${broken ? "conditions:\n  - broken\n" : ""}---\n`,
    );
    if (!header) throw new Error("bad");
    return header;
  };
  it("property: durability stays within 0 and its maximum, broken exactly at 0", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: -20, max: 20 }),
        (d, by) => {
          const h = sword(d, d === 0);
          const w = wear(h, "durability", d + by);
          expect(w.after).toBe(Math.max(0, Math.min(5, d + by)));
          expect(w.broke).toBe(d > 0 && w.after === 0);
          expect(w.mended).toBe(d === 0 && w.after > 0);
        },
      ),
    );
  });
  it("touches no other counter, and no person", () => {
    expect(wear(sword(3), "hp", -4)).toEqual({
      after: -4,
      broke: false,
      mended: false,
    });
    expect(BROKEN).toBe("broken");
    expect(RARITIES).toContain("very rare");
  });
});
