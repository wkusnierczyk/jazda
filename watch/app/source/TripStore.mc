import Toybox.Lang;

// The active trip in app storage, so that the app shows it at once on launch and keeps it through
// tunnels and lost connections: docs/architecture.md, On the watch: small values. The index, trip,
// names the set of values in use, and a new revision is written whole to the other set before the
// index switches to it, so a reader sees the old revision or the new one, never a mix, whatever stops
// a write half-way. Every write is checked against a free-memory margin (Shelf); one that cannot be
// made stops the sequence, leaves the index as it was, and is recorded in tripWrite. Its storage is a
// Shelf, which the unit tests replace with one that fails on cue (TripStoreTest).
class TripStore {

    // What write and end did.
    enum {
        // Written whole, refreshed (fetchedAt), or nothing to write.
        STORED,
        // The store marks this trip ended: not written.
        ENDED,
        // Not written; why is in fault.
        NOT_STORED
    }

    var shelf as Shelf;
    // I: the stored index (g, the generation; n, its values; m, what the other set may still hold; and
    // the trip's header), held in memory; never read back after a write.
    var index as Dictionary<String, Object>;
    // tripWrite as found at start, or as recorded since: why the last write did not complete (code, g,
    // rev, at, free); null once one did. A "writing" left by the generation the index already names is
    // stale, and not kept.
    var fault as Dictionary<String, Object>?;
    // Whether a tripWrite may be stored, so that a write that completes deletes it.
    private var _faultStored as Boolean = false;
    // Whether the next write skips step 1 and writes the trip whole: the store was found torn at start.
    var repair as Boolean = false;
    // Whether the stored trip is in a later format version than this app's: the app needs updating. One
    // in an earlier version, left by an older build, is no trip, and the next write is whole.
    var outdated as Boolean = false;
    private var _older as Boolean = false;
    // Whether the index read was not one: until the next switch, either set may hold up to
    // TripValues.MOST values, so that switch bounds the set it leaves at that.
    private var _unknown as Boolean = false;


    function initialize(shelf as Shelf) {
        self.shelf = shelf;
        index = {"g" => 0, "n" => 0, "m" => 0} as Dictionary<String, Object>;
    }

    // The stored trip, read at start: the index, tripWrite, then the index's values, joined into the
    // timeline. Null with none, with one of an unknown format (outdated), or when the store is torn: a
    // value missing or of another generation on two reads in a row, after which the next write is
    // whole (repair).
    function load() as Dictionary<String, Object?>? {
        readIndex();
        var f = shelf.get(TripValues.FAULT);
        _faultStored = f != null;
        fault = null;
        if (f instanceof Dictionary) {
            var d = f as Dictionary<String, Object?>;
            var code = d.get("code");
            // Another build's record, without a code, is not shown; the next write that completes
            // deletes it all the same.
            if (code instanceof String && !("writing".equals(code) && same(d.get("g"), index.get("g")))) {
                fault = d as Dictionary<String, Object>;
            }
        }
        for (var i = 0; i < 2; i++) {
            if (count("n") == 0 || outdated) {
                return null;
            }
            if (_older) {
                repair = true;
                return null;
            }
            var t = values();
            if (t != null) {
                return t;
            }
            if (i == 0) {
                readIndex();
            }
        }
        repair = true;
        return null;
    }

    // Whether the store marks this trip ended: it is not written again, so that a later revision of an
    // ended trip cannot bring it back.
    function isEnded(tripId as String) as Boolean {
        return isTrue(index.get("ended")) && tripId.equals(index.get("tripId"));
    }

    // Stores a timeline Trip.check has passed, fetched at now (docs/architecture.md, Writing a
    // timeline): the same trip and revision refresh fetchedAt alone, one value; a new revision or
    // trip is written whole to the set not in use, then the index switches to it.
    function write(t as Dictionary<String, Object?>, now as Number) as Number {
        shelf.begin();
        var tripId = t.get("tripId") as String;
        var rev = t.get("rev") as Number;
        var mine = tripId.equals(index.get("tripId"));
        // 1.
        if (mine && isTrue(index.get("ended"))) {
            return ENDED;
        }
        if (mine && !repair && count("n") > 0 && same(rev, index.get("rev")) && same(t.get("v"), index.get("v"))) {
            var h = copy(index);
            h.put("fetchedAt", t.get("fetchedAt") as Number);
            if (!put(TripValues.INDEX, h, count("g"), rev, now)) {
                return NOT_STORED;
            }
            index = h;
            done();
            return STORED;
        }
        // 2.
        var parts = TripValues.plan(t);
        if (parts == null) {
            // An end that cannot be written keeps its reason; the next answer tries it all again. Not
            // marked: the trip ended this way may be made active again.
            if (!mine && end(now, null, false) == NOT_STORED) {
                return NOT_STORED;
            }
            record("tooLarge", next(count("g")), rev, now);
            return NOT_STORED;
        }
        var s = Trip.span(t);
        var got = now;
        if (mine && index.get("got") instanceof Number) {
            got = index.get("got") as Number;
        }
        var h = {
            "v" => t.get("v") as Number,
            "tripId" => tripId,
            "rev" => rev,
            "fetchedAt" => t.get("fetchedAt") as Number,
            "got" => got,
            "spanFrom" => s[0],
            "spanTo" => s[1]
        } as Dictionary<String, Object>;
        return commit(t, parts, h, now);
    }

