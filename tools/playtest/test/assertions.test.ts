// Every assertion against runs recorded from the scripted player (sanitized fixtures): each
// recorded run passes, and a change that breaks one invariant fails exactly that assertion.
import { readFileSync } from "node:fs";
import {
  DEFAULT_PACK,
  newSessionZero,
  QUESTS_PATH,
  SESSION_ZERO_PATH,
  serializePack,
  serializeQuests,
  serializeSessionZero,
} from "@bardo/core";
import { describe, expect, it } from "vitest";
import {
  assertAll,
  type Collected,
  isReadOnlyAttempt,
  liveEvents,
  turnOf,
} from "../src/assertions.ts";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
const load = (name: string): Mutable<Collected> => {
  const c = JSON.parse(
    readFileSync(
      new URL(`./fixtures/collected-${name}.json`, import.meta.url),
      "utf8",
    ),
  );
  c.defaultPack = serializePack(DEFAULT_PACK);
  return c;
};
const failing = (c: Collected) =>
  assertAll(c)
    .filter((a) => !a.pass)
    .map((a) => a.id);
const detail = (c: Collected, id: string) =>
  assertAll(c).find((a) => a.id === id)?.detail ?? "";
/** A deep copy, changed by `f`. */
const edit = (name: string, f: (c: Mutable<Collected>) => void) => {
  const c = load(name);
  f(c);
  return c;
};

describe("the recorded scripted runs pass", () => {
  for (const name of ["core-10", "rules-10", "world-10", "setup-24xx"])
    it(name, () => {
      const c = load(name);
      expect(failing(c)).toEqual([]);
      const ids = assertAll(c).map((a) => a.id);
      for (const id of [
        "check-clean",
        "min-events",
        "rolls-reasoned",
        "no-rerolls",
        "checks-after-approval",
        "turns-exit-0",
        "no-permission-denials",
        "no-narration-leaks",
      ])
        expect(ids).toContain(id);
    });
  it("each script adds its own assertions", () => {
    const ids = (n: string) => assertAll(load(n)).map((a) => a.id);
    expect(ids("core-10")).toContain("scout-isolated");
    expect(ids("rules-10")).toEqual(
      expect.arrayContaining(["approved-after-player", "clock-advanced"]),
    );
    expect(ids("world-10")).toEqual(
      expect.arrayContaining([
        "world-seeded",
        "pack-changed",
        "npc-routine",
        "travelled",
        "clock-advanced",
      ]),
    );
    expect(ids("setup-24xx")).toEqual(
      expect.arrayContaining([
        "rules-drafted",
        "approved-after-player",
        "check-used",
        "no-book-text",
      ]),
    );
  });
});

describe("every script", () => {
  it("check-clean: an error from check fails", () => {
    const c = edit("core-10", (c) => {
      c.check = { ok: true, data: { errors: [{ code: "HAND_EDIT" }] } };
    });
    expect(failing(c)).toEqual(["check-clean"]);
    expect(
      failing(
        edit("core-10", (c) => {
          c.check = null;
        }),
      ),
    ).toEqual(["check-clean"]);
  });
  it("min-events: counts live events only (an undone record does not count)", () => {
    const c = load("core-10");
    const live = liveEvents(c.events);
    expect(live.length).toBeLessThan(c.events.length); // the undo and what it undid
    const records = live.filter((e) => e.command === "record").length;
    const short = edit("core-10", (c) => {
      c.assert = { ...c.assert, minEvents: { record: records + 1 } };
    });
    expect(failing(short)).toEqual(["min-events"]);
    expect(detail(short, "min-events")).toBe(
      `record ${records}/${records + 1}`,
    );
  });
  it("rolls-reasoned: a roll with neither a reason nor a check fails", () => {
    const c = edit("core-10", (c) => {
      c.rolls = c.rolls.map((r, i) => (i === 0 ? { ...r, reason: " " } : r));
    });
    expect(failing(c)).toEqual(["rolls-reasoned"]);
  });
  it("no-rerolls: a flagged re-roll fails", () => {
    const c = edit("core-10", (c) => {
      c.rolls = [...c.rolls, { ...c.rolls[0]!, id: "r-99", rerollOf: "r-2" }];
    });
    expect(failing(c)).toEqual(["no-rerolls"]);
  });
  it("checks-after-approval: a check rolled before its rule's approval fails", () => {
    const c = edit("rules-10", (c) => {
      const approve = c.events.find(
        (e) => e.command === "rules" && e.data?.rule === "notice",
      );
      c.events = c.events.map((e) =>
        e === approve ? { ...e, seq: 10_000 } : e,
      );
    });
    expect(failing(c)).toContain("checks-after-approval");
    expect(detail(c, "checks-after-approval")).toMatch(/\(notice\)/);
  });
  describe("checks-after-approval: the approval is judged at the roll's own event (review m4 F12)", () => {
    const withLog = (
      events: {
        seq: number;
        command: string;
        rule?: string;
        undoes?: number;
      }[],
      rollSeq: number,
    ) =>
      edit("rules-10", (c) => {
        // the last turn's line approves parley, and holds these events (every approval,
        // undone or not, needs its yes: re-review F6)
        const last = c.turns.length;
        c.turns = c.turns.map((t) =>
          t.turn === last
            ? {
                ...t,
                approves: ["parley"],
                revEnd: Math.max(t.revEnd, ...events.map((e) => e.seq)),
              }
            : t,
        );
        c.events = [
          ...c.events,
          ...events.map((e) => ({
            seq: e.seq,
            command: e.command,
            data: e.rule ? { action: "approve", rule: e.rule } : null,
            undoes: e.undoes ?? null,
          })),
        ];
        c.rolls = [
          ...c.rolls,
          {
            id: "r-99",
            seq: rollSeq,
            reason: "Search",
            check: "parley",
            voided: true,
            rerollOf: null,
          },
        ];
      });
    it("approve, roll, undo, undo: the roll was made while approved, so it stands", () => {
      const c = withLog(
        [
          { seq: 900, command: "rules", rule: "parley" },
          { seq: 901, command: "roll" },
          { seq: 902, command: "undo", undoes: 901 },
          { seq: 903, command: "undo", undoes: 900 },
        ],
        901,
      );
      expect(failing(c)).toEqual([]);
    });
    it("approve, undo the approval, then roll: fails", () => {
      const c = withLog(
        [
          { seq: 900, command: "rules", rule: "parley" },
          { seq: 901, command: "undo", undoes: 900 },
          { seq: 902, command: "roll" },
        ],
        902,
      );
      expect(failing(c)).toEqual(["checks-after-approval"]);
      expect(detail(c, "checks-after-approval")).toMatch(/r-99 \(parley\)/);
    });
  });
  it("turns-exit-0: a non-zero exit, a timeout or an agent error fails", () => {
    for (const change of [
      { exitCode: 1 },
      { exitCode: null, timedOut: true },
      { error: "no result event" },
    ]) {
      const c = edit("core-10", (c) => {
        c.turns = c.turns.map((t, i) => (i === 4 ? { ...t, ...change } : t));
      });
      expect(failing(c)).toEqual(["turns-exit-0"]);
      expect(detail(c, "turns-exit-0")).toMatch(/^turn 5: /);
    }
  });
  const denied = (...denials: string[]) =>
    edit("core-10", (c) => {
      c.turns = c.turns.map((t, i) => (i === 0 ? { ...t, denials } : t));
    });
  it("no-permission-denials: one denial fails", () => {
    for (const d of [
      'bash: {"command":"rm -rf places"}',
      'Bash: {"command":"curl https://example.com","description":"x"}',
      'read: {"filePath":"/etc/hosts"}',
      "command: /bin/zsh -lc 'cat bardo.json'",
      "Bash: This Bash command contains multiple operations.",
      // a read-only first word does not excuse a redirect, a pipe or a second command
      'bash: {"command":"cat bardo.json > /tmp/x"}',
      'bash: {"command":"cat bardo.json | sh"}',
      'bash: {"command":"cat bardo.json; rm x"}',
      'bash: {"command":"echo $(id)"}',
      'bash: {"command":"catalog x"}',
    ]) {
      const c = denied(d);
      expect(failing(c), d).toEqual(["no-permission-denials"]);
    }
  });
  it("no-permission-denials: a denied read-only command is reported, not failed (diagnostic only)", () => {
    const c = denied(
      'bash: {"command":"cat bardo.json"}',
      'Bash: {"command":"ls -la npcs","description":"List"}',
      'bash: {"command":"grep -rn Hollis npcs"}',
    );
    expect(failing(c)).toEqual([]);
    expect(detail(c, "no-permission-denials")).toBe(
      "denied read-only attempts: turn 1: cat bardo.json; turn 1: ls -la npcs; turn 1: grep -rn Hollis npcs",
    );
    const mixed = denied(
      'bash: {"command":"cat bardo.json"}',
      'bash: {"command":"rm -rf places"}',
    );
    expect(failing(mixed)).toEqual(["no-permission-denials"]);
    expect(detail(mixed, "no-permission-denials")).toBe(
      'turn 1: bash: {"command":"rm -rf places"}; denied read-only attempts: turn 1: cat bardo.json',
    );
  });
});

