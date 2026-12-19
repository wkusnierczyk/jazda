import Toybox.Lang;
import Toybox.Test;
import Toybox.WatchUi;

// Phase.at over the contract's fixtures, at the edge times: each boundary belongs to the phase it
// starts; Disrupted wins over Before, Riding and Transfer, never over Arrived.
(:test)
module PhaseTest {

    // transfer.json's expected times: IC 41 leaves Lindenau, arrives Bergdorf; RE 17 leaves Bergdorf,
    // arrives Oberwil.
    const DEP0 = 1773297840;
    const ARR0 = 1773301800;
    const DEP1 = 1773302280;
    const ARR1 = 1773303660;

    function fixture(id as ResourceId) as Dictionary<String, Object?> {
        return WatchUi.loadResource(id) as Dictionary<String, Object?>;
    }

    function leg(t as Dictionary<String, Object?>, i as Number) as Dictionary<String, Object?> {
        return (t.get("legs") as Array<Dictionary<String, Object?>>)[i];
    }

    function stop(t as Dictionary<String, Object?>, i as Number, j as Number) as Dictionary<String, Object?> {
        return (leg(t, i).get("stops") as Array<Dictionary<String, Object?>>)[j];
    }

    // The phase, the phase by the clock, the ride and the transfer in focus.
    function check(t as Dictionary<String, Object?>, now as Number, want as Array<Number>, what as String) as Number {
        var a = Phase.at(t, now);
        var got = [a.phase, a.clock, a.ride, a.transfer];
        for (var i = 0; i < want.size(); i++) {
            Test.assertEqualMessage(got[i], want[i], what + ": got " + got + ", want " + want);
        }
        return 1;
    }

    (:test)
    function theTransferTripPhaseByPhase(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        var n = 0;
        n += check(t, DEP0 - 3600, [Phase.BEFORE, Phase.BEFORE, 0, 0], "an hour before");
        n += check(t, DEP0 - 1, [Phase.BEFORE, Phase.BEFORE, 0, 0], "a second before the departure");
        n += check(t, DEP0, [Phase.RIDING, Phase.RIDING, 0, 0], "at the departure");
        n += check(t, ARR0 - 1, [Phase.RIDING, Phase.RIDING, 0, 0], "a second before the arrival");
        n += check(t, ARR0, [Phase.TRANSFER, Phase.TRANSFER, 1, 0], "at the arrival");
        n += check(t, DEP1 - 1, [Phase.TRANSFER, Phase.TRANSFER, 1, 0], "a second before the next departure");
        n += check(t, DEP1, [Phase.RIDING, Phase.RIDING, 1, -1], "at the next departure");
        n += check(t, ARR1 - 1, [Phase.RIDING, Phase.RIDING, 1, -1], "a second before the last arrival");
        n += check(t, ARR1, [Phase.ARRIVED, Phase.ARRIVED, 1, -1], "at the last arrival");
        n += check(t, ARR1 + 7200, [Phase.ARRIVED, Phase.ARRIVED, 1, -1], "two hours after");
        return n == 10;
    }

    // Expected times, not planned: IC 41 is planned to leave two minutes earlier.
    (:test)
    function thePhaseFollowsTheExpectedTimes(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        Test.assertEqual(Trip.planned(stop(t, 1, 0), "dep"), DEP0 - 120);
        return check(t, DEP0 - 60, [Phase.BEFORE, Phase.BEFORE, 0, 0], "after the planned departure") == 1;
    }

