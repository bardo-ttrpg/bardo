// The commands end to end, in-process, against temp copies of the example campaign.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { LEGACY_MODULE_IDS, MODULE_IDS, plan } from "@bardo/core";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { openStore } from "../src/store.ts";
import { agentsGuide, claudeGuide, guideAll } from "../src/templates/guide.ts";
import {
  bardoBin,
  bardoIn,
  cleanup,
  copyExample,
  EXAMPLE,
  PID_NS,
  snapshot,
  spawnBounded,
  tempDir,
} from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
const campaign = () => {
  const d = copyExample();
  made.push(join(d, ".."));
  return d;
};
afterAll(() => {
  for (const d of made) cleanup(d);
});

describe("init", () => {
  it("writes bardo.json, the guides and the folders, and refuses a second time", async () => {
    const root = tempDir();
    made.push(root);
    const dir = join(root, "new-campaign");
    const r = await bardoIn(dir, "init", dir, "--name", "Ash Road", "--json");
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({
      ok: true,
      command: "init",
      revision: 1,
      warnings: [],
    });
    expect(JSON.parse(readFileSync(join(dir, "bardo.json"), "utf8"))).toEqual({
      bardo: 2,
      modules: [],
      name: "Ash Road",
      party: [],
      dice: null,
      combat: null,
      style: { tone: null, narration: null },
    });
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe(
      agentsGuide("Ash Road", []),
    );
    expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n");
    for (const f of [
      "characters",
      "npcs",
      "places",
      "things",
      "rules/world",
      "knowledge",
      "sessions",
      "story",
    ])
      expect(existsSync(join(dir, f)), f).toBe(true);
    expect(readFileSync(join(dir, "story/session-zero.md"), "utf8")).toMatch(
      /^# Session zero\n<!-- bardo:session-zero v1 status:setup -->/,
    );
    const again = await bardoIn(dir, "init", dir, "--json");
    expect(again.code).toBe(2);
    expect(again.json).toMatchObject({
      ok: false,
      error: { code: "CAMPAIGN_EXISTS" },
    });
    const check = await bardoIn(dir, "check", "--json");
    expect(check.json).toMatchObject({
      ok: true,
      data: {
        errors: [],
        warnings: [{ code: "SETUP_PENDING", path: "story/session-zero.md" }],
      },
    });
  });
  it("refuses a folder that holds files, unless --here is given", async () => {
    const root = tempDir();
    made.push(root);
    const dir = join(root, "project");
    mkdirSync(dir);
    writeFileSync(join(dir, "AGENTS.md"), "# My project\n");
    const before = snapshot(dir, false);
    for (const args of [[dir], []]) {
      const r = await bardoIn(dir, "init", ...args, "--json");
      expect(r.code, r.stdout).toBe(1);
      expect(r.json).toMatchObject({ ok: false, error: { code: "USAGE" } });
      const error = r.json?.error as { message: string; hint: string };
      expect(error.message).toContain(dir);
      expect(error.hint).toContain("--here");
      expect(snapshot(dir, false)).toEqual(before);
    }
    const here = await bardoIn(dir, "init", dir, "--here", "--json");
    expect(here.code, here.stdout).toBe(0);
    expect(here.json).toMatchObject({
      ok: true,
      warnings: [
        { code: "KEPT_EXISTING", path: "AGENTS.md" },
        { code: "GUIDE_EDITED", path: "AGENTS.md" },
      ],
    });
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe("# My project\n");
    expect(existsSync(join(dir, "bardo.json"))).toBe(true);
  });
  // An init that stops part-way (killed, or its commit failed) has written the folders and the
  // guides but no bardo.json: running it again must say how to finish, and --here must finish it.
  it.each(["lock", "journal", "files", "state"])(
    "says how to finish an init that stopped after its %s step, and --here finishes it",
    async (step) => {
      const root = tempDir();
      made.push(root);
      const dir = join(root, "stopped");
      const env = { BARDO_TESTING: "1", BARDO_TEST_FAULT: step };
      expect(
        bardoBin(root, ["init", dir, "--name", "Ash Road"], env).code,
      ).not.toBe(0);
      const again = await bardoIn(
        root,
        "init",
        dir,
        "--name",
        "Ash Road",
        "--json",
      );
      if (again.code === 2) {
        // the stopped commit left its journal: the next command that changes the campaign
        // completes it, as the refusal's own check says
        expect(again.json).toMatchObject({
          error: { code: "CAMPAIGN_EXISTS" },
        });
        const done = await bardoIn(dir, "check", "--accept", "--json");
        expect(done.code, done.stdout).toBe(0);
      } else {
        expect(again.code, again.stdout).toBe(1);
        const error = again.json?.error as { message: string; hint: string };
        expect(error.message).toMatch(/stopped part-way/);
        expect(error.hint).toContain("--here");
        const here = await bardoIn(
          root,
          "init",
          dir,
          "--name",
          "Ash Road",
          "--here",
          "--json",
        );
        if (step === "journal")
          // its journal holds the whole init: --here finishes that one, and makes no second
          expect(here.json).toMatchObject({
            error: {
              code: "CAMPAIGN_EXISTS",
              message: expect.stringMatching(/finished now/),
            },
          });
        else expect(here.code, here.stdout).toBe(0);
      }
      expect(
        JSON.parse(readFileSync(join(dir, "bardo.json"), "utf8")).name,
      ).toBe("Ash Road");
      expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe(
        agentsGuide("Ash Road", []),
      );
      const events = readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l).command);
      expect(events[0]).toBe("init");
      expect(events.filter((c) => c === "init")).toHaveLength(1);
      const check = await bardoIn(dir, "check", "--json");
      expect(check.json).toMatchObject({ ok: true, data: { errors: [] } });
    },
  );
  it("refuses a file as the campaign's folder, as a usage error", async () => {
    const root = tempDir();
    made.push(root);
    const file = join(root, "notes.txt");
    writeFileSync(file, "mine\n");
    const r = await bardoIn(root, "init", file, "--json");
    expect(r.code, r.stdout).toBe(1);
    expect(r.json).toMatchObject({ ok: false, error: { code: "USAGE" } });
    expect(readFileSync(file, "utf8")).toBe("mine\n");
  });
  it("makes a campaign in an empty folder that already exists", async () => {
    const root = tempDir();
    made.push(root);
    const r = await bardoIn(root, "init", root, "--json");
    expect(r.code, r.stdout).toBe(0);
  });
  it("keeps the example campaign's guide in sync with the template", () => {
    expect(readFileSync(join(EXAMPLE, "AGENTS.md"), "utf8")).toBe(
      agentsGuide("The Millbrook Bell", LEGACY_MODULE_IDS),
    );
    expect(readFileSync(join(EXAMPLE, "CLAUDE.md"), "utf8")).toBe(claudeGuide);
  });
  it("the guide puts the hard rules first and gives no content guidance", () => {
    const g = agentsGuide("X");
    expect(g.indexOf("## Hard rules")).toBeLessThan(
      g.indexOf("## The game loop"),
    );
    // the error table is in bardo guide errors
    const all = guideAll("X", MODULE_IDS);
    for (const code of [
      "CHECK_NOT_APPROVED",
      "UNKNOWN_CHECK",
      "STALE",
      "UNDO_CONFLICT",
      "LOCK_TIMEOUT",
    ])
      expect(all).toContain(`\`${code}\``);
    for (const text of [g, all])
      expect(text).not.toMatch(
        /\b(content warning|mature|violence|explicit|appropriate|family-friendly)\b/i,
      );
  });
  // Owner decision 2026-11-18: the guide explains the spoiler-safe default and --gm.
  it("explains the spoiler-safe default and keeps --gm output from the player", () => {
    const g = agentsGuide("X");
    const rules = g.slice(
      g.indexOf("## Hard rules"),
      g.indexOf("## Session zero"),
    );
    expect(rules).toMatch(/plain commands are spoiler-safe/);
    expect(rules).toMatch(
      /`--gm` only when you need hidden material to adjudicate/,
    );
    expect(rules).toMatch(
      /never quote `--gm` or `--gm-reply` output to the player/,
    );
    expect(rules.split("\n").filter((l) => /^\d\./.test(l))).toHaveLength(5);
  });
  // Review r3 F5: the guide explains where ids come from and keeps a chosen one neutral.
  it("tells the GM that shown-as ids come from the shown-as text", () => {
    expect(guideAll("X", MODULE_IDS)).toMatch(
      /gets its id from the shown-as text[^\n]*ID_REVEALS_NAME/,
    );
  });
  // Review r3 F4 and r4 P2: a 1-character secret cannot be hidden, so add refuses it and check
  // reports it as an error; the guide says so.
  it("tells the GM to avoid 1-character secret values", () => {
    expect(guideAll("X", MODULE_IDS)).toMatch(
      /at least 2 characters[^\n]*`bardo add` refuses one[^\n]*the error `SECRET_TOO_SHORT`[^\n]*`## GM only`/,
    );
  });
  // Supervisor item 11: with dice set in bardo.json, a real agent still asked before each roll.
  it("tells the GM to roll plain rolls with the campaign's dice without asking", () => {
    const g = guideAll("X", MODULE_IDS);
    const rules = g.slice(
      g.indexOf("## Rules and dice"),
      g.indexOf("## Setting up"),
    );
    expect(rules).toMatch(/`bardo\.json` sets `dice`/);
    expect(rules).toMatch(/without asking/);
    expect(rules).toMatch(/Ask only when no dice are set/);
    expect(rules).toMatch(/named check/);
    // the test seams are documented for developers, not in the campaign guide
    expect(g).not.toMatch(/BARDO_TEST|BARDO_LOCK_WAIT/);
  });
});

