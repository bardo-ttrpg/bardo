// Loaded with `node --import` by a process test: pauses the first rename onto a file whose path
// ends with BARDO_PAUSE_TARGET, after the writer proved it owns the lock, until the file
// BARDO_PAUSE_RELEASE exists. It writes BARDO_PAUSE_READY when it pauses.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const original = fs.rename;
let paused = false;
fs.rename = (source, target, callback) => {
  if (!paused && String(target).endsWith(process.env.BARDO_PAUSE_TARGET)) {
    paused = true;
    fs.writeFileSync(process.env.BARDO_PAUSE_READY, "ready");
    const timer = setInterval(() => {
      if (!fs.existsSync(process.env.BARDO_PAUSE_RELEASE)) return;
      clearInterval(timer);
      original(source, target, callback);
    }, 10);
    return;
  }
  return original(source, target, callback);
};
syncBuiltinESMExports();