    // One ride: no transfer ever in focus.
    (:test)
    function theDirectTrip(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.direct);
        var n = 0;
        n += check(t, 1773296039, [Phase.BEFORE, Phase.BEFORE, 0, -1], "before");
        n += check(t, 1773296040, [Phase.RIDING, Phase.RIDING, 0, -1], "riding");
        n += check(t, 1773296940, [Phase.ARRIVED, Phase.ARRIVED, 0, -1], "arrived");
        return n == 3;
    }

    // A walk after the last ride is Arrived; a ride with no live data has phases all the same.
    (:test)
    function aWalkAfterTheLastRideIsArrived(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.no_live_data);
        var n = 0;
        n += check(t, 1773333180, [Phase.TRANSFER, Phase.TRANSFER, 1, 0], "the change");
        n += check(t, 1773333660, [Phase.RIDING, Phase.RIDING, 1, -1], "on the bus");
        n += check(t, 1773334920, [Phase.ARRIVED, Phase.ARRIVED, 1, -1], "at the last stop");
        return n == 3;
    }

    // A transfer predicted missed disrupts the trip from before its start until the last arrival.
    (:test)
    function aMissedTransferIsDisrupted(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        leg(t, 2).put("marginMin", -2);
        var n = 0;
        n += check(t, DEP0 - 600, [Phase.DISRUPTED, Phase.BEFORE, 0, 0], "before");
        n += check(t, DEP0 + 60, [Phase.DISRUPTED, Phase.RIDING, 0, 0], "riding");
        n += check(t, ARR0, [Phase.DISRUPTED, Phase.TRANSFER, 1, 0], "at the change");
        n += check(t, DEP1 + 60, [Phase.DISRUPTED, Phase.RIDING, 1, -1], "after the next departure");
        n += check(t, ARR1, [Phase.ARRIVED, Phase.ARRIVED, 1, -1], "never over Arrived");
        var a = Phase.at(t, DEP0);
        Test.assertEqual(a.cause, Phase.MISSED);
        Test.assertEqual(a.causeAt, 0);
        // A margin of 0 holds, tight.
        leg(t, 2).put("marginMin", 0);
        n += check(t, DEP0, [Phase.RIDING, Phase.RIDING, 0, 0], "a margin of 0");
        return n == 6;
    }

    // Expected times going backwards between rides: the next ride leaves before this one arrives. The
    // ride under way is still the first until its arrival.
    (:test)
    function aNextRideLeavingBeforeTheArrival(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        stop(t, 1, 2).put("arr", [1773301680, DEP1 + 120]);
        leg(t, 2).put("marginMin", -2);
        var n = 0;
        n += check(t, DEP1 + 60, [Phase.DISRUPTED, Phase.RIDING, 0, 0], "between the two");
        n += check(t, DEP1 + 120, [Phase.DISRUPTED, Phase.RIDING, 1, -1], "after the late arrival");
        return n == 2;
    }

    (:test)
    function aCancelledRideIsDisrupted(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        leg(t, 3).put("cancelled", true);
        var a = Phase.at(t, DEP0 + 60);
        Test.assertEqual(a.phase, Phase.DISRUPTED);
        Test.assertEqual(a.cause, Phase.CANCELLED);
        Test.assertEqual(a.causeAt, 1);
        return check(t, ARR1, [Phase.ARRIVED, Phase.ARRIVED, 1, -1], "after the last arrival") == 1;
    }

    // A boarding or alighting stop no longer served disrupts; one between does not.
    (:test)
    function aCancelledEndStopIsDisrupted(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        stop(t, 3, 2).put("cancelled", true);
        var a = Phase.at(t, DEP0 - 60);
        Test.assertEqual(a.phase, Phase.DISRUPTED);
        Test.assertEqual(a.cause, Phase.SKIPPED);
        Test.assertEqual(a.causeAt, 1);
        Test.assertEqual(a.causeStop as String, "Oberwil");
        var u = fixture(Rez.JsonData.transfer);
        stop(u, 1, 1).put("cancelled", true);
        stop(u, 3, 1).put("cancelled", true);
        return check(u, DEP0 + 60, [Phase.RIDING, Phase.RIDING, 0, 0], "a stop between") == 1;
    }

    // The first disruption in the trip's order is the one named.
    (:test)
    function theFirstDisruptionIsNamed(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        leg(t, 2).put("marginMin", -3);
        leg(t, 3).put("cancelled", true);
        Test.assertEqual(Phase.at(t, DEP0).cause, Phase.MISSED);
        stop(t, 1, 0).put("cancelled", true);
        var a = Phase.at(t, DEP0);
        return a.cause == Phase.SKIPPED && a.causeAt == 0 && "Lindenau".equals(a.causeStop);
    }

    // Two rides with no transfer between, which check lets through: no change in focus, no crash.
    (:test)
    function twoRidesWithNoTransfer(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        (t.get("legs") as Array<Object?>).remove(leg(t, 2));
        Test.assertEqual(Trip.check(t), Trip.OK);
        var n = 0;
        n += check(t, DEP0, [Phase.RIDING, Phase.RIDING, 0, -1], "riding");
        n += check(t, ARR0, [Phase.TRANSFER, Phase.TRANSFER, 1, -1], "between");
        return n == 2;
    }
}
