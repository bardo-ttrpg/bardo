// Loaded with `node --import` by a process test: pauses the first removal of a path ending with
// BARDO_PAUSE_TARGET until the file BARDO_PAUSE_RELEASE exists. It writes BARDO_PAUSE_READY
// when it pauses. Used to stop a writer that is taking over an abandoned lock just before it
// removes that lock.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";

const original = fs.rm;
let paused = false;
fs.rm = (target, options, callback) => {
  if (
    !paused &&
    String(target)
      .split(path.sep)
      .join("/")
      .endsWith(process.env.BARDO_PAUSE_TARGET)
  ) {
    paused = true;
    fs.writeFileSync(process.env.BARDO_PAUSE_READY, "ready");
    const timer = setInterval(() => {
      if (!fs.existsSync(process.env.BARDO_PAUSE_RELEASE)) return;
      clearInterval(timer);
      original(target, options, callback);
    }, 10);
    return;
  }
  return original(target, options, callback);
};
syncBuiltinESMExports();
