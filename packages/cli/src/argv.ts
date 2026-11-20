// Reading --json before the parser runs, so even a usage error can be a JSON envelope. This
// mirrors how effect/cli reads a Boolean flag: `--json`, `--json=<v>`, `--json <v>` when <v> is
// a boolean literal, and `--no-json`; the last one wins, and nothing after `--` is a flag.
const TRUE = new Set(["true", "yes", "on", "1", "y"]);
const FALSE = new Set(["false", "no", "off", "0", "n"]);

export function jsonMode(argv: readonly string[]): boolean {
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === undefined || a === "--") break;
    if (a === "--no-json") json = false;
    else if (a.startsWith("--json=")) json = !FALSE.has(a.slice(7));
    else if (a === "--json") {
      const next = argv[i + 1];
      if (next !== undefined && (TRUE.has(next) || FALSE.has(next))) {
        json = TRUE.has(next);
        i++;
      } else json = true;
    }
  }
  return json;
}
