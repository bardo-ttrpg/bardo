// The third M10 fix review's findings, each pinned. The public schedule behaves exactly as if no
// GM-only consequence existed: GM-only ones have their own fire cap, pending limit and ids. And
// the P3s: the session replies' words, the unmet-name refusal, and search by name alone.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_FIRED_PER_ADVANCE,
  MAX_PENDING,
  PROTOCOL_WORDS,
} from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import { bardoIn, cleanup, copyExample } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});
const example = () => {
  const dir = copyExample();
  made.push(join(dir, ".."));
  return dir;
};
const ok = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args, "--json");
  expect(r.json?.ok, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(true);
  return r.json as unknown as {
    revision: number;
    data: Record<string, unknown>;
    warnings: { code: string; message: string }[];
  };
};
const text = async (dir: string, ...args: string[]) => {
  const r = await bardoIn(dir, ...args);
  expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
  return r.stdout + r.stderr;
};
const norm = (s: string) =>
  s
    .replace(/"revision":\d+/g, '"revision":#')
    .replace(/"ts":"[^"]*"/g, '"ts":"#"')
    .replace(/\bev-\d+/g, "ev-#");
/**
 * `n` consequences put in state.json by hand, as `time schedule` would keep them: since M15 the
 * caps are 100 fired and 1000 pending, too many to schedule one command at a time.
 */
const pendingByHand = (
  dir: string,
  n: number,
  opts: {
    readonly gm: boolean;
    readonly minutes: number;
    readonly text: string;
  },
) => {
  const file = join(dir, ".bardo/state.json");
  mkdirSync(join(dir, ".bardo"), { recursive: true });
  const st = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : { bardo: 1, revision: 0, clock: 0 };
  const schedule = st.schedule ?? { next: 1, pending: [] };
  for (let i = 1; i <= n; i++) {
    const num = opts.gm ? (schedule.nextGm ?? 1) : schedule.next;
    schedule.pending.push({
      id: `${opts.gm ? "g" : "c"}${num}`,
      text: `${opts.text} ${i}`,
      due: st.clock + opts.minutes,
      at: null,
      gm: opts.gm,
      made: st.revision,
    });
    if (opts.gm) schedule.nextGm = num + 1;
    else schedule.next = num + 1;
  }
  writeFileSync(file, JSON.stringify({ ...st, schedule }));
};
const gmSchedule = async (dir: string, n: number, minutes = 1) =>
  pendingByHand(dir, n, { gm: true, minutes, text: "Hidden" });

