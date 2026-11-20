import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/campaign/config.ts";
import { decideAdd } from "../src/commands/add.ts";
import type { Plan } from "../src/commands/plan.ts";
import { isRefusal } from "../src/errors.ts";
import { parseKnowledge, visibleClaims } from "../src/knowledge/knowledge.ts";
import { gmOnlyText, stripForPlayer, stripGmOnly } from "../src/secrets.ts";
import { written } from "./helpers.ts";

describe("GM-only spans", () => {
  it("removes a GM-only section up to the next heading of the same or higher level", () => {
    const text = [
      "# The Lantern Inn",
      "A low room.",
      "## GM only",
      "The cellar hides a bell.",
      "### Deeper",
      "Still secret.",
      "## Rumours",
      "Public again.",
      "",
    ].join("\n");
    expect(stripGmOnly(text)).toBe(
      "# The Lantern Inn\nA low room.\n## Rumours\nPublic again.\n",
    );
    expect(gmOnlyText(text)).toContain("Still secret.");
  });
  it("fails closed on fences, setext headings and odd spellings", () => {
    expect(
      stripGmOnly("## GM only\n```\n## Public\nsecret\n```\n## Public\nok"),
    ).toBe("## Public\nok");
    expect(stripGmOnly("intro\n```\n## GM only\n```\nhidden\n# H\nok")).toBe(
      "intro\n```\n# H\nok",
    );
    expect(stripGmOnly("GM only\n-------\nhidden\n## Next\nok")).toBe(
      "## Next\nok",
    );
    expect(stripGmOnly("  ### gm-ONLY ###\nhidden\n## up\nok")).toBe(
      "## up\nok",
    );
    expect(stripGmOnly("## GM only\n\t# not a heading\nhidden")).toBe("");
    expect(stripGmOnly("## GM only\n```\nnever closed\n# H\nhidden")).toBe("");
    expect(stripGmOnly("## GM only: the vault\nhidden\n## B\nok")).toBe(
      "## B\nok",
    );
    expect(stripGmOnly("## GM only\r\nhidden\r\n## B\r\nok")).toBe(
      "## B\r\nok",
    );
  });
  // Review r2 item 3: a GM marker indented by tabs or many spaces still hides; an indented
  // public heading never ends a GM span.
  it("recognises GM markers whatever their leading whitespace, and fails closed", () => {
    expect(stripGmOnly("intro\n\t## GM only\nhidden\n## Public\nok")).toBe(
      "intro\n## Public\nok",
    );
    expect(stripGmOnly("    ## GM only\nhidden")).toBe("");
    expect(stripGmOnly(" \t ### GM-only\nhidden\n## up\nok")).toBe("## up\nok");
    expect(stripGmOnly("\t\t# gm only\nhidden")).toBe("");
    expect(stripGmOnly("> ## GM only\nhidden\n## B\nok")).toBe("## B\nok");
    expect(stripGmOnly("**GM only**\nhidden\n## B\nstill\n# Top\nok")).toBe(
      "# Top\nok",
    );
    expect(stripGmOnly("\tGM only\n\t-------\nhidden\n# Top\nok")).toBe(
      "# Top\nok",
    );
    // an indented heading inside the span is not a heading: the span goes on
    expect(stripGmOnly("## GM only\nhidden\n\t## Public\nstill hidden")).toBe(
      "",
    );
    expect(stripGmOnly("## GM only\nhidden\n    # Top\nstill hidden")).toBe("");
    // an indented fence inside the span keeps the heading in it from ending the span
    expect(stripGmOnly("## GM only\n\t```\n## Public\nhidden\n```")).toBe("");
  });
  it("keeps knowledge claims under an indented GM marker out of the player view", () => {
    for (const marker of ["\t## GM only", "    ## GM only", " \t# GM-only"]) {
      const k = parseKnowledge(
        [
          "# What wren knows",
          "<!-- bardo:knowledge v1 holder:wren -->",
          "",
          "- The inn is warm. <!-- k:k_pub observed ev:1 -->",
          "",
          marker,
          "",
          "- SECRETMARK <!-- k:k_gm belief ev:1 -->",
          "",
        ].join("\n"),
      );
      expect(k.ok, marker).toBe(true);
      if (!k.ok) continue;
      expect(
        visibleClaims(k.claims, { kind: "player", id: "wren" }).map(
          (v) => v.claim.id,
        ),
        marker,
      ).toEqual(["k_pub"]);
    }
  });
  it("strips the secret: block of the front matter", () => {
    const file = `---\nbardo: npc\nid: ide\nname: "Sister Ide"\nsecret:\n  carries: "the bell"\n  plan: "flee"\nfacts:\n  mood: "calm"\n---\nShe prays.\n\n## GM only\n\nShe stole it.\n`;
    const out = stripForPlayer(file);
    expect(out).not.toContain("the bell");
    expect(out).not.toContain("stole");
    expect(out).toContain('mood: "calm"');
    expect(out).toContain("She prays.");
    expect(stripForPlayer("---\nbardo: npc\nsecret:\n  x: 1\n")).toBe("");
  });

  it("never leaks GM-only text under any heading nesting (property)", () => {
    const SECRET = "SECRETMARK";
    const PUBLIC = "PUBLICMARK";
    // A document is a list of sections; each has a level, may be GM-only, and holds lines.
    // Anything inside a GM-only section, or a section nested below one, carries the secret mark.
    const gmHeading = fc.tuple(
      fc.constantFrom("", " ", "  ", "   ", "\t", "    ", " \t", "\t\t", "> "),
      fc.constantFrom(
        "GM only",
        "gm only",
        "GM-only",
        "GM Only: notes",
        "gm  only",
      ),
      fc.constantFrom("", " ##", " #"),
    );
    const noise = fc
      .string({ maxLength: 20 })
      .map((s) => s.replace(/\n/g, " "))
      .filter((s) => !/^ {0,3}#{1,6}([ \t]|$)/.test(s)); // never a heading itself
    const section = fc.record({
      level: fc.integer({ min: 1, max: 6 }),
      gm: fc.boolean(),
      gmStyle: gmHeading,
      fence: fc.constantFrom(null, "```", "~~~", "````"),
      fakeHeading: fc.integer({ min: 1, max: 6 }),
      // an indented heading-like line: not a section boundary, so it must not end a span
      indented: fc.option(
        fc.tuple(
          fc.constantFrom("\t", "    ", " \t", "\t "),
          fc.integer({ min: 1, max: 6 }),
        ),
      ),
      lines: fc.array(noise, { maxLength: 3 }),
      crlf: fc.boolean(),
    });
    fc.assert(
      fc.property(
        fc.array(section, { minLength: 1, maxLength: 12 }),
        (sections) => {
          const out: string[] = [];
          let gmLevel = 0; // the level of the GM section we are inside, 0 if none
          for (const s of sections) {
            if (gmLevel > 0 && s.level <= gmLevel) gmLevel = 0;
            const [indent, label, closing] = s.gmStyle;
            if (s.gm) {
              out.push(`${indent}${"#".repeat(s.level)} ${label}${closing}`);
              if (gmLevel === 0) gmLevel = s.level;
            } else out.push(`${"#".repeat(s.level)} Section`);
            const mark = gmLevel > 0 ? SECRET : PUBLIC;
            out.push(`${mark} ${s.lines.join(" ")}`);
            if (s.indented) {
              const [ind, lvl] = s.indented;
              out.push(`${ind}${"#".repeat(lvl)} Public`, `${mark} after`);
            }
            if (s.fence) {
              // A fenced block with a heading-looking line inside: it must not end the span.
              out.push(
                s.fence,
                `${"#".repeat(s.fakeHeading)} fake`,
                `${mark} in fence`,
                s.fence,
              );
            }
            for (const l of s.lines)
              out.push(l.includes("`") || l.includes("~") ? "" : l);
            out.push(`${mark} tail`);
          }
          const text = out.join(sections[0]?.crlf ? "\r\n" : "\n");
          expect(stripGmOnly(text)).not.toContain(SECRET);
          expect(stripForPlayer(text)).not.toContain(SECRET);
          expect(
            stripForPlayer(`---\nbardo: npc\nid: a\n---\n${text}`),
          ).not.toContain(SECRET);
        },
      ),
      { numRuns: 1000 },
    );
  });
  it("never leaks a secret header value, whatever else the header holds (property)", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.constantFrom(
            '  mood: "calm"',
            "  hp: 3",
            "facts:",
            "counters:",
            "tags: [a]",
          ),
          {
            maxLength: 6,
          },
        ),
        fc.array(
          fc.constantFrom(
            '  a: "SECRETMARK"',
            "  b: 1",
            '  c: "SECRETMARK SECRETMARK"',
          ),
          {
            minLength: 1,
            maxLength: 4,
          },
        ),
        (before, secrets) => {
          const file = `---\nbardo: npc\nid: a\n${before.join("\n")}\nsecret:\n${secrets.join("\n")}\n---\nbody\n`;
          expect(stripForPlayer(file)).not.toContain("SECRETMARK");
        },
      ),
    );
  });

  // Review item 4: text given as GM-only (add --gm-text) must stay GM-only whatever it holds.
  const addWithGmText = (text: string, gmText: string) => {
    const p = decideAdd(
      { kind: "npc", name: "Ide", text, gmText },
      { config: defaultConfig("T"), entities: new Map(), paths: new Set() },
      { seq: 1, ts: "", today: "2026-11-18", minute: 0 },
    );
    if (isRefusal(p)) throw new Error(p.message);
    return written((p as Plan).changes[0]);
  };
  it("keeps a heading inside --gm-text inside the GM-only span", () => {
    const file = addWithGmText(
      "A pilgrim by the fire.",
      "She stole the clapper.\n\n## Rumours\n\nSECRETMARK she will flee at dawn.\n# Top\nSECRETMARK again",
    );
    expect(stripForPlayer(file)).toContain("A pilgrim by the fire.");
    expect(stripForPlayer(file)).not.toContain("SECRETMARK");
    expect(gmOnlyText(file)).toContain("SECRETMARK she will flee at dawn.");
  });
  it("never leaks arbitrary --gm-text, headings, fences and setext lines included (property)", () => {
    const line = fc.oneof(
      fc
        .tuple(
          fc.constantFrom("", " ", "  ", "   "),
          fc.integer({ min: 1, max: 7 }),
          fc.constantFrom(" Rumours", "", "\tTabbed", " GM only", " #"),
        )
        .map(([i, n, t]) => `${i}${"#".repeat(n)}${t}`),
      fc.constantFrom(
        "```",
        "~~~",
        "````md",
        "===",
        "---",
        "- item",
        "> quote",
      ),
      fc.string({ maxLength: 20 }).map((s) => s.replace(/[\n\r]/g, " ")),
    );
    fc.assert(
      fc.property(fc.array(line, { minLength: 1, maxLength: 10 }), (ls) => {
        // every line carries the mark, so any leak shows
        const gm = ls.map((l) => `${l} SECRETMARK`).join("\n");
        const file = addWithGmText("PUBLICMARK by the fire.", gm);
        const player = stripForPlayer(file);
        expect(player).not.toContain("SECRETMARK");
        expect(player).toContain("PUBLICMARK");
      }),
      { numRuns: 1000 },
    );
  });
});