// Review r2 item 5: an accepted command never writes a file Bardo then refuses to read.
describe("accepted commands write only readable files", () => {
  it("init refuses a name bardo.json cannot hold, and writes nothing", async () => {
    const root = tempDir();
    made.push(root);
    const dir = join(root, "long");
    const r = await bardoIn(
      dir,
      "init",
      dir,
      "--name",
      "A".repeat(201),
      "--json",
    );
    expect(r.code).toBe(1);
    expect(r.json).toMatchObject({ ok: false, error: { code: "BAD_TEXT" } });
    expect(existsSync(join(dir, "bardo.json"))).toBe(false);
    expect(existsSync(join(dir, "AGENTS.md"))).toBe(false);
    const fits = await bardoIn(
      dir,
      "init",
      dir,
      "--name",
      "A".repeat(200),
      "--json",
    );
    expect(fits.code).toBe(0);
    expect((await bardoIn(dir, "scene", "--json")).code).toBe(0);
  });
  it("add refuses 65 exits (TOO_LARGE) and the campaign still reads", async () => {
    const dir = campaign();
    const exits = Array.from({ length: 65 }, (_, i) => [
      "--exit",
      `room-${i}`,
    ]).flat();
    const r = await bardoIn(dir, "add", "place", "Maze", ...exits, "--json");
    expect(r.json).toMatchObject({ ok: false, error: { code: "TOO_LARGE" } });
    expect(existsSync(join(dir, "places/maze.md"))).toBe(false);
    expect((await bardoIn(dir, "scene", "--json")).code).toBe(0);
  });
  it("the store refuses a write the parser cannot read back (BAD_INPUT), changing nothing", async () => {
    const dir = campaign();
    const before = snapshot(dir, false);
    const e = await Effect.runPromise(
      Effect.gen(function* () {
        const s = yield* openStore(dir);
        return yield* s
          .commit(() =>
            plan({
              command: "add",
              summary: "x",
              changes: [
                {
                  path: "npcs/bad.md",
                  content: "---\nbardo: npc\nid: bad\nfacts:\n  a: b\n---\n",
                },
              ],
              output: null,
            }),
          )
          .pipe(Effect.flip);
      }).pipe(Effect.provide(NodeServices.layer)),
    );
    expect(e).toMatchObject({ code: "BAD_INPUT" });
    expect(snapshot(dir, false)).toEqual(before);
  });
  it(
    "whatever accepted commands write parses back (property)",
    async () => {
      const word = fc.stringMatching(/^[A-Za-z][a-z]{0,8}$/);
      const exitId = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/);
      const line = fc
        .string({ minLength: 1, maxLength: 60 })
        .filter((t) => !t.startsWith("-")); // a leading dash is a flag
      const prose = fc
        .string({ maxLength: 120 })
        .filter((t) => !t.startsWith("-"));
      const step = fc.oneof(
        fc
          .record({
            kind: fc.constantFrom("character", "npc", "place", "thing"),
            name: fc
              .tuple(word, fc.constantFrom("", " Ó", " ß"))
              .map(([a, b]) => a + b),
            exits: fc.oneof(
              fc.uniqueArray(exitId, { maxLength: 3 }),
              fc.uniqueArray(exitId, { minLength: 60, maxLength: 70 }),
            ),
            fact: fc.option(fc.tuple(word, line), { nil: undefined }),
            secret: fc.option(fc.tuple(word, line), { nil: undefined }),
            text: fc.option(prose, { nil: undefined }),
            gm: fc.option(prose, { nil: undefined }),
            shownAs: fc.option(line, { nil: undefined }),
          })
          .map((a) => [
            "add",
            a.kind,
            a.name,
            ...(a.kind === "place"
              ? a.exits.flatMap((x) => ["--exit", x])
              : ["--at", a.kind === "thing" ? "wren" : "square"]),
            ...(a.fact
              ? ["--fact", `${a.fact[0].toLowerCase()}=${a.fact[1]}`]
              : []),
            ...(a.secret
              ? ["--secret", `${a.secret[0].toLowerCase()}=${a.secret[1]}`]
              : []),
            ...(a.text === undefined ? [] : ["--text", a.text]),
            ...(a.gm === undefined ? [] : ["--gm-text", a.gm]),
            ...(a.shownAs === undefined ? [] : ["--shown-as", a.shownAs]),
          ]),
        line.map((t) => ["record", t]),
        line.map((t) => ["record", t, "--gm"]),
        line.map((t) => ["learn", "wren", t]),
      );
      await fc.assert(
        fc.asyncProperty(
          fc.array(step, { minLength: 1, maxLength: 6 }),
          async (steps) => {
            const dir = campaign();
            for (const s of steps) await bardoIn(dir, ...s, "--json");
            const c = await bardoIn(dir, "check", "--json");
            expect(c.json, JSON.stringify(steps)).toMatchObject({
              ok: true,
              data: { errors: [] },
            });
            expect((await bardoIn(dir, "scene", "--json")).code).toBe(0);
            expect((await bardoIn(dir, "history", "--json")).code).toBe(0);
          },
        ),
        { numRuns: 20 },
      );
    },
    120_000 * SLOW,
  );
});

describe("errors and envelopes", () => {
  it("reports a missing campaign with exit 4", async () => {
    const dir = tempDir();
    made.push(dir);
    const r = await bardoIn(dir, "scene", "--json");
    expect(r.code).toBe(4);
    expect(r.json).toEqual({
      ok: false,
      error: { code: "NO_CAMPAIGN", message: expect.any(String), hint: null },
    });
  });
  it("reports a broken file as BAD_FILE (exit 4) and check names it", async () => {
    const dir = campaign();
    writeFileSync(
      join(dir, "npcs/hollis.md"),
      "---\nbardo: npc\nid: hollis\nfacts:\n  mood: unquoted\n---\n",
    );
    const r = await bardoIn(dir, "scene", "--json");
    expect(r.code).toBe(4);
    expect(r.json).toMatchObject({ ok: false, error: { code: "BAD_FILE" } });
    const c = await bardoIn(dir, "check", "--json");
    expect(c.code).toBe(2);
    expect(c.json).toMatchObject({
      ok: true,
      data: { errors: [{ code: "BAD_FILE", path: "npcs/hollis.md" }] },
    });
    const accept = await bardoIn(dir, "check", "--accept", "--json");
    expect(accept.code).toBe(2);
    expect(accept.json).toMatchObject({ error: { code: "CHECK_FAILED" } });
  });
  it("ignores a plain note in an entity folder (check flags it)", async () => {
    const dir = campaign();
    writeFileSync(join(dir, "npcs/notes.md"), "# Ideas\n\nA miller?\n");
    expect((await bardoIn(dir, "scene", "--json")).code).toBe(0);
    expect((await bardoIn(dir, "check", "--json")).json).toMatchObject({
      data: {
        errors: [],
        warnings: expect.arrayContaining([
          expect.objectContaining({ code: "NOT_AN_ENTITY" }),
        ]),
      },
    });
  });
  it("refuses dice, checks and stats with stable codes", async () => {
    const dir = campaign();
    const code = async (...args: string[]) => {
      const r = await bardoIn(dir, ...args, "--json");
      return [
        r.code,
        (r.json as { error?: { code: string } }).error?.code ?? "OK",
      ];
    };
    expect(await code("roll", "2d6", "--check", "notice")).toEqual([
      2,
      "CHECK_NOT_APPROVED",
    ]);
    expect(await code("roll", "2d6", "--check", "fly")).toEqual([
      2,
      "UNKNOWN_CHECK",
    ]);
    expect(await code("roll", "2x6")).toEqual([1, "BAD_DICE"]);
    expect(await code("roll", "2d6+WITS")).toEqual([1, "STAT_NEEDS_WHO"]);
    expect(await code("roll", "2d6+LUCK", "--who", "wren")).toEqual([
      2,
      "UNKNOWN_STAT",
    ]);
    expect(await code("roll", "2d6+ROLE", "--who", "wren")).toEqual([
      2,
      "STAT_NOT_NUMBER",
    ]);
    expect(await code("roll", "2d6", "--who", "nobody")).toEqual([
      2,
      "UNKNOWN_ENTITY",
    ]);
    expect(await code("roll", "2d6", "--who", "brass-key")).toEqual([
      2,
      "NOT_A_CHARACTER",
    ]);
    expect(await code("learn", "wren", "--forget", "k_none")).toEqual([
      2,
      "UNKNOWN_CLAIM",
    ]);
    expect(await code("undo")).toEqual([2, "NOTHING_TO_UNDO"]);
    // nothing above wrote an event
    expect((await bardoIn(dir, "history", "--json")).json).toMatchObject({
      data: { total: 0 },
    });
  });
  it("detects a file changed between load and commit (STALE)", async () => {
    const dir = campaign();
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* openStore(dir);
        yield* store.read("npcs/hollis.md");
        writeFileSync(
          join(dir, "npcs/hollis.md"),
          `${readFileSync(join(dir, "npcs/hollis.md"), "utf8")}\nMore.\n`,
        );
        return yield* store
          .commit(() => ({
            command: "noop",
            summary: "",
            data: {},
            changes: [],
            adopt: [],
            rolls: [],
            voids: [],
            undoes: null,
            undoable: false,
            output: null,
            warnings: [],
          }))
          .pipe(Effect.flip);
      }).pipe(Effect.provide(NodeServices.layer)),
    );
    expect(result).toMatchObject({ code: "STALE" });
  });
});

