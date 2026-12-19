import Toybox.Lang;

// The trip timeline as the watch reads it (contract/timeline.schema.json, docs/trip-timeline.md):
// checked before anything reads it, so that a malformed answer is a failure and never a crash; its
// essentials for the screen; and the header the watch keeps for it. Pure, so the unit tests reach it
// with the contract's fixtures (TripTest).
module Trip {

    // The format version this app reads.
    const VERSION = 1;

    // What check says of a timeline: readable; of a format version this app does not know (the app
    // needs updating); or not a timeline.
    enum {
        OK,
        OUTDATED,
        BAD
    }

    // The monitored span begins this long before the first expected departure (docs/architecture.md,
    // The watch's fetches and the data's age).
    const SPAN_LEAD = 3600;

    // A trip ends this long after its last expected arrival, by the watch's clock, as the backend keeps
    // a trip an hour after its last arrival (docs/architecture.md, Storage and persistence): long
    // enough that a delay the watch has not heard of, in a tunnel, does not end the trip under way.
    const GRACE = 3600;

    // The earliest time the contract allows, 2020-01-01, so that a zero, a relative time or a negative
    // one is caught; the latest is the most a Number holds.
    const TIME_LEAST = 1577836800;

    // The longest walk the contract allows, in minutes: the countdown multiplies it by 60.
    const WALK_MOST = 600;

    // Whether t is a timeline this app can read: every field the app reads there and of its type, at
    // least one ride, each ride from a boarding stop with a departure to an alighting stop with an
    // arrival, the stops between with both, a walk of at most WALK_MOST minutes. Fields it does not
    // read (lat, lon) are not checked, nor heldPct and cancelled, which are read only for their value.
    // A v other than VERSION is OUTDATED whatever follows, since a later format may change anything.
    function check(t as Object?) as Number {
        if (!(t instanceof Dictionary)) {
            return BAD;
        }
        var d = t as Dictionary<String, Object?>;
        var v = d.get("v");
        if (!(v instanceof Number)) {
            return BAD;
        }
        if (v != VERSION) {
            return OUTDATED;
        }
        var tripId = d.get("tripId");
        var legs = d.get("legs");
        if (!(tripId instanceof String) || (tripId as String).length() == 0 || !isCount(d.get("rev"))
                || !isTime(d.get("fetchedAt")) || !(legs instanceof Array)) {
            return BAD;
        }
        var all = legs as Array<Object?>;
        var rides = 0;
        for (var i = 0; i < all.size(); i++) {
            var leg = all[i];
            if (!(leg instanceof Dictionary)) {
                return BAD;
            }
            var l = leg as Dictionary<String, Object?>;
            var kind = l.get("kind");
            if ("ride".equals(kind)) {
                if (!isRide(l)) {
                    return BAD;
                }
                rides++;
            } else if ("walk".equals(kind)) {
                var min = l.get("min");
                if (!(l.get("to") instanceof String) || !isCount(min) || (min as Number) > WALK_MOST) {
                    return BAD;
                }
            } else if ("transfer".equals(kind)) {
                if (!(l.get("at") instanceof String) || !(l.get("marginMin") instanceof Number)
                        || !isPlatform(l.get("fromPl")) || !isPlatform(l.get("toPl"))) {
                    return BAD;
                }
            } else {
                return BAD;
            }
        }
        return rides > 0 ? OK : BAD;
    }

    function isRide(leg as Dictionary<String, Object?>) as Boolean {
        var stops = leg.get("stops");
        if (!(leg.get("line") instanceof String) || !(leg.get("dir") instanceof String)
                || !(leg.get("realtime") instanceof Boolean) || !(stops instanceof Array)) {
            return false;
        }
        var all = stops as Array<Object?>;
        var n = all.size();
        if (n < 2) {
            return false;
        }
        for (var i = 0; i < n; i++) {
            var stop = all[i];
            if (!(stop instanceof Dictionary)) {
                return false;
            }
            var s = stop as Dictionary<String, Object?>;
            var arr = s.get("arr");
            var dep = s.get("dep");
            // Every stop but the boarding one has an arrival, every one but the alighting one a
            // departure (contract/README.md): the pages read them.
            if (!(s.get("n") instanceof String) || !isPlatform(s.get("pl"))
                    || (arr != null && !isPair(arr)) || (dep != null && !isPair(dep))
                    || (i > 0 && arr == null) || (i < n - 1 && dep == null)) {
                return false;
            }
        }
        return true;
    }

    // [planned, expected], both Unix seconds.
    function isPair(p as Object) as Boolean {
        if (!(p instanceof Array)) {
            return false;
        }
        var a = p as Array<Object?>;
        return a.size() == 2 && isTime(a[0]) && isTime(a[1]);
    }

