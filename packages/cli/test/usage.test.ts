// Review m5-format #2: usageMessage describes a command-line error without the typed text.
import { CliError } from "effect/cli";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { usageMessage } from "../src/usage.ts";

const RLO = String.fromCharCode(0x202e);

// Letters no fixed message contains in this order, so a hit is a leaked value.
const secret = fc
  .stringMatching(/^[a-z]{6,12}$/)
  .map((s) => `ZQX${s}${RLO}${String.fromCharCode(0x200b)}`);

const errorsFor = (v: string): CliError.NonShowHelpErrors[] => [
  new CliError.UnrecognizedOption({ option: v, suggestions: ["--gm"] }),
  new CliError.UnknownSubcommand({
    subcommand: v,
    parent: ["bardo"],
    suggestions: ["scene"],
  }),
  new CliError.UnexpectedArgument({ arguments: [v, v] }),
  new CliError.InvalidValue({
    option: "seed",
    value: v,
    expected: `Expected: a hex number, not ${v}`,
    kind: "flag",
  }),
  new CliError.InvalidValue({
    option: "id",
    value: v,
    expected: "text",
    kind: "argument",
  }),
  new CliError.ValidationError({ message: v }),
  new CliError.UserError({ cause: v }),
];

describe("usageMessage", () => {
  it("never holds a rejected value or a control character (property)", () => {
    fc.assert(
      fc.property(secret, (v) => {
        for (const e of errorsFor(v)) {
          const m = usageMessage([e]);
          expect(m, e._tag).not.toContain("ZQX");
          expect(m, e._tag).not.toContain(RLO);
          expect(m, e._tag).toMatch(/\S/);
        }
        const all = usageMessage(errorsFor(v));
        expect(all).not.toContain("ZQX");
      }),
      { numRuns: 200 },
    );
  });
  it("keeps what the command itself declares", () => {
    expect(
      usageMessage([
        new CliError.UnrecognizedOption({
          option: "--gmm",
          suggestions: ["--gm"],
        }),
      ]),
    ).toBe("Unrecognized flag. Did you mean --gm?");
    expect(
      usageMessage([new CliError.MissingOption({ option: "check" })]),
    ).toBe("Missing required flag: --check");
    expect(
      usageMessage([new CliError.MissingArgument({ argument: "text" })]),
    ).toBe("Missing required argument: text");
    expect(
      usageMessage([
        new CliError.InvalidValue({
          option: "seed",
          value: "zz",
          expected: "a hex number",
          kind: "flag",
        }),
      ]),
    ).toBe("Invalid value for flag --seed. Expected: a hex number");
    expect(
      usageMessage([
        new CliError.InvalidValue({
          option: "seed",
          value: "",
          expected: "a hex number",
          kind: "flag",
        }),
      ]),
    ).toBe("Missing value for flag --seed. Expected: a hex number");
  });
  // Re-review m5-sec P3-7: `bardo scene -Sister` is one error per letter of the cluster.
  it("says a message once however many errors give it", () => {
    const flag = (option: string) =>
      new CliError.UnrecognizedOption({
        option,
        suggestions: ["--as", "--gm"],
      });
    expect(usageMessage([flag("-S"), flag("-i"), flag("-s")])).toBe(
      "Unrecognized flag. Did you mean --as, --gm?",
    );
    expect(
      usageMessage([
        flag("-S"),
        new CliError.MissingOption({ option: "check" }),
        flag("-i"),
      ]),
    ).toBe(
      "Unrecognized flag. Did you mean --as, --gm? Missing required flag: --check",
    );
  });
  it("merges the unknown flags of a cluster into one message with every suggestion once", () => {
    const flag = (option: string, suggestions: string[]) =>
      new CliError.UnrecognizedOption({ option, suggestions });
    expect(
      usageMessage([
        flag("-S", ["--as", "--gm"]),
        flag("-i", []),
        flag("-s", ["--as"]),
        flag("-t", ["--gm", "--json"]),
      ]),
    ).toBe("Unrecognized flag. Did you mean --as, --gm, --json?");
    expect(usageMessage([flag("-S", []), flag("-i", [])])).toBe(
      "Unrecognized flag.",
    );
  });
  it("counts unexpected arguments instead of quoting them", () => {
    expect(
      usageMessage([new CliError.UnexpectedArgument({ arguments: ["a"] })]),
    ).toBe("Unexpected positional argument.");
    expect(
      usageMessage([
        new CliError.UnexpectedArgument({ arguments: ["a", "b"] }),
      ]),
    ).toBe("Unexpected positional arguments (2).");
  });
});
