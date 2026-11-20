// Review m5-format #3: an entity file whose header does not parse for an unrelated reason must
// keep hiding what it hides: its path may hold the real name. recoverProtected reads the header
// forgivingly; the party lens then redacts the name, in a path too.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { isRefusal } from "../src/errors.ts";
import { recoverProtected } from "../src/views/recover.ts";
import { lensFor, tolerantEntities } from "../src/views/viewLens.ts";
import { budget, skipTiming } from "./timing.ts";

// Built from char codes, because Biome rewrites an escape for an invisible character into the
// character itself.
const ZWSP = String.fromCharCode(0x200b);

const file = (
  o: {
    name?: string;
    shown?: string | null;
    extra?: string;
    secret?: string;
  } = {},
) =>
  [
    "---",
    "bardo: npc",
    "id: hooded-pilgrim",
    `name: "${o.name ?? "Sister Ide"}"`,
    ...(o.shown === null
      ? []
      : [`shown_as: "${o.shown ?? "a hooded pilgrim"}"`]),
    "facts:",
    "  grit: oops",
    ...(o.secret === undefined ? [] : ["secret:", `  carries: "${o.secret}"`]),
    o.extra ?? "",
    "---",
    "body",
    "",
  ]
    .filter((l, i, all) => !(l === "" && i === all.length - 3))
    .join("\n");

const partyLens = (
  retired: ReturnType<typeof tolerantEntities>["recovered"],
) => {
  const lens = lensFor(
    { kind: "party" },
    { config: defaultConfig("t"), entities: new Map(), claims: [], retired },
  );
  if (isRefusal(lens)) throw new Error(lens.message);
  return lens;
};

describe("recoverProtected", () => {
  it("keeps the names and shown_as of a file whose header fails elsewhere", () => {
    expect(recoverProtected(file())).toEqual({
      id: "hooded-pilgrim",
      names: ["Sister Ide"],
      shownAs: "a hooded pilgrim",
      secrets: [],
    });
  });
  it("keeps aliases, also from a broken list, and secret values", () => {
    const p = recoverProtected(
      file({
        extra: 'aliases: ["Ide the Pale", "Old Ide"',
        secret: "the cellar key",
      }),
    );
    expect(p?.names).toEqual(["Sister Ide", "Ide the Pale", "Old Ide"]);
    expect(p?.secrets.length).toBe(1);
  });
  it("normalizes invisible characters the way output is sanitized", () => {
    expect(
      recoverProtected(file({ name: `Sis${ZWSP}ter Ide` }))?.names,
    ).toEqual(["Sister Ide"]);
  });
  it("hides nothing for a file that has no shown_as and no secret", () => {
    expect(recoverProtected(file({ shown: null }))).toBeNull();
  });
  it("reads a header with no closing line, and CRLF endings", () => {
    const open = file().split("\n---\n")[0] ?? "";
    expect(recoverProtected(open)?.shownAs).toBe("a hooded pilgrim");
    expect(recoverProtected(file().replace(/\n/g, "\r\n"))?.shownAs).toBe(
      "a hooded pilgrim",
    );
  });
  it("is null for text that is not an entity file", () => {
    expect(recoverProtected("# Notes\n\nname: x\nshown_as: y\n")).toBeNull();
    expect(recoverProtected("")).toBeNull();
  });
  it.skipIf(skipTiming)("answers quickly for a large file of odd lines", () => {
    const text = `---\n${'name: "'.repeat(20_000)}\n${'  k: "'.repeat(20_000)}`;
    const start = Date.now();
    recoverProtected(text);
    expect(Date.now() - start).toBeLessThan(budget(100));
  });
});

// Re-review m5-sec P3-1: the variants of a header that a person can write by hand and that the
// parser refuses, while the name is still plainly there to read.
const indented = (text: string, keepFences = false) =>
  text
    .split("\n")
    .map((l) => (l === "" || (keepFences && l === "---") ? l : ` ${l}`))
    .join("\n");

const variants: Record<string, (text: string) => string> = {
  "a blank line before the opening line": (t) => `\n${t}`,
  "several blank lines and a BOM first": (t) =>
    `${String.fromCharCode(0xfeff)}\n\n  \n${t}`,
  "a trailing space on the opening line": (t) => t.replace("---\n", "--- \n"),
  "a trailing space on both fence lines": (t) =>
    t.replaceAll("---\n", "--- \n"),
  "CR-only line ends": (t) => t.replaceAll("\n", "\r"),
  "every header line indented by one space": (t) => indented(t),
  "the fields indented and the fences not": (t) => indented(t, true),
  "a space before the colon of the name": (t) =>
    t.replace('name: "', 'name : "'),
  "a tab before the colon of the name": (t) =>
    t.replace('name: "', 'name\t: "'),
  "a single-quoted name": (t) =>
    t.replace('name: "Sister Ide"', "name: 'Sister Ide'"),
  "a single-quoted shown_as": (t) =>
    t.replace('shown_as: "a hooded pilgrim"', "shown_as: 'a hooded pilgrim'"),
  "a space before the colon of shown_as": (t) =>
    t.replace("shown_as:", "shown_as :"),
  "no space after the colon": (t) => t.replace('name: "', 'name:"'),
};

