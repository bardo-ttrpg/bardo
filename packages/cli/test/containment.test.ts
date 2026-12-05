// PR #91: a campaign path that cannot be resolved counts as inside only at its last segment, and
// only when it is no link: Windows refuses to resolve a file another command is deleting (the
// lock), but lets a user pass through a folder it cannot open to a link below it.
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { containmentOf } from "../src/files.ts";

const made: string[] = [];
afterAll(() => {
  for (const d of made) {
    try {
      chmodSync(join(d, "c", "a"), 0o755);
    } catch {}
    rmSync(d, { recursive: true, force: true });
  }
});
// folder permissions bind neither on Windows nor for root
const permissions = process.platform !== "win32" && process.getuid?.() !== 0;

describe.skipIf(!permissions)(
  "containment of a path that cannot be resolved (PR #91)",
  () => {
    const campaign = () => {
      const home = mkdtempSync(join(tmpdir(), "bardo-contain-"));
      made.push(home);
      const root = join(home, "c");
      mkdirSync(join(root, "a"), { recursive: true });
      mkdirSync(join(home, "outside"));
      return { root, real: realpathSync(root), home };
    };
    it("a link below a folder it cannot open is outside", () => {
      const { root, real, home } = campaign();
      symlinkSync(join(home, "outside"), join(root, "a", "l"));
      chmodSync(join(root, "a"), 0);
      expect(containmentOf(root, real, "a/l/f").kind).toBe("outside");
    });
    it("a last segment it cannot resolve, and no link, is inside", () => {
      const { root, real } = campaign();
      writeFileSync(join(root, "a", "f"), "x");
      chmodSync(join(root, "a"), 0);
      expect(containmentOf(root, real, "a/f").kind).toBe("inside");
    });
    it("a link loop is outside", () => {
      const { root, real } = campaign();
      symlinkSync(join(root, "l2"), join(root, "l1"));
      symlinkSync(join(root, "l1"), join(root, "l2"));
      expect(containmentOf(root, real, "l1").kind).toBe("outside");
    });
  },
);
