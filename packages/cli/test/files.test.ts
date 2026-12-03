// The store's file primitives. The bounded reader never reads more than a file's cap + 1 bytes,
// and a file over a parser's cap reads as a prefix that parser refuses as it refuses the whole
// file. The temp writer never writes through a link out of the campaign.
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  CALENDAR_PATH,
  GEOGRAPHY_PATH,
  HISTORY_PATH,
  MARKETS_PATH,
  PACK_PATH,
  parseCalendar,
  parseEntityFile,
  parseGeography,
  parseHistory,
  parseKnowledge,
  parseMarkets,
  parsePack,
  parseRuleFile,
} from "@bardo/core";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import {
  capOf,
  readBounded,
  readsAsLink,
  realPathOf,
  release,
  stage,
} from "../src/files.ts";
import { bardoIn, cleanup, copyExample, tempDir } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const dir = tempDir();
afterAll(() => cleanup(dir));

const tooLarge: Record<string, (text: string) => boolean> = {
  "npcs/x.md": (t) => {
    try {
      parseEntityFile(t);
      return false;
    } catch (e) {
      return (e as { code?: string }).code === "TOO_LARGE";
    }
  },
  "knowledge/x.md": (t) => {
    const k = parseKnowledge(t);
    return !k.ok && k.issues.includes("TOO_LARGE");
  },
  "rules/x.md": (t) => {
    const r = parseRuleFile(t);
    return !r.ok && r.issue === "TOO_LARGE";
  },
  [CALENDAR_PATH]: (t) => {
    const c = parseCalendar(t);
    return !c.ok && c.issues.includes("TOO_LARGE");
  },
  [PACK_PATH]: (t) => {
    const p = parsePack(t);
    return !p.ok && p.issues.some((i) => i.message.includes("larger"));
  },
  [GEOGRAPHY_PATH]: (t) => {
    const g = parseGeography(t);
    return !g.ok && g.issues.includes("TOO_LARGE");
  },
  [HISTORY_PATH]: (t) => {
    const h = parseHistory(t);
    return !h.ok && h.issues.includes("TOO_LARGE");
  },
  [MARKETS_PATH]: (t) => {
    const m = parseMarkets(t);
    return !m.ok && m.issues.includes("TOO_LARGE");
  },
};

describe("capOf", () => {
  it("gives every parsed file its parser's cap, and the logs a 256 MB ceiling (re-review P2-5)", () => {
    for (const rel of Object.keys(tooLarge))
      expect(capOf(rel).parsed, rel).toBe(true);
    for (const log of [".bardo/events.jsonl", ".bardo/dice.jsonl"])
      expect(capOf(log)).toEqual({ bytes: 256 * 1024 * 1024, parsed: false });
    for (const rel of [
      "bardo.json",
      "sessions/2026-01-01.md",
      ".bardo/state.json",
      ".bardo/pending.json",
      ".bardo/undo/3.json",
      "rules/world/other.md",
    ])
      expect(capOf(rel).parsed, rel).toBe(false);
  });
});

describe("readBounded", () => {
  it("reads a small file whole and a large one up to cap + 1 bytes", () => {
    const f = join(dir, "f.md");
    writeFileSync(f, "hello");
    expect(readBounded(f, 10)).toMatchObject({ kind: "file", over: false });
    writeFileSync(f, "x".repeat(1000));
    const r = readBounded(f, 10);
    expect(r.kind === "file" && r.bytes.length).toBe(11);
    expect(r).toMatchObject({ over: true });
    expect(readBounded(join(dir, "missing.md"), 10)).toEqual({
      kind: "absent",
    });
    expect(readBounded(dir, 10)).toEqual({ kind: "not-file" });
    const unread = readBounded(f, 10, false);
    expect(unread).toMatchObject({ kind: "file", over: true });
    expect(unread.kind === "file" && unread.bytes.length).toBe(0);
  });

  it(
    "a prefix of a file over a parser's cap is refused by that parser as too large, whatever the text",
    () => {
      for (const [rel, refuses] of Object.entries(tooLarge)) {
        const cap = capOf(rel);
        if (!cap) throw new Error(rel);
        fc.assert(
          fc.property(
            fc.string({ unit: "grapheme", minLength: 1, maxLength: 8 }),
            fc.integer({ min: 1, max: 64 }),
            (unit, extra) => {
              const f = join(dir, "big");
              const reps = Math.ceil(
                (cap.bytes + extra) / Buffer.byteLength(unit),
              );
              writeFileSync(f, unit.repeat(reps));
              const r = readBounded(f, cap.bytes);
              if (r.kind !== "file") return false;
              return r.over && refuses(r.bytes.toString("utf8"));
            },
          ),
          { numRuns: 8 },
        );
      }
    },
    60_000 * SLOW,
  );
});