describe("hand edits", () => {
  // Supervisor item 9: a fresh copy of the example starts clean; its files become the baseline
  // at the first command that changes something, and only later edits are reported.
  it("a fresh example is clean, and only edits after the first command are reported", async () => {
    const dir = campaign();
    const first = await bardoIn(dir, "check", "--json");
    expect(first.json).toMatchObject({ data: { errors: [], warnings: [] } });
    expect((await bardoIn(dir, "roll", "1d6", "--reason", "a")).code).toBe(0);
    expect((await bardoIn(dir, "check", "--json")).json).toMatchObject({
      data: { errors: [], warnings: [] },
    });
    const path = join(dir, "characters/wren.md");
    writeFileSync(path, `${readFileSync(path, "utf8")}\nA scar.\n`);
    writeFileSync(
      join(dir, "npcs/bram.md"),
      '---\nbardo: npc\nid: bram\nname: "Bram"\nat: lantern-inn\n---\n',
    );
    const after = await bardoIn(dir, "check", "--json");
    expect(after.json).toMatchObject({
      data: {
        errors: [],
        warnings: [
          { code: "HAND_EDIT", path: "characters/wren.md" },
          { code: "HAND_EDIT", path: "npcs/bram.md" },
        ],
      },
    });
  });
  it("check warns about a hand edit and --accept adopts it", async () => {
    const dir = campaign();
    expect((await bardoIn(dir, "check", "--accept", "--json")).code).toBe(0);
    expect((await bardoIn(dir, "check", "--json")).json).toMatchObject({
      data: { warnings: [] },
    });
    const path = join(dir, "characters/wren.md");
    writeFileSync(
      path,
      readFileSync(path, "utf8").replace("at: lantern-inn", "at: square"),
    );
    const c = await bardoIn(dir, "check", "--json");
    expect(c.json).toMatchObject({
      data: {
        errors: [],
        warnings: [{ code: "HAND_EDIT", path: "characters/wren.md" }],
      },
    });
    expect(
      (await bardoIn(dir, "check", "--accept", "--json")).json,
    ).toMatchObject({
      ok: true,
      data: { accepted: ["characters/wren.md"] },
    });
    expect((await bardoIn(dir, "check", "--json")).json).toMatchObject({
      data: { warnings: [] },
    });
    // and the scene follows the edit
    expect(
      JSON.stringify(
        (await bardoIn(dir, "scene", "--as", "wren", "--json")).json,
      ),
    ).toContain("Millbrook Square");
  });
});

// Owner decision 2026-11-18: plain commands are spoiler-safe, --gm is explicit and marked.
describe("spoiler-safe output", () => {
  const umbra = [
    "add",
    "npc",
    "Duchess Umbra",
    "--id",
    "stranger",
    "--at",
    "lantern-inn",
    "--shown-as",
    "a masked guest",
    "--secret",
    "password=BLUE_SENTINEL",
    "--text",
    "Duchess Umbra whispers BLUE_SENTINEL.",
    "--gm-text",
    "GM_TEXT_SENTINEL",
  ];
  const hidden = ["Duchess Umbra", "BLUE_SENTINEL", "GM_TEXT_SENTINEL"];
  it("scene shows the party view by default, --as one character, --gm everything (marked)", async () => {
    const dir = campaign();
    const added = await bardoIn(dir, ...umbra, "--json");
    expect(added.code, added.stdout).toBe(0);
    const addText = await bardoIn(
      dir,
      "add",
      "thing",
      "Glove",
      "--at",
      "stranger",
      "--json",
    );
    expect(addText.code).toBe(0);
    // add confirms without echoing the GM text, the secret or the hidden name
    for (const h of hidden) expect(added.stdout, h).not.toContain(h);
    for (const args of [["scene"], ["scene", "--as", "wren"]])
      for (const json of [[], ["--json"]]) {
        const r = await bardoIn(dir, ...args, ...json);
        expect(r.code, r.stderr).toBe(0);
        for (const h of [
          ...hidden,
          "clapper",
          "Sister Ide",
          "cellar key",
          "GM VIEW",
        ])
          expect(r.stdout, `${args.join(" ")} ${json} ${h}`).not.toContain(h);
        expect(r.stdout).toContain("a masked guest");
      }
    expect((await bardoIn(dir, "scene", "--json")).json).toMatchObject({
      data: { view: "party" },
    });
    const gm = await bardoIn(dir, "scene", "--gm");
    expect(gm.stdout.split("\n")[0]).toBe("GM VIEW (spoilers)");
    for (const h of [...hidden, "clapper", "Sister Ide"])
      expect(gm.stdout).toContain(h);
    expect((await bardoIn(dir, "scene", "--gm", "--json")).json).toMatchObject({
      data: { view: "gm" },
    });
    // --gm --as: one character's viewpoint, marked as GM output (review r3 F6)
    const both = await bardoIn(dir, "scene", "--as", "wren", "--gm", "--json");
    expect(both.code).toBe(0);
    expect(both.json).toMatchObject({
      ok: true,
      data: { view: "gm", viewer: "wren" },
    });
    // check still tells the author, without printing what it found
    const c = await bardoIn(dir, "check", "--json");
    const codes = (
      c.json as unknown as {
        data: { warnings: { code: string; message: string }[] };
      }
    ).data.warnings;
    expect(codes.map((w) => w.code)).toEqual(
      expect.arrayContaining(["NAME_IN_PROSE", "SECRET_IN_PROSE"]),
    );
    for (const h of [...hidden, "password", "stranger"])
      expect(JSON.stringify(codes.map((w) => w.message)), h).not.toContain(h);
  });
  it("history hides GM-only records and private learning; --gm shows them, marked", async () => {
    const dir = campaign();
    const gmRecord = await bardoIn(
      dir,
      "record",
      "GM_SENTINEL: the pilgrim stole the bell",
      "--gm",
      "--json",
    );
    expect(gmRecord.code).toBe(0);
    expect(gmRecord.stdout).not.toContain("GM_SENTINEL"); // record --gm does not echo it
    expect(
      (await bardoIn(dir, "learn", "wren", "SCOUT_SENTINEL at the mill.")).code,
    ).toBe(0);
    expect((await bardoIn(dir, "record", "The fire gutters.")).code).toBe(0);
    for (const args of [
      ["history"],
      ["history", "--json"],
      ["history", "--as", "tamsin"],
    ]) {
      const r = await bardoIn(dir, ...args);
      expect(r.stdout, args.join(" ")).not.toContain("GM_SENTINEL");
      expect(r.stdout, args.join(" ")).not.toContain("SCOUT_SENTINEL");
      expect(r.stdout).toContain("The fire gutters.");
    }
    expect((await bardoIn(dir, "history", "--as", "wren")).stdout).toContain(
      "SCOUT_SENTINEL",
    );
    const gm = await bardoIn(dir, "history", "--gm");
    expect(gm.stdout.split("\n")[0]).toBe("GM VIEW (spoilers)");
    expect(gm.stdout).toContain("GM_SENTINEL");
    expect(
      (await bardoIn(dir, "history", "--gm", "--json")).json,
    ).toMatchObject({
      data: { view: "gm" },
    });
    // undoing the GM-only record neither echoes it nor brings it into history
    expect((await bardoIn(dir, "undo")).code).toBe(0); // the fire
    expect((await bardoIn(dir, "undo")).code).toBe(0); // the learn
    const u = await bardoIn(dir, "undo", "--json");
    expect(u.code).toBe(0);
    expect(u.stdout).not.toContain("GM_SENTINEL");
    expect((await bardoIn(dir, "history", "--json")).stdout).not.toContain(
      "GM_SENTINEL",
    );
    expect(
      (await bardoIn(dir, "history", "--rolls", "--gm", "--json")).json,
    ).toMatchObject({
      data: { view: "gm" },
    });
  });
  // Review r2 item 7.
  it("history flags a re-roll on the event: REROLL in text, rerollOf in JSON, and a warning", async () => {
    const dir = campaign();
    for (let i = 0; i < 2; i++)
      expect(
        (await bardoIn(dir, "roll", "1d6", "--who", "wren", "--reason", "door"))
          .code,
      ).toBe(0);
    const t = await bardoIn(dir, "history");
    expect(t.stdout).toMatch(/2 roll: .*REROLL of r-1/);
    const j = await bardoIn(dir, "history", "--json");
    expect(j.json).toMatchObject({
      data: {
        events: [
          { seq: 1, rerollOf: null },
          { seq: 2, rerollOf: "r-1" },
        ],
      },
      warnings: [{ code: "REROLL" }],
    });
  });
  // Review r2 item 3, end to end.
  it("a tab-indented GM heading hides its prose from player views", async () => {
    const dir = campaign();
    const p = join(dir, "npcs/hooded-pilgrim.md");
    writeFileSync(
      p,
      readFileSync(p, "utf8").replace("## GM only", "\t## GM only"),
    );
    for (const args of [
      ["scene"],
      ["scene", "--as", "wren"],
      ["scene", "--json"],
    ])
      expect((await bardoIn(dir, ...args)).stdout).not.toContain("She took");
  });
});

