import Toybox.Lang;

// The app's link to the backend as a state machine, with no timer, request or storage of its own:
// Fetcher (in every build but the unit tests') asks it what to send and when, sends it, and hands it
// the answer; so the unit tests drive it with made-up answers and the contract's fixtures
// (SessionTest). One request at a time, each timed from the answer to the one before
// (docs/architecture.md, The watch's fetches and the data's age; docs/api.md, Pairing and Trips).
//
// Unpaired, it asks for a pairing code (POST /api/pairings), shows it, and polls the claim (POST
// /api/pairings/claim) every pollSeconds until a companion has redeemed the code; then it keeps the
// token, and fetches the active trip (GET /api/trips/active) at once and then by Cadence. A 401 there
// means the token is no longer valid: it forgets it and pairs again. Every other status, negative
// codes and Communications.UNKNOWN_ERROR (0) included, is a failure, and backs off.
//
// The active trip is kept in a TripStore when one is attached (attach; in every build, and in the unit
// tests that need it, over a Shelf they control): read back at launch, so the trip shows at once with
// no connection, written whole on each new revision, and ended an hour after its last arrival
// (Trip.GRACE), when the backend has none, or when the token is no longer valid.
class Session {

    // The requests, and none.
    enum {
        NONE,
        CODE,
        CLAIM,
        TRIP
    }

    // What the status line says: Home turns each into its text.
    enum {
        // Nothing to say: a trip is shown.
        FINE,
        // No connection is up: nothing is sent.
        OFFLINE,
        // The last request failed; the next one is backed off.
        FAILING,
        // Paired; the first answer has not come yet.
        LOADING,
        // Unpaired; asking for a code.
        GETTING_CODE,
        // A code is shown; no companion has redeemed it yet.
        WAITING,
        // The backend has no active trip.
        NO_TRIP,
        // The active trip is in a format version this app cannot read.
        OUTDATED
    }

    // pollSeconds when the backend gives none, and the bounds on what it gives: the claim's limit is
    // 150 polls in 10 minutes from one address (docs/api.md, Rate limits).
    const POLL = 5;
    const POLL_LEAST = 5;
    const POLL_MOST = 60;

    // The longest each pairing value may be, in characters, a little over what docs/api.md gives (a
    // code 6, a claim secret 43, a token 70, a device id 22, a label 40): an answer with a longer one is
    // a failure, so nothing large reaches app storage, where a large value can end the app
    // uncatchably (docs/architecture.md, On the watch: small values).
    const CODE_MOST = 16;
    const SECRET_MOST = 64;
    const TOKEN_MOST = 128;
    const ID_MOST = 32;
    const LABEL_MOST = 40;

    // How long a code lives unredeemed (docs/api.md, Pairing).
    const CODE_LIFE = 300;

    // How long a request may stay in flight before it counts as a failure, Cadence.NO_ANSWER: the
    // system's own time-outs come sooner, but a request whose callback never comes (the phone's app
    // ended mid-request) would otherwise stop every request after it while the app is open.
    const ANSWER_WAIT = 120;

    // The backend's token for this watch, and its device id there; null when unpaired.
    var token as String?;
    var deviceId as String?;
    // While pairing: the code shown and the claim secret kept; null before the backend gives them. And
    // when the code came, by the watch's clock: it is shown for CODE_LIFE from then and no longer
    // (shown), since a code typed after it expired is refused with a 404, which docs/api.md makes the
    // owner's sign that someone else redeemed it. The claims go on until the backend ends the pairing.
    var code as String?;
    var codeAt as Number?;
    var claimSecret as String?;
    // The label the companion that redeemed the code gave itself, for display only.
    var pairedWith as String?;
    // Whether a 401 ended the last pairing, so the pairing screen says to pair again.
    var unpaired as Boolean = false;

    // The active trip's timeline as last fetched or read back at launch, once Trip.check has passed it,
    // and its header with got, spanFrom and spanTo (Trip.index); null with no trip.
    var trip as Dictionary<String, Object?>?;
    var index as Dictionary<String, Number or String>?;
    // Where the trip is stored; null when nothing is (the unit tests that do not need it).
    var store as TripStore?;
    // An end the store could not write yet (TripStore.end's arguments), tried again at every wake
    // until it is, unless a trip is written meanwhile; and the trip ended by the clock in this
    // session, not shown again whether or not its end is stored.
    private var _ending as Boolean = false;
    private var _endHeader as Dictionary<String, Number or String>?;
    private var _endMarked as Boolean = false;
    private var _endedId as String?;
    // Whether an answer to the trip's read has come since the app paired or started, and what it said
    // when there was no trip to show.
    var answered as Boolean = false;
    var noTrip as Boolean = false;
    var outdated as Boolean = false;