    // Unix seconds within the contract's bounds.
    function isTime(t as Object?) as Boolean {
        return t instanceof Number && (t as Number) >= TIME_LEAST;
    }

    // A platform is optional; when there, a string.
    function isPlatform(p as Object?) as Boolean {
        return p == null || p instanceof String;
    }

    function isCount(n as Object?) as Boolean {
        return n instanceof Number && (n as Number) >= 0;
    }

    // The rides of a timeline check has passed, in order.
    function rides(t as Dictionary<String, Object?>) as Array<Dictionary<String, Object?>> {
        var legs = t.get("legs") as Array<Dictionary<String, Object?>>;
        var out = [] as Array<Dictionary<String, Object?>>;
        for (var i = 0; i < legs.size(); i++) {
            if ("ride".equals(legs[i].get("kind"))) {
                out.add(legs[i]);
            }
        }
        return out;
    }

    // The transfers of a timeline check has passed, in order: the one at i stands between ride i and
    // ride i + 1 (contract/README.md).
    function transfers(t as Dictionary<String, Object?>) as Array<Dictionary<String, Object?>> {
        var legs = t.get("legs") as Array<Dictionary<String, Object?>>;
        var out = [] as Array<Dictionary<String, Object?>>;
        for (var i = 0; i < legs.size(); i++) {
            if ("transfer".equals(legs[i].get("kind"))) {
                out.add(legs[i]);
            }
        }
        return out;
    }

    // The first leg when it is a walk to the boarding stop, else null.
    function walkFirst(t as Dictionary<String, Object?>) as Dictionary<String, Object?>? {
        var first = (t.get("legs") as Array<Dictionary<String, Object?>>)[0];
        return "walk".equals(first.get("kind")) ? first : null;
    }

    // The planned time of a stop's arrival or departure ("arr", "dep"): the pair's first.
    function planned(stop as Dictionary<String, Object?>, which as String) as Number {
        return (stop.get(which) as Array<Number>)[0];
    }

    // Whether a ride, or a stop, is marked cancelled: the contract has the field only when true.
    function isCancelled(d as Dictionary<String, Object?>) as Boolean {
        return isTrue(d.get("cancelled"));
    }

    // Whether a ride has live data (realtime); check has made sure it is a Boolean.
    function isLive(ride as Dictionary<String, Object?>) as Boolean {
        return isTrue(ride.get("realtime"));
    }

    function isTrue(v as Object?) as Boolean {
        return v instanceof Boolean && (v as Boolean);
    }

    // The expected time of a stop's arrival or departure ("arr", "dep"): the pair's second.
    function expected(stop as Dictionary<String, Object?>, which as String) as Number {
        return (stop.get(which) as Array<Number>)[1];
    }

    function firstStop(ride as Dictionary<String, Object?>) as Dictionary<String, Object?> {
        return (ride.get("stops") as Array<Dictionary<String, Object?>>)[0];
    }

    function lastStop(ride as Dictionary<String, Object?>) as Dictionary<String, Object?> {
        var stops = ride.get("stops") as Array<Dictionary<String, Object?>>;
        return stops[stops.size() - 1];
    }

    // The monitored span as the watch takes it, [spanFrom, spanTo]: from SPAN_LEAD before the first
    // ride's expected departure to the last ride's expected arrival.
    function span(t as Dictionary<String, Object?>) as [Number, Number] {
        var all = rides(t);
        return [expected(firstStop(all[0]), "dep") - SPAN_LEAD, expected(lastStop(all[all.size() - 1]), "arr")];
    }

    // The header the watch keeps for a timeline check has passed, under the stored trip index's names
    // (docs/architecture.md, On the watch: small values): v, tripId, rev and fetchedAt from the
    // timeline; got, when the watch first held this tripId (held's got for the same tripId, else now);
    // spanFrom and spanTo. TripStore stores it as the index, with the legs.
    function index(t as Dictionary<String, Object?>, held as Dictionary<String, Number or String>?, now as Number)
            as Dictionary<String, Number or String> {
        var tripId = t.get("tripId") as String;
        var got = now;
        if (held != null && tripId.equals(held.get("tripId"))) {
            got = held.get("got") as Number;
        }
        var s = span(t);
        return {
            "v" => t.get("v") as Number,
            "tripId" => tripId,
            "rev" => t.get("rev") as Number,
            "fetchedAt" => t.get("fetchedAt") as Number,
            "got" => got,
            "spanFrom" => s[0],
            "spanTo" => s[1]
        };
    }

    // Whether a trip whose last expected arrival is spanTo has ended at now: GRACE after it.
    function isOver(spanTo as Number, now as Number) as Boolean {
        return now - spanTo >= GRACE;
    }
}
