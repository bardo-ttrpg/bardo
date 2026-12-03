// M17: a deep world through the bin. A new seed makes one (lands, polities as factions, faiths,
// peoples); bardo world npc makes a ruler or a faith's clergy on demand, named by the people of
// their region, as an add the GM can undo; an older world is refused with NO_REALM; the party's
// world view reads the faiths' feasts on the festival calendar.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseAtlas, parseEntityFile } from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import { bardoBin, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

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

  it(
    "writes the atlas, version 2, and each polity as a faction",
    () => {
      const a = atlasOf();
      expect(
        JSON.parse(readFileSync(join(dir, "bardo.json"), "utf8")).world,
      ).toEqual({
        seed: "0a1b2c3d",
        version: 2,
      });
      for (const p of a.polities)
        expect(
          readFileSync(join(dir, `factions/${p.id}.md`), "utf8"),
        ).toContain("bardo: faction");
      const gm = bardoBin(dir, ["world", "--gm"]).stdout;
      expect(gm).toContain("Polities (kingdom):");
      expect(gm).toContain("Faiths (faith):");
      expect(bardoBin(dir, ["check", "--json"]).json).toMatchObject({
        ok: true,
      });
    },
    60_000 * SLOW,
  );

  it(
    "world npc makes a polity's ruler at its seat and a faith's priest at its holy place, born to the people there",
    () => {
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
      expect(typeof ruler?.facts.people).toBe("string");
      expect(a.peoples.some((p) => p.id === ruler?.facts.people)).toBe(true);
      expect(fails(dir, "world", "npc", pol.id)).toBe("ID_TAKEN");
      const p = ok(dir, "world", "npc", faith.id).data as {
        id: string;
        at: string;
      };
      expect(p.at).toBe(faith.holy[0]);
      const priest = parseEntityFile(
        readFileSync(join(dir, `npcs/${p.id}.md`), "utf8"),
      ).header;
      expect(priest?.facts).toMatchObject({
        role: "priest",
        faith: faith.name,
      });
      expect(a.peoples.some((p) => p.id === priest?.facts.people)).toBe(true);
      const second = ok(dir, "world", "npc", faith.id).data as { id: string };
      expect(second.id).not.toBe(p.id);
      ok(dir, "undo");
      expect(fails(dir, "world", "npc", "no-such-faith")).toBe("UNKNOWN_REALM");
      expect(bardoBin(dir, ["world", "--gm"]).stdout).toContain(`[${r.id}]`);
    },
    60_000 * SLOW,
  );

  it(
    "a feast reads only where its faith is practised: never at the inn, which no faith holds (review m17 P2-3)",
    () => {
      const a = atlasOf();
      const feasts = a.faiths.flatMap((f) =>
        f.festival ? [f.festival.name] : [],
      );
      expect(feasts.length).toBeGreaterThan(0);
      for (let i = 0; i < 12; i++) {
        const party = JSON.stringify(ok(dir, "world").data);
        for (const n of feasts) expect(party).not.toContain(n);
        ok(dir, "time", "advance", "30d");
      }
      const gm = JSON.stringify(ok(dir, "world", "--gm").data);
      for (const n of feasts) expect(gm).toContain(n);
    },
    120_000 * SLOW,
  );

  it(
    "a polity the party knows shows no relation and names no other polity (review m17 P1-1)",
    () => {
      const a = atlasOf();
      const [known, heard, ...rest] = a.polities;
      if (!known || !heard) throw new Error("two polities");
      ok(dir, "bond", known.id, "party", "hostile", "--reason", "x");
      ok(dir, "learn", "wren", "a trader spoke of it", "--name", heard.id);
      const others = a.polities.filter(
        (p) => p.id !== known.id && p.id !== heard.id,
      );
      const outs = [
        bardoBin(dir, ["faction", "show", known.id]).stdout,
        bardoBin(dir, ["faction", "show", known.id, "--json"]).stdout,
        bardoBin(dir, ["faction", "show", heard.id]).stdout,
        bardoBin(dir, ["faction", "--json"]).stdout,
        ...rest.flatMap((p) => [
          bardoBin(dir, ["search", p.name.split(" ").at(-1) ?? p.name]).stdout,
          bardoBin(dir, [
            "search",
            p.name.split(" ").at(-1) ?? p.name,
            "--json",
          ]).stdout,
        ]),
      ].join("\n");
      for (const p of others) {
        expect(outs).not.toContain(p.id);
        expect(outs).not.toContain(p.name);
      }
      for (const r of a.relations.filter(
        (x) => x.a === known.id || x.b === known.id,
      ))
        expect(outs).not.toContain(r.a === known.id ? r.b : r.a);
      expect(outs).not.toMatch(
        /Bonds:.*(friendly|wary|neutral|loyal|unfriendly) (to|toward)/,
      );
      for (const p of a.polities)
        expect(p.id).toMatch(/^polity-[0-9a-f]{6,20}$/);
      for (const f of a.faiths) expect(f.id).toMatch(/^faith-[0-9a-f]{6,20}$/);
    },
    60_000 * SLOW,
  );
});