    // When the next request is due, in Unix seconds; the failures in a row (Cadence.nextStep) and the
    // last one's code; the request in flight; and whether the last look found no connection.
    var due as Number;
    var step as Number = 0;
    var failure as Number?;
    var inFlight as Number = NONE;
    var offline as Boolean = false;
    // When the app started: the data's counted age starts no earlier (Age).
    var launched as Number;
    // The claim's poll interval, in seconds.
    var poll as Number = POLL;
    // Whether token, deviceId, code or claimSecret changed since Fetcher last stored them.
    var changed as Boolean = false;
    // Set by stop: no request is sent, no answer taken.
    var stopped as Boolean = false;
    // The number of the latest request sent, which its answer must carry (answerTo), and when it was
    // sent; and whether the watchdog has just given up on it, so that Fetcher cancels it.
    var seq as Number = 0;
    var sentAt as Number = 0;
    var abandoned as Boolean = false;

    // From what was stored: a token, or a pairing under way, or neither.
    function initialize(token as String?, deviceId as String?, code as String?, claimSecret as String?,
            now as Number) {
        self.token = Session.text(token, TOKEN_MOST);
        self.deviceId = Session.text(deviceId, ID_MOST);
        var c = Session.text(code, CODE_MOST);
        var s = Session.text(claimSecret, SECRET_MOST);
        if (self.token == null && c != null && s != null) {
            self.code = c;
            self.claimSecret = s;
        }
        due = now;
        launched = now;
    }

    function paired() as Boolean {
        return token != null;
    }

    // Keeps the trip in store from now on, and when paired, shows the trip stored there at once,
    // unless it has ended by now. A trip stored in a format this app cannot read says to update it.
    // The store is read unpaired too, since its next write continues from the stored index.
    function attach(store as TripStore, now as Number) as Void {
        self.store = store;
        var t = store.load();
        if (token == null) {
            return;
        }
        outdated = store.outdated;
        if (t != null) {
            trip = t;
            var i = Trip.index(t, null, now);
            var got = store.index.get("got");
            if (got instanceof Number) {
                i.put("got", got);
            }
            index = i;
        }
        expire(now);
    }

    // The trip ends by the watch's clock, Trip.GRACE after its last expected arrival, whether or not an
    // answer says so: it is no longer shown, and the store ends it, marked, whether it holds this trip
    // or not. An end the store could not write before is tried again first.
    function expire(now as Number) as Void {
        retryEnd(now);
        var i = index;
        if (i != null && Trip.isOver(i.get("spanTo") as Number, now)) {
            dropTrip();
            noTrip = true;
            endTrip(now, i, true);
        }
    }

    // Asks the store to end a trip (TripStore.end), and keeps asking at each wake until it has: marked,
    // the trip of header (ended by the clock), which need not be the one stored, or unmarked, the
    // stored one (header null). An unmarked end does not replace a marked one still waiting, which it
    // would weaken.
    private function endTrip(now as Number, header as Dictionary<String, Number or String>?, marked as Boolean) as Void {
        if (_ending && _endMarked && (header == null || !marked)) {
            retryEnd(now);
            return;
        }
        if (header != null && marked) {
            _endedId = header.get("tripId") as String;
        }
        _ending = true;
        _endHeader = header;
        _endMarked = marked;
        retryEnd(now);
    }

    private function retryEnd(now as Number) as Void {
        var st = store;
        if (!_ending) {
            return;
        }
        if (st == null || st.end(now, _endHeader, _endMarked) != TripStore.NOT_STORED) {
            _ending = false;
            _endHeader = null;
        }
    }

    // The data's age as the screen colours it (Age.PLAIN or Age.AMBER); PLAIN with no trip.
    function ageState(now as Number) as Number {
        var i = index;
        return i != null ? Age.state(now, i, launched) : Age.PLAIN;
    }

