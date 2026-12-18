import Toybox.Lang;

// How a timeline splits into the small values the trip store writes, and what each weighs
// (docs/architecture.md, On the watch: small values): one value a walk or a transfer, and a ride's
// stops in runs, one value each, every run repeating the ride's own fields. Each value is the leg as
// the contract has it, so the code that reads a fetched timeline reads a stored one, plus g (the
// generation that wrote it) and leg (its index in legs). Pure, so the unit tests reach it with the
// contract's fixtures (TripStoreTest).
module TripValues {

    // The index, which names the set of values in use, and the record of a write that did not
    // complete.
    const INDEX = "trip";
    const FAULT = "tripWrite";
    // A write is skipped below this much free memory; the record of a failed one below the second, or
    // under the first it would never be made (docs/architecture.md, Free memory).
    const MARGIN = 8192;
    const FAULT_MARGIN = 4096;

    // The largest generation: the one after it is 2 or 3, of the same parity, so the sets still
    // alternate and a Number never overflows. Reusing a generation is harmless (TripStore.readIndex).
    const G_MOST = 0x3fffffff;

    // A timeline that needs more values than this is not stored.
    const MOST = 32;
    // A run takes stops while its estimate stays within this, and at least one.
    const RUN_BYTES = 400;
    // A value estimated over this is not stored: the trip is too large.
    const VALUE_MOST = 600;
    // The estimate: a leg's own fields, and each stop's numbers, names and punctuation, to which the
    // UTF-8 bytes of the leg's and each stop's strings are added.
    const LEG_BYTES = 100;
    const STOP_BYTES = 110;

    // The key of value i of set s (0 or 1).
    function key(s as Number, i as Number) as String {
        return "trip." + s + "." + i;
    }

    // The values of a timeline Trip.check has passed, in order, each as [leg, from, to]: the leg's index
    // in legs, and for a ride the run of stops from index from up to, not including, to (0, 0 for a
    // walk or a transfer). Null when the timeline is too large to store: a value estimated over
    // VALUE_MOST, or more than MOST values.
    function plan(t as Dictionary<String, Object?>) as Array<[Number, Number, Number]>? {
        var legs = t.get("legs") as Array<Dictionary<String, Object?>>;
        var parts = [] as Array<[Number, Number, Number]>;
        for (var i = 0; i < legs.size(); i++) {
            var leg = legs[i];
            if ("ride".equals(leg.get("kind"))) {
                var stops = leg.get("stops") as Array<Dictionary<String, Object?>>;
                var base = LEG_BYTES + bytes(leg.get("line")) + bytes(leg.get("dir"));
                var j = 0;
                while (j < stops.size()) {
                    var size = base + stopBytes(stops[j]);
                    if (size > VALUE_MOST) {
                        return null;
                    }
                    var k = j + 1;
                    while (k < stops.size() && size + stopBytes(stops[k]) <= RUN_BYTES) {
                        size += stopBytes(stops[k]);
                        k++;
                    }
                    parts.add([i, j, k]);
                    j = k;
                }
            } else {
                if (LEG_BYTES + bytes(leg.get("to")) + bytes(leg.get("at")) + bytes(leg.get("fromPl"))
                        + bytes(leg.get("toPl")) > VALUE_MOST) {
                    return null;
                }
                parts.add([i, 0, 0]);
            }
            if (parts.size() > MOST) {
                return null;
            }
        }
        return parts;
    }

    // A stop's share of a run's estimate.
    function stopBytes(stop as Dictionary<String, Object?>) as Number {
        return STOP_BYTES + bytes(stop.get("n")) + bytes(stop.get("pl"));
    }

    // The UTF-8 bytes of a string; 0 for anything else.
    function bytes(s as Object?) as Number {
        return s instanceof String ? (s as String).toUtf8Array().size() : 0;
    }

    // The value for one part of plan, tagged with the generation g: the leg's own fields, a ride's run
    // of stops, g and leg.
    function value(t as Dictionary<String, Object?>, part as [Number, Number, Number], g as Number)
            as Dictionary<String, Object> {
        var leg = (t.get("legs") as Array<Dictionary<String, Object?>>)[part[0]];
        var v = {} as Dictionary<String, Object>;
        var keys = leg.keys();
        for (var i = 0; i < keys.size(); i++) {
            var x = leg.get(keys[i]);
            if (x != null && !"stops".equals(keys[i])) {
                v.put(keys[i], x);
            }
        }
        if ("ride".equals(leg.get("kind"))) {
            v.put("stops", (leg.get("stops") as Array<Object>).slice(part[1], part[2]));
        }
        v.put("g", g);
        v.put("leg", part[0]);
        return v;
    }
}
