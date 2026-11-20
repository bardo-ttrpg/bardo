// What `bardo add` may say, and what it refuses, when a name or a secret is hidden
// (the old comments of commands/add.ts; m5 no-comments).
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { type AddInput, decideAdd } from "../src/commands/add.ts";
import { parseEntityFile } from "../src/entity/entityFile.ts";
import { isRefusal, type Refusal } from "../src/errors.ts";
import type { CommitContext, Entity } from "../src/world.ts";
import { written } from "./helpers.ts";

const ctx: CommitContext = {
  seq: 4,
  ts: "2026-11-20T10:00:00.000Z",
  today: "2026-11-20",
  minute: 0,
};
const entity = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error("no header");
  return { path: `npcs/${header.id}.md`, header, body };
};
const entities = new Map(
  [
    '---\nbardo: place\nid: inn\nname: "Inn"\n---\n',
    '---\nbardo: npc\nid: hooded-pilgrim\nname: "Quillon Marsh"\nshown_as: "a hooded pilgrim"\nat: inn\n---\n',
  ].map((t) => {
    const e = entity(t);
    return [e.header.id, e] as const;
  }),
);
const decide = (input: AddInput) =>
  decideAdd(
    input,
    { config: defaultConfig("T"), entities, paths: new Set() },
    ctx,
  );
const said = (r: unknown) => {
  const x = r as Refusal;
  return `${x.message} ${x.hint ?? ""}`;
};

describe("a refusal quotes no name, shown-as or secret value", () => {
  const refused: [string, AddInput, string][] = [
    [
      "invisible character in the name",
      { kind: "npc", name: "Vexa​Roth", secrets: [] },
      "BAD_INPUT",
    ],
    [
      "invisible character in shown-as",
      { kind: "npc", name: "Vexa Roth", shownAs: "a tall‮ guest" },
      "BAD_INPUT",
    ],
    [
      "invisible character in a secret value",
      { kind: "npc", name: "Vexa Roth", secrets: ["pass=Zephyr​Quartz"] },
      "BAD_INPUT",
    ],
    [
      "shown-as that holds the name",
      { kind: "npc", name: "Vexa Roth", shownAs: "Vexa Roth's cousin" },
      "SHOWN_AS_REVEALS_NAME",
    ],
    [
      "an id that gives the name away",
      { kind: "npc", name: "Vexa Roth", shownAs: "a guest", id: "vexa" },
      "ID_REVEALS_NAME",
    ],
    [
      "shown-as that holds another entity's hidden name",
      { kind: "npc", name: "Vexa Roth", shownAs: "friend of Quillon Marsh" },
      "SHOWN_AS_REVEALS_NAME",
    ],
    [
      "a name that another entity's shown-as would reveal",
      { kind: "npc", name: "hooded pilgrim", shownAs: "a guest" },
      "SHOWN_AS_REVEALS_NAME",
    ],
    [
      "a 1-character secret value",
      { kind: "npc", name: "Vexa Roth", secrets: ["pin=Q"] },
      "BAD_INPUT",
    ],
  ];
  for (const [what, input, code] of refused)
    it(what, () => {
      const r = decide(input);
      expect(isRefusal(r)).toBe(true);
      expect((r as Refusal).code).toBe(code);
      const text = said(r).toLowerCase();
      for (const quoted of [
        "vexa",
        "roth",
        "zephyr",
        "quartz",
        "tall",
        "cousin",
        "quillon",
        "marsh",
        "pin=q",
        "“q”",
      ])
        expect(text, quoted).not.toContain(quoted);
    });
});

describe("an accepted add confirms without the hidden material", () => {
  const plan = decide({
    kind: "npc",
    name: "Vexa Roth",
    shownAs: "a veiled courier",
    secrets: ["errand=PURPLESEAL", "code=true"],
    text: "A courier.",
    gmText: "GMONLYSENTINEL she serves the duke.",
  });
  it("keeps the GM-only text, the secret values and the hidden name out of every field a player may read", () => {
    expect(isRefusal(plan)).toBe(false);
    if (isRefusal(plan)) return;
    const readable = JSON.stringify({
      output: plan.output,
      summary: plan.summary,
      data: plan.data,
      warnings: plan.warnings,
    }).toLowerCase();
    for (const hidden of ["gmonlysentinel", "purpleseal", "vexa", "roth"])
      expect(readable, hidden).not.toContain(hidden);
    expect(plan.output).toMatchObject({
      shownAs: "a veiled courier",
      secrets: 2,
      gmText: true,
    });
    expect(plan.output).not.toHaveProperty("name");
  });
  it("makes the id from what players see, never from the name", () => {
    if (isRefusal(plan)) throw new Error("refused");
    expect(plan.output).toMatchObject({ id: "veiled-courier" });
  });
  it("stores a secret Bardo cannot search for, hidden by its key, and warns without quoting it", () => {
    if (isRefusal(plan)) throw new Error("refused");
    expect(plan.warnings.map((w) => w.code)).toEqual(["SECRET_NOT_HIDEABLE"]);
    const stored = plan.changes.find((c) => c.path.startsWith("npcs/"));
    const { header } = parseEntityFile(written(stored));
    expect(header?.secret).toEqual({ errand: "PURPLESEAL", code: true });
  });
  it("a plain add echoes what the agent typed: its name and id", () => {
    const r = decide({ kind: "npc", name: "Hollis", text: "A miller." });
    if (isRefusal(r)) throw new Error("refused");
    expect(r.output).toMatchObject({
      id: "hollis",
      name: "Hollis",
      gmText: false,
    });
  });
});
