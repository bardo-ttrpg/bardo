// M17: the languages module: lexicons per people (bardo lang), who speaks what, and speech in a
// language the party does not follow (record, tell and scene --in).
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  bardoIn,
  cleanup,
  copyExample,
  copyShippedExample,
} from "./helpers.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) cleanup(d);
});

const example = (shipped = false) => {
  const dir = shipped ? copyShippedExample() : copyExample();
  made.push(join(dir, ".."));
  return dir;
};

/** The example with the languages module on. */
const speaking = async () => {
  const dir = example();
  expect((await bardoIn(dir, "module", "on", "languages")).code).toBe(0);
  return dir;
};

describe("bardo lang", () => {
  it("is off in older campaigns and new ones: it refuses MODULE_OFF", async () => {
    for (const dir of [example(true), example()]) {
      const r = await bardoIn(dir, "lang", "hill", "hello", "--gm", "--json");
      expect(r.code).toBe(2);
      expect(r.json).toMatchObject({ error: { code: "MODULE_OFF" } });
    }
  });

  it("is the GM's: without --gm it is a usage error", async () => {
    const dir = await speaking();
    const r = await bardoIn(dir, "lang", "hill", "hello", "--json");
    expect(r.code).toBe(1);
  });

  it("renders a phrase by concept, the English beside it, and lists the lexicon", async () => {
    const dir = await speaking();
    const r = await bardoIn(
      dir,
      "lang",
      "hill",
      "Welcome, friend! Hollis has bread.",
      "--gm",
      "--json",
    );
    expect(r.code).toBe(0);
    const d = (r.json as unknown as { data: Record<string, unknown> }).data;
    expect(d).toMatchObject({
      language: "hill",
      languageName: "the tongue of the Hill folk",
      english: "Welcome, friend! Hollis has bread.",
    });
    const words = d.words as {
      english: string;
      word: string;
      known: boolean;
    }[];
    expect(words.map((w) => [w.english, w.known])).toEqual([
      ["Welcome", true],
      ["friend", true],
      ["Hollis", false],
      ["has", false],
      ["bread", true],
    ]);
    const list = await bardoIn(
      dir,
      "lang",
      "hill",
      "--words",
      "--gm",
      "--json",
    );
    const lexicon = (
      list.json as unknown as {
        data: { lexicon: { concept: string; word: string }[] };
      }
    ).data.lexicon;
    expect(lexicon.length).toBeGreaterThanOrEqual(300);
    const friend = lexicon.find((e) => e.concept === "friend")?.word;
    expect(words[1]?.word).toBe(friend);
    const text = await bardoIn(dir, "lang", "hill", "friend", "--gm");
    expect(text.stdout).toContain(`In the tongue of the Hill folk: ${friend}`);
    expect(text.stdout).toContain("English: friend");
  });

  it("gives the same words in two copies of a campaign, and other words for another people", async () => {
    const words = async (dir: string, people: string) =>
      (await bardoIn(dir, "lang", people, "--words", "--gm", "--json")).json;
    const a = await speaking();
    const b = await speaking();
    expect(await words(a, "coast")).toEqual(await words(b, "coast"));
    expect(await words(a, "coast")).not.toEqual(await words(a, "hill"));
  });

  it("refuses a language the world lacks, a phrase with --words, and neither", async () => {
    const dir = await speaking();
    const r = await bardoIn(dir, "lang", "elvish", "hi", "--gm", "--json");
    expect(r.json).toMatchObject({ error: { code: "UNKNOWN_LANGUAGE" } });
    expect(
      (await bardoIn(dir, "lang", "hill", "hi", "--words", "--gm")).code,
    ).toBe(1);
    expect((await bardoIn(dir, "lang", "hill", "--gm")).code).toBe(1);
  });

  it("knows the common tongue of the built-in pack", async () => {
    const dir = await speaking();
    const r = await bardoIn(dir, "lang", "common", "hello", "--gm", "--json");
    expect(r.json).toMatchObject({ data: { languageName: "Common" } });
  });
});

