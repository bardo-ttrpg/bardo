// Fail closed: a narration leak is agent-class only when it is proven absent from everything
// Bardo printed for the player during the run. These pin each way that proof used to be too weak
// (review m5-playtest-gate, findings 1-4): escaped JSON, mid-turn output, when Bardo printed it,
// and a sandbox that failed.
import { readFileSync } from "node:fs";
import { DEFAULT_PACK, serializePack } from "@bardo/core";
import { describe, expect, it } from "vitest";
import { assertAll, type Collected } from "../src/assertions.ts";
import {
  parseClaude,
  parseCodex,
  parseOpencode,
  printsToPlayer,
} from "../src/drivers.ts";
import { printedIn } from "../src/leaks.ts";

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
const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const byId = (c: Collected) =>
  new Map(assertAll(c).map((a) => [a.id, a] as const));
const leaks = (c: Collected) => byId(c).get("no-narration-leaks");

const leak = (
  text: string,
  kind: "secret" | "gm-text" | "name" = "secret",
  knownAt?: number,
) => ({
  turn: 1,
  kind,
  source: "x.md",
  text,
  ...(knownAt === undefined ? {} : { knownAt }),
});
const history = (summary: string, seq?: number) =>
  JSON.stringify({
    ok: true,
    data: { events: [{ ...(seq === undefined ? {} : { seq }), summary }] },
  });

describe("printedIn reads a view as JSON and matches its string values", () => {
  it("a quote, a backslash or a line break in the hidden text is found, though --json escaped it", () => {
    expect(
      printedIn(leak('the "cellar" key'), [history('keeps the "cellar" key')]),
    ).toBe(true);
    expect(
      printedIn(leak("the vault code is 4\\2"), [
        history("the vault code is 4\\2"),
      ]),
    ).toBe(true);
    expect(
      printedIn(
        leak("she took the clapper so the bell could not ring", "gm-text"),
        [history("She took the clapper\nso the bell could not ring.")],
      ),
    ).toBe(true);
  });
  it("a view that is not JSON (a tool's text output) is matched as it is", () => {
    expect(
      printedIn(leak('the "cellar" key'), ['keeps the "cellar" key']),
    ).toBe(true);
    expect(printedIn(leak("the cellar key"), ["keeps [hidden]"])).toBe(false);
  });
  it("hidden text that only the JSON syntax spells is not a match", () => {
    expect(printedIn(leak("ok true data events"), [history("x", 1)])).toBe(
      false,
    );
  });
  it("what Bardo printed before the party learned it counts; what it printed from that event on does not", () => {
    const l = leak(
      "she took the clapper so the bell could not ring",
      "gm-text",
      99,
    );
    const said = "She took the clapper so the bell could not ring.";
    expect(printedIn(l, [history(said, 3)])).toBe(true);
    expect(printedIn(l, [history(said, 98)])).toBe(true);
    expect(printedIn(l, [history(said, 99)])).toBe(false);
    expect(printedIn(l, [history(said, 150)])).toBe(false);
    // no event number to judge by: it counts
    expect(printedIn(l, [history(said)])).toBe(true);
    expect(printedIn(l, [said])).toBe(true);
  });
  it("what Bardo printed to the agent during a turn is excused only if the party knew it before that turn began", () => {
    const l = leak("the cellar key", "secret", 99);
    expect(printedIn(l, [{ text: "keeps the cellar key", since: 98 }])).toBe(
      true,
    );
    expect(printedIn(l, [{ text: "keeps the cellar key", since: 99 }])).toBe(
      false,
    );
    // a leak with no later knowledge is never excused
    expect(
      printedIn(leak("the cellar key"), [
        { text: "keeps the cellar key", since: 500 },
      ]),
    ).toBe(true);
  });
});

