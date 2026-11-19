// Writes skills/bardo-gm/SKILL.md from the campaign guide source (`pnpm gen:skill`).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { skillGuide } from "../src/templates/guide.ts";

const out = fileURLToPath(
  new URL("../../../skills/bardo-gm/SKILL.md", import.meta.url),
);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, skillGuide());
console.log(`wrote ${out}`);