describe("world --gm reads a polity's relations from one source (review m17 fixes-1 P3-2)", () => {
  it(
    "the atlas's relation, until a bond the GM sets replaces it",
    () => {
      const dir = campaign();
      ok(dir, "module", "on", "world", "factions");
      ok(dir, "world", "seed", "--seed", "0a1b2c3d", "--regions", "6");
      const a = parseAtlas(
        readFileSync(join(dir, "rules/world/atlas.md"), "utf8"),
      );
      if (!a.ok) throw new Error("atlas");
      const r = a.doc.relations[0];
      if (!r) throw new Error("no relation");
      const other = a.doc.polities.find((p) => p.id === r.b)?.name ?? "";
      type Report = {
        realm: {
          polities: {
            id: string;
            relations: { with: string; attitude: string }[];
          }[];
        };
      };
      const rel = () =>
        (ok(dir, "world", "--gm").data as Report).realm.polities
          .find((p) => p.id === r.a)
          ?.relations.find((x) => x.with === other)?.attitude;
      expect(rel()).toBe(r.attitude);
      const next = r.attitude === "devoted" ? "hostile" : "devoted";
      ok(dir, "bond", r.a, r.b, next, "--gm");
      expect(rel()).toBe(next);
    },
    60_000 * SLOW,
  );
});

describe("the recap leak check knows the atlas's names (review m17 P3)", () => {
  it(
    "refuses a recap naming a polity or faith the party never heard of",
    () => {
      const dir = campaign();
      ok(dir, "module", "on", "world");
      ok(dir, "world", "seed", "--seed", "0a1b2c3d", "--regions", "6");
      const a = parseAtlas(
        readFileSync(join(dir, "rules/world/atlas.md"), "utf8"),
      );
      if (!a.ok) throw new Error("atlas");
      const polity = a.doc.polities[0];
      const faith = a.doc.faiths[0];
      if (!polity || !faith) throw new Error("realm");
      ok(dir, "session", "start");
      for (const name of [polity.name, faith.name]) {
        const r = bardoBin(dir, [
          "session",
          "end",
          "--recap",
          `The party heard nothing of ${name} tonight.`,
          "--json",
        ]);
        expect(r.code, name).not.toBe(0);
        expect(
          (r.json as unknown as { error: { code: string } }).error.code,
        ).toBe("RECAP_LEAK");
      }
      ok(dir, "session", "end", "--recap", "The party rested at the inn.");
    },
    60_000 * SLOW,
  );
});

describe("a starfaring world's kinds of way (review m17 P2-2)", () => {
  it(
    "exit --kind takes the pack's kinds and refuses road",
    () => {
      const dir = campaign();
      ok(dir, "module", "on", "world", "exploration");
      ok(dir, "world", "pack", "use", "starfaring");
      ok(dir, "world", "seed", "--seed", "5eed5eed", "--regions", "2");
      ok(dir, "exit", "square", "old-mill", "--kind", "jump");
      expect(readFileSync(join(dir, "places/square.md"), "utf8")).toMatch(
        /- old-mill: \d+ way=jump/,
      );
      expect(fails(dir, "exit", "square", "old-mill", "--kind", "road")).toBe(
        "UNKNOWN_WAY_KIND",
      );
    },
    60_000 * SLOW,
  );
});

describe("an older world", () => {
  it(
    "refuses world npc with NO_REALM, and with the world module off MODULE_OFF",
    () => {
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
    },
    60_000 * SLOW,
  );

  it(
    "check warns UNKNOWN_WAY_KIND for an exit whose kind the pack lacks",
    () => {
      const dir = campaign();
      const p = join(dir, "places/square.md");
      writeFileSync(
        p,
        readFileSync(p, "utf8").replace(
          /( {2}- [a-z-]+: \d+)\n/,
          "$1 way=wormhole\n",
        ),
      );
      const r = bardoBin(dir, ["check", "--json"]).json as unknown as {
        data: { warnings?: { code: string }[] };
        warnings?: { code: string }[];
      };
      const codes = JSON.stringify(r);
      expect(codes).toContain("UNKNOWN_WAY_KIND");
    },
    60_000 * SLOW,
  );
});

describe("a deep world's seed through every commit step (M15's index included)", () => {
  for (const step of [
    "lock",
    "journal",
    "undo",
    "files",
    "index",
    "state",
    "events",
    "clear",
  ])
    it(
      `a crash after ${step}: the next seed completes it or rolls it back, and the index finds every faction`,
      () => {
        const dir = campaign();
        ok(dir, "module", "on", "world", "factions");
        const seed = ["world", "seed", "--seed", "0a1b2c3d", "--regions", "4"];
        const crashed = bardoBin(dir, seed, {
          BARDO_TESTING: "1",
          BARDO_TEST_FAULT: step,
        });
        expect(crashed.code, step).not.toBe(0);
        ok(dir, ...seed);
        const again = ok(dir, ...seed).data as { files: number };
        expect(again.files).toBe(0);
        const a = parseAtlas(
          readFileSync(join(dir, "rules/world/atlas.md"), "utf8"),
        );
        if (!a.ok) throw new Error(a.issues.join());
        const gm = bardoBin(dir, ["faction", "--gm"]).stdout;
        for (const p of a.doc.polities) expect(gm).toContain(p.id);
        const pol = a.doc.polities[0];
        if (!pol) throw new Error("no polity");
        ok(dir, "world", "npc", pol.id);
        expect(bardoBin(dir, ["check", "--json"]).json).toMatchObject({
          ok: true,
        });
        ok(dir, "undo");
        ok(dir, "undo");
        expect(() => readFileSync(join(dir, "rules/world/atlas.md"))).toThrow();
        expect(bardoBin(dir, ["faction", "--gm"]).stdout).not.toContain(pol.id);
      },
      60_000 * SLOW,
    );
});
