// bardo name: GM-only name suggestions from the world pack's peoples (ADR 0001).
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
type Names = { people: string; status: string; names: string[] };
const names = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, "name", "--gm", ...args, "--json");
  expect(r.code, r.stdout + r.stderr).toBe(0);
  return (r.json as unknown as { data: Names }).data;
};

describe("bardo name", () => {
  it("refuses to run without --gm: its names are for hidden NPCs", async () => {
    const r = await bardoIn(campaign(), "name", "--json");
    expect(r.json).toMatchObject({ ok: false, error: { code: "USAGE" } });
    expect(r.stdout).not.toMatch(/Names/);
  });

  it("marks its text as the GM view and names from the default pack's first people", async () => {
    const dir = campaign();
    const r = await bardoIn(dir, "name", "--gm", "--people", "hill");
    expect(r.stdout).toMatch(
      /^GM VIEW \(spoilers\)\nNames \(hill, commoner\): /,
    );
    const d = await names(dir, "--count", "4");
    expect(d.people).toBe("lowland");
    expect(d.names).toHaveLength(4);
  });

  it("takes the people and the place name from --at, and never a name in use", async () => {
    const dir = campaign();
    expect(
      (await bardoIn(dir, "add", "place", "Saltgate", "--fact", "people=coast"))
        .code,
    ).toBe(0);
    const d = await names(dir, "--at", "saltgate", "--count", "10");
    expect(d.people).toBe("coast");
    const used = ["Sister Ide", "Hollis", "Wren", "Tamsin"];
    for (const n of d.names) for (const u of used) expect(n).not.toContain(u);
  });

  it("refuses an unknown people, status or place, and a count out of range", async () => {
    const dir = campaign();
    const code = async (...args: string[]) =>
      (
        (await bardoIn(dir, "name", "--gm", ...args, "--json")).json as {
          error?: { code: string };
        }
      ).error?.code;
    expect(await code("--people", "elves")).toBe("UNKNOWN_PEOPLE");
    expect(await code("--status", "emperor")).toBe("UNKNOWN_STATUS");
    expect(await code("--at", "nowhere")).toBe("UNKNOWN_ENTITY");
    expect(await code("--at", "hollis")).toBe("UNKNOWN_ENTITY");
    expect(await code("--count", "0")).toBe("USAGE");
    expect(await code("--count", "11")).toBe("USAGE");
  });

  it("changes nothing in the campaign", async () => {
    const dir = campaign();
    const before = (await bardoIn(dir, "history", "--json")).stdout;
    await names(dir, "--people", "hill", "--status", "noble");
    expect((await bardoIn(dir, "history", "--json")).stdout).toBe(before);
  });
});
