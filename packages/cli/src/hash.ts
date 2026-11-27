import { createHash } from "node:crypto";
import type { Sha256 } from "@bardo/core";

/** core's sha256Hex through node:crypto, which hashes a large log many times faster. */
export const sha256Hex = (text: string): Sha256 =>
  createHash("sha256").update(text, "utf8").digest("hex") as Sha256;