describe("stage (review m5-store #5, re-review P2-4)", () => {
  it("writes a temp file in the target's folder, to be renamed over the target", () => {
    const root = realpathSync.native(tempDir());
    mkdirSync(join(root, "sessions"));
    const target = join(root, "sessions/a.md");
    const s = stage(target, "# A\n", root);
    if (s === "outside") throw new Error("staged outside");
    expect(readFileSync(s.tmp, "utf8")).toBe("# A\n");
    renameSync(s.tmp, s.target);
    release(s, true);
    expect(readFileSync(target, "utf8")).toBe("# A\n");
    expect(readdirSync(join(root, "sessions"))).toEqual(["a.md"]);
    cleanup(root);
  });

  it("refuses, and leaves nothing behind, when the folder became a link out of the campaign after the link check", () => {
    const root = realpathSync.native(tempDir());
    const out = realpathSync.native(tempDir("bardo-outside-"));
    // the state a concurrent swap leaves between the store's link check and its write
    symlinkSync(out, join(root, "sessions"));
    expect(stage(join(root, "sessions/a.md"), "# A\n", root)).toBe("outside");
    expect(readdirSync(out)).toEqual([]);
    cleanup(root);
    cleanup(out);
  });

  it.skipIf(process.platform !== "linux")(
    "on Linux the temp file and the rename stay in the checked folder when its path is swapped after staging",
    () => {
      const root = realpathSync.native(tempDir());
      const out = realpathSync.native(tempDir("bardo-outside-"));
      mkdirSync(join(root, "real"));
      symlinkSync(join(root, "real"), join(root, "sessions"));
      const s = stage(join(root, "sessions/a.md"), "# A\n", root);
      if (s === "outside") throw new Error("staged outside");
      rmSync(join(root, "sessions"));
      symlinkSync(out, join(root, "sessions"));
      renameSync(s.tmp, s.target);
      release(s, true);
      expect(readdirSync(out)).toEqual([]);
      expect(readFileSync(join(root, "real/a.md"), "utf8")).toBe("# A\n");
      cleanup(root);
      cleanup(out);
    },
  );

  it("never follows a link planted at the temp file's own name", () => {
    const root = realpathSync.native(tempDir());
    const out = realpathSync.native(tempDir("bardo-outside-"));
    mkdirSync(join(root, "sessions"));
    const target = join(root, "sessions/a.md");
    const victim = join(out, "victim.md");
    writeFileSync(victim, "keep\n");
    symlinkSync(victim, join(root, "sessions/a.md.planted.tmp"));
    expect(() => stage(target, "x", root, "a.md.planted.tmp")).toThrow();
    expect(readFileSync(victim, "utf8")).toBe("keep\n");
    cleanup(root);
    cleanup(out);
  });
});

describe("realPathOf and readsAsLink (the store's containment check)", () => {
  it("resolves a link, and tells nothing there from a path that cannot resolve", () => {
    const base = join(dir, "resolve");
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, "file"), "x");
    symlinkSync(join(base, "file"), join(base, "link"));
    symlinkSync(join(base, "gone"), join(base, "dangling"));
    symlinkSync(join(base, "loop"), join(base, "loop"));
    expect(realPathOf(join(base, "link"))).toBe(
      realpathSync.native(join(base, "file")),
    );
    expect(realPathOf(join(base, "absent"))).toBe("missing");
    expect(realPathOf(join(base, "dangling"))).toBe("missing");
    // Windows answers ENOENT under a file, where POSIX says ENOTDIR. The store never asks: its
    // check stops at the file itself ("is a file, not a folder", sec-store.test.ts).
    expect(realPathOf(join(base, "file", "under"))).toBe(
      process.platform === "win32" ? "missing" : "unresolved",
    );
    expect(realPathOf(join(base, "loop"))).toBe("unresolved");
    expect(readsAsLink(join(base, "dangling"))).toBe(true);
    expect(readsAsLink(join(base, "absent"))).toBe(false);
    expect(readsAsLink(join(base, "file"))).toBe(false);
  });

  // The store resolves the campaign folder and every path it checks the same way, so another
  // spelling of the folder's path (macOS's /var for /private/var, a Windows short name such as
  // RUNNER~1) is the same campaign, not a link out of it.
  it("holds a campaign reached through a link to a folder above it", async () => {
    const camp = copyExample();
    const alias = join(tempDir(), "alias");
    symlinkSync(join(camp, ".."), alias, "junction");
    const r = await bardoIn(join(alias, "campaign"), "--json", "record", "x");
    expect(r.json, r.stdout).toMatchObject({ ok: true });
    expect(readFileSync(join(camp, ".bardo/events.jsonl"), "utf8")).toContain(
      '"record"',
    );
    cleanup(join(alias, ".."));
    cleanup(join(camp, ".."));
  });
});
