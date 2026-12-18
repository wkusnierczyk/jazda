import Toybox.Application;
import Toybox.Lang;
import Toybox.System;

// The pairing's small stored values (docs/architecture.md, On the watch: small values): the token and
// the device id once paired, and while pairing the code shown with its claim secret, so that an app
// closed and opened again within the claim window resumes the same pairing rather than asking for a
// new code. Each is one short string; app storage is encrypted on the watch. The trip's keys are
// TripStore's, which load attaches.
module Store {

    const TOKEN = "token";
    const DEVICE = "device";
    const CODE = "pairCode";
    const SECRET = "pairSecret";
    // When the code came (Session.codeAt), so that a reopened app shows it only for the rest of its life.
    const CODE_AT = "pairAt";

    // A write is skipped below this much free memory (docs/architecture.md, Free memory).
    const MARGIN = 8192;
    // No value longer than this, in characters, is written.
    const LONGEST = 256;

    // A Session from what is stored, with the trip store attached (shelf, which logs its writes when
    // log is set) and, when paired, the stored trip. A code without its secret, or the other way
    // round, is no pairing.
    function load(now as Number, shelf as Shelf) as Session {
        var s = new Session(string(Storage.getValue(TOKEN)), string(Storage.getValue(DEVICE)),
            string(Storage.getValue(CODE)), string(Storage.getValue(SECRET)), now);
        var at = Storage.getValue(CODE_AT);
        if (s.code != null && at instanceof Number) {
            s.codeAt = at;
        }
        s.attach(new TripStore(shelf), now);
        return s;
    }

    // The session's pairing values, written when they changed; a key with no value is deleted. A write
    // skipped for memory, or refused as the store is full, leaves changed set, so the next answer tries
    // again; the session holds the values meanwhile.
    function save(s as Session) as Void {
        if (!s.changed) {
            return;
        }
        if (put(TOKEN, s.token) && put(DEVICE, s.deviceId) && put(CODE, s.code) && put(SECRET, s.claimSecret)
                && put(CODE_AT, s.codeAt)) {
            s.changed = false;
        }
    }

    // Whether the key now holds the value. Session bounds each value far below LONGEST; this is the
    // last guard against a large value, which can end the app uncatchably.
    function put(key as String, value as String or Number or Null) as Boolean {
        if (value == null) {
            Storage.deleteValue(key);
            return true;
        }
        if ((value instanceof String && value.length() > LONGEST) || System.getSystemStats().freeMemory < MARGIN) {
            return false;
        }
        try {
            Storage.setValue(key, value);
        } catch (e instanceof Lang.StorageFullException) {
            return false;
        }
        return true;
    }

    function string(v as Object?) as String? {
        return v instanceof String ? v : null;
    }
}