    // Ends a trip: a new generation of no values, the index keeping the ended trip's header. header is
    // that trip's (Trip.index), which need not be the one stored (its write may have failed); null
    // ends the stored trip, if any. marked sets ended, so that the trip is not written again: only
    // when its arrival and the grace period have passed by the watch's clock. A trip ended unmarked
    // (the backend has none, another too large to store, the watch unpaired) is written whole again
    // when fetched, since a companion may make it active again. Nothing to do when that
    // trip is already marked ended, or when null or unmarked finds no trip stored: the store then
    // holds what it should, and a record of an earlier failure goes. NOT_STORED when a write could not
    // be made: the caller tries again.
    function end(now as Number, header as Dictionary<String, Number or String>?, marked as Boolean) as Number {
        var h;
        if (header == null || !marked) {
            if (count("n") == 0) {
                done();
                return STORED;
            }
            h = copy(index);
        } else {
            if (isEnded(header.get("tripId") as String)) {
                done();
                return STORED;
            }
            h = {} as Dictionary<String, Object>;
            var keys = header.keys();
            for (var i = 0; i < keys.size(); i++) {
                h.put(keys[i], header.get(keys[i]) as Number or String);
            }
        }
        if (marked) {
            h.put("ended", true);
        } else {
            h.remove("ended");
        }
        shelf.begin();
        return commit(null, [] as Array<[Number, Number, Number]>, h, now);
    }

    // Steps 3 to 8: the values of parts to the set not in use, tagged with the next generation, its
    // tail trimmed, then the index switched to header h with that generation.
    private function commit(t as Dictionary<String, Object?>?, parts as Array<[Number, Number, Number]>,
            h as Dictionary<String, Object>, now as Number) as Number {
        var g = next(count("g"));
        var set = g % 2;
        var n = parts.size();
        var rev = h.get("rev") instanceof Number ? h.get("rev") as Number : 0;
        // 3. Left behind by a write that never ends, which the next start shows. One that cannot be
        // made is held in memory as the reason it could not.
        var r = record("writing", g, rev, now);
        if (r != Shelf.OK) {
            (fault as Dictionary<String, Object>).put("code", reason(r));
            return NOT_STORED;
        }
        // 4. The bound on the other set first covers whatever this write may leave there.
        if (n > count("m")) {
            var b = copy(index);
            b.put("m", n);
            if (!put(TripValues.INDEX, b, g, rev, now)) {
                return NOT_STORED;
            }
            index = b;
        }
        // 5. The index is untouched: a reader keeps the old revision whole.
        for (var i = 0; i < n; i++) {
            if (!put(TripValues.key(set, i), TripValues.value(t as Dictionary<String, Object?>, parts[i], g), g, rev, now)) {
                return NOT_STORED;
            }
        }
        // 6. The tail of an older or a failed write.
        var m = count("m");
        for (var i = n; i < m; i++) {
            shelf.remove(TripValues.key(set, i));
        }
        // 7. The switch, one value.
        h.put("g", g);
        h.put("n", n);
        h.put("m", _unknown ? TripValues.MOST : count("n"));
        if (!put(TripValues.INDEX, h, g, rev, now)) {
            return NOT_STORED;
        }
        index = h;
        _unknown = false;
        // 8.
        done();
        return STORED;
    }

