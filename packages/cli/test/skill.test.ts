// The bardo-gm skill (M4): generated from the same guide source as a campaign's AGENTS.md, in a
// campaign-independent form. The committed file must equal the generated one.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { agentsGuide, skillGuide } from "../src/templates/guide.ts";

const SKILL = fileURLToPath(
  new URL("../../../skills/bardo-gm/SKILL.md", import.meta.url),
);
const skill = skillGuide();
const frontMatter = /^---\n([\s\S]*?)\n---\n/.exec(skill)?.[1] ?? "";
const body = skill.slice(skill.indexOf("\n---\n", 4) + 5);
const headings = (s: string) => s.split("\n").filter((l) => /^## /.test(l));

describe("skills/bardo-gm/SKILL.md", () => {
  it("is the committed file, byte for byte (run `pnpm gen:skill` after editing the guide)", () => {
    expect(readFileSync(SKILL, "utf8")).toBe(skill);
  });
  it("has Agent Skills front matter: name bardo-gm and a description that says when to use it", () => {
    expect(frontMatter).toMatch(/^name: bardo-gm$/m);
    const description = /^description: (.+)$/m.exec(frontMatter)?.[1] ?? "";
    expect(description).toMatch(
      /when running a tabletop RPG campaign folder that has bardo\.json/,
    );
    expect(description).toMatch(
      /when the user asks you to be their Game Master with Bardo/,
    );
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(frontMatter.split("\n").map((l) => l.split(":")[0])).toEqual([
      "name",
      "description",
      "license",
      "compatibility",
    ]);
  });
  it("stays short enough to load whole: 250 lines, 3,500 words", () => {
    expect(skill.split("\n").length).toBeLessThanOrEqual(250);
    expect(skill.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(3500);
  });
  it("is campaign-independent: no campaign name, no campaign title", () => {
    expect(skill).not.toMatch(/Game Master guide: /);
    expect(skill).not.toMatch(/this tabletop RPG campaign/);
  });
  it("puts the hard rules first, then the first steps: find bardo.json or offer bardo init", () => {
    const h = headings(body);
    expect(h[0]).toBe("## Hard rules");
    expect(h[1]).toBe("## First steps");
    const i = body.indexOf("## First steps");
    const first = body.slice(i, body.indexOf("\n## ", i + 3));
    expect(first).toMatch(/`bardo\.json`/);
    expect(first).toMatch(/`bardo init/);
    expect(first).toMatch(/offer/i);
  });
  it("carries the guide's hard rules word for word, and sends the agent to bardo guide for the rest", () => {
    const guide = agentsGuide("X");
    const i = guide.indexOf("## Hard rules");
    const rules = guide.slice(i, guide.indexOf("\n## ", i + 3)).trimEnd();
    expect(body).toContain(rules);
    // the rest of the core comes from bardo guide, unless AGENTS.md (the same text) is loaded:
    // the core is never read twice
    expect(body).toMatch(
      /`AGENTS\.md` \("Game Master guide"\) is already loaded, you have it: skip this step/,
    );
    expect(body).toMatch(
      /Otherwise run `bardo guide` and read all of it before you play/,
    );
    expect(body).toContain("`bardo guide <topic>`");
    // only the hard rules: the rest of the core stays out of the skill
    for (const h of headings(guide).filter((x) => x !== "## Hard rules"))
      expect(body, h).not.toContain(h);
  });
  it("is a fraction of the guide it sends the agent to", () => {
    expect(Buffer.byteLength(skill)).toBeLessThan(5 * 1024);
  });
  it("gives no content guidance of any kind", () => {
    expect(skill).not.toMatch(
      /\b(content warning|mature|violence|explicit|appropriate|family-friendly|tone of|should feel|lines and veils|safety tools?|x-card)\b/i,
    );
  });
});
