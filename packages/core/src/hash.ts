import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/** Lowercase hex SHA-256 digest (64 characters). Only `sha256Hex` and `isSha256` make one. */
export type Sha256 = string & { readonly __brand: "Sha256" };

const SHA256 = /^[0-9a-f]{64}$/;

export const isSha256 = (x: unknown): x is Sha256 =>
  typeof x === "string" && SHA256.test(x);

/** Lowercase hex SHA-256 of the UTF-8 bytes of `text`. */
export const sha256Hex = (text: string | Uint8Array): Sha256 =>
  bytesToHex(
    sha256(typeof text === "string" ? utf8ToBytes(text) : text),
  ) as Sha256;