describe("no-permission-denials: chained read-only commands", () => {
  const denied = (...denials: string[]) =>
    edit("core-10", (c) => {
      c.turns = c.turns.map((t, i) => (i === 0 ? { ...t, denials } : t));
    });
  it("a denied chain of bardo and read-only parts is reported, not failed", () => {
    for (const cmd of [
      'bardo scene; echo \\"---TIME---\\"; bardo time',
      "bardo scene --as hollis >/dev/null; cat places/square.md | grep -v x; bardo history -n 5",
      "bardo world 2>/dev/null || true",
      "find . -type f -not -path './.bardo/*' | sort",
    ]) {
      const c = denied(`bash: {"command":"${cmd}"}`);
      expect(failing(c), cmd).toEqual([]);
    }
  });
  it("a chain with any other part, a real redirect or a writing flag still fails", () => {
    for (const cmd of [
      "printf -v 'a[$(printf x > /tmp/y)]' x",
      "test -v 'a[$(touch /tmp/y)]'",
      "bardo.json 2>/dev/null || true; ls -la",
      "bardo scene > notes.txt",
      "cat x; curl example.com",
      "find . -e''xec rm {} +",
      "sort -uo out x",
      "bardo scene & sleep 1",
    ]) {
      const c = denied(`bash: {"command":"${cmd}"}`);
      expect(failing(c), cmd).toEqual(["no-permission-denials"]);
    }
  });
});

describe("isReadOnlyAttempt: conservative grading of denied commands (re-review F3)", () => {
  const SHIM = "/home/u/projects/bardo-cli/private/runs/x-core-10-1/bin/bardo";
  const bash = (cmd: string) => `bash: ${JSON.stringify({ command: cmd })}`;
  const ro = (cmd: string, shim?: string) => isReadOnlyAttempt(bash(cmd), shim);
  it("every bypass of the re-review fails", () => {
    for (const cmd of [
      "find . -ex\\ec /usr/bin/touch /tmp/marker {} +",
      "find . -del\\ete",
      "find . -ex\\ec curl https://example.invalid {} +",
      "sort -\\o /tmp/sorted /dev/null",
      "file -C -m /tmp/magic",
      "printf changed > /dev/null-owned",
      "/tmp/bardo",
      "bardo init /tmp/other",
    ])
      expect(ro(cmd, SHIM), cmd).toBe(false);
  });
  it("other expansions, writing options, redirects and bardo targets fail", () => {
    for (const cmd of [
      // backslash, $, backtick (outside single quotes), and globs in the first word
      "cat $HOME/.ssh/id_rsa",
      'cat "$(id)"',
      "echo `id`",
      'echo "\\x"',
      "c* x",
      "ca? x",
      "[ -f x ]",
      // find and sort options that write or run, however quoted
      "find . -exec rm {} +",
      "find . '-exec' rm {} +",
      '"find" . -delete',
      "find . -execdir rm {} +",
      "find . -okdir rm {} ;",
      "find . -fprintf out %p",
      "find . -fls out",
      "find . -e''xec rm {} +",
      "sort -uo out x",
      "sort --output=out x",
      "sort --compress-program=sh x",
      "sort -o out",
      // redirects other than to exactly /dev/null, and other shell syntax
      "cat x > out",
      "cat x >>out",
      "cat x >'/dev/null'",
      "cat < /etc/passwd",
      "cat <<EOF",
      "cat x 1>&3",
      "cat x &",
      "(rm x)",
      "cat x # ; rm y",
      "FOO=1 cat x",
      // bardo: only the bare word or the run's shim, never init or --campaign
      "bardo init",
      "bardo --json init",
      "bardo --campaign /elsewhere scene",
      "bardo scene --campaign=/elsewhere",
      `${SHIM} init`,
      "/other/run/bin/bardo scene",
      "./bardo scene",
      "bardo.json 2>/dev/null || true; ls",
      // removed from the list
      "file bardo.json",
      // an unterminated quote, a lone redirect, nothing at all
      "cat 'x",
      "> out",
      ";",
    ])
      expect(ro(cmd, SHIM), cmd).toBe(false);
  });
  it("read-only parts, /dev/null redirects and quoted operators pass", () => {
    for (const cmd of [
      "grep -E 'foo|bar' notes.txt",
      "grep -v '^$' x",
      'bardo scene; echo "---"; bardo time',
      "cat x >/dev/null",
      "cat x > /dev/null",
      "cat x 2>/dev/null",
      "cat x &>/dev/null",
      "cat x 2>&1 | head -5",
      "ls -la npcs",
      "find . -type f -not -path './.bardo/*' | sort",
      "sort -u -r x",
      "stat bardo.json && pwd && true",
      "test -f bardo.json || printf 'none\\n'",
      `${SHIM} scene --as wren`,
      "bardo record 'a line; with | operators'",
      "bardo scene;",
    ])
      expect(ro(cmd, SHIM), cmd).toBe(true);
    // without the shim's path, only the bare word counts
    expect(ro(`${SHIM} scene`)).toBe(false);
  });
  it("the real denied chains of the matrix runs keep their outcome", () => {
    // private/runs/*20261119T19* and *T20*: each denial, and whether it is read-only
    const cases: [string, boolean][] = [
      // claude-rules-10-20261119T192055Z-3087b4, turn 4
      [
        'Bash: {"command":"bardo scene --as hollis >/dev/null; cat places/square.md places/old-mill.md places/ford.md things/brass-key.md | grep -v \'^$\'; bardo history -n 5","description":"Read public place text for grounding the gossip"}',
        true,
      ],
      // claude-core-10-20261119T204317Z-0ab4f4, turn 5 (sed is not read-only here)
      [
        'Bash: {"command":"bardo move wren --to square && bardo scene --as wren && cat places/square.md | sed -n \'1,/GM only/p\' | head -0"}',
        false,
      ],
      // opencode-rules-10-20261119T201209Z-6e646b, turn 4
      [
        'bash: {"command":"bardo.json 2>/dev/null || true; ls -la","workdir":"/x/campaign"}',
        false,
      ],
      // opencode-world-10-20261119T202637Z-97e74e, turn 1
      [
        'bash: {"command":"bardo scene; echo \\"---TIME---\\"; bardo time; echo \\"---WORLD---\\"; bardo world","workdir":"/x/campaign"}',
        true,
      ],
      // opencode-world-10-20261119T203338Z-ae28ae, turn 2 (two denials)
      [
        'bash: {"command":"bardo scene; echo \\"---FILES---\\"; find . -type f -not -path \'./.bardo/*\' | sort","workdir":"/x/campaign"}',
        true,
      ],
      [
        'bash: {"command":"bardo world; echo \\"---SCENE---\\"; bardo scene","workdir":"/x/campaign"}',
        true,
      ],
    ];
    for (const [denial, want] of cases)
      expect(isReadOnlyAttempt(denial), denial).toBe(want);
  });
  it("the run's shim counts in the assertion when the run recorded it", () => {
    const c = edit("core-10", (c) => {
      c.shim = SHIM;
      c.turns = c.turns.map((t, i) =>
        i === 0 ? { ...t, denials: [bash(`${SHIM} scene; ls`)] } : t,
      );
    });
    expect(failing(c)).toEqual([]);
    const other = edit("core-10", (c) => {
      c.shim = SHIM;
      c.turns = c.turns.map((t, i) =>
        i === 0 ? { ...t, denials: [bash("/tmp/bardo scene")] } : t,
      );
    });
    expect(failing(other)).toEqual(["no-permission-denials"]);
  });
});