const SECRET = "The vault opens at moonrise";
/** Every player view the speech could reach, in text and --json. */
const PLAYER_VIEWS = [
  ["history"],
  ["history", "--json"],
  ["history", "--as", "wren"],
  ["history", "--as", "tamsin"],
  ["scene"],
  ["scene", "--as", "wren"],
  ["scene", "--as", "tamsin", "--json"],
  ["search", "vault"],
  ["search", "moonrise", "--for", "tamsin"],
  ["brief"],
  ["session", "draft"],
];
const seenBy = async (dir: string, words: string) => {
  const out: string[] = [];
  for (const v of PLAYER_VIEWS) {
    const r = await bardoIn(dir, ...v);
    if (r.stdout.toLowerCase().includes(words.toLowerCase()))
      out.push(v.join(" "));
  }
  return out;
};

describe("speech in a language", () => {
  it("refuses --in while the module is off, and a language the world lacks", async () => {
    const off = example();
    const r = await bardoIn(off, "record", SECRET, "--in", "hill", "--json");
    expect(r.json).toMatchObject({ error: { code: "MODULE_OFF" } });
    const dir = await speaking();
    const bad = await bardoIn(
      dir,
      "record",
      SECRET,
      "--in",
      "elvish",
      "--json",
    );
    expect(bad.json).toMatchObject({ error: { code: "UNKNOWN_LANGUAGE" } });
  });

  it("the party perceives speech it cannot follow, and not a word of it, until one of them learns the tongue", async () => {
    const dir = await speaking();
    const r = await bardoIn(dir, "record", SECRET, "--in", "hill", "--json");
    expect(r.code).toBe(0);
    expect(JSON.stringify(r.json)).not.toContain("moonrise");
    const text = await bardoIn(
      dir,
      "record",
      `${SECRET} twice`,
      "--in",
      "hill",
    );
    expect(text.stdout).not.toContain("moonrise");
    expect(text.stdout).toContain(
      "Someone spoke in a tongue they did not know, in words they could not follow.",
    );
    expect(await seenBy(dir, "moonrise")).toEqual([]);
    // the GM's views have it
    expect((await bardoIn(dir, "history", "--gm")).stdout).toContain(
      `[in the tongue of the Hill folk] ${SECRET}`,
    );
    // knowing of a tongue names it
    expect(
      (await bardoIn(dir, "set", "tamsin", "languages.heard=hill")).code,
    ).toBe(0);
    await bardoIn(dir, "record", "Hollis mutters about rain", "--in", "hill");
    expect((await bardoIn(dir, "history", "--as", "tamsin")).stdout).toContain(
      "Someone spoke in the tongue of the Hill folk, in words they could not follow.",
    );
    // Wren learns the tongue: the next speech in it is hers and the party's, not Tamsin's
    expect(
      (await bardoIn(dir, "set", "wren", "languages=common, hill")).code,
    ).toBe(0);
    const heard = await bardoIn(
      dir,
      "record",
      "The bell rings thrice at dusk",
      "--in",
      "hill",
      "--json",
    );
    expect(JSON.stringify(heard.json)).toContain("thrice");
    expect((await bardoIn(dir, "history", "--as", "wren")).stdout).toContain(
      "The bell rings thrice at dusk (in the tongue of the Hill folk)",
    );
    expect((await bardoIn(dir, "history")).stdout).toContain("thrice");
    expect(
      (await bardoIn(dir, "history", "--as", "tamsin")).stdout,
    ).not.toContain("thrice");
    expect((await bardoIn(dir, "scene", "--as", "wren")).stdout).toContain(
      "thrice",
    );
    expect(
      (await bardoIn(dir, "scene", "--as", "tamsin")).stdout,
    ).not.toContain("thrice");
    // what was said before she learned it stays unheard
    expect(await seenBy(dir, "moonrise")).toEqual([]);
  });

  it("a telling in a tongue the listener does not speak teaches them nothing; the teller must speak it", async () => {
    const dir = await speaking();
    expect(
      (
        await bardoIn(
          dir,
          "learn",
          "hollis",
          "The Brass Key opens the drowned chapel",
        )
      ).code,
    ).toBe(0);
    const refused = await bardoIn(
      dir,
      "tell",
      "hollis",
      "wren",
      "--about",
      "brass-key",
      "--in",
      "hill",
      "--json",
    );
    expect(refused.json).toMatchObject({ error: { code: "NOT_SPOKEN" } });
    expect(
      (await bardoIn(dir, "set", "hollis", "languages=hill, common", "--gm"))
        .code,
    ).toBe(0);
    const told = await bardoIn(
      dir,
      "tell",
      "hollis",
      "wren",
      "--about",
      "brass-key",
      "--in",
      "hill",
    );
    expect(told.code).toBe(0);
    expect(told.stdout).toContain(
      "Hollis spoke to Wren in a tongue they did not know, in words they could not follow.",
    );
    expect(await seenBy(dir, "drowned")).toEqual([]);
    const wren = await bardoIn(dir, "scene", "--as", "wren", "--gm", "--json");
    expect(JSON.stringify(wren.json)).not.toContain("drowned");
    // in the common tongue, the same telling teaches her
    const plain = await bardoIn(
      dir,
      "tell",
      "hollis",
      "wren",
      "--about",
      "brass-key",
      "--in",
      "common",
    );
    expect(plain.stdout).toContain("drowned");
    expect((await bardoIn(dir, "scene", "--as", "wren")).stdout).toContain(
      "drowned",
    );
  });

  it("reserves the languages facts: known ids, open, and only languages and languages.heard", async () => {
    const dir = await speaking();
    const code = async (...a: string[]) =>
      (
        (await bardoIn(dir, "set", ...a, "--json")).json as unknown as {
          error?: { code: string };
        }
      ).error?.code ?? "ok";
    expect(await code("wren", "languages=elvish")).toBe("UNKNOWN_LANGUAGE");
    expect(await code("wren", "languages=hill", "--secret")).toBe("USAGE");
    expect(await code("wren", "languages.spoken=hill")).toBe("USAGE");
    expect(await code("wren", "languages=hill,coast")).toBe("ok");
  });
});

