// Re-review m5-sec P2-2: two more patterns were quadratic on a 60 kB line, siblings of the heading
// patterns of review m5-format #4. A rule file's header value with a long run of blanks took 3.7 s
// to parse, and every `rules`, `check` and `roll --check` parses every rule file.
import { describe, expect, it } from "vitest";
import { parseRuleFile } from "../src/rules/rule.ts";
import { budget, fastest, skipTiming } from "./timing.ts";

const SIZE = 60_000;
const LS = String.fromCharCode(0x2028);

const rule = (line: string) =>
  `---\nbardo: rule\nid: notice\nstatus: draft\n${line}\n---\n`;

const adversarial: Record<string, string> = {
  "blanks, then a value (the reviewer's line)": `roll: 2d6${" ".repeat(SIZE)}x`,
  "tabs, then a value": `roll: 2d6${"\t".repeat(SIZE)}x`,
  "blanks inside a name": `name: x${" ".repeat(SIZE)}y`,
  "blanks and hashes": `roll: 2d6${" #".repeat(SIZE / 2)}${LS}x`,
  "blanks ending in a line separator": `status: draft${" ".repeat(SIZE)}${LS}x`,
};

describe.skipIf(skipTiming)(
  "parsing a rule file with a 60 kB header line takes well under 100 ms",
  () => {
    for (const [name, line] of Object.entries(adversarial)) {
      it(name, () => {
        const text = rule(line);
        // Under the file's 64 KB cap, so it is parsed and not refused for its size.
        expect(text.length).toBeLessThan(64 * 1024);
        expect(fastest(() => parseRuleFile(text))).toBeLessThan(budget(100));
      });
    }
  },
);
