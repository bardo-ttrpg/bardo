// PR #93's Windows CI: with POSIX delete semantics, Windows moves a file another process is
// deleting into the volume's $Extend\$Deleted folder until its last handle closes, so its real
// path reads as that folder. The lock, under concurrent commands, then read as a link out of the
// campaign (BAD_FILE). Such a path is resolved again (realOf), on Windows only.
import { describe, expect, it } from "vitest";
import { beingDeleted, realOf } from "../src/files.ts";

describe("a file Windows is deleting (beingDeleted)", () => {
  it("knows a path in $Extend\\$Deleted on Windows", () => {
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
  // PR #94 review: a name read in $Deleted is resolved again: a rename over it gives the new
  // file, an unlink gives ENOENT; one that stays there (a planted folder) stays as it is
  it("resolves again until the name leaves $Deleted, and keeps one that never does", () => {
    const deleted = "C:\\$Extend\\$Deleted\\0012";
    let calls = 0;
    const renamed = realOf(
      "C:\\camp\\state.json",
      () => (++calls < 3 ? deleted : "C:\\camp\\state.json"),
      "win32",
    );
    expect(renamed).toBe("C:\\camp\\state.json");
    expect(calls).toBe(3);
    const gone = () =>
      realOf(
        "C:\\camp\\.bardo\\lock",
        () => {
          throw Object.assign(new Error("gone"), { code: "ENOENT" });
        },
        "win32",
      );
    expect(gone).toThrow("gone");
    const planted = "C:\\Users\\x\\$Extend\\$Deleted\\d";
    expect(realOf("C:\\camp\\npcs", () => planted, "win32")).toBe(planted);
  });
});
