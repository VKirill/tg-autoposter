import { randomBytes } from "node:crypto";

const ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
export const LINK_CODE_LENGTH = 8;
/** 256 - 256 % 62 = 248: bytes at or above this value are rejected to avoid modulo bias. */
const REJECT_AT = 248;

/** Unguessable 8-char public code of a tracked link (`/r/<code>`). */
export function newLinkCode(random: (size: number) => Buffer = randomBytes): string {
  let code = "";
  while (code.length < LINK_CODE_LENGTH) {
    for (const byte of random(LINK_CODE_LENGTH * 2)) {
      if (byte >= REJECT_AT) continue;
      code += ALPHABET[byte % ALPHABET.length];
      if (code.length === LINK_CODE_LENGTH) break;
    }
  }
  return code;
}
