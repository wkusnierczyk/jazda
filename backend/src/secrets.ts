import { CODE_ALPHABET, CODE_LENGTH } from "./config";

/** Fills a buffer with random bytes; the default is the runtime's CSPRNG. */
export type RandomBytes = (buffer: Uint8Array) => Uint8Array;

const cryptoRandom: RandomBytes = (buffer) => crypto.getRandomValues(buffer);

/**
 * A pairing code: `CODE_LENGTH` characters drawn uniformly from `CODE_ALPHABET`.
 * Bytes at or above the largest multiple of the alphabet's size are dropped,
 * so every character is equally likely.
 */
export function generateCode(random: RandomBytes = cryptoRandom): string {
  const size = CODE_ALPHABET.length;
  const ceiling = 256 - (256 % size);
  let code = "";
  while (code.length < CODE_LENGTH) {
    for (const byte of random(new Uint8Array(CODE_LENGTH * 2))) {
      if (byte < ceiling && code.length < CODE_LENGTH) {
        code += CODE_ALPHABET.charAt(byte % size);
      }
    }
  }
  return code;
}

const codePattern = new RegExp(`^[${CODE_ALPHABET}]{${String(CODE_LENGTH)}}$`);

/**
 * The code as typed, made canonical: upper case, without spaces or hyphens.
 * `null` when it cannot be a code, so a typo costs no lookup.
 */
export function normalizeCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, "");
  return codePattern.test(code) ? code : null;
}

/** `bytes` random bytes, base64url without padding. */
export function randomId(bytes: number, random: RandomBytes = cryptoRandom): string {
  return base64url(random(new Uint8Array(bytes)));
}

/** Base64url without padding. */
export function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The SHA-256 of a string's UTF-8, as lower-case hex. */
export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Ids of users and devices: 16 random bytes, 22 characters. */
export const ID_BYTES = 16;
/** Device tokens' and claim secrets' random part: 32 bytes, 43 characters. */
export const SECRET_BYTES = 32;

const idPattern = "[A-Za-z0-9_-]{22}";
const secretPattern = "[A-Za-z0-9_-]{43}";
const tokenPattern = new RegExp(`^jz1\\.(${idPattern})\\.${secretPattern}$`);
const claimSecretPattern = new RegExp(`^${secretPattern}$`);
const idOnlyPattern = new RegExp(`^${idPattern}$`);

/**
 * A device token: `jz1.<user id>.<secret>`. The user id says which `User`
 * object holds the token's hash; only the whole token's hash is stored.
 */
export function newToken(userId: string, random: RandomBytes = cryptoRandom): string {
  return `jz1.${userId}.${randomId(SECRET_BYTES, random)}`;
}

/** The user id a well-formed token names, or `null`. */
export function tokenUserId(token: string): string | null {
  return tokenPattern.exec(token)?.[1] ?? null;
}

export function isClaimSecret(value: string): boolean {
  return claimSecretPattern.test(value);
}

export function isId(value: string): boolean {
  return idOnlyPattern.test(value);
}
