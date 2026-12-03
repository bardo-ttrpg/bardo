// Regression tests for the M2 review (m2-codex.md F2, F7, F8, F9) and playtest finding 11.
// The process tests run the real bin; every child is awaited or killed by its timeout, so none
// is left behind.
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  bardoBin,
  bardoIn,
  cleanup,
  copyExample,
  ENTRY,
  lines,
  PID_NS,
  spawnBounded,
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
const edit = (dir: string, file: string, from: string, to: string) => {
  const p = join(dir, file);
  const t = readFileSync(p, "utf8");
  if (!t.includes(from)) throw new Error(`${file} lacks ${from}`);
  writeFileSync(p, t.replace(from, to));
};
type Json = {
  ok: boolean;
  data: Record<string, unknown>;
  error?: { code: string; message: string; hint: string | null };
};
const json = async (dir: string, ...args: string[]) =>
  (await bardoIn(dir, ...args, "--json")).json as Json;

/** Approves the notice rule's public hash by hand (status and approved_hash written directly). */
const handApprove = (dir: string) => {
  const p = join(dir, "rules/notice.md");
  const lines = readFileSync(p, "utf8")
    .replace("status: draft", "status: approved")
    .split("\n");
  const end = lines.indexOf("---", 1);
  const hashed = lines
    .filter((l, i) => !(i > 0 && i < end && /^(status|approved_hash):/.test(l)))
    .join("\n");
  const hash = spawnBounded(process.execPath, [
    "-e",
    `process.stdout.write(require("node:crypto").createHash("sha256").update(${JSON.stringify(hashed)}).digest("hex"))`,
  ]).stdout.toString();
  writeFileSync(
    p,
    lines
      .join("\n")
      .replace("status: approved", `status: approved\napproved_hash: ${hash}`),
  );
};

describe("a waiting roll rechecks approval under the lock (review m2 F2)", () => {
  it(
    "refuses CHECK_CHANGED when an undo of the approval commits while the roll waits",
    async () => {
      // Two copies take the same steps: hand-written approval metadata, then a real approval
      // that leaves the rule's bytes as they are. The twin's undo of that approval is the
      // event the waiting roll must see.
      const dir = campaign();
      const twin = campaign();
      for (const d of [dir, twin]) {
        handApprove(d); // adopted by the first event, as a copied campaign is
        expect(bardoBin(d, ["rules", "approve", "notice", "--json"]).code).toBe(
          0,
        );
      }
      expect(bardoBin(twin, ["undo", "--json"]).code).toBe(0);
      const undoLine = readFileSync(join(twin, ".bardo/events.jsonl"), "utf8")
        .trim()
        .split("\n")
        .pop() as string;
      expect(JSON.parse(undoLine).command).toBe("undo");
      // Hold the lock as a live process (this one), start the roll, let it load its inputs and
      // wait for the lock, commit the undo, then let the roll go.
      const lock = join(dir, ".bardo/lock");
      writeFileSync(
        lock,
        JSON.stringify({
          pid: process.pid,
          host: hostname(),
          ns: PID_NS,
          ts: Date.now(),
          token: "test",
        }),
      );
      const child = spawn(
        process.execPath,
        [
          ENTRY,
          "--campaign",
          dir,
          "roll",
          "--check",
          "notice",
          "--who",
          "wren",
          "--json",
        ],
        {
          env: {
            ...process.env,
            BARDO_TESTING: "1",
            BARDO_LOCK_WAIT_MS: "20000",
          },
        },
      );
      let out = "";
      child.stdout.on("data", (d) => {
        out += d;
      });
      const done = new Promise<number>((resolve) =>
        child.on("close", (code) => resolve(code ?? -1)),
      );
      try {
        await new Promise((r) => setTimeout(r, 1500));
        appendFileSync(join(dir, ".bardo/events.jsonl"), `${undoLine}\n`);
        rmSync(lock);
        const code = await done;
        expect(JSON.parse(out.trim()).error?.code, out).toBe("CHECK_CHANGED");
        expect(code).toBe(2);
        expect(
          lines(join(dir, ".bardo/events.jsonl"))
            .map((e) => e.command)
            .slice(-2),
        ).toEqual(["rules", "undo"]);
      } finally {
        if (child.exitCode === null) child.kill("SIGKILL");
        await done;
      }
    },
    30_000 * SLOW,
  );
});

