// Loaded with `node --import` by a process test: pauses the first rename onto a file whose path
// ends with BARDO_PAUSE_TARGET, after the writer proved it owns the lock, until the file
// BARDO_PAUSE_RELEASE exists. It writes BARDO_PAUSE_READY when it pauses. The target is matched
// by its resolved folder, as the store may rename through a folder descriptor
// (/proc/self/fd/<n>/<name>).
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";

// with / separators, as BARDO_PAUSE_TARGET is written
const resolvedTarget = (target) => {
  let p = String(target);
  try {
    p = path.join(fs.realpathSync(path.dirname(p)), path.basename(p));
  } catch {}
  return p.split(path.sep).join("/");
};

const original = fs.rename;
let paused = false;
fs.rename = (source, target, callback) => {
  if (
    !paused &&
    resolvedTarget(target).endsWith(process.env.BARDO_PAUSE_TARGET)
  ) {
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