describe("the GM view of scene", () => {
  // Supervisor item 10: GM-only prose gets its own labelled line, not glued to the summary.
  it("shows an NPC's GM-only part on its own labelled line", async () => {
    const dir = campaign();
    const t = await bardoIn(dir, "scene", "--gm");
    const here = t.stdout.split("\n").filter((l) => l.includes("Sister Ide"));
    expect(here).toHaveLength(1);
    expect(here[0]).toContain("staff across her knees.");
    expect(here[0]).not.toMatch(/GM only|She took/);
    const gm = t.stdout.split("\n").filter((l) => l.includes("She took"));
    expect(gm).toHaveLength(1);
    expect(gm[0]).toMatch(/^ {2}GM only: She took the bell's clapper/);
    expect(gm[0]).not.toContain("##");
    const j = await bardoIn(dir, "scene", "--gm", "--json");
    const ide = (
      j.json as unknown as {
        data: {
          scenes: {
            present: { id?: string; text: string; gmText?: string }[];
          }[];
        };
      }
    ).data.scenes[0]?.present.find((p) => p.id === "hooded-pilgrim");
    expect(ide?.text).toBe(
      "A pilgrim in a grey hood sits alone by the fire, a staff across her knees.",
    );
    expect(ide?.gmText).toMatch(/^She took the bell's clapper/);
    const as = await bardoIn(dir, "scene", "--as", "wren", "--json");
    expect(JSON.stringify(as.json)).not.toMatch(/gmText|She took/);
  });
});

describe("player views", () => {
  it("never show GM-only prose, secrets or unlearned names, and strip control characters", async () => {
    const dir = campaign();
    const path = join(dir, "npcs/hollis.md");
    writeFileSync(
      path,
      readFileSync(path, "utf8").replace(
        "forever polishing",
        "\u001b[31mforever\u001b[0m polishing",
      ),
    );
    const asWren = await bardoIn(dir, "scene", "--as", "wren", "--json");
    const text = JSON.stringify(asWren.json);
    for (const hidden of [
      "clapper",
      "cellar key",
      "Sister Ide",
      '"hooded-pilgrim"',
      "barred",
    ])
      expect(text).not.toContain(hidden);
    expect(text).toContain("a hooded pilgrim");
    const plain = await bardoIn(dir, "scene", "--as", "wren");
    expect(plain.stdout).not.toContain("\u001b");
    expect(plain.stdout).toContain("forever");
    const gm = await bardoIn(dir, "scene", "--gm", "--json");
    expect(JSON.stringify(gm.json)).toContain("clapper");
    expect(JSON.stringify(gm.json)).toContain("Sister Ide");
    // Wren learns the name; Tamsin still does not know it.
    const learned = await bardoIn(
      dir,
      "learn",
      "wren",
      "The pilgrim is called Sister Ide.",
      "--name",
      "hooded-pilgrim",
      "--json",
    );
    expect(learned.code).toBe(0);
    expect(
      JSON.stringify(
        (await bardoIn(dir, "scene", "--as", "wren", "--json")).json,
      ),
    ).toContain("Sister Ide");
    expect(
      JSON.stringify(
        (await bardoIn(dir, "scene", "--as", "tamsin", "--json")).json,
      ),
    ).not.toContain("Sister Ide");
    // a repeat changes nothing
    const again = await bardoIn(
      dir,
      "learn",
      "wren",
      "The pilgrim is called Sister Ide.",
      "--name",
      "hooded-pilgrim",
      "--json",
    );
    expect(again.json).toMatchObject({
      ok: true,
      warnings: [{ code: "ALREADY_KNOWN" }],
    });
    // forgetting hides the claim from the view and the name with it
    const id = (learned.json as unknown as { data: { claim: string } }).data
      .claim;
    expect(
      (await bardoIn(dir, "learn", "wren", "--forget", id, "--json")).code,
    ).toBe(0);
    expect(
      JSON.stringify(
        (await bardoIn(dir, "scene", "--as", "wren", "--json")).json,
      ),
    ).not.toContain("Sister Ide");
  });

  it("show a secret once a viewer learns it with --secret, until undo (playtest 2026-11-21)", async () => {
    const dir = campaign();
    const told =
      "The pilgrim showed Tamsin and Wren the cellar key on a cord at her neck.";
    expect((await bardoIn(dir, "record", told)).code).toBe(0);
    const history = async (...as: string[]) =>
      (await bardoIn(dir, "history", ...as)).stdout;
    expect(await history()).toContain("showed Tamsin and Wren [hidden]");
    const learned = await bardoIn(
      dir,
      "learn",
      "wren",
      "The pilgrim carries the cellar key.",
      "--secret",
      "hooded-pilgrim:carries",
      "--json",
    );
    expect(learned.code).toBe(0);
    expect(JSON.stringify(learned.json)).not.toContain("Sister Ide");
    expect(await history()).toContain("showed Tamsin and Wren the cellar key");
    expect(await history("--as", "wren")).toContain("the cellar key");
    expect(await history("--as", "tamsin")).not.toContain("cellar key");
    for (const view of [await history(), await history("--as", "wren")])
      expect(view).not.toContain("Sister Ide");
    expect(
      (
        await bardoIn(
          dir,
          "learn",
          "wren",
          "x",
          "--secret",
          "hooded-pilgrim:purse",
          "--json",
        )
      ).json,
    ).toMatchObject({ ok: false, error: { code: "UNKNOWN_SECRET" } });
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    expect(await history()).not.toContain("cellar key");
  });

  it("warn when a learned secret stays hidden because another NPC keeps the same words (review m5-reveal F2)", async () => {
    const dir = campaign();
    expect(
      (
        await bardoIn(
          dir,
          "add",
          "npc",
          "Dock Hand",
          "--at",
          "lantern-inn",
          "--secret",
          "hides=the cellar key",
        )
      ).code,
    ).toBe(0);
    const learned = await bardoIn(
      dir,
      "learn",
      "wren",
      "The pilgrim carries the cellar key.",
      "--secret",
      "hooded-pilgrim:carries",
      "--json",
    );
    expect(learned.json).toMatchObject({
      ok: true,
      warnings: [{ code: "SECRET_STILL_HIDDEN" }],
    });
    expect(
      (await bardoIn(dir, "record", "Wren eyes the cellar key.")).code,
    ).toBe(0);
    expect(
      (await bardoIn(dir, "history", "--as", "wren")).stdout,
    ).not.toContain("cellar key");
  });
});

describe("undo", () => {
  it("voids the rolls of an undone event and flags the roll after it as a re-roll", async () => {
    const dir = campaign();
    await bardoIn(
      dir,
      "roll",
      "2d6+WITS",
      "--who",
      "wren",
      "--reason",
      "Search the cellar door",
    );
    await bardoIn(dir, "undo");
    const again = await bardoIn(
      dir,
      "roll",
      "2d6+WITS",
      "--who",
      "wren",
      "--reason",
      "Search the cellar door",
      "--json",
    );
    expect(again.json).toMatchObject({ warnings: [{ code: "REROLL" }] });
    const h = await bardoIn(dir, "history", "--rolls", "--json");
    expect(h.json).toMatchObject({
      data: {
        rolls: [
          { id: "r-1", voided: true, rerollOf: null },
          { id: "r-3", voided: false, rerollOf: "r-1" },
        ],
      },
    });
  });
  it("refuses with UNDO_CONFLICT when a file changed since", async () => {
    const dir = campaign();
    await bardoIn(dir, "record", "Hollis lowers his voice.");
    const k = join(dir, "knowledge/hollis.md");
    writeFileSync(
      k,
      `${readFileSync(k, "utf8")}- An edit. <!-- k:x observed ev:1 -->\n`,
    );
    const r = await bardoIn(dir, "undo", "--json");
    expect(r.code).toBe(3);
    expect(r.json).toMatchObject({ error: { code: "UNDO_CONFLICT" } });
  });

  type Step = readonly string[];
  const steps: fc.Arbitrary<Step> = fc.oneof(
    fc.constantFrom<Step>(
      ["roll", "2d6", "--reason", "Pick the lock"],
      ["roll", "d20+WITS", "--who", "wren", "--reason", "Listen at the door"],
      ["record", "The fire gutters."],
      ["record", "Ide slips a note under the door.", "--gm"],
      ["record", "Hollis whispers to Tamsin.", "--who", "hollis,tamsin"],
      ["record", "The wheel stops.", "--at", "old-mill"],
      ["learn", "wren", "There is mud on the cellar step."],
      [
        "learn",
        "hollis",
        "The party asked about the bell.",
        "--from",
        "tamsin",
      ],
      [
        "learn",
        "wren",
        "The pilgrim is Sister Ide.",
        "--name",
        "hooded-pilgrim",
      ],
      ["check", "--accept"],
    ),
    fc
      .tuple(
        fc.constantFrom("npc", "thing", "character"),
        fc.stringMatching(/^[a-z]{3,8}$/),
        fc.constantFrom("Ó", "ß", "x"),
      )
      .map(
        ([kind, n, u]): Step => [
          "add",
          kind,
          `${n} ${u}`,
          "--at",
          kind === "thing" ? "wren" : "square",
        ],
      ),
  );

  it(
    "restores every file byte for byte, step after step (property)",
    async () => {
      let undone = 0;
      await fc.assert(
        fc.asyncProperty(
          fc.array(steps, { minLength: 1, maxLength: 8 }),
          async (seq) => {
            const dir = campaign();
            mkdirSync(join(dir, "sessions"), { recursive: true });
            const before: Record<string, string>[] = [];
            // whether a step made an event: the log grew (a no-op, such as learning what one knows
            // already, makes none; its reply need not say so, as a player view may not)
            const logged = () =>
              existsSync(join(dir, ".bardo/events.jsonl"))
                ? readFileSync(join(dir, ".bardo/events.jsonl"), "utf8")
                    .trim()
                    .split("\n")
                    .filter(Boolean).length
                : 0;
            for (const step of seq) {
              const snap = snapshot(dir);
              const n = logged();
              const r = await bardoIn(dir, ...step, "--json");
              const undoable =
                r.code === 0 &&
                r.json?.revision !== undefined &&
                !String(step[0]).startsWith("check");
              const changed = r.code === 0 && logged() > n;
              if (undoable && changed) before.push(snap);
            }
            undone += before.length;
            while (before.length) {
              const want = before.pop() as Record<string, string>;
              const u = await bardoIn(dir, "undo", "--json");
              expect(u.code, u.stdout).toBe(0);
              expect(snapshot(dir)).toEqual(want);
            }
            const done = await bardoIn(dir, "undo", "--json");
            expect(done.json).toMatchObject({
              error: { code: "NOTHING_TO_UNDO" },
            });
            expect((await bardoIn(dir, "check", "--json")).json).toMatchObject({
              data: { errors: [] },
            });
          },
        ),
        { numRuns: 25 },
      );
      expect(undone).toBeGreaterThan(25); // the property really undid things
    },
    120_000 * SLOW,
  );
});

// Review r2 item 8: check reports a pending or damaged journal instead of stopping on it.
describe("check and an unfinished command", () => {
  it("reports a damaged journal with everything else, exits 2, and still blocks changes", async () => {
    const dir = campaign();
    mkdirSync(join(dir, ".bardo"), { recursive: true });
    writeFileSync(join(dir, ".bardo/pending.json"), "{");
    writeFileSync(
      join(dir, "npcs/hollis.md"),
      "---\nbardo: npc\nid: hollis\nfacts:\n  a: b\n---\n",
    );
    const c = await bardoIn(dir, "check", "--json");
    expect(c.code).toBe(2);
    expect(c.json).toMatchObject({
      ok: false,
      error: { code: "PENDING_RECOVERY" },
      data: {
        errors: expect.arrayContaining([
          expect.objectContaining({
            code: "BAD_JOURNAL",
            path: ".bardo/pending.json",
          }),
          expect.objectContaining({ code: "BAD_FILE", path: "npcs/hollis.md" }),
        ]),
      },
    });
    const text = await bardoIn(dir, "check");
    expect(text.code).toBe(2);
    expect(text.stdout).toContain("error BAD_JOURNAL");
    expect(text.stdout).toContain("error BAD_FILE");
    expect(readFileSync(join(dir, ".bardo/pending.json"), "utf8")).toBe("{");
    const roll = await bardoIn(dir, "roll", "1d6", "--reason", "x", "--json");
    expect(roll.code).toBe(4);
    expect(roll.json).toMatchObject({ error: { code: "BAD_JOURNAL" } });
  });
  it("reports a valid pending journal without replaying it; a change replays it", async () => {
    const dir = campaign();
    await Effect.runPromise(
      Effect.gen(function* () {
        const s = yield* openStore(dir, {
          fault: (step) =>
            step === "journal" ? Effect.die("crash") : Effect.void,
        });
        yield* s
          .commit(() =>
            plan({
              command: "record",
              summary: "x",
              changes: [{ path: "sessions/2026-01-01.md", content: "# A\n" }],
              output: null,
            }),
          )
          .pipe(Effect.exit);
      }).pipe(Effect.provide(NodeServices.layer)),
    );
    rmSync(join(dir, ".bardo/lock"), { force: true });
    const before = snapshot(dir, false);
    const c = await bardoIn(dir, "check", "--json");
    expect(c.code).toBe(2);
    expect(c.json).toMatchObject({
      ok: false,
      error: { code: "PENDING_RECOVERY" },
      data: { errors: [expect.objectContaining({ code: "PENDING_RECOVERY" })] },
    });
    expect(snapshot(dir, false)).toEqual(before);
    expect((await bardoIn(dir, "check", "--accept", "--json")).code).toBe(0);
    expect(existsSync(join(dir, ".bardo/pending.json"))).toBe(false);
    expect(readFileSync(join(dir, "sessions/2026-01-01.md"), "utf8")).toBe(
      "# A\n",
    );
    expect((await bardoIn(dir, "check", "--json")).code).toBe(0);
  });
});

// Review r2 item 6: a torn append is repaired by check --fix, keeping the damaged bytes.
describe("check --fix", () => {
  const crashAt = (dir: string, step: string) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const s = yield* openStore(dir, {
          fault: (st) => (st === step ? Effect.die("crash") : Effect.void),
        });
        yield* s
          .commit(() =>
            plan({
              command: "record",
              summary: "crash",
              changes: [{ path: "sessions/2026-01-01.md", content: "# A\n" }],
              output: null,
            }),
          )
          .pipe(Effect.exit);
      }).pipe(Effect.provide(NodeServices.layer)),
    );
  it("repairs the review's torn event append: fragment, then the recovered copy", async () => {
    const dir = campaign();
    expect((await bardoIn(dir, "roll", "1d6", "--reason", "a")).code).toBe(0);
    await crashAt(dir, "state");
    const events = join(dir, ".bardo/events.jsonl");
    const j = JSON.parse(
      readFileSync(join(dir, ".bardo/pending.json"), "utf8"),
    );
    const sound = readFileSync(events, "utf8");
    writeFileSync(events, sound + (j.event as string).slice(0, 80));
    rmSync(join(dir, ".bardo/lock"), { force: true });
    const bad = await bardoIn(dir, "check", "--accept", "--json");
    expect(bad.json).toMatchObject({ error: { code: "CHECK_FAILED" } });
    const c = await bardoIn(dir, "check", "--json");
    expect(JSON.stringify(c.json)).toContain("check --fix");
    const fix = await bardoIn(dir, "check", "--fix", "--json");
    expect(fix.code, fix.stdout).toBe(0);
    expect(fix.json).toMatchObject({
      ok: true,
      data: {
        errors: [],
        repaired: [{ path: ".bardo/events.jsonl", line: 2 }],
      },
    });
    const kept = readFileSync(events, "utf8");
    const log = kept
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(log.map((e) => e.command)).toEqual(["roll", "record", "repair"]);
    expect(kept.startsWith(`${sound}${j.event}\n`)).toBe(true);
    const archived = readdirSync(join(dir, ".bardo/damaged"));
    expect(archived).toHaveLength(1);
    expect(archived[0]).toMatch(/-events\.jsonl$/);
    expect(
      readFileSync(join(dir, ".bardo/damaged", archived[0] as string), "utf8"),
    ).toBe(`${(j.event as string).slice(0, 80)}\n`);
    expect((await bardoIn(dir, "check", "--json")).json).toMatchObject({
      ok: true,
      data: { errors: [] },
    });
    // a sound campaign has nothing to repair
    const again = await bardoIn(dir, "check", "--fix", "--json");
    expect(again.json).toMatchObject({ ok: true, data: { repaired: [] } });
  });
  // Review r4 P3: a taker that dies after removing the lock leaves its takeover guard behind.
  // check --fix removes a guard whose taker is gone (or an unverifiable one older than 10
  // minutes), and keeps one whose taker may still be running.
  it("removes a takeover guard whose taker is gone, and keeps a live one", async () => {
    const dir = campaign();
    expect((await bardoIn(dir, "roll", "1d6", "--reason", "a")).code).toBe(0);
    const bardo = join(dir, ".bardo");
    const dead = spawnBounded(process.execPath, ["-e", "0"]).pid as number;
    const here = hostname();
    const guards = {
      "lock.steal-00000000000000a1": {
        pid: dead,
        host: here,
        ns: PID_NS,
        ts: Date.now(),
      },
      "lock.steal-00000000000000a2": { pid: 1, host: "elsewhere", ts: 0 },
      "lock.steal-00000000000000b1": {
        pid: process.pid,
        host: here,
        ns: PID_NS,
        ts: 0,
      },
      "lock.steal-00000000000000b2": {
        pid: 1,
        host: "elsewhere",
        ts: Date.now(),
      },
    };
    for (const [n, body] of Object.entries(guards))
      writeFileSync(join(bardo, n), JSON.stringify({ ...body, token: n }));
    const fix = await bardoIn(dir, "check", "--fix", "--json");
    expect(fix.code, fix.stdout).toBe(0);
    expect(fix.json).toMatchObject({
      ok: true,
      data: {
        errors: [],
        cleared: [
          ".bardo/lock.steal-00000000000000a1",
          ".bardo/lock.steal-00000000000000a2",
        ],
      },
    });
    expect(
      readdirSync(bardo)
        .filter((n) => n.startsWith("lock"))
        .sort(),
    ).toEqual(["lock.steal-00000000000000b1", "lock.steal-00000000000000b2"]);
    expect((await bardoIn(dir, "check", "--fix")).stdout).toContain(
      "Nothing to repair.",
    );
  });
  it("removes a partial last dice line with no copy", async () => {
    const dir = campaign();
    expect((await bardoIn(dir, "roll", "1d6", "--reason", "a")).code).toBe(0);
    const dice = join(dir, ".bardo/dice.jsonl");
    const sound = readFileSync(dice, "utf8");
    writeFileSync(dice, `${sound}{"v":1,"type":"roll","id":"r-2`);
    const fix = await bardoIn(dir, "check", "--fix");
    expect(fix.code, fix.stderr).toBe(0);
    expect(fix.stdout).toContain(".bardo/damaged/");
    expect(readFileSync(dice, "utf8")).toBe(sound);
  });
  it("refuses any other damage and changes nothing", async () => {
    const dir = campaign();
    expect((await bardoIn(dir, "roll", "1d6", "--reason", "a")).code).toBe(0);
    expect((await bardoIn(dir, "roll", "1d6", "--reason", "b")).code).toBe(0);
    const events = join(dir, ".bardo/events.jsonl");
    const [first, second] = readFileSync(events, "utf8").trim().split("\n");
    for (const text of [
      `${first?.slice(0, 50)}\n${second}\n`, // damage before the end
      `${first}\n{"v":1,"seq":2}\n`, // complete, but not a record
    ]) {
      writeFileSync(events, text);
      const before = snapshot(dir, false);
      const r = await bardoIn(dir, "check", "--fix", "--json");
      expect(r.code, text).toBe(2);
      expect(r.json).toMatchObject({
        ok: false,
        error: { code: "CANNOT_REPAIR" },
      });
      expect(snapshot(dir, false)).toEqual(before);
    }
    const both = await bardoIn(dir, "check", "--fix", "--accept", "--json");
    expect(both.json).toMatchObject({ error: { code: "USAGE" } });
  });
});

