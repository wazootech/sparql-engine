import type { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import {
  md5Hex,
  sha1Hex,
  sha256Hex,
  sha384Hex,
  sha512Hex,
} from "@/term/mod.ts";

/** HashAlgorithm is a hash function of SPARQL. */
export type HashAlgorithm = "md5" | "sha1" | "sha256" | "sha384" | "sha512";

/** hashText returns the digest of a text in lowercase hexadecimal. */
export function hashText(
  algorithm: HashAlgorithm,
  text: string,
  limits?: ExecutionLimits,
): string {
  limits?.countWork(hashWork(algorithm, text.length));
  switch (algorithm) {
    case "md5":
      return md5Hex(text);
    case "sha1":
      return sha1Hex(text);
    case "sha256":
      return sha256Hex(text);
    case "sha384":
      return sha384Hex(text);
    case "sha512":
      return sha512Hex(text);
  }
}

/** hashWork returns the units of work that hashing a text takes. */
function hashWork(algorithm: HashAlgorithm, length: number): number {
  // The 64-bit arithmetic of SHA-384 and SHA-512 uses BigInt.
  return algorithm === "sha384" || algorithm === "sha512"
    ? 3500 + 40 * length
    : 150 + 2 * length;
}
