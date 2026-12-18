import Toybox.Lang;

// When the app sends its next request: docs/architecture.md, The watch's fetches and the data's age,
// The watch app. Pure functions of Unix seconds, so the unit tests reach them (CadenceTest).
module Cadence {

    // The time a refresh takes to land after refreshAt: an OJP call gives up after 10 s.
    const LANDING = 15;
    // The bounds on the next fetch after an answer, from the answer: never sooner, never later.
    const SOONEST = 30;
    const LATEST = 300;
    // How often connectionAvailable is read while the app is open, and the screen redrawn.
    const LOOK = 30;
    // The first wait after a failure, doubled for each further failure in a row up to LATEST.
    const FIRST_BACKOFF = 30;
    // A 429 skips the first step: it starts at 60 s.
    const RATE_LIMITED = 429;
    // The code of a request given up after Session.ANSWER_WAIT with no answer: below every code the
    // system gives.
    const NO_ANSWER = -10000;

    // The next fetch after an answer received at now: at refreshAt plus LANDING, between SOONEST and
    // LATEST after the answer; LATEST after it when the answer has no usable refreshAt (missing, not a
    // number, or outside the contract's times): the backend gives one in every answer, a trip or none.
    function afterAnswer(now as Number, refreshAt as Number?) as Number {
        if (refreshAt == null) {
            return now + LATEST;
        }
        // Clamped before LANDING is added, so that a refreshAt near the largest Number cannot overflow.
        return clamp(refreshAt, now + SOONEST - LANDING, now + LATEST - LANDING) + LANDING;
    }

    // The failure step after one more failure with this code, from the step before it (0 after an
    // answer): 1 for a first failure, 2 for a first 429, and one more for each further failure.
    function nextStep(step as Number, code as Number) as Number {
        var next = step + 1;
        if (code == RATE_LIMITED && next < 2) {
            next = 2;
        }
        return next;
    }

    // The wait after the failure that reached this step: 30, 60, 120, 240 s, then 300 s for as long as
    // the failures go on.
    function backoff(step as Number) as Number {
        var wait = FIRST_BACKOFF;
        for (var i = 1; i < step && wait < LATEST; i++) {
            wait *= 2;
        }
        return wait < LATEST ? wait : LATEST;
    }

    // Seconds until the app next wakes: at the request due, but no later than LOOK from now, when it
    // reads connectionAvailable again; at least 1, so a request already due is sent on the next wake
    // rather than in a loop. A request in flight, or no request due (null), wakes it at LOOK only.
    function wake(now as Number, due as Number?) as Number {
        if (due == null) {
            return LOOK;
        }
        return clamp(due - now, 1, LOOK);
    }

    function clamp(n as Number, low as Number, high as Number) as Number {
        if (n < low) {
            return low;
        }
        return n > high ? high : n;
    }
}
