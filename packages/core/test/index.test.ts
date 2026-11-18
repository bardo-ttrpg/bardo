import { describe, expect, it } from "vitest";
import { CAMPAIGN_FORMAT } from "../src/index.ts";

describe("@bardo/core", () => {
  it("declares campaign format 1", () => {
    expect(CAMPAIGN_FORMAT).toBe(1);
  });
});
