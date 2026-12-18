// The numbers of pairing and of the per-token limits, in one place
// (docs/api.md). Times are in milliseconds.

/** A fixed-window limit: at most `requests` in each window of `windowMs`. */
export interface Limit {
  readonly requests: number;
  readonly windowMs: number;
}

const MINUTE = 60_000;

/** The pairing code's characters: 2 to 9 and A to Z without I, L, O and U (30). */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LENGTH = 6;

/** How long a code can be redeemed after the watch asked for it. */
export const CODE_TTL_MS = 5 * MINUTE;
/** How long the watch can claim its token after the companion redeemed the code. */
export const CLAIM_WINDOW_MS = 5 * MINUTE;
/** How often the watch polls the claim, told to it with the code. */
export const CLAIM_POLL_SECONDS = 5;
/**
 * The most codes in flight at once. With 30^6 codes, a guess hits a live one
 * with odds of at most this over 729 million.
 */
export const MAX_LIVE_PAIRINGS = 1000;

/** Per client IP address: asking for codes. */
export const PAIRING_CREATE_LIMIT: Limit = { requests: 10, windowMs: 10 * MINUTE };
/** Per client IP address: submitting codes, right or wrong. */
export const PAIRING_REDEEM_LIMIT: Limit = { requests: 10, windowMs: 10 * MINUTE };
/**
 * Across every client: wrong codes. Past it, no code is accepted until the
 * window ends, which bounds guessing from many addresses at the cost of
 * letting such guessing hold up pairing for everyone for that long.
 */
export const PAIRING_REDEEM_FAILURE_LIMIT: Limit = { requests: 500, windowMs: 10 * MINUTE };
/** Per client IP address: claim polls, one every `CLAIM_POLL_SECONDS` for a code's life and more. */
export const PAIRING_CLAIM_LIMIT: Limit = { requests: 150, windowMs: 10 * MINUTE };

/**
 * Per device token: every authenticated request.
 *
 * TODO(#12): size against the open data rate limits and the refresh interval.
 * The watch app polls every 30 to 60 s and the face every 5 min (docs/architecture.md),
 * so 30 a minute leaves room for both while capping a leaked or runaway token.
 */
export const TOKEN_LIMIT: Limit = { requests: 30, windowMs: MINUTE };

/** A device's `lastSeenAt` is written at most this often. */
export const LAST_SEEN_RESOLUTION_MS = MINUTE;

/** The longest device label, in characters. */
export const LABEL_MAX_LENGTH = 40;

/** The largest request body read, in bytes. */
export const MAX_BODY_BYTES = 1024;
