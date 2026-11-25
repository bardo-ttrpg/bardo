// The brief's cap and search's matching and ranking.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  composeBrief,
  type SearchDoc,
  search,
  wordCount,
} from "../src/commands/brief.ts";

const line = fc
  .array(fc.constantFrom("bell", "rope", "inn", "night", "Hollis"), {
    minLength: 1,
    maxLength: 12,
  })
  .map((w) => w.join(" "));

describe("composeBrief", () => {
  it("keeps whole lines within the cap, the limits always and whole, higher priority first (property)", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            title: fc.constantFrom("a", "b", "c", "d"),
            lines: fc.array(line, { maxLength: 8 }),
            priority: fc.integer({ min: 0, max: 9 }),
          }),
          { maxLength: 6 },
        ),
        fc.integer({ min: 5, max: 200 }),
        (raw, cap) => {
          const sections = raw.map((s, i) => ({
            ...s,
            title: `${s.title}${i}`,
          }));
          const b = composeBrief("party", sections, cap);
          const limits = sections
            .filter((s) => s.priority === 0)
            .flatMap((s) => s.lines);
          const kept = b.briefSections.flatMap((s) => s.briefLines);
          const limitWords = limits.reduce((n, l) => n + wordCount(l), 0);
          expect(b.briefWords).toBeLessThanOrEqual(
            Math.max(cap, 0) + limitWords,
          );
          for (const l of limits) expect(kept).toContain(l);
          const all = sections.flatMap((s) => s.lines);
          for (const l of kept) expect(all).toContain(l);
          expect(kept.length + b.omittedLines).toBe(all.length);
          // a dropped line never sits above a kept one of lower priority's section
          const prio = b.briefSections.map(
            (s) =>
              sections.find((x) => x.title === s.briefSection)?.priority ?? 0,
          );
          expect(prio).toEqual([...prio].sort((x, y) => x - y));
        },
      ),
    );
  });
});

describe("search", () => {
  const docs: SearchDoc[] = [
    { kind: "entity", id: "hollis", title: "Hollis", text: "The innkeeper." },
    {
      kind: "history",
      id: "ev-3",
      title: "record",
      text: "Hollis rings the bell.",
    },
    { kind: "thread", id: "th4", title: "The bell is silent.", text: "" },
    {
      kind: "quest",
      id: "q0",
      title: "The silent bell",
      text: "Find the bell. The bell!",
    },
  ];
  it("needs every word to start a word, and ranks title matches, then text, then kind and order", () => {
    expect(search(docs, "bell").map((h) => h.id)).toEqual([
      "q0",
      "th4",
      "ev-3",
    ]);
    expect(search(docs, "bell hollis").map((h) => h.id)).toEqual(["ev-3"]);
    expect(search(docs, "ell")).toEqual([]);
    expect(search(docs, "BELL", { kind: "thread" }).map((h) => h.id)).toEqual([
      "th4",
    ]);
    expect(search(docs, "bell", { limit: 1 })).toHaveLength(1);
    expect(search(docs, "  ")).toEqual([]);
    expect(search(docs, "innkeeper")[0]).toMatchObject({
      hitMatched: "text ×1",
      hitSnippet: "The innkeeper.",
    });
  });
  it("a doc it is not given never changes the order of those it is (property)", () => {
    fc.assert(
      fc.property(
        fc.array(line, { maxLength: 4 }),
        fc.constantFrom("bell", "inn", "rope"),
        (extra, q) => {
          const hidden = extra.map(
            (t, i): SearchDoc => ({
              kind: "clue",
              id: `cl${i}`,
              title: t,
              text: t,
            }),
          );
          const seen = search(docs, q, { limit: 50 });
          const both = search([...docs, ...hidden], q, { limit: 50 }).filter(
            (h) => h.kind !== "clue",
          );
          expect(both).toEqual(seen);
        },
      ),
    );
  });
});

describe("composeBrief (property, review m10 P3-12)", () => {
  const line = fc
    .array(fc.stringMatching(/^[a-z]{1,8}$/), { maxLength: 12 })
    .map((ws) => ws.join(" "));
  const sections = fc.array(
    fc.record({
      lines: fc.array(line, { maxLength: 8 }),
      priority: fc.integer({ min: 0, max: 9 }),
    }),
    { maxLength: 8 },
  );
  it("keeps the cap, cuts no line, keeps the limits whole and first, and each section's first lines first", () => {
    fc.assert(
      fc.property(sections, fc.integer({ min: 1, max: 120 }), (raw, cap) => {
        const input = raw.map((s, i) => ({ ...s, title: `s${i}` }));
        const b = composeBrief("party", input, cap);
        const byTitle = new Map(input.map((s) => [s.title, s]));
        const limits = input
          .filter((s) => s.priority === 0)
          .flatMap((s) => s.lines);
        const limitWords = limits.reduce((n, l) => n + wordCount(l), 0);
        let words = 0;
        let kept = 0;
        let last = -1;
        for (const out of b.briefSections) {
          const s = byTitle.get(out.briefSection);
          if (!s) throw new Error("a section the input did not hold");
          // the limits first, then by priority
          expect(s.priority).toBeGreaterThanOrEqual(last);
          last = s.priority;
          // whole lines, in order, the first ones: nothing cut mid-line
          expect(out.briefLines).toEqual(
            s.lines.slice(0, out.briefLines.length),
          );
          if (s.priority === 0) expect(out.briefLines).toEqual(s.lines);
          words += out.briefLines.reduce((n, l) => n + wordCount(l), 0);
          kept += out.briefLines.length;
        }
        expect(b.briefWords).toBe(words);
        expect(words).toBeLessThanOrEqual(Math.max(cap, limitWords));
        const total = input.reduce((n, s) => n + s.lines.length, 0);
        expect(b.omittedLines).toBe(total - kept);
        // every limit line is there
        for (const l of limits)
          expect(b.briefSections.some((s) => s.briefLines.includes(l))).toBe(
            true,
          );
      }),
      { numRuns: 300 },
    );
  });
});
