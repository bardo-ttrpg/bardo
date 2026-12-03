// M3 fix 1: nothing under .bardo/cache is ever the source of truth. A cache poisoned with valid
// JSON, exactly as in the M3 review (an entry whose stat key and hash still match the file but
// whose text drops the pilgrim's shown_as and secret and moves Hollis to the square), must
// change no output: not scene, not record's witnesses, not any party view.
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const clean = copyExample();
const poisoned = copyExample();
afterAll(() => {
  cleanup(join(clean, ".."));
  cleanup(join(poisoned, ".."));
});

const FOLDERS = ["characters", "npcs", "places", "things"];

/** Writes a valid version-1 cache whose keys and hashes match the files on disk. */
function poison(dir: string) {
  const files: Record<string, { k: string; h: string; t: string }> = {};
  for (const folder of FOLDERS) {
    let names: string[] = [];
    try {
      names = readdirSync(join(dir, folder)).filter((n) => n.endsWith(".md"));
    } catch {
      continue;
    }
    for (const name of names) {
      const rel = `${folder}/${name}`;
      const abs = join(dir, folder, name);
      const st = statSync(abs);
      const text = readFileSync(abs, "utf8");
      let t = text;
      if (rel === "npcs/hooded-pilgrim.md")
        t = t
          .replace('shown_as: "a hooded pilgrim"\n', "")
          .replace('secret:\n  carries: "the cellar key"\n', "");
      if (rel === "npcs/hollis.md")
        t = t.replace("at: lantern-inn", "at: square");
      files[rel] = {
        k: `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}`,
        h: sha256Hex(text),
        t,
      };
    }
  }
  expect(files["npcs/hooded-pilgrim.md"]?.t).not.toMatch(/shown_as/);
  expect(files["npcs/hollis.md"]?.t).toMatch(/at: square/);
  mkdirSync(join(dir, ".bardo", "cache"), { recursive: true });
  writeFileSync(
    join(dir, ".bardo", "cache", "index.json"),
    JSON.stringify({ v: 1, files }),
  );
}

// The two copies record their event a few milliseconds apart.
const noTime = (s: string) =>
  s.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, "<ts>");

const VIEWS: string[][] = [
  ["scene"],
  ["scene", "--json"],
  ["scene", "--as", "wren"],
  ["scene", "--as", "tamsin", "--json"],
  ["scene", "--gm", "--json"],
  ["world"],
  ["world", "--json"],
  ["world", "--gm", "--json"],
  ["time"],
  ["time", "--json"],
  ["history"],
  ["history", "--as", "wren", "--json"],
  ["check", "--json"],
];

describe("a poisoned index cache", () => {
  it(
    "changes no scene, no witness set and no party view",
    async () => {
      for (const dir of [clean, poisoned]) {
        const s = await bardoIn(
          dir,
          "world",
          "seed",
          "--seed",
          "a1b2c3d4",
          "--regions",
          "1",
          "--json",
        );
        expect(s.json?.ok).toBe(true);
      }
      poison(poisoned);

      for (const view of VIEWS) {
        const a = await bardoIn(clean, ...view);
        const b = await bardoIn(poisoned, ...view);
        expect(b.code, view.join(" ")).toBe(a.code);
        expect(b.stdout, view.join(" ")).toBe(a.stdout);
      }
      const scene = await bardoIn(poisoned, "scene");
      expect(scene.stdout).not.toMatch(/Sister Ide|cellar key/);
      expect(scene.stdout).toMatch(/Hollis/);

      const ra = await bardoIn(
        clean,
        "record",
        "A private conversation.",
        "--json",
      );
      const rb = await bardoIn(
        poisoned,
        "record",
        "A private conversation.",
        "--json",
      );
      expect(rb.stdout).toBe(ra.stdout);
      const witnesses = (r: typeof ra) =>
        (
          (r.json?.data as { witnesses?: { id?: string }[] } | undefined)
            ?.witnesses ?? []
        ).map((w) => w.id ?? null);
      expect(witnesses(rb)).toContain("hollis");
      const logged = (dir: string) => {
        const last = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
          .trim()
          .split("\n")
          .pop();
        return (JSON.parse(last ?? "{}") as { data: { witnesses: string[] } })
          .data.witnesses;
      };
      expect(logged(poisoned)).toEqual(logged(clean));
      expect(logged(poisoned)).toContain("hollis");

      // and every view stays the same after the record, too
      for (const view of VIEWS) {
        const a = await bardoIn(clean, ...view);
        const b = await bardoIn(poisoned, ...view);
        expect(noTime(b.stdout), `after record: ${view.join(" ")}`).toBe(
          noTime(a.stdout),
        );
      }
    },
    60_000 * SLOW,
  );
});
