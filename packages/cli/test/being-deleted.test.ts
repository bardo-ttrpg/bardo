// PR #93's Windows CI: with POSIX delete semantics, Windows moves a file another process is
// deleting into the volume's $Extend\$Deleted folder until its last handle closes, so its real
// path reads as that folder. The lock, under concurrent commands, then read as a link out of the
// campaign (BAD_FILE). Such a path is gone, on Windows only.
import { describe, expect, it } from "vitest";
import { beingDeleted } from "../src/files.ts";

describe("a file Windows is deleting (beingDeleted)", () => {
  it("reads a path in $Extend\\$Deleted as gone on Windows", () => {
    for (const p of [
      "C:\\$Extend\\$Deleted\\0012000000004F2D3DC9C8A1",
      "\\\\?\\C:\\$Extend\\$Deleted\\00080000",
      "D:\\$EXTEND\\$DELETED\\x",
    ])
      expect(beingDeleted(p, "win32"), p).toBe(true);
  });
  it("never a campaign path, nor any path off Windows", () => {
    for (const p of [
      "C:\\Users\\a\\camp\\.bardo\\lock",
      "C:\\Users\\a\\$Extend\\camp\\lock",
    ])
      expect(beingDeleted(p, "win32"), p).toBe(false);
    for (const platform of ["linux", "darwin"] as const)
      expect(beingDeleted("/x/$Extend/$Deleted/y", platform)).toBe(false);
  });
});
