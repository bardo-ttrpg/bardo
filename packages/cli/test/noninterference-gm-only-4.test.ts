// Part 4 of 4 of a noninterference property: noninterference/play.ts says what it proves.
import { vi } from "vitest";
import { gmPart } from "./noninterference/play.ts";

vi.mock("node:crypto", async (real) =>
  (await import("./noninterference/dice.ts")).seeded(await real()),
);

gmPart(false, { k: 3, n: 4 });
