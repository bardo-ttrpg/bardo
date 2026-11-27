// Part 7 of 8 of a noninterference property: noninterference/play.ts says what it proves.
import { vi } from "vitest";
import { unseenPart } from "./noninterference/play.ts";

vi.mock("node:crypto", async (real) =>
  (await import("./noninterference/dice.ts")).seeded(await real()),
);

unseenPart({ k: 6, n: 8 });