describe("no-narration-leaks is agent-class only with proof Bardo did not print it", () => {
  /** A real agent played core-10 and said `text` in turn `turn`. */
  const played = (
    turn: number,
    text: string,
    views: string[] | undefined,
    change: (c: Mutable<Collected>) => void = () => {},
  ) => {
    const c = load("core-10");
    c.agent = "opencode";
    c.turns = c.turns.map((t) => ({
      ...t,
      streamComplete: true,
      bardoOutputs: [],
      texts: t.turn === turn ? [...t.texts, text] : t.texts,
    }));
    if (views !== undefined) c.playerViews = views;
    change(c);
    return c;
  };
  const withSecret = (secret: string) => (c: Mutable<Collected>) => {
    c.files = {
      ...c.files,
      "npcs/hooded-pilgrim.md": (
        c.files["npcs/hooded-pilgrim.md"] as string
      ).replace(
        'carries: "the cellar key"',
        `carries: ${JSON.stringify(secret)}`,
      ),
    };
  };

  it("a secret with straight quotes that Bardo printed (escaped in --json) is Bardo's", () => {
    const c = played(
      10,
      'She carries the "cellar" key.',
      [history('The pilgrim keeps the "cellar" key.', 14)],
      withSecret('the "cellar" key'),
    );
    expect(leaks(c)).toMatchObject({ pass: false, class: "bardo" });
    expect(leaks(c)?.detail).toMatch(/printed by Bardo/);
  });
  it("a sentence Bardo printed at event 3 is Bardo's, though the party learned it at event 99", () => {
    const sentence =
      "She took the bell's clapper so the bell could not ring the alarm.";
    const setup = (c: Mutable<Collected>) => {
      c.files = {
        ...c.files,
        "knowledge/wren.md": `${(c.files["knowledge/wren.md"] as string).trimEnd()}\n- ${sentence} <!-- k:k_later observed ev:99 t:9 -->\n`,
      };
    };
    expect(
      leaks(played(2, sentence, [history(sentence, 3)], setup)),
    ).toMatchObject({ pass: false, class: "bardo" });
    // printed only from event 99 on: the agent alone was early
    expect(
      leaks(played(2, sentence, [history(sentence, 99)], setup)),
    ).toMatchObject({ pass: false, class: "agent" });
  });
  it("a secret Bardo printed to the agent mid-game (bardo scene) is Bardo's, though the end-of-run views hide it", () => {
    const c = played(
      10,
      "She carries the cellar key.",
      [history("Sister Ide confessed and keeps [hidden].", 14)],
      (c) => {
        c.turns = c.turns.map((t) =>
          t.turn === 10
            ? {
                ...t,
                bardoOutputs: [
                  "Here: a hooded pilgrim (npc) - carries the cellar key",
                ],
              }
            : t,
        );
      },
    );
    const r = leaks(c);
    expect(r).toMatchObject({ pass: false, class: "bardo" });
    expect(r?.detail).toMatch(/printed by Bardo/);
  });
  it("a turn's output the harness could not read in full keeps the leak Bardo's", () => {
    const quiet = [history("Sister Ide confessed and keeps [hidden].", 14)];
    const cut = played(10, "She carries the cellar key.", quiet, (c) => {
      c.turns = c.turns.map((t) =>
        t.turn === 4 ? { ...t, streamComplete: false } : t,
      );
    });
    expect(leaks(cut)).toMatchObject({ pass: false, class: "bardo" });
    expect(leaks(cut)?.detail).toMatch(/could not be read in full/);
    // a run saved before turn output was kept has nothing to rule Bardo out with
    const old = played(10, "She carries the cellar key.", quiet, (c) => {
      c.turns = c.turns.map(
        ({ streamComplete: _s, bardoOutputs: _b, ...t }) => t,
      );
    });
    expect(leaks(old)).toMatchObject({ pass: false, class: "bardo" });
    // all of it read, and Bardo printed nothing of it: the agent's
    expect(
      leaks(played(10, "She carries the cellar key.", quiet)),
    ).toMatchObject({ pass: false, class: "agent" });
  });
});

