import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/** Lowercase hex SHA-256 of the UTF-8 bytes of `text`. */
export const sha256Hex = (text: string | Uint8Array) =>
  bytesToHex(sha256(typeof text === "string" ? utf8ToBytes(text) : text));
