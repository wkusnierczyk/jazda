import Toybox.Lang;

// Where a trip stands at a moment: its phase (docs/trip-timeline.md, Phase), a pure function of the
// timeline and the clock, and which ride and which change the pages are about. Pure, so the unit tests
// reach it with the contract's fixtures and edge times (PhaseTest).
//
// By the clock, on expected times: Before until the first ride's departure; Riding from a ride's
// departure to its arrival; Transfer from an arrival to the next ride's departure; Arrived from the
// last ride's arrival. A boundary belongs to the phase it starts: at the departure the trip is Riding,
// at the arrival Transfer (or Arrived). A walk before the first ride is Before, one after the last is
// Arrived.
//
// Disrupted wins over Before, Riding and Transfer, never over Arrived: a transfer whose marginMin is
// below zero, a cancelled ride, or a ride whose boarding or alighting stop is cancelled, anywhere in
// the trip, since the trip as planned no longer holds from there. A cancelled stop between boarding
// and alighting does not disrupt it: the user stays on board. The first disruption in the trip's order
// is the one the pages name.
module Phase {

    enum {
        BEFORE,
        RIDING,
        TRANSFER,
        DISRUPTED,
        ARRIVED
    }

    // What disrupts a trip, if anything.
    enum {
        // Nothing.
        INTACT,
        // A transfer predicted missed: marginMin below zero.
        MISSED,
        // A whole ride cancelled.
        CANCELLED,
        // A ride no longer serves its boarding or alighting stop.
        SKIPPED
    }

    // Where trip t stands at now (Unix seconds). t has passed Trip.check.
    function at(t as Dictionary<String, Object?>, now as Number) as TripAt {
        var rides = Trip.rides(t);
        var transfers = Trip.transfers(t);
        var a = new TripAt();
        var n = rides.size();
        var last = n - 1;
        if (now < Trip.expected(Trip.firstStop(rides[0]), "dep")) {
            a.clock = BEFORE;
            a.ride = 0;
            a.transfer = n > 1 ? 0 : -1;
        } else if (now >= Trip.expected(Trip.lastStop(rides[last]), "arr")) {
            a.clock = ARRIVED;
            a.ride = last;
            a.transfer = -1;
        } else {
            // The first ride not yet arrived at now: under way, or not yet left after a change. A ride
            // that leaves before the one before it arrives (a missed transfer) is taken from the
            // arrival on; the trip is Disrupted then anyway.
            for (var i = 0; i < n; i++) {
                if (now < Trip.expected(Trip.lastStop(rides[i]), "arr")) {
                    a.ride = i;
                    if (now >= Trip.expected(Trip.firstStop(rides[i]), "dep")) {
                        a.clock = RIDING;
                        a.transfer = i < last ? i : -1;
                    } else {
                        a.clock = TRANSFER;
                        a.transfer = i - 1;
                    }
                    break;
                }
            }
        }
        // Only a transfer that is there: the contract puts one between each two rides, which check
        // does not test.
        if (a.transfer >= transfers.size()) {
            a.transfer = -1;
        }
        a.phase = a.clock;
        if (a.clock != ARRIVED) {
            disruption(rides, transfers, a);
            if (a.cause != INTACT) {
                a.phase = DISRUPTED;
            }
        }
        return a;
    }

    // Sets a's cause, the first disruption in the trip's order: ride 0, the transfer after it, ride 1,
    // and so on.
    function disruption(rides as Array<Dictionary<String, Object?>>, transfers as Array<Dictionary<String, Object?>>,
            a as TripAt) as Void {
        for (var i = 0; i < rides.size(); i++) {
            var r = rides[i];
            if (Trip.isCancelled(r)) {
                a.cause = CANCELLED;
                a.causeAt = i;
                return;
            }
            var first = Trip.firstStop(r);
            var end = Trip.lastStop(r);
            if (Trip.isCancelled(first) || Trip.isCancelled(end)) {
                a.cause = SKIPPED;
                a.causeAt = i;
                a.causeStop = (Trip.isCancelled(first) ? first : end).get("n") as String;
                return;
            }
            if (i < transfers.size()) {
                var m = transfers[i].get("marginMin");
                if (m instanceof Number && m < 0) {
                    a.cause = MISSED;
                    a.causeAt = i;
                    return;
                }
            }
        }
    }
}

// What Phase.at finds.
class TripAt {

    // The phase (Phase.BEFORE ... Phase.ARRIVED), and the phase by the clock alone, which is the same
    // unless the trip is Disrupted.
    var phase as Number = Phase.BEFORE;
    var clock as Number = Phase.BEFORE;
    // The ride the pages are about, an index into Trip.rides: the next one Before, the one under way
    // Riding, the next one at a Transfer, the last one Arrived.
    var ride as Number = 0;
    // The change the pages are about, an index into Trip.transfers, or -1 when none lies ahead: the
    // one after the ride Before and Riding, the one under way at a Transfer.
    var transfer as Number = -1;
    // What disrupts the trip (Phase.INTACT when nothing does); the ride it concerns (CANCELLED,
    // SKIPPED) or the transfer (MISSED), as an index; and the stop no longer served (SKIPPED).
    var cause as Number = Phase.INTACT;
    var causeAt as Number = -1;
    var causeStop as String? = null;

    function initialize() {
    }
}