describe("P1-1: GM-only consequences never change what the party's replies read (no cap since M15)", () => {
  const STEPS: { name: string; args: string[] }[] = [
    { name: "time advance", args: ["time", "advance", "5m"] },
    { name: "move", args: ["move", "tamsin", "--to", "square"] },
    { name: "travel", args: ["travel", "wren", "tamsin", "--to", "old-mill"] },
    { name: "fight turn", args: ["fight", "turn"] },
  ];
  /** A campaign with `open` public and `gm` GM-only consequences due during the step. */
  const twin = async (
    open: number,
    gm: number,
    step: string[],
    json: boolean,
  ) => {
    const dir = example();
    await ok(dir, "fight", "settings", "--round", "10m");
    await ok(dir, "fight", "start", "wren", "hollis", "--order", "wren,hollis");
    await ok(dir, "fight", "turn");
    await gmSchedule(dir, gm);
    pendingByHand(dir, open, { gm: false, minutes: 2, text: "The bell tolls" });
    if (step[0] !== "fight") await ok(dir, "fight", "end");
    const r = await bardoIn(dir, ...step, ...(json ? ["--json"] : []));
    expect(r.code, `${step.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
    return { dir, out: norm(r.stdout + r.stderr) };
  };

  for (const { name, args } of STEPS)
    it(
      `${name}: the party's reply reads as it would with no GM-only consequence due, and the GM's tells of both`,
      async () => {
        for (const json of [false, true])
          for (const open of [1, MAX_FIRED_PER_ADVANCE + 1]) {
            const a = await twin(open, 0, args, json);
            const b = await twin(open, MAX_FIRED_PER_ADVANCE + 1, args, json);
            expect(b.out, `${name} ${open}${json ? " --json" : ""}`).toBe(
              a.out,
            );
            expect(b.out).not.toMatch(/Hidden|GM-only/);
            // the bell tolls in this step in both, as it would without them
            expect(b.out).toContain("The bell tolls 1");
            // since M15 everything due fires in the step: nothing is deferred (review m15 P2-2)
            expect(b.out).not.toContain("CONSEQUENCES_DEFERRED");
            if (open > 1 && json)
              expect(b.out).toContain(
                `The bell tolls ${MAX_FIRED_PER_ADVANCE + 1}`,
              );
          }
        const gm = await twin(
          1,
          MAX_FIRED_PER_ADVANCE + 1,
          [...args, "--gm-reply", "--json"],
          false,
        );
        const fired = [...gm.out.matchAll(/"id":"([cg]\d+)"/g)].map(
          (m) => m[1],
        );
        expect(fired).toContain("g1");
        expect(fired).toContain(`g${MAX_FIRED_PER_ADVANCE + 1}`);
        expect(fired).toContain("c1");
        expect(gm.out).not.toContain("CONSEQUENCES_DEFERRED");
        // many commands on two campaigns: over 5 s on a loaded machine
      },
      30_000 * SLOW,
    );

  it("with only GM-only consequences due, the party hears of nothing deferred", async () => {
    const run = async (gm: number) => {
      const dir = example();
      await gmSchedule(dir, gm);
      return norm(
        JSON.stringify((await ok(dir, "time", "advance", "5m")).warnings),
      );
    };
    expect(await run(MAX_FIRED_PER_ADVANCE + 1)).toBe(await run(0));
    expect(await run(MAX_FIRED_PER_ADVANCE + 1)).toBe("[]");
  });
});

describe("P2-1: GM-only consequences have their own ids", () => {
  const run = async (gm: boolean) => {
    const dir = example();
    if (gm)
      await ok(
        dir,
        "time",
        "schedule",
        "Smugglers raid the cellar",
        "--in",
        "3d",
        "--gm",
      );
    const out = [
      await text(dir, "time", "schedule", "The bell tolls", "--in", "2h"),
      await text(dir, "time", "schedule", "--list"),
      await text(dir, "time", "advance", "3h"),
      (await text(dir, "history", "-n", "1")).replace(/^\d+ /, "# "),
      norm(await text(dir, "brief", "--long")),
    ];
    return { dir, out: out.join("\n") };
  };

  it("a public consequence's id reads alike whether a GM-only one was scheduled or not", async () => {
    const a = await run(false);
    const b = await run(true);
    expect(norm(b.out)).toBe(norm(a.out));
    expect(a.out).toContain("Scheduled c1 in 2h");
    expect(a.out).toContain("Fired c1 at");
    // the GM-only one is g1, and --cancel --gm takes it (review m10-fixes-3 P3-3)
    expect(await text(b.dir, "time", "schedule", "--list", "--gm")).toContain(
      "g1 in",
    );
    expect(
      await text(b.dir, "time", "schedule", "--cancel", "g1", "--gm"),
    ).toContain("Cancelled g1.");
  });

  it("a campaign made before keeps its mixed c ids, and new ones follow the rule", async () => {
    const dir = example();
    await ok(dir, "time", "schedule", "Old hidden", "--in", "3d");
    await ok(dir, "time", "schedule", "Old public", "--in", "3d");
    // as an older Bardo wrote it: one counter for both, c1 GM-only
    const file = join(dir, ".bardo/state.json");
    const st = JSON.parse(readFileSync(file, "utf8"));
    st.schedule.pending[0].gm = true;
    writeFileSync(file, `${JSON.stringify(st, null, 2)}\n`);
    expect(await text(dir, "check")).toContain("0 error(s)");
    expect(
      (await ok(dir, "time", "schedule", "New", "--in", "1d")).data.id,
    ).toBe("c3");
    expect(
      (await ok(dir, "time", "schedule", "New hidden", "--in", "1d", "--gm"))
        .data.id,
    ).toBe("g1");
    const gm = await text(dir, "time", "schedule", "--list", "--gm");
    expect(gm).toMatch(/c1 in .*\[GM only\]: Old hidden/);
    expect(gm).toMatch(/c2 in .*: Old public/);
    const party = await text(dir, "time", "schedule", "--list");
    expect(party).not.toContain("Old hidden");
    expect(party).not.toContain("New hidden");
    expect(
      await text(dir, "time", "schedule", "--cancel", "c1", "--gm"),
    ).toContain("Cancelled c1.");
  });

  it("a secret quest's deadline is GM-only, so it takes a g id", async () => {
    const dir = example();
    const q = await ok(
      dir,
      "quest",
      "add",
      "Flood the tunnel",
      "--kind",
      "secret",
      "--goal",
      "Hollis floods it.",
    );
    const id = String(q.data.questId ?? q.data.id);
    const d = await ok(
      dir,
      "quest",
      "deadline",
      id,
      "--in",
      "2d",
      "It floods.",
    );
    expect(d.data.questDeadline).toBe("g1");
    expect(await text(dir, "check", "--gm")).toContain("0 error(s)");
    await ok(dir, "quest", "deadline", id, "--in", "3d", "It floods later.");
    expect(await text(dir, "time", "schedule", "--list", "--gm")).toMatch(
      /^g2 in /m,
    );
  });
});

describe("P3-1: TOO_MANY_PENDING counts each schedule on its own", () => {
  it("a full GM-only schedule leaves the public one open, and its refusal counts only its own", async () => {
    const dir = example();
    await gmSchedule(dir, MAX_PENDING, 3 * 1440);
    expect(await text(dir, "time", "schedule", "--list")).toBe(
      "Nothing is scheduled.\n",
    );
    const r = await bardoIn(
      dir,
      "time",
      "schedule",
      "Hidden more",
      "--in",
      "3d",
      "--gm",
    );
    expect(r.stderr).toContain(
      `${MAX_PENDING} GM-only consequences are already pending (at most ${MAX_PENDING} GM-only).`,
    );
    pendingByHand(dir, MAX_PENDING - 1, {
      gm: false,
      minutes: 120,
      text: "Bell",
    });
    await ok(dir, "time", "schedule", "Bell last", "--in", "2h");
    const more = await bardoIn(
      dir,
      "time",
      "schedule",
      "Bell more",
      "--in",
      "2h",
    );
    expect(more.stderr).toContain(
      `TOO_MANY_PENDING: ${MAX_PENDING} consequences are already pending (at most ${MAX_PENDING}).`,
    );
  });
});

describe("P3-6: the guide says when to look for a GM-only fire mid-session", () => {
  it("adds --gm-reply to every clock-moving command while a GM-only consequence is pending, fight turn's row included", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "While a GM-only consequence is pending (`bardo time schedule --list --gm` lists them), add `--gm-reply` to every `time advance`, `move`, `travel` and `fight turn`",
    );
    expect(guide).toContain(
      "`turn [--note] [--gm-reply]\\|join [--side] [--reason] [--force --reason]\\|leave\\|end [--note]`",
    );
    expect(guide).toContain("their ids are `g1`, `g2`");
    expect(guide).toContain(
      "At most 1000 public and 1000 GM-only ones can be pending. Everything due fires in the same advance, in time order",
    );
  });
});

describe("P3-2: the session commands' replies print only reserved words", () => {
  /** The words of a reply that are neither the agent's own text nor reserved. */
  const loose = (reply: string, own: readonly string[]) =>
    (reply.toLowerCase().match(/[a-z]+/g) ?? []).filter(
      (w) => !own.includes(w) && !PROTOCOL_WORDS.has(w),
    );

  it("start, draft and end word their replies with reserved words, so a secret begins, ends or recap shows nowhere", async () => {
    const dir = example();
    for (const [n, value] of ["begins", "ends", "recap"].entries())
      await ok(
        dir,
        "add",
        "npc",
        `Person ${n}`,
        "--at",
        "lantern-inn",
        "--text",
        "A face in the crowd.",
        "--secret",
        `word=${value}`,
      );
    const before = await text(dir, "session", "draft");
    const start = await text(dir, "session", "start", "--title", "Xqz");
    const draft = await text(dir, "session", "draft");
    const end = await text(
      dir,
      "session",
      "end",
      "--recap",
      "Xqz.",
      "--gm-recap",
      "Xqz.",
    );
    const bare =
      (await text(dir, "session", "start")) +
      (await text(dir, "session", "end", "--recap", "Xqz."));
    // the refusal names its flag, and nothing else a secret could match
    await ok(dir, "session", "start");
    const refused = await bardoIn(dir, "session", "end");
    expect(refused.code).toBe(1);
    expect(
      (refused.stdout + refused.stderr).replace(/--\[hidden\](-file)?/g, ""),
    ).not.toContain("[hidden]");
    for (const reply of [
      before.split("\n")[0] ?? "",
      start,
      draft.split("\n")[0] ?? "",
      end,
      bare,
    ]) {
      expect(reply).not.toContain("[hidden]");
      expect(reply).not.toMatch(/\b(begins|ends|recap)\b/i);
      expect(loose(reply, ["xqz"]), reply).toEqual([]);
    }
    expect(start).toBe(
      "Session 1 start: Xqz. End it with session draft and session end.\n",
    );
    expect(draft.split("\n")[0]).toBe(
      "Session 1 draft (party view): events after event 4.",
    );
    expect(before.split("\n")[0]).toMatch(
      /^No session is running\. Draft \(party view\): events after event 0\.$/,
    );
    expect(end).toBe("Session 1 end: Xqz.\n(GM text kept: brief --gm.)\n");
  });
});

describe("P3-3: a recap that names an unmet entity says so, and how to fix it", () => {
  const recap =
    "Hollis told them about the old mill, and they plan to go there tomorrow.";
  it("names someone or somewhere the party has not met, and suggests leaving it out or recording it", async () => {
    const dir = example();
    await ok(dir, "session", "start");
    const r = await bardoIn(dir, "session", "end", "--recap", recap, "--json");
    const e = r.json?.error as { code: string; message: string; hint: string };
    expect(e.code).toBe("RECAP_LEAK");
    expect(e.message).toContain(
      "it names someone or somewhere the party has not met: “the old mill”",
    );
    expect(e.message).not.toContain("what only the GM knows");
    expect(e.hint).toContain("leave it out");
    expect(e.hint).toContain('bardo record "<who told them of it>"');
    // the fix it suggests works
    await ok(
      dir,
      "record",
      "Hollis says strange lights were seen at the old mill.",
    );
    await ok(dir, "session", "end", "--recap", recap);
  });
});

describe("P3-5: party search shows a place known only from a telling as scene does", () => {
  const hits = async (dir: string, words: string) =>
    (
      (await ok(dir, "search", words)).data.searchHits as {
        kind: string;
        hitTitle: string;
        hitSnippet: string;
      }[]
    ).filter((h) => h.kind === "entity");

  it("finds it by name alone until a viewer has been there", async () => {
    const dir = example();
    await ok(
      dir,
      "learn",
      "hollis",
      "The mill stands empty.",
      "--believes",
      "old-mill:occupied=no",
    );
    await ok(dir, "tell", "hollis", "wren", "--about", "old-mill");
    expect(await hits(dir, "brook")).toEqual([]);
    const byName = await hits(dir, "old mill");
    expect(byName.map((h) => h.hitTitle)).toEqual(["The Old Mill"]);
    expect(byName[0]?.hitSnippet ?? "").not.toMatch(/crooked|brook|wheel/i);
    expect(await text(dir, "scene", "--as", "wren")).not.toMatch(/crooked/i);
    await ok(dir, "travel", "wren", "tamsin", "--to", "old-mill");
    expect((await hits(dir, "brook")).map((h) => h.hitTitle)).toEqual([
      "The Old Mill",
    ]);
  });
});

describe("learn --condition reveals a timed condition with its time left (held-property seed 1447519616)", () => {
  /** The example with a check that always dazes its target for 10 minutes. */
  const dazing = async () => {
    const dir = example();
    await ok(dir, "set", "hollis", "pow=20");
    await ok(
      dir,
      "rules",
      "add",
      "daze",
      "--roll",
      "1d6+POW",
      "--band",
      "21+:hit",
      "--band=-20:miss",
      "--effect",
      "hit: target gains dazed for 10m",
    );
    await ok(dir, "rules", "approve", "daze");
    return dir;
  };
  const gmDaze = (dir: string) =>
    ok(
      dir,
      "roll",
      "--gm",
      "--check",
      "daze",
      "--who",
      "hollis",
      "--target",
      "wren",
      "--reason",
      "trap",
    );
  const dazedIn = async (dir: string, ...view: string[]) =>
    /Wren \[wren\] \(character\) \[[^\]]*dazed/.test(
      await text(dir, "scene", ...view),
    );

  it("the learner's belief ends when the time they were told runs out", async () => {
    const dir = await dazing();
    await gmDaze(dir);
    await ok(dir, "learn", "wren", "told of wren", "--condition", "wren:dazed");
    expect(await dazedIn(dir)).toBe(true);
    const t = await text(dir, "time", "advance", "15m");
    expect(t).toContain("Wren is no longer dazed (its time ran out).");
    expect(await dazedIn(dir)).toBe(false);
    expect(await dazedIn(dir, "--as", "wren")).toBe(false);
    // a --gm change after it is the GM's again
    await gmDaze(dir);
    expect(await dazedIn(dir)).toBe(false);
    expect(await dazedIn(dir, "--gm")).toBe(true);
  });

  it("ends on the time told, whatever a later --gm change does to the truth", async () => {
    const run = async (again: boolean) => {
      const dir = await dazing();
      await gmDaze(dir);
      await ok(
        dir,
        "learn",
        "wren",
        "told of wren",
        "--condition",
        "wren:dazed",
      );
      await ok(dir, "time", "advance", "5m");
      if (again) await gmDaze(dir);
      const out = [
        norm(await text(dir, "time", "advance", "6m")),
        await text(dir, "scene"),
        await text(dir, "scene", "--as", "wren"),
      ];
      return { dir, out: out.join("\n") };
    };
    const a = await run(false);
    const b = await run(true);
    expect(b.out).toBe(a.out);
    expect(await dazedIn(a.dir)).toBe(false);
    // the truth still has it in the second
    expect(await dazedIn(b.dir, "--gm")).toBe(true);
  });

  it("a change the learner witnesses replaces the time they were told", async () => {
    const dir = await dazing();
    await gmDaze(dir);
    await ok(dir, "learn", "wren", "told of wren", "--condition", "wren:dazed");
    await ok(dir, "condition", "wren", "add", "dazed", "--for", "30m");
    await ok(dir, "time", "advance", "15m");
    expect(await dazedIn(dir)).toBe(true);
    await ok(dir, "time", "advance", "20m");
    expect(await dazedIn(dir)).toBe(false);
  });

  it("undo of the learn takes the told time back", async () => {
    const dir = await dazing();
    await gmDaze(dir);
    await ok(dir, "learn", "wren", "told of wren", "--condition", "wren:dazed");
    await ok(dir, "undo");
    const st = JSON.parse(readFileSync(join(dir, ".bardo/state.json"), "utf8"));
    expect(st.told).toBeUndefined();
  });
});

describe("the guide says learn --condition carries the time left", () => {
  it("names the told time's end as one that ends the learner's belief", async () => {
    const guide = await text(example(), "guide", "--all");
    expect(guide).toContain(
      "which teaches whether the holder has it now, and, when it ends by itself, how long it has left, which their views then show.",
    );
    expect(guide).toContain(
      "or the end of the time they were told, which they see come whatever a later `--gm` change does to it.",
    );
  });
});