describe("damaged logs", () => {
  // Review item 7: history must report a line it cannot read instead of hiding it.
  it("history and check report a dice line that does not parse", async () => {
    const dir = campaign();
    expect((await bardoIn(dir, "roll", "1d6", "--reason", "a")).code).toBe(0);
    const dice = join(dir, ".bardo/dice.jsonl");
    writeFileSync(
      dice,
      readFileSync(dice, "utf8").replace(/"total":\d+/, '"total":1e999'),
    );
    const h = await bardoIn(dir, "history", "--rolls", "--json");
    expect(h.code).toBe(0);
    expect(h.json).toMatchObject({
      ok: true,
      warnings: [{ code: "BAD_LOG", path: ".bardo/dice.jsonl" }],
    });
    const e = await bardoIn(dir, "history", "--json");
    expect(e.json).toMatchObject({ warnings: [{ code: "BAD_LOG" }] });
    const c = await bardoIn(dir, "check", "--json");
    expect(c.json).toMatchObject({
      ok: true,
      data: {
        errors: expect.arrayContaining([
          {
            code: "BAD_LOG",
            message: expect.any(String),
            path: ".bardo/dice.jsonl",
          },
        ]),
      },
    });
  });
});

// Review r3 F6: --as <npc> is GM information. A plain --as takes a party character only; an NPC
// viewpoint needs --gm --as <npc>, and that output carries the GM marker.
describe("--as takes party characters; --gm --as for anyone else", () => {
  it("refuses a plain --as for an NPC or an unknown id, alike, with USAGE", async () => {
    const dir = campaign();
    expect(
      (await bardoIn(dir, "learn", "hooded-pilgrim", "NPC_PRIVATE_SENTINEL"))
        .code,
    ).toBe(0);
    for (const cmd of ["scene", "history"])
      for (const who of ["hooded-pilgrim", "hollis", "nobody"]) {
        const t = await bardoIn(dir, cmd, "--as", who);
        expect(t.code, `${cmd} ${who}`).toBe(1);
        expect(t.stdout + t.stderr).not.toContain("Sister Ide");
        expect(t.stdout + t.stderr).not.toContain("NPC_PRIVATE_SENTINEL");
        const j = await bardoIn(dir, cmd, "--as", who, "--json");
        expect(j.json, `${cmd} ${who}`).toMatchObject({
          ok: false,
          error: { code: "USAGE" },
        });
        // the same message whether or not the id is an NPC: it reveals nothing
        expect(JSON.stringify(j.json).replaceAll(who, "?")).toBe(
          JSON.stringify(
            (await bardoIn(dir, cmd, "--as", "nobody", "--json")).json,
          ).replaceAll("nobody", "?"),
        );
      }
    const pc = await bardoIn(dir, "scene", "--as", "wren", "--json");
    expect(pc.json).toMatchObject({ ok: true, data: { view: "character" } });
  });
  it("shows an NPC's viewpoint with --gm --as, marked as the GM view", async () => {
    const dir = campaign();
    expect(
      (await bardoIn(dir, "learn", "hooded-pilgrim", "NPC_PRIVATE_SENTINEL"))
        .code,
    ).toBe(0);
    const s = await bardoIn(dir, "scene", "--gm", "--as", "hooded-pilgrim");
    expect(s.code, s.stdout + s.stderr).toBe(0);
    expect(s.stdout.split("\n")[0]).toBe("GM VIEW (spoilers)");
    expect(s.stdout).toContain("NPC_PRIVATE_SENTINEL");
    const sj = await bardoIn(
      dir,
      "scene",
      "--gm",
      "--as",
      "hooded-pilgrim",
      "--json",
    );
    expect(sj.json).toMatchObject({
      ok: true,
      data: { view: "gm", viewer: "hooded-pilgrim" },
    });
    const h = await bardoIn(dir, "history", "--gm", "--as", "hooded-pilgrim");
    expect(h.code).toBe(0);
    expect(h.stdout.split("\n")[0]).toBe("GM VIEW (spoilers)");
    expect(h.stdout).toContain("NPC_PRIVATE_SENTINEL");
    const hj = await bardoIn(
      dir,
      "history",
      "--gm",
      "--as",
      "hooded-pilgrim",
      "--json",
    );
    expect(hj.json).toMatchObject({ ok: true, data: { view: "gm" } });
    // a party member's history does not show the NPC's private learning
    expect(
      (await bardoIn(dir, "history", "--as", "wren")).stdout,
    ).not.toContain("NPC_PRIVATE_SENTINEL");
    const bad = await bardoIn(
      dir,
      "scene",
      "--gm",
      "--as",
      "lantern-inn",
      "--json",
    );
    expect(bad.json).toMatchObject({
      ok: false,
      error: { code: "NOT_A_CHARACTER" },
    });
  });
});

