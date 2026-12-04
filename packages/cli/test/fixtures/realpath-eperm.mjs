// Loaded with `node --import` by a process test: realpathSync.native throws EPERM for a path
// ending with BARDO_EPERM_TARGET, as Windows does for a file another process is deleting (its
// delete is pending until every handle to it closes). BARDO_EPERM_TIMES limits how many times
// (the delete ends); unset, it never ends.
import fs from "node:fs";
import path from "node:path";

const native = fs.realpathSync.native;
let left = Number(process.env.BARDO_EPERM_TIMES ?? Number.POSITIVE_INFINITY);
fs.realpathSync.native = (target, ...rest) => {
  if (
    String(target)
      .split(path.sep)
      .join("/")
      .endsWith(process.env.BARDO_EPERM_TARGET) &&
    left-- > 0
  )
    throw Object.assign(
      new Error(`EPERM: operation not permitted, realpath '${target}'`),
      {
        code: "EPERM",
      },
    );
  return native(target, ...rest);
};
