// How each view's lens fails today (refactor m5-lens): pinned before the lens builders become
// one module. Each call site keeps its failure behaviour: the guarded views and the boundary
// fail closed, check builds what it can, undo goes on without naming anything, history --gm
// needs no entity, and scene and history refuse a view the caller may not take.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";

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
// A knowledge file of a party member that does not parse: the party lens cannot be built.
const breakKnowledge = (dir: string) =>
  put(dir, "knowledge/wren.md", "---\nbardo: knowledge\nholder: [\n---\n");
// An entity file that does not parse: no command can load the entities.
const breakEntity = (dir: string) =>
  put(dir, "npcs/broken.md", "---\nbardo: npc\nid: [\n---\n");

const json = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  const json: Record<string, unknown> = r.json ?? {};
  return { code: r.code, out: r.stdout, json };
};
const errorOf = (j: Record<string, unknown>) =>
  (j as { error: { code: string; message: string; hint: string | null } })
    .error;

describe("fail-closed: a guarded view stops when the party lens cannot be built", () => {
  it("a read-only view fails with only its error code and the UNVIEWABLE hint", async () => {
    const dir = campaign();
    breakKnowledge(dir);
    const r = await json(dir, "time");
    expect(r.json.ok).toBe(false);
    const e = errorOf(r.json);
    expect(e.code).toBe("BAD_FILE");
    expect(e.hint).toMatch(/^The party view could not be built/);
    expect(r.out).not.toContain("Sister Ide");
  });
  it("a guarded command that would commit stops before it changes anything", async () => {
    const dir = campaign();
    breakKnowledge(dir);
    const r = await json(dir, "roll", "2d6", "--reason", "luck");
    expect(errorOf(r.json).code).toBe("BAD_FILE");
    expect((await json(dir, "history", "--gm")).json.data).toMatchObject({
      total: 0,
    });
  });
  it("an unguarded change commits and is acknowledged without its output", async () => {
    const dir = campaign();
    breakKnowledge(dir);
    const r = await json(dir, "add", "thing", "Pebble", "--at", "lantern-inn");
    expect(r.json.ok).toBe(true);
    expect(r.json.data).toBeNull();
    expect(
      (r.json.warnings as { code: string }[]).map((w) => w.code),
    ).toContain("VIEW_UNAVAILABLE");
  });
  it("the GM view of a guarded command needs no party lens", async () => {
    const dir = campaign();
    breakKnowledge(dir);
    const r = await json(dir, "rules", "show", "notice", "--gm");
    expect(r.json.ok).toBe(true);
  });
  it("record names the place and witnesses through the party lens", async () => {
    const dir = campaign();
    const r = await json(dir, "record", "The fire crackles.");
    expect(r.json.ok).toBe(true);
    const d = r.json.data as {
      place: { id?: string; name: string };
      witnesses: { id?: string; name: string }[];
    };
    expect(d.place).toEqual({ id: "lantern-inn", name: "The Lantern Inn" });
    expect(d.witnesses).toContainEqual({ name: "a hooded pilgrim" });
    expect(r.out).not.toContain("Sister Ide");
    expect(r.out).not.toContain("hooded-pilgrim");
  });
});

describe("scene and history refuse a view the caller may not take", () => {
  for (const cmd of ["scene", "history"])
    it(`${cmd}: the same USAGE for an NPC and a typo; --gm --as names the problem`, async () => {
      const dir = campaign();
      for (const as of ["hollis", "nobody", "lantern-inn"]) {
        const r = await json(dir, cmd, "--as", as);
        expect(r.code, `${cmd} --as ${as}`).toBe(1);
        expect(errorOf(r.json).code).toBe("USAGE");
      }
      const unknown = await json(dir, cmd, "--gm", "--as", "nobody");
      expect(errorOf(unknown.json).code).toBe("UNKNOWN_ENTITY");
      const place = await json(dir, cmd, "--gm", "--as", "lantern-inn");
      expect(errorOf(place.json).code).toBe("NOT_A_CHARACTER");
      expect((await json(dir, cmd, "--gm", "--as", "hollis")).json.ok).toBe(
        true,
      );
      expect((await json(dir, cmd, "--as", "wren")).json.ok).toBe(true);
    });
});

describe("history --gm reads no entity file", () => {
  it("shows the log while an entity file is broken", async () => {
    const dir = campaign();
    expect((await json(dir, "roll", "2d6", "--reason", "luck")).json.ok).toBe(
      true,
    );
    breakEntity(dir);
    const gm = await json(dir, "history", "--gm");
    expect(gm.json.ok).toBe(true);
    expect((gm.json.data as { view: string }).view).toBe("gm");
    const party = await json(dir, "history");
    expect(errorOf(party.json).code).toBe("BAD_FILE");
    const gmAs = await json(dir, "history", "--gm", "--as", "hollis");
    expect(errorOf(gmAs.json).code).toBe("BAD_FILE");
  });
});

describe("optional: undo goes on when the party lens cannot be built", () => {
  it("the undo stands, and nothing is named", async () => {
    const dir = campaign();
    expect(
      (await json(dir, "counter", "hooded-pilgrim", "hp", "-1")).json.ok,
    ).toBe(true);
    breakKnowledge(dir);
    const r = await json(dir, "undo");
    expect(r.json.ok).toBe(true);
    expect(r.json.data).toBeNull();
    expect(
      (r.json.warnings as { code: string }[]).map((w) => w.code),
    ).toContain("VIEW_UNAVAILABLE");
    expect(r.out).not.toContain("hooded-pilgrim");
    expect(r.out).not.toContain("Sister Ide");
  });
  it("with the lens, a restored file is named as the party knows it", async () => {
    const dir = campaign();
    expect(
      (await json(dir, "counter", "hooded-pilgrim", "hp", "-1")).json.ok,
    ).toBe(true);
    const r = await json(dir, "undo");
    expect(r.json.ok).toBe(true);
    expect((r.json.data as { files: unknown[] }).files).toEqual([
      { name: "a hooded pilgrim" },
    ]);
  });
});

describe("tolerant: check builds the party lens from whatever reads", () => {
  it("reports broken files and still hides an unlearned name", async () => {
    const dir = campaign();
    breakKnowledge(dir);
    breakEntity(dir);
    put(dir, "notes.md", "Sister Ide waits.\n");
    const r = await json(dir, "check");
    expect(r.code).toBe(2);
    expect(r.out).toContain("BAD_FILE");
    expect(r.out).not.toContain("Sister Ide");
  });
  it("with a broken bardo.json the lens has no viewers and hides every protected name", async () => {
    const dir = campaign();
    put(dir, "bardo.json", "{");
    const r = await bardoIn(dir, "check");
    expect(r.code).not.toBe(0);
    expect(r.stdout).not.toContain("Sister Ide");
  });
});