// Review r3 F4, end to end: the review's reproduction.
describe("short and typed secrets stay hidden", () => {
  // a number is never hidden by value (issue #67): 42 shows, and add says so as for true
  it("hides XY in every player scene, keeps number and boolean secrets hidden by key, and warns", async () => {
    const dir = campaign();
    const added = await bardoIn(
      dir,
      "add",
      "npc",
      "Short Secrets",
      "--at",
      "lantern-inn",
      "--shown-as",
      "another guest",
      "--secret",
      "code=XY",
      "--secret",
      "pin=42",
      "--secret",
      "is-spy=true",
      "--text",
      "The code is XY, pin 42, and answer true.",
    );
    expect(added.code, added.stdout).toBe(0);
    // A boolean secret is kept, hidden by its key only: add says so (review m2 r2 R7).
    expect(added.stdout).toContain("SECRET_NOT_HIDEABLE");
    for (const args of [["scene"], ["scene", "--as", "wren"]])
      for (const json of [[], ["--json"]]) {
        const out = (await bardoIn(dir, ...args, ...json)).stdout;
        expect(out, `${args} ${json}`).toContain(
          "The code is [hidden], pin 42, and answer true.",
        );
        expect(out).not.toMatch(/\bXY\b/);
      }
    const c = (await bardoIn(dir, "check", "--json")).json as unknown as {
      data: { warnings: { code: string; path?: string }[] };
    };
    expect(c.data.warnings).toContainEqual(
      expect.objectContaining({
        code: "SECRET_IN_PROSE",
        path: "npcs/another-guest.md",
      }),
    );
    expect(
      (
        await bardoIn(
          dir,
          "add",
          "character",
          "Numeric",
          "--id",
          "numeric",
          "--at",
          "lantern-inn",
          "--fact",
          "safe=123456",
          "--secret",
          "pin=123456",
        )
      ).code,
    ).toBe(0);
    for (const json of [[], ["--json"]]) {
      const out = (await bardoIn(dir, "scene", "--as", "numeric", ...json))
        .stdout;
      // the public fact shows its number; the secret pin field never shows on the sheet
      expect(out).toContain("123456");
      expect(out).not.toMatch(/Sheet:[^\n]*\bpin=/);
      expect(out).not.toContain('"pin":');
    }
  });
});

