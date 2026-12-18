import Toybox.Lang;

// When the data counts as old: docs/architecture.md, The watch's fetches and the data's age, When the
// data counts as old. The age shown is the clock less fetchedAt; the colour comes from the counted
// age, the clock less the latest of fetchedAt, the start of the phase, got (when the watch first held
// this trip) and the app's launch, so that the app is never amber before it has had its chance to
// fetch. Amber only in the monitored span, and only once the counted age has passed what one missed
// fetch can leave in that phase: 12 minutes up to 15 minutes before the first departure, 5 from then
// to the arrival. Pure, so the unit tests reach it (AgeTest).
module Age {

    enum {
        // The age shown plain: fresh enough, or outside the monitored span.
        PLAIN,
        // Two fetches in a row missed, at least.
        AMBER
    }

    // The near phase starts this long before the first departure.
    const NEAR = 900;
    // The most the counted age may be before amber: before the near phase, and in it.
    const EARLY_MOST = 720;
    const NEAR_MOST = 300;

    // The start of the phase of the monitored span [spanFrom, spanTo] that now is in, or null outside
    // the span. The first departure is Trip.SPAN_LEAD after spanFrom.
    function phaseStart(now as Number, spanFrom as Number, spanTo as Number) as Number? {
        if (now < spanFrom || now > spanTo) {
            return null;
        }
        var near = spanFrom + Trip.SPAN_LEAD - NEAR;
        return now >= near ? near : spanFrom;
    }

    // The counted age at now: from the latest of the times given.
    function counted(now as Number, since as Array<Number>) as Number {
        var latest = since[0];
        for (var i = 1; i < since.size(); i++) {
            if (since[i] > latest) {
                latest = since[i];
            }
        }
        return now - latest;
    }

    // PLAIN or AMBER at now, for a trip of header index (Trip.index: fetchedAt, got, spanFrom, spanTo)
    // in an app launched at launched.
    function state(now as Number, index as Dictionary<String, Number or String>, launched as Number) as Number {
        var spanFrom = index.get("spanFrom") as Number;
        var phase = phaseStart(now, spanFrom, index.get("spanTo") as Number);
        if (phase == null) {
            return PLAIN;
        }
        var age = counted(now, [index.get("fetchedAt") as Number, phase, index.get("got") as Number, launched]);
        var most = phase == spanFrom ? EARLY_MOST : NEAR_MOST;
        return age > most ? AMBER : PLAIN;
    }
}
