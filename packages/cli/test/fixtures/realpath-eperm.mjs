// Loaded with `node --import` by a process test: realpath, stat, open and link (BARDO_EPERM_CALLS,
// a comma-separated list; realpath when unset) throw EPERM for a path ending with
// BARDO_EPERM_TARGET (link: for the new name), as Windows does for a file another process is
// deleting (its delete is pending until every handle to it closes), and Linux for a link on a
// file system without hard links (FAT). BARDO_EPERM_TIMES limits how many times
// (the delete ends); unset, it never ends.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";

let left = Number(process.env.BARDO_EPERM_TIMES ?? Number.POSITIVE_INFINITY);
const pending = (target) =>
  String(target)
    .split(path.sep)
    .join("/")
    .endsWith(process.env.BARDO_EPERM_TARGET) && left-- > 0;
const eperm = (call, target) =>
  Object.assign(
    new Error(`EPERM: operation not permitted, ${call} '${target}'`),
    {
      code: "EPERM",
    },
  );
const calls = (process.env.BARDO_EPERM_CALLS ?? "realpath").split(",");
if (calls.includes("realpath")) {
  const native = fs.realpathSync.native;
  fs.realpathSync.native = (target, ...rest) => {
    if (pending(target)) throw eperm("realpath", target);
    return native(target, ...rest);
  };
}
for (const call of ["stat", "open"].filter((c) => calls.includes(c))) {
  const real = fs[`${call}Sync`];
  fs[`${call}Sync`] = (target, ...rest) => {
    if (pending(target)) throw eperm(call, target);
    return real(target, ...rest);
  };
}
if (calls.includes("link")) {
  const real = fs.link;
  fs.link = (existing, target, callback) => {
    if (pending(target))
      return process.nextTick(callback, eperm("link", target));
    return real(existing, target, callback);
  };
}
syncBuiltinESMExports();