describe("recoverProtected reads the variants of a header a person writes by hand", () => {
  for (const [name, change] of Object.entries(variants))
    it(name, () => {
      const p = recoverProtected(
        change(
          file({ extra: 'aliases: ["Old Ide"]', secret: "the cellar key" }),
        ),
      );
      expect(p?.shownAs).toBe("a hooded pilgrim");
      expect(p?.names).toEqual(["Sister Ide", "Old Ide"]);
      expect(p?.secrets).toEqual(["the cellar key"]);
    });

  it("reads a single-quoted name with a doubled quote", () => {
    const p = recoverProtected(
      file().replace('name: "Sister Ide"', "name: 'Ide''s Mother'"),
    );
    expect(p?.names).toEqual(["Ide's Mother"]);
  });
  it("a header that is not at the top of the file after blank lines is still no header", () => {
    expect(recoverProtected(`\n\nSome prose first.\n${file()}`)).toBeNull();
  });
  it("a key that only ends in `name` is not a name", () => {
    const p = recoverProtected(
      file().replace("facts:", 'nickname: "Wolf"\nfacts:'),
    );
    expect(p?.names).toEqual(["Sister Ide"]);
  });
  it.skipIf(skipTiming)(
    "answers quickly for 60 kB of blanks and colons",
    () => {
      for (const text of [
        `---\nname${" ".repeat(60_000)}:\n`,
        `---\n${" ".repeat(60_000)}name: x\n`,
        `${"\n".repeat(60_000)}---\nname: x\nshown_as: y\n`,
        `---\n${"name :".repeat(10_000)}\n`,
      ]) {
        const start = Date.now();
        recoverProtected(text);
        expect(Date.now() - start).toBeLessThan(budget(100));
      }
    },
  );
});

describe("tolerantEntities returns what a file that does not parse hides", () => {
  it("only for files that fail to parse", () => {
    const ok = file().replace("  grit: oops", "  grit: 1");
    const r = tolerantEntities([
      { path: "npcs/ok.md", text: ok },
      { path: "npcs/Sister Ide.md", text: file() },
      { path: "npcs/plain.md", text: "no header at all\n" },
    ]);
    expect([...r.entities.keys()]).toEqual(["hooded-pilgrim"]);
    expect(r.recovered).toHaveLength(1);
    expect(r.recovered[0]?.names).toEqual(["Sister Ide"]);
  });
});

describe("tolerantEntities and a file Bardo takes for no entity", () => {
  it("returns what its header hides, and nothing for an ordinary note", () => {
    const got = tolerantEntities([
      { path: "npcs/Sister Ide.md", text: `\n${file({ shown: "a pilgrim" })}` },
      { path: "npcs/notes.md", text: "# Notes\n\nname: x\nshown_as: y\n" },
      { path: "npcs/empty.md", text: "" },
    ]);
    expect(got.entities.size).toBe(0);
    expect(got.recovered.map((p) => p.shownAs)).toEqual(["a pilgrim"]);
  });
});

describe("a party view of a campaign with such a file", () => {
  it("shows the file's path as the party knows it, as it does for a valid header", () => {
    const { recovered } = tolerantEntities([
      { path: "npcs/Sister Ide.md", text: file() },
    ]);
    const lens = partyLens(recovered);
    expect(lens.redact("npcs/Sister Ide.md", { bookkeeping: true })).toBe(
      "npcs/a hooded pilgrim.md",
    );
    expect(lens.redact("npcs/hooded-pilgrim.md", { bookkeeping: true })).toBe(
      "npcs/hooded-pilgrim.md",
    );
  });
  it("never shows the name in a path, whatever the name (property)", () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z]{4,10}$/),
        fc.stringMatching(/^[a-z]{4,10}$/),
        (a, b) => {
          const name = `Zq${a} Xj${b}`;
          const { recovered } = tolerantEntities([
            { path: `npcs/${name}.md`, text: file({ name }) },
          ]);
          const lens = partyLens(recovered);
          const shown = lens.redact(`npcs/${name}.md`, { bookkeeping: true });
          expect(shown.toLowerCase()).not.toContain(`zq${a}`);
          expect(shown.toLowerCase()).not.toContain(`xj${b}`);
        },
      ),
      { numRuns: 200 },
    );
  });
  it("the GM view shows the real path", () => {
    const lens = lensFor(
      { kind: "gm" },
      {
        config: defaultConfig("t"),
        entities: new Map(),
        claims: [],
        retired: [],
      },
    );
    if (isRefusal(lens)) throw new Error(lens.message);
    expect(lens.redact("npcs/Sister Ide.md")).toBe("npcs/Sister Ide.md");
  });
});
