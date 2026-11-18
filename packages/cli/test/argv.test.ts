// Review r2 item 9: JSON mode is read from argv the same way the parser reads the flag, so a
// usage error is a JSON envelope for every spelling of --json the parser accepts.
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { jsonMode } from "../src/argv.ts";
import { BIN, hasBin } from "./helpers.ts";

describe("jsonMode", () => {
  it("accepts every boolean spelling the parser accepts", () => {
    for (const v of ["true", "1", "y", "yes", "on"]) {
      expect(jsonMode(["roll", `--json=${v}`]), v).toBe(true);
      expect(jsonMode(["roll", "--json", v]), v).toBe(true);
    }
    for (const v of ["false", "0", "n", "no", "off"]) {
      expect(jsonMode(["roll", `--json=${v}`]), v).toBe(false);
      expect(jsonMode(["roll", "--json", v]), v).toBe(false);
    }
    expect(jsonMode(["roll", "--json"])).toBe(true);
    expect(jsonMode(["roll", "--no-json"])).toBe(false);
    expect(jsonMode(["--json", "--no-json"])).toBe(false);
    expect(jsonMode(["--no-json", "--json"])).toBe(true);
    expect(jsonMode(["roll"])).toBe(false);
    // after "--" everything is an argument
    expect(jsonMode(["record", "--", "--json"])).toBe(false);
    // an invalid value is still a request for JSON (the parser reports the value)
    expect(jsonMode(["roll", "--json=maybe"])).toBe(true);
  });
});

describe.skipIf(!hasBin())("usage errors", () => {
  it("are JSON envelopes for --json=true as for --json", () => {
    for (const flag of ["--json", "--json=true", "--json=yes"]) {
      const r = spawnSync(process.execPath, [BIN, "roll", flag], {
        encoding: "utf8",
      });
      expect(r.status, flag).toBe(1);
      expect(JSON.parse(r.stdout), flag).toMatchObject({
        ok: false,
        error: { code: "USAGE" },
      });
    }
  });
});
