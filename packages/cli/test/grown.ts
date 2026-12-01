// A campaign grown at scale by writing its files directly (m15-scale.test.ts).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { copyExample } from "./helpers.ts";

/** The example campaign grown to `entities` entity files and `events` events. */
export const grown = (entities: number, events: number) => {
  const dir = copyExample();
  const write = (rel: string, text: string) =>
    writeFileSync(join(dir, rel), text);
  const extra = entities - 9;
  const places = Math.floor(extra / 10);
  const npcs = Math.floor(extra / 2);
  const things = extra - places - npcs;
  for (let i = 0; i < places; i++)
    write(
      `places/p${i}.md`,
      `---\nbardo: place\nid: p${i}\nname: "Place ${i}"\nexits:\n  - ${i === 0 ? "ford" : `p${i - 1}`}: 5\n${i + 1 < places ? `  - p${i + 1}: 5\n` : ""}---\n\nA lane between hedges.\n`,
    );
  for (let i = 0; i < npcs; i++)
    write(
      `npcs/n${i}.md`,
      `---\nbardo: npc\nid: n${i}\nname: "Walker ${i}"\nat: p${i % places}\nfacts:\n  mood: "calm"\ncounters:\n  hp: 6\n---\n\nSomeone on the road.\n`,
    );
  for (let i = 0; i < things; i++)
    write(
      `things/t${i}.md`,
      `---\nbardo: thing\nid: t${i}\nname: "Bundle ${i}"\nat: ${i % 2 ? `n${i % npcs}` : `p${i % places}`}\n---\n\nA bundle.\n`,
    );
  mkdirSync(join(dir, ".bardo"), { recursive: true });
  const lines: string[] = [];
  for (let s = 1; s <= events; s++)
    lines.push(
      JSON.stringify({
        v: 1,
        seq: s,
        id: `ev-${s}`,
        ts: "2026-11-27T06:00:00.000Z",
        minute: s - 1,
        command: "time",
        summary: "Time passed: 1m",
        data: {
          action: "advance",
          from: s - 1,
          to: s,
          minutes: 1,
          reason: null,
          fired: [],
        },
        files: [],
        rolls: [],
        undoes: null,
        undoable: true,
        sights: {
          of: ["wren", "tamsin"],
          by: {
            ":party": {
              command: "time",
              line: "Time passed: 1m",
              names: [],
              rolls: [],
            },
          },
        },
      }),
    );
  write(".bardo/events.jsonl", `${lines.join("\n")}\n`);
  write(
    ".bardo/state.json",
    JSON.stringify({ bardo: 1, revision: events, clock: events }),
  );
  return dir;
};