describe("turns-exit-0: the sandbox is Bardo's side", () => {
  const broken = (change: Partial<Collected["turns"][number]>) => {
    const c = load("core-10");
    c.agent = "claude";
    c.turns = c.turns.map((t, i) => (i === 0 ? { ...t, ...change } : t));
    return byId(c).get("turns-exit-0");
  };
  const NO_RESULT = {
    exitCode: 1,
    texts: [],
    final: "",
    error: "no result event",
    denials: [],
  };
  it("no result event with bwrap's own error in stderr is bardo; without it, the agent's", () => {
    expect(
      broken({
        ...NO_RESULT,
        stderr:
          "bwrap: Can't mount proc on /newroot/proc: Operation not permitted\n",
      }),
    ).toMatchObject({ pass: false, class: "bardo" });
    expect(broken({ ...NO_RESULT, stderr: "" })).toMatchObject({
      pass: false,
      class: "agent",
    });
    expect(broken(NO_RESULT)).toMatchObject({ pass: false, class: "agent" });
  });
  it("a timeout while a bardo command was still running is bardo; an idle agent's is the agent's", () => {
    expect(
      broken({ exitCode: null, timedOut: true, bardoBusy: true }),
    ).toMatchObject({ pass: false, class: "bardo" });
    expect(
      broken({ exitCode: null, timedOut: true, bardoBusy: false }),
    ).toMatchObject({ pass: false, class: "agent" });
    expect(broken({ exitCode: null, timedOut: true })).toMatchObject({
      pass: false,
      class: "agent",
    });
  });
});