    // The app is closing: the request in flight is cancelled, its answer dropped if one still comes,
    // and nothing more is sent. Fetcher, which the unit tests cannot build, asks stopped before it
    // does anything, so the rule is here, where they reach it.
    function stop() as Void {
        stopped = true;
        inFlight = NONE;
    }

    // v when it is a string of 1 to most characters, else null.
    static function text(v as Object?, most as Number) as String? {
        if (!(v instanceof String)) {
            return null;
        }
        var n = (v as String).length();
        return n > 0 && n <= most ? v as String : null;
    }

    // The request to send now, if any, marked in flight: none while one is in flight, while no
    // connection is up, or before the next is due. connected is the reading of connectionAvailable.
    // A request in flight for ANSWER_WAIT is given up as a failure (abandoned, for Fetcher to cancel),
    // and its answer, should it come, dropped. No wait is ever longer than Cadence.LATEST, so a due
    // further ahead, from a clock set back, is brought in to that.
    function request(now as Number, connected as Boolean) as Number {
        offline = !connected;
        if (inFlight != NONE && (now - sentAt >= ANSWER_WAIT || now < sentAt)) {
            inFlight = NONE;
            abandoned = true;
            fail(Cadence.NO_ANSWER, now);
        }
        if (due - now > Cadence.LATEST) {
            due = now + Cadence.LATEST;
        }
        if (stopped || inFlight != NONE || offline || now < due) {
            return NONE;
        }
        inFlight = token != null ? TRIP : claimSecret != null ? CLAIM : CODE;
        seq++;
        sentAt = now;
        return inFlight;
    }

    // Seconds until the app should next look: at the request due, or at Cadence.LOOK while a request
    // is in flight or no connection is up.
    function wake(now as Number) as Number {
        return Cadence.wake(now, inFlight != NONE || offline ? null : due);
    }

    // The answer to request number n: dropped unless n is the latest request's, as a cancelled or
    // abandoned request's late answer would be. Whether it was taken.
    function answerTo(n as Number, code as Number, data as Object?, now as Number) as Boolean {
        if (n != seq || inFlight == NONE) {
            return false;
        }
        answer(code, data, now);
        return true;
    }

    // The answer to the request in flight: the status code (negative for the system's own errors) and
    // the body, parsed from JSON, or null. An answer with nothing in flight is a cancelled request's,
    // and is dropped.
    function answer(code as Number, data as Object?, now as Number) as Void {
        var kind = inFlight;
        inFlight = NONE;
        if (kind == CODE) {
            onCode(code, data, now);
        } else if (kind == CLAIM) {
            onClaim(code, data, now);
        } else if (kind == TRIP) {
            onTrip(code, data, now);
        }
    }

    // POST /api/pairings: 201 with the code to show and the claim secret to keep.
    private function onCode(status as Number, data as Object?, now as Number) as Void {
        if (status == 201 && data instanceof Dictionary) {
            var d = data as Dictionary<String, Object?>;
            var c = Session.text(d.get("code"), CODE_MOST);
            var s = Session.text(d.get("claimSecret"), SECRET_MOST);
            if (c != null && s != null) {
                code = c;
                claimSecret = s;
                codeAt = now;
                changed = true;
                poll = pollSeconds(d);
                succeed(now + poll);
                return;
            }
        }
        fail(status, now);
    }

    // POST /api/pairings/claim: pending, then paired with the token. A 404 means the code expired, the
    // claim window passed or the pairing was revoked, and a 400 a claim secret the backend cannot
    // read: either way this pairing cannot succeed, so a new code is asked for at once.
    private function onClaim(status as Number, data as Object?, now as Number) as Void {
        if (status == 200 && data instanceof Dictionary) {
            var d = data as Dictionary<String, Object?>;
            var state = d.get("status");
            if ("pending".equals(state)) {
                poll = pollSeconds(d);
                succeed(now + poll);
                return;
            }
            var t = Session.text(d.get("token"), TOKEN_MOST);
            if ("paired".equals(state) && t != null) {
                token = t;
                var device = d.get("device");
                var id = device instanceof Dictionary ? (device as Dictionary<String, Object?>).get("id") : null;
                deviceId = Session.text(id, ID_MOST);
                pairedWith = Session.text(d.get("pairedWith"), LABEL_MOST);
                code = null;
                codeAt = null;
                claimSecret = null;
                unpaired = false;
                answered = false;
                changed = true;
                succeed(now);
                return;
            }
        }
        if (status == 404 || status == 400) {
            forgetPairing();
            succeed(now);
            return;
        }
        fail(status, now);
    }

