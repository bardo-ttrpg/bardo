// M15 part 2: a campaign at the entity cap. 10,000 entity files (1,000 places in a chain, 5,000
// NPCs, 4,000 things, half of them carried) and 5,000 events are written directly, not made by
// commands. Each command below runs as its own process, as a player's would, so nothing is
// cached between them but the index. The budgets are about three times the times measured on
// the development machine (see private/reports/m15-scale.md); BARDO_PERF=1 prints the times.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_ENTITIES } from "@bardo/core";
import { afterAll, describe, expect, it } from "vitest";
import { budget, skipTiming } from "../../core/test/timing.ts";
import { grown } from "./grown.ts";
import { bardoBinAsync, cleanup, hasBin } from "./helpers.ts";
import { SLOW } from "./slow.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) cleanup(join(d, ".."));
});
const perf = process.env.BARDO_PERF === "1";

describe.skipIf(!hasBin() || skipTiming)("a campaign at the entity cap", () => {
  it(
    "10,000 entities and 5,000 events: scene, brief, move and a commit stay within their budgets",
    async () => {
      const dir = grown(MAX_ENTITIES, 5000);
      dirs.push(dir);
      // the index trusts a file's stamp once it has stood unchanged for 2 s
      await new Promise((r) => setTimeout(r, 2100));
      const timed = async (...args: string[]) => {
        const t0 = performance.now();
        const r = await bardoBinAsync(dir, [...args, "--json"]);
        const ms = performance.now() - t0;
        expect(r.code, `${args.join(" ")}: ${r.stdout}${r.stderr}`).toBe(0);
        return ms;
      };
      // the first commit reads every file and writes the index
      const first = await timed(
        "record",
        "The roads fill",
        "--at",
        "lantern-inn",
      );
      const times = {
        scene: await timed("scene"),
        sceneGm: await timed("scene", "--gm"),
        brief: await timed("brief"),
        move: await timed("move", "wren", "--to", "square"),
        record: await timed("record", "A cart passes", "--at", "square"),
        advance: await timed("time", "advance", "1h"),
        undo: await timed("undo"),
      };
      if (perf)
        process.stderr.write(
          `m15-scale: first commit ${Math.round(first)} ms; ${Object.entries(
            times,
          )
            .map(([k, v]) => `${k} ${Math.round(v)} ms`)
            .join(", ")}\n`,
        );
      expect(readFileSync(join(dir, "npcs/hollis.md"), "utf8")).toMatch(
        /lantern-inn/,
      );
      const BUDGET = {
        scene: 2500,
        sceneGm: 2500,
        brief: 2500,
        move: 4000,
        record: 4000,
        advance: 4000,
        undo: 4000,
      };
      for (const [k, ms] of Object.entries(times))
        expect(ms, k).toBeLessThan(budget(BUDGET[k as keyof typeof BUDGET]));
    },
    300_000 * SLOW,
  );
});

// V8 refuses a spread of more than about 125,000 arguments: Math.max(...seqs) in check.ts made
// bardo check fail with INTERNAL on such a log (#33)
describe.skipIf(!hasBin())("a log past 125,000 events", () => {
  it(
    "bardo check reads it",
    async () => {
      const dir = grown(9, 130_000);
      dirs.push(dir);
      const r = await bardoBinAsync(dir, ["check", "--json"]);
      expect(r.json, r.stdout + r.stderr).toMatchObject({ ok: true });
    },
    120_000 * SLOW,
  );
});
