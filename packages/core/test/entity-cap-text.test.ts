// The texts that name the entity cap are made from MAX_ENTITIES, so they cannot drift from it
// (m18-docs: both said 2,000 after the cap became 10,000).
import { describe, expect, it } from "vitest";
import { checkCampaign } from "../src/commands/check.ts";
import { MAX_ENTITIES } from "../src/entity/entityFile.ts";
import { ERROR_CODES } from "../src/errors.ts";
import { sha256Hex } from "../src/hash.ts";
import { type DiceLine, type EventLine, parseLog } from "../src/log/events.ts";

const cap = MAX_ENTITIES.toLocaleString("en-US");

describe("the entity cap's texts", () => {
  it("the refusal's text names the cap", () => {
    expect(ERROR_CODES.TOO_MANY_ENTITIES[1]).toContain(cap);
  });

  it("check names the cap when a campaign holds one entity more", () => {
    const files = Array.from({ length: MAX_ENTITIES + 1 }, (_, i) => {
      const text = `---\nbardo: place\nid: p${i}\nname: "P${i}"\n---\n`;
      return { path: `places/p${i}.md`, text, hash: sha256Hex(text) };
    });
    const r = checkCampaign({
      configText: JSON.stringify({
        bardo: 1,
        name: "T",
        party: [],
        dice: null,
        style: { tone: null, narration: null },
      }),
      files,
      events: parseLog<EventLine>("", () => null),
      dice: parseLog<DiceLine>("", () => null),
    });
    const issue = r.errors.find((e) => e.code === "TOO_MANY_ENTITIES");
    expect(issue?.message).toContain(cap);
  }, 60_000);
});