describe("each mover arrives on their own leg's time (review m2 F7)", () => {
  it("a mover on a short leg witnesses what happens after they arrive", async () => {
    const dir = campaign();
    edit(
      dir,
      "places/lantern-inn.md",
      "  - square: 4",
      "  - square: 4\n  - old-mill: 4",
    );
    edit(dir, "characters/tamsin.md", "at: lantern-inn", "at: square");
    expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
    expect(
      (
        await json(
          dir,
          "time",
          "schedule",
          "The mill bell rings.",
          "--in",
          "8m",
          "--at",
          "old-mill",
        )
      ).ok,
    ).toBe(true);
    const m = await json(dir, "move", "wren", "tamsin", "--to", "old-mill");
    expect(m.data.minutes).toBe(16);
    const fired = m.data.fired as { witnesses: { id?: string }[] }[];
    expect(fired).toHaveLength(1);
    expect(fired[0]?.witnesses.map((w) => w.id)).toEqual(["wren"]);
    // the fire, which only Wren saw; both see the public consequence scheduled
    const h = await bardoIn(dir, "history", "--as", "wren");
    expect(h.stdout).toMatch(/\bc1: The mill bell rings/);
    const t = (await bardoIn(dir, "history", "--as", "tamsin")).stdout;
    expect(t).not.toMatch(/\bc1: The mill bell rings/);
    expect(t).toMatch(/Scheduled c1 for .*: The mill bell rings/);
  });
});

describe("travel finds a route within the leg cap (review m2 F8)", () => {
  it("takes the 3-leg route when a cheaper one has 13 legs", async () => {
    const dir = campaign();
    edit(
      dir,
      "places/lantern-inn.md",
      "  - square: 4",
      "  - square: 4\n  - chain-1: 1\n  - ford: 50",
    );
    for (let n = 1; n <= 12; n++)
      writeFileSync(
        join(dir, `places/chain-${n}.md`),
        `---\nbardo: place\nid: chain-${n}\nname: "Chain ${n}"\nexits:\n  - ${n < 12 ? `chain-${n + 1}` : "ford"}: 1\n---\n\nRoad.\n`,
      );
    expect((await bardoIn(dir, "check", "--accept")).code).toBe(0);
    const t = await json(dir, "travel", "wren", "--to", "ford");
    expect(t.error).toBeUndefined();
    expect(t.data.minutes).toBe(40);
  });
});

describe("a calendar far past year 2,000,000 does not hang (review m2 F9)", () => {
  it(
    "travel answers within the timeout",
    () => {
      const dir = campaign();
      const config = JSON.parse(readFileSync(join(dir, "bardo.json"), "utf8"));
      config.travel.modes.slow = 100;
      writeFileSync(join(dir, "bardo.json"), JSON.stringify(config));
      writeFileSync(
        join(dir, "rules/world/calendar.md"),
        "# Calendar\n<!-- bardo:calendar v1 -->\nhours per day: 1\nstart: 1000000 | 1 | 1\n\n## Months\n- Cycle | 1\n\n## Weekdays\n- Day\n",
      );
      edit(
        dir,
        "places/lantern-inn.md",
        "  - square: 4",
        "  - chain-1: 100000",
      );
      for (let n = 1; n <= 6; n++)
        writeFileSync(
          join(dir, `places/chain-${n}.md`),
          `---\nbardo: place\nid: chain-${n}\nname: "Chain ${n}"\nexits:\n  - ${n < 6 ? `chain-${n + 1}` : "ford"}: 100000\n---\n\nRoad.\n`,
        );
      expect(bardoBin(dir, ["check", "--accept"]).code).toBe(0);
      const r = spawnBounded(
        process.execPath,
        [
          ENTRY,
          "--campaign",
          dir,
          "travel",
          "wren",
          "--to",
          "ford",
          "--by",
          "slow",
          "--json",
        ],
        { killSignal: "SIGKILL" },
        15_000,
      );
      expect(r.signal, "the command hung and was killed").toBeNull();
      const out = JSON.parse(r.stdout.trim());
      expect(out.ok, r.stdout).toBe(true);
      // 7 legs x 100,000 min x 100 = 70,000,000 min of one-hour days, from year 1,000,000
      expect(out.data.clock.text).toMatch(/year 2166666,/);
    },
    30_000 * SLOW,
  );
});

describe("fight end reports only the end and the tally (playtest finding 11)", () => {
  it("prints no round, turn or order once the fight is over", async () => {
    const dir = campaign();
    expect((await bardoIn(dir, "fight", "start", "wren", "hollis")).code).toBe(
      0,
    );
    expect((await bardoIn(dir, "fight", "turn")).code).toBe(0);
    const end = await bardoIn(dir, "fight", "end", "--note", "A truce");
    expect(end.code).toBe(0);
    expect(end.stdout).toMatch(
      /^The fight ends after 1 round\(s\), 1 turn\(s\): no checks\./,
    );
    expect(end.stdout).not.toMatch(/Round \d|'s turn|Order:/);
  });
});
