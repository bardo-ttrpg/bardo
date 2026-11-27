// Part 1 of 4 of a noninterference property: noninterference/play.ts says what it proves.
import { vi } from "vitest";
import { directPart } from "./noninterference/play.ts";

vi.mock("node:crypto", async (real) =>
  (await import("./noninterference/dice.ts")).seeded(await real()),
);

directPart("unseen", { k: 0, n: 4 });
