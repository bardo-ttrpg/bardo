// Writes skills/bardo-gm/SKILL.md and the example campaign's AGENTS.md and GEMINI.md from the
// campaign guide source (`pnpm gen:skill`). Tests fail when either differs from what this writes.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { LEGACY_MODULE_IDS } from "@bardo/core";
import {
  agentsGuide,
  geminiGuide,
  skillGuide,
} from "../src/templates/guide.ts";

const write = (rel: string, text: string) => {
  const out = fileURLToPath(new URL(rel, import.meta.url));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, text);
  console.log(`wrote ${out}`);
};
write("../../../skills/bardo-gm/SKILL.md", skillGuide());
const example = "../../../examples/test-campaign/";
const { name } = JSON.parse(
  readFileSync(new URL(`${example}bardo.json`, import.meta.url), "utf8"),
) as { name: string };
// The example is a format-1 campaign, so its guide covers the modules such a campaign has on.
write(`${example}AGENTS.md`, agentsGuide(name, LEGACY_MODULE_IDS));
write(`${example}GEMINI.md`, geminiGuide);