// Review r4 P2, end to end: the review's reproduction. add refuses a 1-character secret, check
// reports a hand-written one as an error, and the sheet never shows a secret key or its value.
describe("1-character secrets", () => {
  it("add refuses them with BAD_INPUT and stores nothing", async () => {
    const dir = campaign();
    const before = snapshot(dir);
    for (const json of [[], ["--json"]]) {
      const r = await bardoIn(
        dir,
        "add",
        "character",
        "Single",
        "--id",
        "single",
        "--at",
        "lantern-inn",
        "--fact",
        "safe=7",
        "--secret",
        "pin=7",
        "--secret",
        "code=Q",
        ...json,
      );
      expect(r.code, r.stdout).toBe(1);
      if (json.length)
        expect(r.json).toMatchObject({
          ok: false,
          error: { code: "BAD_INPUT" },
        });
      else expect(r.stdout + r.stderr).toMatch(/BAD_INPUT/);
    }
    expect(snapshot(dir)).toEqual(before);
  });
  it("check reports a hand-written one as an error, and scenes hide it", async () => {
    const dir = campaign();
    writeFileSync(
      join(dir, "characters/single.md"),
      '---\nbardo: character\nid: single\nname: "Single"\nat: lantern-inn\nfacts:\n  safe: 7\n  pin: 7\nsecret:\n  pin: 7\n  code: "Q"\n---\n',
    );
    const cfg = JSON.parse(readFileSync(join(dir, "bardo.json"), "utf8"));
    cfg.party.push("single");
    writeFileSync(join(dir, "bardo.json"), `${JSON.stringify(cfg, null, 2)}\n`);
    // check reports; its exit code stays 0 with errors listed
    const c = await bardoIn(dir, "check", "--json");
    const data = (
      c.json as unknown as {
        data: { errors: { code: string; path?: string }[] };
      }
    ).data;
    expect(data.errors).toContainEqual(
      expect.objectContaining({
        code: "SECRET_TOO_SHORT",
        path: "characters/single.md",
      }),
    );
    const scene = await bardoIn(dir, "scene", "--as", "single", "--json");
    expect(scene.code, scene.stdout).toBe(0);
    expect(
      (scene.json as unknown as { data: { sheet: { facts: object } } }).data
        .sheet.facts,
    ).toEqual({ safe: 7 }); // a number is never hidden by value; the secret pin field is (#67)
    const text = (await bardoIn(dir, "scene", "--as", "single")).stdout;
    expect(text).not.toMatch(/\bQ\b|pin/);
  });
});

// Review r3 F3: history stays redacted after the entity it hides is gone (undone or deleted).
describe("history keeps its redaction when an entity is removed", () => {
  const umbra = [
    "add",
    "npc",
    "Duchess Umbra",
    "--id",
    "stranger",
    "--at",
    "lantern-inn",
    "--shown-as",
    "a masked guest",
    "--secret",
    "password=BLUE_SENTINEL",
  ];
  const views = [
    ["history"],
    ["history", "--json"],
    ["history", "--as", "wren"],
    ["history", "--as", "wren", "--json"],
  ];
  const expectHidden = async (dir: string) => {
    for (const args of views) {
      const out = (await bardoIn(dir, ...args)).stdout;
      expect(out, args.join(" ")).not.toContain("Duchess Umbra");
      expect(out, args.join(" ")).not.toContain("BLUE_SENTINEL");
      expect(out, args.join(" ")).toContain("a masked guest uses [hidden]");
    }
  };
  it("after undo removes the entity", async () => {
    const dir = campaign();
    expect((await bardoIn(dir, ...umbra)).code).toBe(0);
    expect(
      (await bardoIn(dir, "record", "Duchess Umbra uses BLUE_SENTINEL")).code,
    ).toBe(0);
    await expectHidden(dir);
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    expect(existsSync(join(dir, "npcs/stranger.md"))).toBe(false);
    await expectHidden(dir);
    // the GM view still shows everything
    expect((await bardoIn(dir, "history", "--gm")).stdout).toContain(
      "Duchess Umbra uses BLUE_SENTINEL",
    );
  });
  it("after its file is deleted by hand", async () => {
    const dir = campaign();
    expect((await bardoIn(dir, ...umbra)).code).toBe(0);
    expect(
      (await bardoIn(dir, "record", "Duchess Umbra uses BLUE_SENTINEL")).code,
    ).toBe(0);
    rmSync(join(dir, "npcs/stranger.md"));
    await expectHidden(dir);
  });
  // Review r4 P1: a later entity that reuses the id has no shown_as, which must not lift what
  // the earlier entity's events protected.
  it("after a public entity reuses the id", async () => {
    const dir = campaign();
    expect((await bardoIn(dir, ...umbra)).code).toBe(0);
    expect(
      (await bardoIn(dir, "record", "Duchess Umbra uses BLUE_SENTINEL")).code,
    ).toBe(0);
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    expect((await bardoIn(dir, "undo")).code).toBe(0);
    const reuse = await bardoIn(
      dir,
      "add",
      "npc",
      "A Public Visitor",
      "--id",
      "stranger",
      "--at",
      "lantern-inn",
    );
    expect(reuse.code, reuse.stdout).toBe(0);
    await expectHidden(dir);
    // the new entity's own name is public
    expect((await bardoIn(dir, "scene")).stdout).toContain(
      "A Public Visitor [stranger]",
    );
    // learning the new entity's name does not teach the old one
    const learned = await bardoIn(
      dir,
      "learn",
      "wren",
      "The visitor is A Public Visitor.",
      "--name",
      "stranger",
    );
    expect(learned.code, learned.stdout).toBe(0);
    await expectHidden(dir);
    // review r5 P1: with the visitor gone too, the name claim still names only the visitor
    unlinkSync(join(dir, "npcs/stranger.md"));
    await expectHidden(dir);
    expect((await bardoIn(dir, "check", "--accept", "--json")).code).toBe(0);
    await expectHidden(dir);
  });
  it("keeps showing a learned name after the entity is removed", async () => {
    const dir = campaign();
    expect((await bardoIn(dir, ...umbra)).code).toBe(0);
    expect(
      (await bardoIn(dir, "record", "Duchess Umbra uses BLUE_SENTINEL")).code,
    ).toBe(0);
    const learned = await bardoIn(
      dir,
      "learn",
      "wren",
      "The guest is Duchess Umbra.",
      "--name",
      "stranger",
    );
    expect(learned.code, learned.stdout).toBe(0);
    unlinkSync(join(dir, "npcs/stranger.md"));
    for (const args of views) {
      const out = (await bardoIn(dir, ...args)).stdout;
      expect(out, args.join(" ")).toContain("Duchess Umbra uses [hidden]");
      expect(out, args.join(" ")).not.toContain("BLUE_SENTINEL");
    }
  });
});