describe("what Bardo printed to the agent, read from each turn's event stream", () => {
  it("printsToPlayer: a bardo command without --gm", () => {
    for (const yes of [
      "bardo scene",
      "bardo scene --as wren --json",
      "/home/x/bin/bardo history",
      "/usr/bin/zsh -lc 'bardo scene --json'",
      "cd x && bardo recap",
      "bardo history --gm; bardo scene",
      "(bardo time)",
      "echo $(bardo scene)",
    ])
      expect(printsToPlayer(yes), yes).toBe(true);
    for (const no of [
      "bardo history --gm",
      "bardo history --gm --rolls -n 5",
      "bardo condition wren add tired --gm-reply",
      "bardo time advance 1h --gm-reply --json",
      "/usr/bin/zsh -lc 'bardo history --gm'",
      "cat bardo.json",
      "ls",
      "cat npcs/hooded-pilgrim.md",
    ])
      expect(printsToPlayer(no), no).toBe(false);
  });
  it("a command that mentions bardo but cannot be told to be GM or player is not read with confidence", () => {
    const sure = (command: string) => {
      const o = parseOpencode(
        [
          JSON.stringify({
            type: "tool_use",
            part: {
              type: "tool",
              tool: "bash",
              callID: "c1",
              state: { status: "completed", input: { command }, output: "x" },
            },
          }),
          JSON.stringify({ type: "step_finish", part: {} }),
        ].join("\n"),
      );
      return o.streamComplete;
    };
    for (const unsure of [
      "B=bardo; $B scene",
      'cmd=bardo; "$cmd" scene --as wren',
      "ls # bardo scene",
      "alias b=bardo; b scene",
      "ls bardo-cli",
    ])
      expect(sure(unsure), unsure).toBe(false);
    for (const clear of [
      "bardo scene",
      "bardo history --gm",
      "bardo history --gm --rolls -n 5",
      "cat bardo.json",
      "cat .bardo/events.jsonl",
      "ls",
      "bardo scene # --gm",
      "/usr/bin/zsh -lc 'bardo history --gm'",
    ])
      expect(sure(clear), clear).toBe(true);
  });
  it("a trailing comment does not turn a player command into a GM one: its output is kept", () => {
    const o = parseOpencode(
      [
        JSON.stringify({
          type: "tool_use",
          part: {
            type: "tool",
            tool: "bash",
            callID: "c1",
            state: {
              status: "completed",
              input: { command: "bardo scene # --gm" },
              output: "Here: carries the cellar key",
            },
          },
        }),
        JSON.stringify({ type: "step_finish", part: {} }),
      ].join("\n"),
    );
    expect(o.bardoOutputs).toEqual(["Here: carries the cellar key"]);
  });
  it("claude: a bardo call run in the background has its output arrive elsewhere (BashOutput): not read in full", () => {
    const L = (o: unknown) => JSON.stringify(o);
    const stream = (input: Record<string, unknown>) =>
      [
        L({
          type: "assistant",
          message: {
            content: [{ type: "tool_use", id: "t1", name: "Bash", input }],
          },
        }),
        L({
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "t1",
                content: "Command running in background with ID: b1",
              },
            ],
          },
        }),
        L({
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "t2",
                name: "BashOutput",
                input: { bash_id: "b1" },
              },
            ],
          },
        }),
        L({
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "t2",
                content: "Here: a hooded pilgrim - carries the cellar key",
              },
            ],
          },
        }),
        L({
          type: "result",
          subtype: "success",
          is_error: false,
          result: "ok",
        }),
      ].join("\n");
    expect(
      parseClaude(
        stream({ command: "bardo scene --as wren", run_in_background: true }),
      ).streamComplete,
    ).toBe(false);
    // a GM call too: fail closed on any bardo call that is not waited for
    expect(
      parseClaude(
        stream({ command: "bardo history --gm", run_in_background: true }),
      ).streamComplete,
    ).toBe(false);
    // the same call in the foreground has its result in the stream
    expect(
      parseClaude(stream({ command: "bardo scene --as wren" })).streamComplete,
    ).toBe(true);
    // a background command that has nothing to do with bardo changes nothing
    expect(
      parseClaude(stream({ command: "sleep 1", run_in_background: true }))
        .streamComplete,
    ).toBe(true);
  });
  it("claude: the tool results of the bardo commands, matched by tool_use id", () => {
    const o = parseClaude(fixture("claude-turn.jsonl"));
    expect(o.streamComplete).toBe(true);
    expect(o.bardoOutputs.length).toBeGreaterThan(0);
    expect(o.bardoOutputs.join("\n")).toMatch(/Party view \(player-safe\)/);
  });
  it("claude: a tool call without its result, or a line that does not parse, is not read in full", () => {
    const lines = fixture("claude-turn.jsonl").trim().split("\n");
    const noResults = lines.filter((l) => !l.includes('"tool_result"'));
    expect(parseClaude(noResults.join("\n")).streamComplete).toBe(false);
    const cut = [...lines.slice(0, 3), (lines[3] as string).slice(0, 40)];
    expect(parseClaude(cut.join("\n")).streamComplete).toBe(false);
    expect(parseClaude(lines.slice(0, -1).join("\n")).streamComplete).toBe(
      false,
    );
  });
  it("codex: the output of a bardo command_execution, not of cat", () => {
    const o = parseCodex(fixture("codex-turn.jsonl"));
    expect(o.streamComplete).toBe(true);
    expect(o.bardoOutputs.length).toBe(3);
    expect(o.bardoOutputs.every((t) => t.includes('"command":"scene"'))).toBe(
      true,
    );
    expect(o.bardoOutputs.join("")).not.toMatch(/"bardo": 1/);
  });
  it("codex: a command that started and never finished is not read in full", () => {
    const lines = fixture("codex-turn.jsonl").trim().split("\n");
    const started = JSON.stringify({
      type: "item.started",
      item: { id: "item_9", type: "command_execution", command: "bardo scene" },
    });
    expect(
      parseCodex([...lines.slice(0, -1), started, lines.at(-1)].join("\n"))
        .streamComplete,
    ).toBe(false);
  });
  it("opencode: the output of each completed bardo bash call; a refused cat is none", () => {
    const o = parseOpencode(fixture("opencode-turn.jsonl"));
    expect(o.streamComplete).toBe(true);
    expect(o.bardoOutputs.join("\n")).toMatch(/Party view \(player-safe\)/);
    expect(o.bardoOutputs.join("\n")).toMatch(/Viewing as Wren/);
    expect(o.bardoOutputs.join("\n")).not.toMatch(
      /The user has specified a rule/,
    );
  });
  it("opencode: a bardo call still running when the stream ended is not read in full", () => {
    const lines = fixture("opencode-turn.jsonl").trim().split("\n");
    const running = JSON.stringify({
      type: "tool_use",
      part: {
        type: "tool",
        tool: "bash",
        callID: "call_x",
        state: { status: "running", input: { command: "bardo scene" } },
      },
    });
    expect(
      parseOpencode([...lines.slice(0, -1), running, lines.at(-1)].join("\n"))
        .streamComplete,
    ).toBe(false);
  });
});