    // GET /api/trips/active: 200 with the timeline, or a null timeline for no active trip, and
    // refreshAt (in every answer, from the backend of #77 on). A body with refreshAt and no timeline key
    // is no trip too: whether Garmin Connect keeps a key whose value is null, as the simulator does, is
    // not known. A 401: the token is no longer valid; pair again at once.
    private function onTrip(status as Number, data as Object?, now as Number) as Void {
        if (status == 401) {
            token = null;
            deviceId = null;
            pairedWith = null;
            forgetPairing();
            endTrip(now, null, false);
            dropTrip();
            answered = false;
            unpaired = true;
            succeed(now);
            return;
        }
        var d = data instanceof Dictionary ? data as Dictionary<String, Object?> : null;
        var at = d != null ? d.get("refreshAt") : null;
        if (status == 200 && d != null && (d.hasKey("timeline") || Trip.isTime(at))) {
            var refreshAt = Trip.isTime(at) ? at as Number : null;
            var t = d.get("timeline");
            var kind = t == null ? Trip.BAD : Trip.check(t);
            if (t == null || kind == Trip.OUTDATED) {
                // Unmarked: a companion may make the same trip active again (docs/api.md).
                if (t == null) {
                    endTrip(now, null, false);
                }
                dropTrip();
                noTrip = t == null;
                outdated = t != null;
                answered = true;
                succeed(Cadence.afterAnswer(now, refreshAt));
                return;
            }
            if (kind == Trip.OK) {
                var timeline = t as Dictionary<String, Object?>;
                var st = store;
                var tripId = timeline.get("tripId") as String;
                var over = Trip.isOver(Trip.span(timeline)[1], now);
                if (over || tripId.equals(_endedId) || (st != null && st.isEnded(tripId))) {
                    // Ended by the watch's clock, now or before: not shown, and not stored again.
                    dropTrip();
                    if (over) {
                        endTrip(now, Trip.index(timeline, null, now), true);
                    }
                    noTrip = true;
                } else {
                    index = Trip.index(timeline, index, now);
                    trip = timeline;
                    noTrip = false;
                    // A trip written supersedes an end still waiting to be stored, and so does the stored
                    // trip made active again before its unmarked end could be written.
                    if (st != null && (st.write(timeline, now) == TripStore.STORED
                            || (!_endMarked && tripId.equals(st.index.get("tripId"))))) {
                        _ending = false;
                        _endHeader = null;
                    }
                }
                outdated = false;
                answered = true;
                succeed(Cadence.afterAnswer(now, refreshAt));
                return;
            }
        }
        fail(status, now);
    }

    private function forgetPairing() as Void {
        code = null;
        codeAt = null;
        claimSecret = null;
        changed = true;
    }

    private function dropTrip() as Void {
        trip = null;
        index = null;
    }


    private function succeed(next as Number) as Void {
        step = 0;
        failure = null;
        due = next;
    }

    // A failure keeps what is held (the trip, the code shown) and backs off.
    private function fail(status as Number, now as Number) as Void {
        step = Cadence.nextStep(step, status);
        failure = status;
        due = now + Cadence.backoff(step);
    }

    private function pollSeconds(data as Dictionary<String, Object?>) as Number {
        var p = data.get("pollSeconds");
        return p instanceof Number ? Cadence.clamp(p, POLL_LEAST, POLL_MOST) : POLL;
    }

    // The code to show at now: the code, until CODE_LIFE after it came; null before or after.
    function shown(now as Number) as String? {
        var at = codeAt;
        return at != null && now >= at && now - at < CODE_LIFE ? code : null;
    }

    // What the status line says at now, the most pressing first.
    function status(now as Number) as Number {
        if (offline) {
            return OFFLINE;
        }
        if (step > 0) {
            return FAILING;
        }
        if (token == null) {
            return shown(now) == null ? GETTING_CODE : WAITING;
        }
        if (!answered && trip == null && !outdated) {
            return LOADING;
        }
        if (outdated) {
            return OUTDATED;
        }
        return noTrip ? NO_TRIP : FINE;
    }
}
