// M17: a deep world through the bin. A new seed makes one (lands, polities as factions, faiths,
// peoples); bardo world npc makes a ruler or a faith's clergy on demand, named by the people of
// their region, as an add the GM can undo; an older world is refused with NO_REALM; the party's
// world view reads the faiths' feasts on the festival calendar.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseAtlas, parseEntityFile } from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import { bardoBin, cleanup, copyExample } from "./helpers.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) cleanup(join(d, ".."));
});
const campaign = () => {
  const d = copyExample();
  dirs.push(d);
  return d;
};
const ok = (dir: string, ...args: string[]) => {
  const r = bardoBin(dir, [...args, "--json"]);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r.json as unknown as { data: Record<string, unknown> };
};
const fails = (dir: string, ...args: string[]) => {
  const r = bardoBin(dir, [...args, "--json"]);
  expect(r.code).not.toBe(0);
  return (r.json as unknown as { error: { code: string } }).error.code;
};

describe("a deep world through the bin", () => {
  const dir = campaign();
  ok(dir, "module", "on", "world");
  ok(dir, "module", "on", "factions");
  ok(dir, "world", "seed", "--seed", "0a1b2c3d", "--regions", "6");
  const atlasOf = () => {
    const a = parseAtlas(
      readFileSync(join(dir, "rules/world/atlas.md"), "utf8"),
    );
    if (!a.ok) throw new Error(a.issues.join());
    return a.doc;
  };

  it("writes the atlas, version 2, and each polity as a faction", () => {
    const a = atlasOf();
    expect(
      JSON.parse(readFileSync(join(dir, "bardo.json"), "utf8")).world,
    ).toEqual({
      seed: "0a1b2c3d",
      version: 2,
    });
    for (const p of a.polities)
      expect(readFileSync(join(dir, `factions/${p.id}.md`), "utf8")).toContain(
        "bardo: faction",
      );
    const gm = bardoBin(dir, ["world", "--gm"]).stdout;
    expect(gm).toContain("Polities (kingdom):");
    expect(gm).toContain("Faiths (faith):");
    expect(bardoBin(dir, ["check", "--json"]).json).toMatchObject({ ok: true });
  });

  it("world npc makes a polity's ruler at its seat and a faith's priest at its holy place, born to the people there", () => {
    const a = atlasOf();
    const pol = a.polities[0];
    const faith = a.faiths[0];
    if (!pol || !faith) throw new Error("no realm");
    const r = ok(dir, "world", "npc", pol.id).data as {
      id: string;
      at: string;
    };
    expect(r.at).toBe(pol.seat);
    const ruler = parseEntityFile(
      readFileSync(join(dir, `npcs/${r.id}.md`), "utf8"),
    ).header;
    expect(ruler?.name).toBe(pol.ruler);
    expect(ruler?.facts).toMatchObject({ title: pol.title, rules: pol.name });
    expect(fails(dir, "world", "npc", pol.id)).toBe("ID_TAKEN");
    const p = ok(dir, "world", "npc", faith.id).data as {
      id: string;
      at: string;
    };
    expect(p.at).toBe(faith.holy[0]);
    const priest = parseEntityFile(
      readFileSync(join(dir, `npcs/${p.id}.md`), "utf8"),
    ).header;
    expect(priest?.facts).toMatchObject({ role: "priest", faith: faith.name });
    const second = ok(dir, "world", "npc", faith.id).data as { id: string };
    expect(second.id).not.toBe(p.id);
    ok(dir, "undo");
    expect(fails(dir, "world", "npc", "no-such-faith")).toBe("UNKNOWN_REALM");
    expect(bardoBin(dir, ["world", "--gm"]).stdout).toContain(`[${r.id}]`);
  });

  it("the faiths' feasts are on the festival calendar the party reads", () => {
    const a = atlasOf();
    const feasts = a.faiths.flatMap((f) =>
      f.festival ? [f.festival.name] : [],
    );
    expect(feasts.length).toBeGreaterThan(0);
    let seen = false;
    for (let day = 0; day < 40 && !seen; day++) {
      const w = ok(dir, "world").data as {
        date: { nextFestival: { name: string } | null };
      };
      seen = feasts.includes(w.date.nextFestival?.name ?? "");
      if (!seen) ok(dir, "time", "advance", "10d");
    }
    expect(seen).toBe(true);
  }, 90_000);
});

describe("an older world", () => {
  it("refuses world npc with NO_REALM, and with the world module off MODULE_OFF", () => {
    const dir = campaign();
    ok(dir, "module", "on", "world");
    const cfg = JSON.parse(readFileSync(join(dir, "bardo.json"), "utf8"));
    writeFileSync(
      join(dir, "bardo.json"),
      `${JSON.stringify({ ...cfg, world: { seed: "0a1b2c3d" } }, null, 2)}\n`,
    );
    ok(dir, "world", "seed", "--regions", "2");
    expect(() => readFileSync(join(dir, "rules/world/atlas.md"))).toThrow();
    expect(fails(dir, "world", "npc", "anything")).toBe("NO_REALM");
    ok(dir, "module", "off", "world");
    expect(fails(dir, "world", "npc", "anything")).toBe("MODULE_OFF");
  });

  it("check warns UNKNOWN_WAY_KIND for an exit whose kind the pack lacks", () => {
    const dir = campaign();
    const p = join(dir, "places/square.md");
    writeFileSync(
      p,
      readFileSync(p, "utf8").replace(
        /( {2}- [a-z-]+: \d+)\n/,
        "$1 wormhole\n",
      ),
    );
    const r = bardoBin(dir, ["check", "--json"]).json as unknown as {
      data: { warnings?: { code: string }[] };
      warnings?: { code: string }[];
    };
    const codes = JSON.stringify(r);
    expect(codes).toContain("UNKNOWN_WAY_KIND");
  });
});