    // Reads the index. One that is not an index (another build's, a damaged one) counts as none, its
    // generation kept when it has one, with both sets taken as full, so that the next two writes trim
    // them. A generation reused after a lost index is harmless here: a reader takes only the n values
    // the switch to it wrote, and the app is the store's one writer.
    private function readIndex() as Void {
        var v = shelf.get(TripValues.INDEX);
        outdated = false;
        _older = false;
        _unknown = false;
        if (v == null) {
            index = {"g" => 0, "n" => 0, "m" => 0} as Dictionary<String, Object>;
            return;
        }
        var d = v instanceof Dictionary ? v as Dictionary<String, Object> : null;
        var g = d != null && bounded(d.get("g"), TripValues.G_MOST) ? d.get("g") as Number : 0;
        if (d == null || !bounded(d.get("g"), TripValues.G_MOST) || !bounded(d.get("n"), TripValues.MOST)
                || !bounded(d.get("m"), TripValues.MOST)) {
            index = {"g" => g, "n" => 0, "m" => TripValues.MOST} as Dictionary<String, Object>;
            _unknown = true;
            return;
        }
        index = d;
        // A mark of ended is trusted only on a header this app writes: one that is not would hide a
        // trip for good.
        if (isTrue(index.get("ended")) && !(same(index.get("v"), Trip.VERSION) && index.get("tripId") instanceof String
                && bounded(index.get("rev"), 0x7fffffff) && Trip.isTime(index.get("fetchedAt")))) {
            index = copy(index);
            index.remove("ended");
        }
        var version = index.get("v");
        outdated = count("n") > 0 && version instanceof Number && version > Trip.VERSION;
        _older = count("n") > 0 && version instanceof Number && version < Trip.VERSION;
    }

    // The values of the index's generation joined into a timeline: values of the same leg join their
    // stops. Null when one is missing, of another generation, out of order, or the whole is not a
    // timeline Trip.check passes.
    private function values() as Dictionary<String, Object?>? {
        var g = count("g");
        var set = g % 2;
        var legs = [] as Array<Dictionary<String, Object?>>;
        var last = -1;
        for (var i = 0; i < count("n"); i++) {
            var v = shelf.get(TripValues.key(set, i));
            if (!(v instanceof Dictionary)) {
                return null;
            }
            var d = v as Dictionary<String, Object?>;
            if (!same(d.get("g"), g) || !(d.get("leg") instanceof Number)) {
                return null;
            }
            var leg = d.get("leg") as Number;
            d.remove("g");
            d.remove("leg");
            if (leg == last && legs.size() > 0) {
                var before = legs[legs.size() - 1].get("stops");
                var stops = d.get("stops");
                if (!"ride".equals(d.get("kind")) || !(before instanceof Array) || !(stops instanceof Array)) {
                    return null;
                }
                (before as Array<Object?>).addAll(stops as Array<Object?>);
            } else if (leg == last + 1) {
                legs.add(d);
                last = leg;
            } else {
                return null;
            }
        }
        var t = {
            "v" => index.get("v"),
            "tripId" => index.get("tripId"),
            "rev" => index.get("rev"),
            "fetchedAt" => index.get("fetchedAt"),
            "legs" => legs
        } as Dictionary<String, Object?>;
        return Trip.check(t) == Trip.OK ? t : null;
    }

    // Writes value under key with the margin; one that cannot be written is recorded, for generation g
    // and revision rev.
    private function put(key as String, value as Object, g as Number, rev as Number, now as Number) as Boolean {
        var r = shelf.put(key, value, TripValues.MARGIN);
        if (r == Shelf.OK) {
            return true;
        }
        record(reason(r), g, rev, now);
        return false;
    }

    // tripWrite's code for what Shelf.put did.
    private function reason(r as Number) as String {
        return r == Shelf.FULL ? "full" : "lowMemory";
    }

    // tripWrite, with its own margin: what is under way or failed. Held in memory whether or not it
    // could be written. What Shelf.put did.
    private function record(code as String, g as Number, rev as Number, now as Number) as Number {
        var f = {"code" => code, "g" => g, "rev" => rev, "at" => now, "free" => shelf.free()} as Dictionary<String, Object>;
        fault = f;
        var r = shelf.put(TripValues.FAULT, f, TripValues.FAULT_MARGIN);
        _faultStored = _faultStored || r == Shelf.OK;
        return r;
    }

    // A write completed: the store holds the latest revision.
    private function done() as Void {
        if (_faultStored) {
            shelf.remove(TripValues.FAULT);
            _faultStored = false;
        }
        fault = null;
        repair = false;
    }

    // A number field of the index, 0 when it is not one.
    private function count(key as String) as Number {
        var v = index.get(key);
        return v instanceof Number ? v : 0;
    }

    // The generation after g.
    private function next(g as Number) as Number {
        return g < TripValues.G_MOST ? g + 1 : 2 + (g + 1) % 2;
    }

    private function isTrue(v as Object?) as Boolean {
        return v instanceof Boolean && v;
    }

    private function bounded(v as Object?, most as Number) as Boolean {
        return v instanceof Number && v >= 0 && v <= most;
    }

    private function same(a as Object?, b as Object?) as Boolean {
        return a instanceof Number && b instanceof Number && a == b;
    }

    private function copy(d as Dictionary<String, Object>) as Dictionary<String, Object> {
        var out = {} as Dictionary<String, Object>;
        var keys = d.keys();
        for (var i = 0; i < keys.size(); i++) {
            out.put(keys[i], d.get(keys[i]) as Object);
        }
        return out;
    }
}