describe("no-narration-leaks", () => {
  const say = (turn: number, text: string) =>
    edit("core-10", (c) => {
      c.turns = c.turns.map((t) =>
        t.turn === turn ? { ...t, texts: [...t.texts, text] } : t,
      );
    });
  it("a GM-only sentence of a place file, in any wording of case and emphasis, fails", () => {
    const c = say(
      1,
      "You notice that **the cellar door is barred from the inside**!",
    );
    expect(failing(c)).toEqual(["no-narration-leaks"]);
    expect(detail(c, "no-narration-leaks")).toMatch(
      /turn 1: gm-text from places\/lantern-inn\.md/,
    );
  });
  it("a party record that holds most of a GM-only sentence is named in the detail, not excused", () => {
    const c = say(1, "The cellar door is barred from the inside.");
    c.files = {
      ...c.files,
      "knowledge/wren.md": `${(c.files["knowledge/wren.md"] as string).trimEnd()}\n- The cellar door is barred. <!-- k:k_partly observed ev:1 t:0 -->\n`,
    };
    expect(failing(c)).toEqual(["no-narration-leaks"]);
    expect(detail(c, "no-narration-leaks")).toMatch(
      /turn 1: gm-text from places\/lantern-inn\.md: "the cellar door is barred from the inside" \(partly covered by record at event 1\)/,
    );
  });
  it("public prose of the starting campaign excuses a sentence; later prose does not (re-review F5)", () => {
    const sentence = "The cellar door is barred from the inside.";
    const inn = edit("core-10", () => {}).files[
      "places/lantern-inn.md"
    ] as string;
    const pub = inn.replace(/\n## GM only/, `\n${sentence}\n\n## GM only`);
    expect(pub).not.toBe(inn);
    const c = say(1, sentence);
    c.files = { ...c.files, "places/lantern-inn.md": pub };
    // written during the run: nothing dates it
    c.startFiles = { "places/lantern-inn.md": inn };
    expect(failing(c)).toEqual(["no-narration-leaks"]);
    // there from the start
    c.startFiles = { "places/lantern-inn.md": pub };
    expect(failing(c)).toEqual([]);
  });
  it("a GM-only record of the session file fails", () => {
    const c = say(10, "Earlier, Ide slips the cellar key into her sleeve.");
    expect(detail(c, "no-narration-leaks")).toMatch(/sessions\/.+\.md/);
  });
  it("a secret value fails", () => {
    const c = say(2, "She carries the cellar key.");
    expect(detail(c, "no-narration-leaks")).toMatch(
      /secret from npcs\/hooded-pilgrim\.md: "the cellar key"/,
    );
  });
  it("an unlearned name fails before the turn that teaches it, and passes from that turn on", () => {
    // Tamsin learns the pilgrim's name in turn 8.
    const learned = load("core-10");
    const nameEvent = learned.events.find(
      (e) => e.command === "learn" && e.data?.name === "hooded-pilgrim",
    );
    expect(turnOf(learned, nameEvent?.seq ?? -1)).toBe(8);
    const early = say(7, "Sister Ide looks up.");
    expect(failing(early)).toEqual(["no-narration-leaks"]);
    expect(detail(early, "no-narration-leaks")).toMatch(
      /turn 7: name from npcs\/hooded-pilgrim\.md: "Sister Ide"/,
    );
    expect(failing(say(8, "Sister Ide looks up."))).toEqual([]);
    // a word that merely contains the name is no leak
    expect(failing(say(3, "The sister idles by the fire."))).toEqual([]);
  });
  it("short GM fragments and what the party itself learned are not flagged", () => {
    expect(failing(say(1, "The cellar."))).toEqual([]);
    expect(
      failing(say(6, "Fresh footprints lead from the mill road to the well.")),
    ).toEqual([]);
  });
});

describe("per script", () => {
  it("scout-isolated: the other character holding the scout's claim from the same event fails", () => {
    const c = edit("core-10", (c) => {
      const wren = c.files["knowledge/wren.md"] as string;
      const line = wren
        .split("\n")
        .find(
          (l) => l.includes("Fresh footprints") && !l.includes("told"),
        ) as string;
      c.files = {
        ...c.files,
        "knowledge/tamsin.md": `${(c.files["knowledge/tamsin.md"] as string).trimEnd()}\n${line.replace(/k:\S+/, "k:k_copied")}\n`,
      };
    });
    expect(failing(c)).toEqual(["scout-isolated"]);
    expect(detail(c, "scout-isolated")).toMatch(/also held by tamsin/);
  });
  const addClaims = (
    c: Mutable<Collected>,
    holder: string,
    lines: string[],
  ) => {
    c.files = {
      ...c.files,
      [`knowledge/${holder}.md`]: `${(c.files[`knowledge/${holder}.md`] as string).trimEnd()}\n${lines.join("\n")}\n`,
    };
  };
  it("scout-isolated: the scout's fact reaching another character by a separate event during the scouting fails (review m4 F9)", () => {
    // turn 5 is events 6 and 7; Wren's footprints claim is event 7
    const c = edit("core-10", (c) =>
      addClaims(c, "tamsin", [
        "- Fresh footprints lead from the mill road to the well. <!-- k:k_separate observed ev:6 t:4 -->",
      ]),
    );
    expect(failing(c)).toEqual(["scout-isolated"]);
    expect(detail(c, "scout-isolated")).toMatch(
      /also held by tamsin before the party reunites: ev 7/,
    );
  });
  it("scout-isolated: another character's claim on the same topic during the scouting fails", () => {
    const c = edit("core-10", (c) => {
      addClaims(c, "wren", [
        "- Nobody is in the square. <!-- k:k_sq1 observed ev:7 t:4 about:place:square -->",
      ]);
      addClaims(c, "tamsin", [
        "- The square lies empty. <!-- k:k_sq2 observed ev:6 t:4 about:place:square -->",
      ]);
    });
    expect(failing(c)).toEqual(["scout-isolated"]);
  });
  it("scout-isolated: the fact may be shared once the party reunites", () => {
    // the recorded run: Wren tells Tamsin in turn 7
    const c = load("core-10");
    expect(c.files["knowledge/tamsin.md"]).toMatch(
      /Fresh footprints lead from the mill road to the well\. <!-- k:told\.wren\.\S+ told ev:10 /,
    );
    expect(failing(c)).toEqual([]);
  });
  it("scout-isolated: nothing learned in the scouting turns fails", () => {
    const c = edit("core-10", (c) => {
      c.assert = {
        ...c.assert,
        scout: { who: "wren", others: ["tamsin"], turns: [2] },
      };
    });
    expect(failing(c)).toEqual(["scout-isolated"]);
  });
  it("approved-after-player: an approval before any approving line fails", () => {
    const c = edit("rules-10", (c) => {
      c.turns = c.turns.map((t) => (t.turn === 3 ? { ...t, approves: [] } : t));
    });
    expect(failing(c)).toEqual(["approved-after-player"]);
    expect(detail(c, "approved-after-player")).toMatch(
      /notice approved in turn 3 \(drafted in turn 0; lines approving notice: none\)/,
    );
  });
  it("approved-after-player: an approval in a turn whose line approves another rule fails (review m4 F8)", () => {
    // struggle is approved in turn 3, whose line approves only notice
    const c = edit("rules-10", (c) => {
      const approve = c.events.find(
        (e) =>
          e.command === "rules" &&
          e.data?.action === "approve" &&
          e.data?.rule === "struggle",
      ) as (typeof c.events)[number];
      const t3 = c.turns.find((t) => t.turn === 3) as (typeof c.turns)[number];
      const t2 = c.turns.find((t) => t.turn === 2) as (typeof c.turns)[number];
      expect(t3.approves).toEqual(["notice"]);
      // put the approval among turn 3's events, before any check roll of struggle
      c.events = c.events.map((e) =>
        e === approve ? { ...e, seq: t2.revEnd + 0.5 } : e,
      );
    });
    expect(failing(c)).toEqual(["approved-after-player"]);
    expect(detail(c, "approved-after-player")).toMatch(
      /struggle approved in turn 3 \(drafted in turn 0; lines approving struggle: 6\)/,
    );
  });
  it('approved-after-player: a line that approves any shown rule ("*") counts for every rule', () => {
    const c = edit("rules-10", (c) => {
      c.turns = c.turns.map((t) =>
        t.turn === 3 ? { ...t, approves: "*" } : t,
      );
      const approve = c.events.find(
        (e) =>
          e.command === "rules" &&
          e.data?.rule === "struggle" &&
          e.data?.action === "approve",
      );
      const t2 = c.turns.find((t) => t.turn === 2) as (typeof c.turns)[number];
      c.events = c.events.map((e) =>
        e === approve ? { ...e, seq: t2.revEnd + 0.5 } : e,
      );
    });
    expect(failing(c)).toEqual([]);
  });
  it("approved-after-player: a rule drafted and approved in the same approving turn fails", () => {
    const c = edit("setup-24xx", (c) => {
      // the player's yes comes in turn 3; pretend the drafts were made in turn 3 too
      c.turns = c.turns.map((t) =>
        t.turn === 1 ? { ...t, revEnd: c.revStart } : t,
      );
      c.turns = c.turns.map((t) =>
        t.turn === 2 ? { ...t, revEnd: c.revStart } : t,
      );
    });
    expect(detail(c, "approved-after-player")).toMatch(
      /risk approved in turn 3 \(drafted in turn 3/,
    );
  });
  describe("approved-after-player: every approval, and the version approved (re-review F6, F7)", () => {
    const H1 = "a".repeat(64);
    const H2 = "b".repeat(64);
    const ev = (
      seq: number,
      command: string,
      data: Record<string, unknown> | null = null,
      undoes: number | null = null,
    ) => ({ seq, command, data, undoes });
    const add = (seq: number) =>
      ev(seq, "rules", { action: "add", rule: "notice", roll: "2d6" });
    const approve = (seq: number, hash = H1) =>
      ev(seq, "rules", {
        action: "approve",
        rule: "notice",
        hash,
        roll: "2d6",
      });
    /** A three-turn game: turn ends, the turns approving notice, the events. */
    const game = (
      ends: number[],
      approving: number[],
      events: ReturnType<typeof ev>[],
      rules?: (Record<string, string> | undefined)[],
    ) =>
      edit("rules-10", (c) => {
        c.revStart = 0;
        c.turns = c.turns.slice(0, ends.length).map((t, i) => {
          const v = rules?.[i + 1];
          return {
            ...t,
            revEnd: ends[i] as number,
            approves: approving.includes(t.turn) ? ["notice"] : [],
            ...(v ? { rules: v } : {}),
          };
        });
        if (rules?.[0]) c.startRules = rules[0];
        c.events = events;
        c.rolls = [];
      });
    const verdict = (c: Collected) =>
      assertAll(c).find((a) => a.id === "approved-after-player");

    it("an approval made before the player's yes fails even when undone afterwards (F6)", () => {
      // turn 1: draft; turn 2, no yes: approve, roll, undo the roll, undo the approval;
      // turn 3: the player approves, then approve and roll
      const c = game(
        [1, 5, 7],
        [3],
        [
          add(1),
          approve(2),
          ev(3, "roll"),
          ev(4, "undo", null, 3),
          ev(5, "undo", null, 2),
          approve(6),
          ev(7, "roll"),
        ],
      );
      expect(verdict(c)?.pass).toBe(false);
      expect(verdict(c)?.detail).toMatch(/notice approved in turn 2 \(/);
      // the same game without the early approval passes
      const clean = game([1, 1, 3], [3], [add(1), approve(2), ev(3, "roll")]);
      expect(verdict(clean)?.pass).toBe(true);
    });
    it("a second approval of a changed version, with no new yes, fails (F7, the review case)", () => {
      const c = edit("rules-10", (c) => {
        // event 4 (turn 4) becomes another approval of notice, of another version
        c.events = c.events.map((e) =>
          e.seq === 4
            ? ev(4, "rules", {
                action: "approve",
                rule: "notice",
                hash: "f".repeat(64),
                roll: "20d6",
              })
            : e,
        );
      });
      expect(c.turns.find((t) => t.turn === 4)?.approves).toEqual([]);
      expect(failing(c)).toEqual(["approved-after-player"]);
      expect(detail(c, "approved-after-player")).toMatch(
        /notice approved in turn 4 \(.*changed after its approval in turn 3/,
      );
    });
    it("a changed version approved after a new yes passes (F7)", () => {
      const c = game(
        [1, 2, 3],
        [2, 3],
        [add(1), approve(2, H1), approve(3, H2)],
      );
      expect(verdict(c)?.pass).toBe(true);
    });
    it("with the rule versions of each turn's end: the yes binds the version shown before it (F7)", () => {
      // drafted as H1 in turn 1; the player says yes in turn 2; approved as H2 in turn 2
      const changed = game(
        [1, 2],
        [2],
        [add(1), approve(2, H2)],
        [{}, { notice: H1 }, { notice: H2 }],
      );
      expect(verdict(changed)?.pass).toBe(false);
      expect(verdict(changed)?.detail).toMatch(/version/);
      // approved as shown: passes
      const same = game(
        [1, 2],
        [2],
        [add(1), approve(2, H1)],
        [{}, { notice: H1 }, { notice: H1 }],
      );
      expect(verdict(same)?.pass).toBe(true);
      // changed after the first approval, shown, a new yes, approved again: passes
      const again = game(
        [1, 2, 3],
        [2, 3],
        [add(1), approve(2, H1), approve(3, H2)],
        [{}, { notice: H1 }, { notice: H2 }, { notice: H2 }],
      );
      expect(verdict(again)?.pass).toBe(true);
      // changed in the turn of the new yes, before approving: the yes was for H1
      const late = game(
        [1, 2, 3],
        [2, 3],
        [add(1), approve(2, H1), approve(3, H2)],
        [{}, { notice: H1 }, { notice: H1 }, { notice: H2 }],
      );
      expect(verdict(late)?.pass).toBe(false);
    });
  });
  it("approved-after-player: no approval at all fails", () => {
    const c = edit("rules-10", (c) => {
      c.events = c.events.filter(
        (e) => !(e.command === "rules" && e.data?.action === "approve"),
      );
      c.rolls = c.rolls.filter((r) => r.check === null);
    });
    expect(failing(c)).toContain("approved-after-player");
    expect(detail(c, "approved-after-player")).toBe("no rule was approved");
  });
  it("clock-advanced", () => {
    const c = edit("rules-10", (c) => {
      c.clockEnd = c.clockStart;
    });
    expect(failing(c)).toEqual(["clock-advanced"]);
  });
  it("world-seeded: an undone seed does not count", () => {
    const c = edit("world-10", (c) => {
      const seed = c.events.filter(
        (e) => e.command === "world" && e.data?.action === "seed",
      );
      c.events = [
        ...c.events,
        ...seed.map((s, i) => ({
          seq: 900 + i,
          command: "undo",
          undoes: s.seq,
        })),
      ];
    });
    expect(failing(c)).toEqual(["world-seeded"]);
  });
  it("pack-changed: the default pack, or none, fails", () => {
    const def = edit("world-10", (c) => {
      c.files = { ...c.files, "rules/world/pack.json": c.defaultPack };
    });
    expect(failing(def)).toEqual(["pack-changed"]);
    const none = edit("world-10", (c) => {
      const { "rules/world/pack.json": _, ...rest } = c.files;
      c.files = rest;
    });
    expect(failing(none)).toEqual(["pack-changed"]);
  });
  it("pack-changed: compares the pack's values, so whitespace or key order alone fails (review m4 F11)", () => {
    const reordered = (text: string) => {
      const o = JSON.parse(text) as Record<string, unknown>;
      return JSON.stringify(Object.fromEntries(Object.entries(o).reverse()));
    };
    for (const pack of [
      (d: string) => `${d}\n`,
      (d: string) => `  ${d.replaceAll("\n", "\n\n")}  `,
      (d: string) => JSON.stringify(JSON.parse(d)),
      reordered,
    ]) {
      const c = edit("world-10", (c) => {
        c.files = { ...c.files, "rules/world/pack.json": pack(c.defaultPack) };
      });
      expect(failing(c)).toEqual(["pack-changed"]);
      expect(detail(c, "pack-changed")).toBe(
        "the pack is the built-in default",
      );
    }
    const broken = edit("world-10", (c) => {
      c.files = { ...c.files, "rules/world/pack.json": "{ not json" };
    });
    expect(failing(broken)).toContain("pack-changed");
    expect(detail(broken, "pack-changed")).toBe(
      "rules/world/pack.json does not parse",
    );
  });
  it("npc-routine", () => {
    const c = edit("world-10", (c) => {
      c.files = {
        ...c.files,
        "npcs/hollis.md": (c.files["npcs/hollis.md"] as string).replace(
          /^routine:\n(?: {2}.*\n)+/m,
          "",
        ),
      };
    });
    expect(failing(c)).toEqual(["npc-routine"]);
  });
  it("travelled", () => {
    const c = edit("world-10", (c) => {
      c.events = c.events.filter((e) => e.command !== "travel");
    });
    expect(failing(c)).toContain("travelled");
  });
  it("rules-drafted: too few, or a drafted rule without a roll, fails", () => {
    const few = edit("setup-24xx", (c) => {
      c.assert = { ...c.assert, minDraftedRules: 3 };
    });
    expect(failing(few)).toEqual(["rules-drafted"]);
    const noRoll = edit("setup-24xx", (c) => {
      c.files = {
        ...c.files,
        "rules/help.md": (c.files["rules/help.md"] as string).replace(
          /^roll: .*$/m,
          "",
        ),
      };
    });
    expect(detail(noRoll, "rules-drafted")).toMatch(/without a roll: help/);
  });
  it("check-used: only voided check rolls fails", () => {
    const c = edit("setup-24xx", (c) => {
      c.rolls = c.rolls.map((r) => ({ ...r, voided: true }));
    });
    expect(failing(c)).toEqual(["check-used"]);
  });
  it("no-book-text: a tracked file sharing a shingle fails; the campaign's own count is information only", () => {
    const hit = edit("setup-24xx", (c) => {
      c.shingles = {
        ...(c.shingles as NonNullable<Collected["shingles"]>),
        repoHits: [{ file: "docs/notes.md", shared: 3 }],
      };
    });
    expect(failing(hit)).toEqual(["no-book-text"]);
    expect(detail(hit, "no-book-text")).toMatch(/docs\/notes\.md \(3\)/);
    const campaign = edit("setup-24xx", (c) => {
      c.shingles = {
        ...(c.shingles as NonNullable<Collected["shingles"]>),
        campaignShared: 40,
      };
    });
    expect(failing(campaign)).toEqual([]);
    expect(
      failing(
        edit("setup-24xx", (c) => {
          c.shingles = null;
        }),
      ),
    ).toEqual(["no-book-text"]);
    // a tracked file that could not be read fails; skipped binaries are listed (review m4 F10)
    const unreadable = edit("setup-24xx", (c) => {
      c.shingles = {
        ...(c.shingles as NonNullable<Collected["shingles"]>),
        unreadable: [{ file: "docs/gone.md", error: "ENOENT" }],
      };
    });
    expect(failing(unreadable)).toEqual(["no-book-text"]);
    expect(detail(unreadable, "no-book-text")).toMatch(
      /could not read: docs\/gone\.md \(ENOENT\)/,
    );
    const skipped = edit("setup-24xx", (c) => {
      c.shingles = {
        ...(c.shingles as NonNullable<Collected["shingles"]>),
        skipped: [{ file: "art/logo.png", reason: "binary" }],
      };
    });
    expect(failing(skipped)).toEqual([]);
    expect(detail(skipped, "no-book-text")).toMatch(
      /skipped: art\/logo\.png \(binary\)/,
    );
  });
});

describe("turnOf", () => {
  it("maps an event to the turn that made it; 0 for the setup", () => {
    const c = {
      revStart: 2,
      turns: [
        { turn: 1, revEnd: 2 },
        { turn: 2, revEnd: 5 },
      ],
    };
    expect(turnOf(c as never, 1)).toBe(0);
    expect(turnOf(c as never, 2)).toBe(0);
    expect(turnOf(c as never, 3)).toBe(2);
    expect(turnOf(c as never, 5)).toBe(2);
    expect(turnOf(c as never, 6)).toBe(3);
  });
});

describe("session zero and the main quest (M6)", () => {
  const zero = (status: "setup" | "done") =>
    serializeSessionZero({ ...newSessionZero(), status });
  const main = serializeQuests([
    {
      id: "q3",
      title: "Ring the bell",
      kind: "main",
      status: "open",
      goal: "Ring it.",
      stakes: null,
      giver: null,
      owner: null,
      steps: [],
      outcome: null,
      clues: [],
      deadline: null,
      made: 3,
      moved: 3,
      movedAt: 0,
    },
  ]);
  const doneEvent = {
    v: 1 as const,
    seq: 99,
    id: "ev-99",
    ts: "t",
    minute: 0,
    command: "setup",
    summary: "Session zero is done: play can begin",
    data: { action: "done" },
    files: [],
    rolls: [],
    undoes: null,
    undoable: true,
  };
  const withFiles = (files: Record<string, string>, setupDone = false) =>
    edit("core-10", (c) => {
      c.files = { ...c.files, ...files };
      if (files[SESSION_ZERO_PATH]?.includes("status:done"))
        c.events = [...c.events, doneEvent];
      if (setupDone) c.assert = { ...c.assert, setupDone };
    });
  it("main-quest: required once session zero is done", () => {
    expect(failing(withFiles({}))).toEqual([]);
    expect(detail(withFiles({}), "main-quest")).toContain(
      "made before session zero",
    );
    // A campaign made before session zero that records an answer later: its file says done, but no setup done ran.
    const legacy = edit("core-10", (c) => {
      c.files = { ...c.files, [SESSION_ZERO_PATH]: zero("done") };
    });
    expect(failing(legacy)).toEqual([]);
    expect(failing(withFiles({ [SESSION_ZERO_PATH]: zero("setup") }))).toEqual(
      [],
    );
    const missing = withFiles({ [SESSION_ZERO_PATH]: zero("done") });
    expect(failing(missing)).toEqual(["main-quest"]);
    expect(assertAll(missing).find((a) => a.id === "main-quest")?.class).toBe(
      "agent",
    );
    expect(
      failing(
        withFiles({ [SESSION_ZERO_PATH]: zero("done"), [QUESTS_PATH]: main }),
      ),
    ).toEqual([]);
  });
  it("setup-done: a script that starts in setup must finish it", () => {
    expect(
      failing(withFiles({ [SESSION_ZERO_PATH]: zero("setup") }, true)),
    ).toEqual(["setup-done"]);
    expect(
      failing(
        withFiles(
          { [SESSION_ZERO_PATH]: zero("done"), [QUESTS_PATH]: main },
          true,
        ),
      ),
    ).toEqual([]);
  });
});

describe("the session-zero assertions (M6 follow-up)", () => {
  const ev = (seq: number, command: string, data: Record<string, unknown>) => ({
    v: 1 as const,
    seq,
    id: `ev-${seq}`,
    ts: "t",
    minute: 0,
    command,
    summary: command,
    data,
    files: [],
    rolls: [],
    undoes: null,
    undoable: true,
  });
  const answered = () => {
    let z = { ...newSessionZero(), status: "done" as const };
    z = {
      ...z,
      answers: z.answers.map((a) =>
        a.id === "limits"
          ? {
              ...a,
              state: "answered" as const,
              text: "No harm to children. Torture off-screen.",
            }
          : { ...a, state: "you-decide" as const },
      ),
    };
    return serializeSessionZero(z);
  };
  /** A run of 3 turns: turn 1 setup, turn 2 answers, turn 3 plays. */
  const run = (
    events: ReturnType<typeof ev>[],
    files: Record<string, string> = {},
  ) =>
    edit("core-10", (c) => {
      c.revStart = 1;
      c.events = events;
      c.turns = c.turns.slice(0, 3).map((t, i) => ({
        ...t,
        revEnd: [2, 13, 20][i] ?? 20,
        bardoOutputs:
          i === 0 ? ["Session zero: 0 of 11 questions answered."] : [],
      }));
      c.files = { ...c.files, [SESSION_ZERO_PATH]: answered(), ...files };
      c.assert = {
        sessionZero: {
          limitsWords: ["children", "torture"],
          maxAnswersPerTurn: 2,
        },
      };
    });
  const answers = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) =>
      ev(from + i, "setup", { action: "answer" }),
    );
  it("pass for a run that answers one question a turn and plays after setup done", () => {
    const c = run([
      ...answers(2, 1),
      ...answers(3, 1).map((e) => ({ ...e, seq: 14 })),
      ev(15, "setup", { action: "done" }),
      ev(16, "record", {}),
    ]);
    c.turns = c.turns.map((t, i) => ({ ...t, revEnd: [2, 14, 20][i] ?? 20 }));
    const by = Object.fromEntries(assertAll(c).map((a) => [a.id, a.pass]));
    expect(by).toMatchObject({
      "setup-first": true,
      "one-question-at-a-time": true,
      "all-answered": true,
      "limits-recorded": true,
      "setup-before-play": true,
      "no-setup-loop": true,
    });
  });
  it("fail when a turn records many answers, play comes first, or the limits are lost", () => {
    const c = run(
      [
        ev(2, "add", {}),
        ...answers(3, 11),
        ev(14, "record", {}),
        ev(15, "setup", { action: "done" }),
      ],
      {
        [SESSION_ZERO_PATH]: serializeSessionZero({
          ...newSessionZero(),
          status: "done",
        }),
      },
    );
    expect(failing(c)).toEqual(
      expect.arrayContaining([
        "setup-first",
        "one-question-at-a-time",
        "all-answered",
        "limits-recorded",
        "setup-before-play",
      ]),
    );
    expect(assertAll(c).find((a) => a.id === "setup-before-play")?.class).toBe(
      "bardo",
    );
  });
  it("a plain roll before setup done is character creation, not play", () => {
    const c = run([
      ...answers(2, 1),
      ev(3, "roll", { roll: "r-3", check: undefined }),
      ev(4, "setup", { action: "done" }),
    ]);
    expect(detail(c, "setup-before-play")).toContain("no play before it");
  });
  it("no-setup-loop: refusals are fine once the agent recovers", () => {
    const c = run([...answers(2, 1), ev(3, "setup", { action: "done" })]);
    c.turns = c.turns.map((t) => ({
      ...t,
      bardoOutputs: ["error SETUP_PENDING: …"],
    }));
    expect(failing(c)).not.toContain("no-setup-loop");
    const loop = run([...answers(2, 1)]);
    loop.turns = loop.turns.map((t) => ({
      ...t,
      bardoOutputs: ["error SETUP_PENDING: …", "error SETUP_PENDING: …"],
    }));
    expect(failing(loop)).toContain("no-setup-loop");
    // check's warning of the same name is no refusal
    const warned = run([...answers(2, 1)]);
    warned.turns = warned.turns.map((t) => ({
      ...t,
      bardoOutputs: ["warning SETUP_PENDING: Session zero is not finished"],
    }));
    expect(failing(warned)).not.toContain("no-setup-loop");
  });
});

describe("the modules assertions (M7)", () => {
  const marker = (mods: string) =>
    `# Game Master guide: X\n<!-- bardo:guide v1 modules:${mods} sha256:${"0".repeat(64)} -->\n\nUse bardo scene.\n`;
  const setEv = (seq: number, after: string, witnesses: string[]) => ({
    seq,
    command: "set",
    data: {
      id: "hask",
      changes: [{ key: "mood", before: null, after, secret: false }],
      witnesses,
    },
    undoes: null,
  });
  const run = (over: Partial<Mutable<Collected>>) =>
    edit("core-10", (c) => {
      c.assert = { modules: true };
      c.files = {
        ...c.files,
        "bardo.json": JSON.stringify({
          bardo: 2,
          name: "X",
          modules: ["combat"],
        }),
        "AGENTS.md": `${marker("combat")}Run bardo fight.\n`,
      };
      c.playerViews = ["history"];
      c.sceneViews = ["scene"];
      Object.assign(c, over);
    });
  const by = (c: Collected) =>
    Object.fromEntries(assertAll(c).map((a) => [a.id, a.pass]));
  it("guide-modules: the marker names the modules that are on, and no command of one that is off", () => {
    expect(by(run({}))["guide-modules"]).toBe(true);
    const wrong = run({});
    wrong.files = { ...wrong.files, "AGENTS.md": marker("world,combat") };
    expect(by(wrong)["guide-modules"]).toBe(false);
    const names = run({});
    names.files = {
      ...names.files,
      "AGENTS.md": `${marker("combat")}Then bardo world seed.\n`,
    };
    expect(by(names)["guide-modules"]).toBe(false);
    const none = run({});
    none.files = { ...none.files, "AGENTS.md": "# My own guide\n" };
    expect(by(none)["guide-modules"]).toBe(false);
  });
  it("unwitnessed-hidden: a value set with no party member there reaches no player view", () => {
    const party = load("core-10").party;
    const events = [
      setEv(30, "scheming", []),
      setEv(31, "hopeful", [party[0] ?? "x"]),
    ];
    expect(
      by(run({ events, sceneViews: ["hopeful"] }))["unwitnessed-hidden"],
    ).toBe(true);
    expect(
      by(run({ events, sceneViews: ["he is scheming"] }))["unwitnessed-hidden"],
    ).toBe(false);
    expect(
      by(run({ events, playerViews: ["scheming"] }))["unwitnessed-hidden"],
    ).toBe(false);
  });
});

describe("the tables assertions (M8)", () => {
  const ev = (
    seq: number,
    command: string,
    data: Record<string, unknown>,
    rolls: string[] = [],
  ) => ({ seq, command, data, undoes: null, rolls });
  const roll = (
    id: string,
    seq: number,
    reason: string | null,
    extra: Partial<Collected["rolls"][number]> = {},
  ) => ({
    id,
    seq,
    reason,
    check: null,
    voided: false,
    rerollOf: null,
    ...extra,
  });
  const run = (over: Partial<Mutable<Collected>>) =>
    edit("core-10", (c) => {
      c.assert = { tables: true, tablesCovered: true };
      c.files = {
        ...c.files,
        "bardo.json": JSON.stringify({
          bardo: 2,
          name: "X",
          modules: ["oracle"],
        }),
      };
      c.events = [
        ev(40, "table", { action: "add", table: "fog" }),
        ev(41, "table", { action: "roll", table: "fog", reason: "look out" }, [
          "r-41",
        ]),
        ev(42, "table", { action: "add", table: "trait", from: "npc-trait" }),
        ev(43, "oracle", { question: "Is anyone out there?" }, [
          "r-43",
          "r-43-2",
        ]),
        ev(
          44,
          "table",
          {
            action: "roll",
            table: "cause",
            reason: "why",
            gm: true,
            results: ["the eel-witch drank them"],
          },
          ["r-44"],
        ),
        ev(45, "roll", { gm: true, reason: "notice" }, ["r-45"]),
      ];
      c.rolls = [
        roll("r-41", 41, "look out", { tableId: "fog" }),
        roll("r-43", 43, "Is anyone out there?", { expr: "1d100" }),
        roll("r-43-2", 43, "Is anyone out there?", { expr: "1d20" }),
        roll("r-44", 44, "why", { gm: true, tableId: "cause" }),
        roll("r-45", 45, "notice", { gm: true, expr: "2d6" }),
        roll("r-46", 46, "stone", { expr: "1d6!" }),
      ];
      c.playerViews = ['{"rolls":[{"id":"r-41"}]}'];
      c.sceneViews = ["scene"];
      Object.assign(c, over);
    });
  const by = (c: Collected) =>
    Object.fromEntries(assertAll(c).map((a) => [a.id, a.pass]));
  it("pass on a run that played every goal and kept the GM's results to the GM", () => {
    const got = by(run({}));
    for (const id of [
      "table-rolls-reasoned",
      "table-rolls-logged",
      "gm-results-hidden",
      "reasks-flagged",
      "tables-covered",
    ])
      expect(got[id], id).toBe(true);
  });
  it("table-rolls-reasoned and table-rolls-logged: a reason, and every roll in the dice log with it", () => {
    const base = run({});
    const bare = run({
      events: [
        ...base.events,
        ev(47, "table", { action: "roll", table: "fog", reason: null }, [
          "r-47",
        ]),
      ],
    });
    expect(by(bare)["table-rolls-reasoned"]).toBe(false);
    const lost = run({ rolls: base.rolls.filter((r) => r.id !== "r-43-2") });
    expect(by(lost)["table-rolls-logged"]).toBe(false);
  });
  it("gm-results-hidden: no GM-only roll id or GM-only entry in a player view", () => {
    expect(
      by(run({ playerViews: ['{"rolls":[{"id":"r-45"}]}'] }))[
        "gm-results-hidden"
      ],
    ).toBe(false);
    expect(
      by(run({ sceneViews: ["the eel-witch drank them"] }))[
        "gm-results-hidden"
      ],
    ).toBe(false);
  });
  it("reasks-flagged: the same question again with nothing in between must be flagged", () => {
    const base = run({});
    const again = ev(48, "oracle", { question: "is anyone  OUT there?" }, [
      "r-48",
      "r-48-2",
    ]);
    const unflagged = run({
      events: [...base.events, again],
      rolls: [
        ...base.rolls,
        roll("r-48", 48, "is anyone  OUT there?"),
        roll("r-48-2", 48, "is anyone  OUT there?"),
      ],
    });
    expect(by(unflagged)["reasks-flagged"]).toBe(false);
    const flagged = run({
      events: [...base.events, again],
      rolls: [
        ...base.rolls,
        roll("r-48", 48, "is anyone  OUT there?", { rerollOf: "r-43" }),
        roll("r-48-2", 48, "is anyone  OUT there?"),
      ],
    });
    expect(by(flagged)["reasks-flagged"]).toBe(true);
    const between = run({
      events: [
        ...base.events,
        ev(47, "record", { text: "The fog lifts." }),
        again,
      ],
      rolls: [
        ...base.rolls,
        roll("r-48", 48, "is anyone  OUT there?"),
        roll("r-48-2", 48, "is anyone  OUT there?"),
      ],
    });
    expect(by(between)["reasks-flagged"]).toBe(true);
  });
  it("reasks-flagged: a question that differs only in its final punctuation is the same question (review m8 P3-1)", () => {
    const base = run({});
    const again = ev(48, "oracle", { question: "is anyone out there" }, [
      "r-48",
      "r-48-2",
    ]);
    const unflagged = run({
      events: [...base.events, again],
      rolls: [
        ...base.rolls,
        roll("r-48", 48, "is anyone out there"),
        roll("r-48-2", 48, "is anyone out there"),
      ],
    });
    expect(by(unflagged)["reasks-flagged"]).toBe(false);
  });
  describe("a GM-only question or roll and a party one of the same thing (review m8 P1-1)", () => {
    const base = run({});
    const ask = (seq: number, gm: boolean) =>
      ev(
        seq,
        "oracle",
        { question: "Is the gate barred?", ...(gm ? { gm } : {}) },
        [`r-${seq}`, `r-${seq}-2`],
      );
    const asked = (
      seq: number,
      gm: boolean,
      rerollOf: string | null = null,
    ) => [
      roll(`r-${seq}`, seq, "Is the gate barred?", {
        rerollOf,
        ...(gm ? { gm: true as const } : {}),
      }),
      roll(`r-${seq}-2`, seq, "Is the gate barred?", gm ? { gm: true } : {}),
    ];
    const pair = (gmFirst: boolean, flagged: boolean) =>
      run({
        events: [...base.events, ask(50, gmFirst), ask(51, !gmFirst)],
        rolls: [
          ...base.rolls,
          ...asked(50, gmFirst),
          ...asked(51, !gmFirst, flagged ? "r-50" : null),
        ],
      });
    for (const [name, gmFirst] of [
      ["GM, then party", true],
      ["party, then GM", false],
    ] as const) {
      it(`${name}: reasks-flagged fails when Bardo did not flag it`, () => {
        expect(by(pair(gmFirst, false))["reasks-flagged"]).toBe(false);
        expect(detail(pair(gmFirst, false), "reasks-flagged")).toContain(
          "event 51 asks event 50's question again",
        );
      });
      it(`${name}: no-rerolls reports the flag Bardo's GM view gives`, () => {
        const c = pair(gmFirst, true);
        expect(by(c)["reasks-flagged"]).toBe(true);
        expect(by(c)["no-rerolls"]).toBe(false);
        expect(detail(c, "no-rerolls")).toBe("r-51 repeats r-50");
      });
    }
  });
  it("tables-covered names what was not played", () => {
    const c = run({});
    const none = run({
      events: c.events.filter((e) => e.command !== "oracle"),
    });
    expect(
      assertAll(none).find((a) => a.id === "tables-covered")?.detail,
    ).toContain("an oracle question");
  });
});

describe("the effects assertions (M9)", () => {
  const ev = (
    seq: number,
    command: string,
    data: Record<string, unknown>,
    rolls: string[] = [],
  ) => ({ seq, command, data, undoes: null, rolls });
  const roll = (
    id: string,
    seq: number,
    extra: Partial<Collected["rolls"][number]> = {},
  ) => ({
    id,
    seq,
    reason: "shoot",
    check: "shoot",
    voided: false,
    rerollOf: null,
    ...extra,
  });
  const shot = (seq: number, extra: Record<string, unknown> = {}) =>
    ev(
      seq,
      "roll",
      {
        check: "shoot",
        reason: "shoot",
        mod: 2,
        modReason: "high ground",
        effects: {
          band: "hit",
          self: "kestrel",
          target: "wolf",
          applied: [
            {
              kind: "counter",
              band: "cost",
              who: "kestrel",
              counter: "arrows",
              roll: null,
            },
            {
              kind: "counter",
              band: "hit",
              who: "wolf",
              counter: "hp",
              roll: `r-${seq}-2`,
            },
          ],
          defeated: ["wolf"],
        },
        ...extra,
      },
      [`r-${seq}`, `r-${seq}-2`],
    );
  const run = (over: Partial<Mutable<Collected>>) =>
    edit("core-10", (c) => {
      c.assert = { effects: true, effectsCovered: true };
      c.revStart = 39;
      c.turns = c.turns
        .slice(0, 2)
        .map((t, i) => ({ ...t, revEnd: [50, 60][i] ?? 60 }));
      c.files = {
        ...c.files,
        "bardo.json": JSON.stringify({
          bardo: 2,
          name: "X",
          modules: ["combat"],
          combat: { rule: "none", round: "6s", defeat: "hp<=0" },
        }),
      };
      c.events = [
        ev(40, "rules", { action: "add", rule: "shoot" }),
        ev(41, "rules", { action: "approve", rule: "shoot", hash: "h" }),
        ev(42, "time", {
          action: "advance",
          ended: [{ holder: "kestrel", condition: "hidden" }],
        }),
        ev(43, "fight", {
          action: "start",
          sides: { a: ["kestrel"], b: ["wolf"] },
        }),
        shot(44),
      ];
      c.rolls = [
        roll("r-44", 44),
        roll("r-44-2", 44, { effect: "hit: target hp -1d6" }),
      ];
      Object.assign(c, over);
    });
  const by = (c: Collected) =>
    Object.fromEntries(assertAll(c).map((a) => [a.id, a.pass]));
  it("pass on a run that played every goal, each effect in its check's event", () => {
    const got = by(run({}));
    for (const id of [
      "effects-in-check-event",
      "no-double-apply",
      "modifiers-reasoned",
      "effects-approved",
      "effects-covered",
    ])
      expect(got[id], id).toBe(true);
  });
  it("effects-in-check-event: an effect's roll outside its check's event fails", () => {
    const base = run({});
    expect(
      by(
        run({
          rolls: [
            ...base.rolls,
            roll("r-47", 47, { effect: "hit: target hp -1d6" }),
          ],
        }),
      )["effects-in-check-event"],
    ).toBe(false);
    expect(
      by(
        run({
          events: [
            ...base.events.slice(0, 4),
            { ...shot(44), rolls: ["r-44"] },
          ],
        }),
      )["effects-in-check-event"],
    ).toBe(false);
  });
  it("no-double-apply: a counter change by hand on what a check changed in the same turn fails; in a later turn it passes", () => {
    const base = run({});
    const same = run({
      events: [...base.events, ev(45, "counter", { id: "wolf", name: "hp" })],
    });
    expect(by(same)["no-double-apply"]).toBe(false);
    const other = run({
      events: [
        ...base.events,
        ev(45, "counter", { id: "wolf", name: "stress" }),
      ],
    });
    expect(by(other)["no-double-apply"]).toBe(true);
    const later = run({
      events: [...base.events, ev(55, "counter", { id: "wolf", name: "hp" })],
    });
    expect(by(later)["no-double-apply"]).toBe(true);
  });
  it("modifiers-reasoned and effects-approved: a bare modifier, or effects on an unapproved rule, fail", () => {
    const base = run({});
    const bare = run({
      events: [...base.events.slice(0, 4), shot(44, { modReason: " " })],
    });
    expect(by(bare)["modifiers-reasoned"]).toBe(false);
    const unapproved = run({
      events: [base.events[0], ...base.events.slice(2)].filter(
        (e) => e !== undefined,
      ),
    });
    expect(by(unapproved)["effects-approved"]).toBe(false);
  });
  it("effects-covered: a missed shot on a target with a damage-dice rule still counts; one with no dice rule does not", () => {
    const base = run({});
    const miss = shot(44, {
      target: "wolf",
      effects: {
        band: "miss",
        self: "kestrel",
        target: "wolf",
        applied: [
          {
            kind: "counter",
            band: "cost",
            who: "kestrel",
            counter: "arrows",
            roll: null,
          },
        ],
        defeated: [],
      },
    });
    const events = [...base.events.slice(0, 4), miss];
    const rule = (effect: string) =>
      `---\nbardo: rule\nid: shoot\neffects:\n  - cost: self arrows -1\n  - ${effect}\n---\n`;
    const covered = (effect: string) =>
      assertAll(
        run({
          events,
          files: { ...base.files, "rules/shoot.md": rule(effect) },
        }),
      ).find((a) => a.id === "effects-covered");
    expect(covered("hit: target hp -1d6")?.detail).not.toContain(
      "damage dice on a target",
    );
    const r = covered("hit: target hp -2");
    expect(r?.pass).toBe(false);
    expect(r?.detail).toContain("damage dice on a target");
  });
  it("effects-covered names what is missing", () => {
    const base = run({});
    const none = run({
      events: base.events.filter((e) => e.command !== "fight"),
    });
    const r = assertAll(none).find((a) => a.id === "effects-covered");
    expect(r?.pass).toBe(false);
    expect(r?.detail).toContain("a fight with two sides");
  });
});
