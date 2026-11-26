// M11 part 1: a person's profile, in its own block of the entity file.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decideProfile } from "../src/commands/profile.ts";
import {
  EntityFileError,
  parseEntityFile,
  serializeEntityFile,
} from "../src/entity/entityFile.ts";
import {
  MAX_PROFILE_FIELD,
  PROFILE_FIELDS,
  profileLine,
} from "../src/entity/profile.ts";
import { isRefusal } from "../src/errors.ts";
import { hasControl } from "../src/text.ts";
import type { Entity } from "../src/world.ts";
import { written } from "./helpers.ts";

const npc = (extra: string) => `---
bardo: npc
id: hollis
name: "Hollis"
at: inn
${extra}facts:
  mood: "worried"
---
The innkeeper.
`;
const code = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return e instanceof EntityFileError ? e.code : String(e);
  }
  return null;
};
const entity = (text: string): Entity => {
  const { header, body } = parseEntityFile(text);
  if (!header) throw new Error("no header");
  return { header, body, path: "npcs/hollis.md" } as Entity;
};
const ctx = { seq: 5, minute: 0 } as never;

describe("the profile: block", () => {
  it("reads, and writes back, every field in order", () => {
    const text = npc(
      'profile:\n  voice: "Short words"\n  personality: "Gruff but fair"\n',
    );
    const { header, body } = parseEntityFile(text);
    expect(header?.profile).toEqual({
      voice: "Short words",
      personality: "Gruff but fair",
    });
    const again = serializeEntityFile(header as never, body);
    expect(again).toContain(
      'profile:\n  personality: "Gruff but fair"\n  voice: "Short words"\n',
    );
    expect(parseEntityFile(again).header?.profile).toEqual(header?.profile);
  });
  it("any profile round-trips (property)", () => {
    const text = fc
      .string({ minLength: 1, maxLength: MAX_PROFILE_FIELD })
      .filter((s) => s.trim() !== "" && !hasControl(s));
    fc.assert(
      fc.property(
        fc.dictionary(fc.constantFrom(...PROFILE_FIELDS), text),
        (profile) => {
          const base = entity(npc(""));
          const out = serializeEntityFile(
            { ...base.header, profile },
            base.body,
          );
          expect(parseEntityFile(out).header?.profile ?? {}).toEqual(profile);
        },
      ),
    );
  });
  it("caps a field at 300 characters and refuses an empty one", () => {
    expect(
      code(() =>
        parseEntityFile(npc(`profile:\n  fear: "${"x".repeat(301)}"\n`)),
      ),
    ).toBe("BAD_PROFILE");
    expect(code(() => parseEntityFile(npc(`profile:\n  fear: "  "\n`)))).toBe(
      "BAD_PROFILE",
    );
    expect(
      parseEntityFile(npc(`profile:\n  fear: "${"x".repeat(300)}"\n`)).header
        ?.profile?.fear,
    ).toHaveLength(300);
  });
  it("only characters and NPCs have one", () => {
    const place = `---\nbardo: place\nid: inn\nname: "Inn"\nprofile:\n  goal: "Stand"\n---\n`;
    expect(code(() => parseEntityFile(place))).toBe("BAD_PROFILE");
  });
  it("an older campaign's own profile: line is kept as it was, and unread", () => {
    for (const old of [
      "profile: brave\n",
      "profile:\n  - a list\n",
      "profile:\n  goal: not quoted\n",
      'profile:\n  hobby: "fishing"\n',
    ]) {
      const text = npc(old);
      const { header, body } = parseEntityFile(text);
      expect(header?.profile, old).toBeUndefined();
      expect(header?.unreadProfile, old).toBe(
        old !== "profile: brave\n" || undefined,
      );
      expect(serializeEntityFile(header as never, body), old).toContain(old);
    }
  });
  it("is not a fact: a fact key named like a field stays a fact", () => {
    const { header } = parseEntityFile(
      npc('profile:\n  goal: "Keep the inn"\n').replace(
        'facts:\n  mood: "worried"',
        'facts:\n  goal: "a fact"\n  mood: "worried"',
      ),
    );
    expect(header?.facts.goal).toBe("a fact");
    expect(header?.profile?.goal).toBe("Keep the inn");
  });
  it("profileLine is one capped line", () => {
    expect(profileLine({ goal: "a", voice: "b" })).toBe("goal: a; voice: b");
    expect(profileLine({ goal: "x".repeat(400) }, 50)).toHaveLength(50);
    expect(profileLine(undefined)).toBe("");
  });
});

describe("decideProfile", () => {
  const hollis = entity(npc(""));
  it("sets and clears fields; a change that changes nothing is a no-op", () => {
    const set = decideProfile(
      { id: "hollis", set: { goal: "Keep the inn" }, clear: [] },
      { entity: hollis, party: [] },
      ctx,
    );
    if (isRefusal(set) || "noop" in set) throw new Error("refused");
    expect(set.output).toMatchObject({
      changed: ["goal"],
      party: false,
    });
    const after = entity(written(set.changes[0]));
    expect(after.header.profile).toEqual({ goal: "Keep the inn" });
    const same = decideProfile(
      { id: "hollis", set: { goal: "Keep the inn" }, clear: [] },
      { entity: after, party: [] },
      ctx,
    );
    expect("noop" in same).toBe(true);
    const cleared = decideProfile(
      { id: "hollis", set: {}, clear: ["goal"] },
      { entity: after, party: [] },
      ctx,
    );
    if (isRefusal(cleared) || "noop" in cleared) throw new Error("refused");
    expect(entity(written(cleared.changes[0])).header.profile).toBeUndefined();
  });
  it("refuses a bad field, a long text, a place, and writing over an unread block", () => {
    const refused = (r: unknown) =>
      isRefusal(r as never) ? (r as { code: string }).code : null;
    expect(
      refused(
        decideProfile(
          { id: "hollis", set: {}, clear: ["hobby"] },
          { entity: hollis, party: [] },
          ctx,
        ),
      ),
    ).toBe("USAGE");
    expect(
      refused(
        decideProfile(
          { id: "hollis", set: { fear: "x".repeat(301) }, clear: [] },
          { entity: hollis, party: [] },
          ctx,
        ),
      ),
    ).toBe("BAD_TEXT");
    const old = entity(npc('profile:\n  hobby: "fishing"\n'));
    expect(
      refused(
        decideProfile(
          { id: "hollis", set: { goal: "x" }, clear: [] },
          { entity: old, party: [] },
          ctx,
        ),
      ),
    ).toBe("BAD_PROFILE");
    expect(
      refused(
        decideProfile(
          { id: "nobody", set: { goal: "x" }, clear: [] },
          { entity: null, party: [] },
          ctx,
        ),
      ),
    ).toBe("UNKNOWN_ENTITY");
  });
});
