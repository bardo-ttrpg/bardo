// A mistyped command line prints its error alone, as every other refusal does: the whole help
// before it (85 lines) buried the one useful line, and agents read every line (issue #53).
import { afterAll, describe, expect, it } from "vitest";
import { bardoBin, cleanup, hasBin, tempDir } from "./helpers.ts";

const dir = tempDir();
afterAll(() => cleanup(dir));

describe.skipIf(!hasBin())("a command line Bardo cannot read", () => {
  it.each([
    [["rol", "1d20"], "Unknown subcommand. Did you mean roll?", "bardo --help"],
    [
      ["roll", "1d20", "--frobnicate"],
      "Unrecognized flag.",
      "bardo roll --help",
    ],
    [
      ["roll", "1d20", "--who"],
      "Missing value for flag --who.",
      "bardo roll --help",
    ],
  ])(
    "%j prints one error and its hint on stderr, nothing on stdout, exit 1",
    (args, message, help) => {
      const r = bardoBin(dir, args);
      expect(r.code).toBe(1);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain(`error USAGE: ${message}`);
      expect(r.stderr).toContain(`hint: Run ${help}.`);
      expect(r.stderr).not.toContain("SUBCOMMANDS");
      expect(r.stderr.split("\n").filter((l) => l !== "")).toHaveLength(2);
    },
  );
  it("answers --json with one JSON line on stdout, as before", () => {
    const r = bardoBin(dir, ["rol", "1d20", "--json"]);
    expect(r.code).toBe(1);
    expect(r.json).toEqual({
      ok: false,
      error: {
        code: "USAGE",
        message: "Unknown subcommand. Did you mean roll?",
        hint: "Run bardo --help.",
      },
    });
  });
  it("still prints the whole help for --help, with exit 0", () => {
    const r = bardoBin(dir, ["--help"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("SUBCOMMANDS");
    expect(r.stdout).toContain("--completions");
  });
  // the library's --wizard prompts on a terminal agents do not have, and exited 0 having done
  // nothing; --log-level set nothing Bardo logs (issue #54)
  it.each(["--wizard", "--log-level"])(
    "offers no %s, and refuses it",
    (flag) => {
      expect(bardoBin(dir, ["--help"]).stdout).not.toContain(flag);
      const r = bardoBin(dir, [
        "roll",
        "1d6",
        flag,
        ...(flag === "--log-level" ? ["debug"] : []),
      ]);
      expect(r.code).toBe(1);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain("error USAGE: Unrecognized flag.");
    },
  );
});