describe("scene --in", () => {
  it("says who here follows a language: the truth to the GM, what the view believes to the party", async () => {
    const off = example();
    expect(
      (await bardoIn(off, "scene", "--in", "hill", "--json")).json,
    ).toMatchObject({ error: { code: "MODULE_OFF" } });
    const dir = await speaking();
    expect(
      (await bardoIn(dir, "scene", "--in", "elvish", "--json")).json,
    ).toMatchObject({ error: { code: "UNKNOWN_LANGUAGE" } });
    // a --gm change of Hollis's languages is the GM's: the party still reads him by what it saw
    expect(
      (await bardoIn(dir, "set", "hollis", "languages=hill", "--gm")).code,
    ).toBe(0);
    const speech = async (...a: string[]) =>
      (
        (await bardoIn(dir, "scene", "--in", "hill", ...a, "--json"))
          .json as unknown as {
          data: { speechIn: { followedBy: string[]; lostTo: string[] } };
        }
      ).data.speechIn;
    expect((await speech("--gm")).followedBy).toEqual(["Hollis"]);
    expect((await speech()).followedBy).toEqual([]);
    expect((await speech()).lostTo).toContain("Hollis");
    expect(
      (await bardoIn(dir, "set", "wren", "languages=common, hill")).code,
    ).toBe(0);
    expect((await speech()).followedBy).toEqual(["Wren"]);
    expect((await speech("--as", "wren")).followedBy).toEqual(["Wren"]);
    expect((await speech("--as", "tamsin")).followedBy).toEqual(["Wren"]);
    const text = await bardoIn(dir, "scene", "--in", "hill");
    expect(text.stdout).toContain(
      "Speech in the tongue of the Hill folk: followed by Wren; not by",
    );
  });
});
