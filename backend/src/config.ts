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
 * The watch app polls every 30 to 60 s and the face every 5 min (docs/architecture.md),
 * so 30 a minute leaves room for both while capping a leaked or runaway token. Reads cost no
 * open data calls, so this caps what a token costs the backend; 12 a minute is proposed and
 * open for the owner (docs/architecture.md, *Open data: limits, refresh and caching*).
 */
export const TOKEN_LIMIT: Limit = { requests: 30, windowMs: MINUTE };

/** A device's `lastSeenAt` is written at most this often. */
export const LAST_SEEN_RESOLUTION_MS = MINUTE;

/** The longest device label, in characters. */
export const LABEL_MAX_LENGTH = 40;

/** The largest request body read, in bytes. */
export const MAX_BODY_BYTES = 1024;

/**
 * Per user, across its devices: trip searches and trips stored from a connection, each of which
 * costs one call to OJP, whose key allows 50 calls a minute and 20,000 a day for everyone (#12).
 * Checked together with `TOKEN_LIMIT`, so a request refused by either costs neither. They are
 * callers of the backend-wide budget too (`OJP_BUDGET`), which comes after both.
 */
export const TRIP_SEARCH_LIMIT: Limit = { requests: 10, windowMs: 10 * MINUTE };
/**
 * Per user: stop searches, a few for each field the companion fills in, one call to OJP each;
 * room for the stops of every trip search allowed. Callers of the budget, as trip searches are.
 */
export const STOP_SEARCH_LIMIT: Limit = { requests: 30, windowMs: 10 * MINUTE };

/**
 * The backend-wide budget of calls to OJP, one key for every user (docs/architecture.md, *Open
 * data: limits, refresh and caching*, rule 3): the key's own limits, 50 a minute and 20,000 a
 * day, and the share of them each kind of call may use. Planning (a search, a trip stored) may
 * use all of it; refreshes stop short, so planning always has room: routine refreshes first, then
 * those in a decision window. The counts are over a rolling minute and a rolling 24 hours.
 */
export const OJP_BUDGET = {
  perMinute: 50,
  perDay: 20_000,
  share: { plan: 1, urgent: 0.9, routine: 0.8 },
} as const;

/** How many trips one user may keep stored at once. */
export const MAX_TRIPS = 10;
/**
 * How long a trip is kept after its last arrival, the expected one when it is later than
 * planned. Then it is deleted with everything stored for it; no location history is kept.
 */
export const TRIP_GRACE_MS = 60 * MINUTE;
/**
 * The longest a trip is kept after its planned arrival, whatever its delay: a trip is never kept
 * past this, even when its monitor cannot reach open data to learn it arrived.
 */
export const TRIP_KEEP_MAX_MS = 24 * 60 * MINUTE;

/**
 * The trip monitor's refresh interval (docs/architecture.md, *The refresh interval*): every
 * `routineEarly` from `monitorBefore` the first departure to `rideBefore` it; then every
 * `urgent` in a decision window (`decisionWindow` before the first departure, before the
 * arrival at each transfer to the departure from it, and before the alighting), while the last
 * refresh shows a delay of `delayed` or more at the next departure, transfer or alighting, and
 * once after a change an alert would act on; every `routine` at other times, to the last
 * arrival. Never more than once in `urgent`.
 */
export const REFRESH = {
  monitorBefore: 60 * MINUTE,
  rideBefore: 15 * MINUTE,
  routineEarly: 5 * MINUTE,
  routine: 2 * MINUTE,
  urgent: MINUTE,
  decisionWindow: 10 * MINUTE,
  delayed: 2 * MINUTE,
} as const;
/**
 * After a refresh that failed (open data down, rate limited, an answer that cannot be read), the
 * next is put off by `base`, doubled for each failure in a row up to `max`, and never sooner than
 * the interval would have it. The trip keeps its last good timeline meanwhile.
 */
export const REFRESH_BACKOFF = { base: MINUTE, max: 15 * MINUTE } as const;

/**
 * The watch's pace outside the monitored span (docs/architecture.md, *The watch's fetches and the
 * data's age*): the watch's read gives `refreshAt` this long after the read with no active trip,
 * after the arrival (or when the monitor's next try falls at or past it), and before the span
 * unless the span's start or the monitor's alarm comes sooner. The face fetches at it, so it
 * lives here to be slowed (at night, or for battery, #36) without a watch release; the face
 * clamps it to 5 to 30 minutes after its last run.
 */
export const IDLE_INTERVAL_MS = 5 * MINUTE;

/** OJP 2.0 on opentransportdata.swiss: every service is a POST of XML to this one URL. */
export const OJP_ENDPOINT = "https://api.opentransportdata.swiss/ojp20";
/**
 * Who asks, in each request's `RequestorRef`. The platform asks that it end in `_test`, `_int`
 * or `_prod`, so it can tell environments apart; the live check script sends `jazda_test`.
 */
export const OJP_REQUESTOR_REF = "jazda_prod";
/** How long a call to OJP may take before it counts as failed. */
export const OJP_TIMEOUT_MS = 10_000;
/** The largest OJP answer read, in bytes; five trips with their stops are a few hundred KB. */
export const OJP_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** How many connections a trip search asks for. */
export const OJP_TRIP_RESULTS = 5;
/** How many stops a stop search asks for; the platform may send a few more of equal rank. */
export const OJP_STOP_RESULTS = 10;
/** The longest stop search text, in characters. */
export const STOP_QUERY_MAX_LENGTH = 64;