// Review r3 F5: a hidden identity does not leak through an id or a path.
describe("hidden identities stay out of ids and paths", () => {
  it("add makes a neutral, unique id from --shown-as, never from the hidden name", async () => {
    const dir = campaign();
    const args = [
      "add",
      "npc",
      "Duchess Midnight",
      "--at",
      "lantern-inn",
      "--shown-as",
      "a cloaked guest",
    ];
    const one = await bardoIn(dir, ...args);
    expect(one.code, one.stdout).toBe(0);
    expect(one.stdout.toLowerCase()).not.toMatch(/duchess|midnight/);
    const two = await bardoIn(dir, ...args, "--json");
    expect(two.stdout.toLowerCase()).not.toMatch(/duchess|midnight/);
    expect(two.json).toMatchObject({
      ok: true,
      data: { id: "cloaked-guest-2", path: "npcs/cloaked-guest-2.md" },
    });
    expect(existsSync(join(dir, "npcs/cloaked-guest.md"))).toBe(true);
    // an explicit id is the GM's choice
    expect(
      (await bardoIn(dir, ...args, "--id", "veiled", "--json")).json,
    ).toMatchObject({ data: { id: "veiled" } });
  });
  it("record, undo, scene and history name entities by what the party knows", async () => {
    const dir = campaign();
    // bardo add refuses an --id that gives the hidden name away (finding 10a), so the file is
    // written by hand, as an author might, and adopted.
    writeFileSync(
      join(dir, "npcs/duchess-midnight.md"),
      '---\nbardo: npc\nid: duchess-midnight\nname: "Duchess Midnight"\nshown_as: "a cloaked guest"\nat: lantern-inn\n---\n',
    );
    expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
    const leaks = (s: string) => /duchess|midnight|sister ide/i.test(s);
    const text = await bardoIn(dir, "record", "A guest enters");
    expect(text.code).toBe(0);
    expect(leaks(text.stdout), text.stdout).toBe(false);
    expect(text.stdout).toContain("a cloaked guest");
    expect(text.stdout).toContain("Wren");
    const json = await bardoIn(dir, "record", "A guest remains", "--json");
    expect(leaks(json.stdout), json.stdout).toBe(false);
    const w = (json.json as unknown as { data: { witnesses: unknown[] } }).data
      .witnesses;
    expect(w).toContainEqual({ name: "a cloaked guest" });
    expect(w).toContainEqual({ id: "wren", name: "Wren" });
    expect(
      (
        await bardoIn(
          dir,
          "learn",
          "wren",
          "A tale.",
          "--from",
          "duchess-midnight",
        )
      ).code,
    ).toBe(0);
    for (const args of [
      ["scene"],
      ["scene", "--json"],
      ["scene", "--as", "wren", "--json"],
      ["history"],
      ["history", "--json"],
      ["history", "--as", "wren"],
      ["history", "--as", "wren", "--json"],
    ]) {
      const r = await bardoIn(dir, ...args);
      expect(leaks(r.stdout), `${args.join(" ")}: ${r.stdout}`).toBe(false);
    }
    for (const json of [[], ["--json"]]) {
      const u = await bardoIn(dir, "undo", ...json);
      expect(u.code).toBe(0);
      expect(leaks(u.stdout), u.stdout).toBe(false);
    }
    const u = await bardoIn(dir, "undo", "--json");
    expect(leaks(u.stdout), u.stdout).toBe(false);
    expect(u.stdout).toContain("a cloaked guest");
  });
  it("check warns ID_REVEALS_NAME when a shown_as entity's id holds a word of its name", async () => {
    const dir = campaign();
    // bardo add refuses the first (finding 10a); an author may still write it by hand.
    writeFileSync(
      join(dir, "npcs/duchess-midnight.md"),
      '---\nbardo: npc\nid: duchess-midnight\nname: "Duchess Midnight"\nshown_as: "a cloaked guest"\n---\n',
    );
    expect(
      (
        await bardoIn(
          dir,
          "add",
          "npc",
          "Duchess Midnight",
          "--id",
          "duchess-midnight-2",
          "--shown-as",
          "a cloaked guest",
          "--json",
        )
      ).json?.error,
    ).toMatchObject({ code: "ID_REVEALS_NAME" });
    expect(
      (
        await bardoIn(
          dir,
          "add",
          "npc",
          "Thug",
          "--shown-as",
          "a scarred thug",
          "--json",
        )
      ).json?.error,
    ).toMatchObject({ code: "SHOWN_AS_REVEALS_NAME" });
    for (const [id, shownAs] of [
      ["cloaked-guest", "a cloaked guest"],
      ["masked-duchess", "a masked duchess"],
    ])
      expect(
        (
          await bardoIn(
            dir,
            "add",
            "npc",
            "Duchess Midnight",
            "--id",
            id as string,
            "--shown-as",
            shownAs as string,
          )
        ).code,
      ).toBe(0);
    const c = (await bardoIn(dir, "check", "--json")).json as unknown as {
      data: { warnings: { code: string; path?: string; message: string }[] };
    };
    const hits = c.data.warnings.filter((x) => x.code === "ID_REVEALS_NAME");
    // One file, named as the party may see it: its path gives the name away, so since review
    // m2 r2 R1 the output boundary shows the shown_as there (the GM finds the file by it).
    expect(hits.map((x) => x.path)).toEqual(["npcs/a cloaked guest.md"]);
    expect(JSON.stringify(c)).not.toMatch(/duchess|midnight/i);
  });
});

describe("check exit codes", () => {
  // Plan: check exits 2 when it finds errors and 0 when it finds only warnings, so an agent
  // can rely on the exit code without parsing the report.
  it("exits 0 when clean and 2 when it finds errors, in text and JSON", async () => {
    const dir = campaign();
    expect((await bardoIn(dir, "check")).code).toBe(0);
    writeFileSync(
      join(dir, "npcs/broken.md"),
      "---\nbardo: npc\nid: broken\nname: [unclosed\n---\n",
    );
    expect((await bardoIn(dir, "check")).code).toBe(2);
    const json = await bardoIn(dir, "check", "--json");
    expect(json.code).toBe(2);
    expect(json.json).toMatchObject({
      ok: true,
      data: { errors: [{ code: "BAD_FILE" }] },
    });
  });
  // Review r5 P2: check --fix reports like check, so it exits like check.
  it("check --fix exits 0 when clean and 2 when errors remain, in text and JSON", async () => {
    const dir = campaign();
    expect((await bardoIn(dir, "check", "--fix")).code).toBe(0);
    expect((await bardoIn(dir, "check", "--fix", "--json")).code).toBe(0);
    writeFileSync(
      join(dir, "npcs/single.md"),
      '---\nbardo: npc\nid: single\nname: "Single"\nat: lantern-inn\nsecret:\n  code: "Q"\n---\n',
    );
    const text = await bardoIn(dir, "check", "--fix");
    expect(text.stdout).toContain("SECRET_TOO_SHORT");
    expect(text.code).toBe(2);
    const json = await bardoIn(dir, "check", "--fix", "--json");
    expect(json.code).toBe(2);
    expect(json.json).toMatchObject({
      ok: true,
      data: { errors: [{ code: "SECRET_TOO_SHORT" }] },
    });
  });
});
