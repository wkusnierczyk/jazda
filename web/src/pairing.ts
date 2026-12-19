/** The pairing code as the watch shows it, and the name this browser gives itself (`docs/api.md`, *Pairing*). */

/** The code's characters: 2 to 9 and A to Z without I, L, O and U. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LENGTH = 6;

/** The longest label the backend takes, in UTF-16 code units. */
export const LABEL_MAX = 40;

/**
 * The code as typed, in capitals without spaces or hyphens, or undefined when it cannot be one:
 * checked here so that a typo does not spend one of the 10 attempts allowed in 10 minutes.
 */
export function normalizeCode(typed: string): string | undefined {
  const code = typed.toUpperCase().replace(/[\s-]/g, "");
  if (code.length !== CODE_LENGTH) return undefined;
  for (const char of code) if (!CODE_ALPHABET.includes(char)) return undefined;
  return code;
}

/** A name for this browser to offer, from its user agent: what kind of device it runs on. */
export function guessLabel(userAgent: string): string {
  if (userAgent.includes("iPhone")) return "iPhone";
  if (userAgent.includes("iPad")) return "iPad";
  if (userAgent.includes("Android")) return userAgent.includes("Mobile") ? "Android phone" : "Android tablet";
  if (userAgent.includes("Macintosh")) return "Mac";
  if (userAgent.includes("Linux")) return "Linux computer";
  return "Web app";
}

/**
 * The label to send: trimmed; undefined when empty (the backend then says `Web app`). Throws a
 * message for the screen when too long or holding a control character; the backend refuses the
 * rest of what cannot be shown with a `400`.
 */
export function checkLabel(typed: string): string | undefined {
  const label = typed.trim();
  if (label === "") return undefined;
  if (label.length > LABEL_MAX) throw new Error(`A name has at most ${String(LABEL_MAX)} characters.`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(label)) throw new Error("A name cannot hold control characters.");
  return label;
}
