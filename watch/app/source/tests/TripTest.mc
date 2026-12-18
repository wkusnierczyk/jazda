import Toybox.Lang;
import Toybox.Test;
import Toybox.WatchUi;

// Trip: the contract's fixtures pass the check and give their essentials, span and header; what is not
// a timeline this app can read does not pass.
(:test)
module TripTest {

    function fixture(id as ResourceId) as Dictionary<String, Object?> {
        return WatchUi.loadResource(id) as Dictionary<String, Object?>;
    }

    // A small valid timeline, for the broken variants below.
    function sample() as Dictionary<String, Object?> {
        return {
            "v" => 1, "tripId" => "t_sample", "rev" => 1, "fetchedAt" => 1773295080,
            "legs" => [
                {"kind" => "walk", "to" => "Seewil", "min" => 6},
                {"kind" => "ride", "line" => "S 23", "dir" => "Talmatt", "realtime" => true, "stops" => [
                    {"n" => "Seewil", "pl" => "2", "dep" => [1773295920, 1773296040]},
                    {"n" => "Talmatt", "arr" => [1773296820, 1773296940]}
                ]},
                {"kind" => "transfer", "at" => "Talmatt", "fromPl" => "1", "toPl" => "3", "marginMin" => 4},
                {"kind" => "ride", "line" => "Bus 512", "dir" => "Oberwil", "realtime" => false, "stops" => [
                    {"n" => "Talmatt", "dep" => [1773297300, 1773297300]},
                    {"n" => "Oberwil", "arr" => [1773297900, 1773297900]}
                ]}
            ]
        } as Dictionary<String, Object?>;
    }

    function ride(t as Dictionary<String, Object?>, i as Number) as Dictionary<String, Object?> {
        return (t.get("legs") as Array<Dictionary<String, Object?>>)[i];
    }

    function stop(t as Dictionary<String, Object?>, leg as Number, i as Number) as Dictionary<String, Object?> {
        return (ride(t, leg).get("stops") as Array<Dictionary<String, Object?>>)[i];
    }

    (:test)
    function theFixturesPass(logger as Logger) as Boolean {
        var all = [Rez.JsonData.direct, Rez.JsonData.transfer, Rez.JsonData.no_live_data] as Array<ResourceId>;
        for (var i = 0; i < all.size(); i++) {
            Test.assertEqualMessage(Trip.check(fixture(all[i])), Trip.OK, "fixture " + i);
        }
        return Trip.check(sample()) == Trip.OK;
    }

    (:test)
    function theDirectRidesEssentials(logger as Logger) as Boolean {
        var s = Trip.summary(fixture(Rez.JsonData.direct));
        return same(s, ["S 23", "Talmatt", "Seewil", "2", 1773296040, "Talmatt", 1773296940, 0]);
    }

    // The first ride's line, the last ride's alighting stop, one change between; expected times.
    (:test)
    function theTransfersEssentials(logger as Logger) as Boolean {
        var s = Trip.summary(fixture(Rez.JsonData.transfer));
        return same(s, ["IC 41", "Seeburg", "Lindenau", "7", 1773297840, "Oberwil", 1773303660, 1]);
    }

    // A walk after the last ride: the trip's end is still the last ride's.
    (:test)
    function aWalkAfterTheLastRide(logger as Logger) as Boolean {
        var s = Trip.summary(fixture(Rez.JsonData.no_live_data));
        return same(s, ["IR 35", "Talmatt", "Seeburg", "3", 1773331500, "Alpweid", 1773334920, 1]);
    }

    // A boarding stop with no platform: none in the summary.
    (:test)
    function aBoardingStopWithNoPlatform(logger as Logger) as Boolean {
        var t = sample();
        stop(t, 1, 0).remove("pl");
        Test.assertEqual(Trip.check(t), Trip.OK);
        return Trip.summary(t).get(:fromPl) == null;
    }

    // From an hour before the first expected departure to the last expected arrival.
    (:test)
    function theSpan(logger as Logger) as Boolean {
        var s = Trip.span(fixture(Rez.JsonData.transfer));
        return s[0] == 1773297840 - 3600 && s[1] == 1773303660;
    }

    // got is when this tripId was first held: kept across revisions, reset for another trip.
    (:test)
    function theHeaderKeepsGotForTheSameTrip(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.direct);
        var first = Trip.index(t, null, 1000);
        Test.assertMessage("t_3c51".equals(first.get("tripId")) && first.get("rev") == 2
            && first.get("fetchedAt") == 1773295080 && first.get("v") == 1, "header " + first);
        Test.assertMessage(first.get("got") == 1000 && first.get("spanFrom") == 1773296040 - 3600
            && first.get("spanTo") == 1773296940, "got and span " + first);
        Test.assertEqualMessage(Trip.index(t, first, 2000).get("got") as Number, 1000, "same trip");
        var other = Trip.index(fixture(Rez.JsonData.transfer), first, 3000);
        return other.get("got") == 3000;
    }

    (:test)
    function anotherFormatVersionIsOutdated(logger as Logger) as Boolean {
        var t = sample();
        t.put("v", 2);
        // Whatever follows: a later format may change anything.
        t.put("legs", "anything");
        return Trip.check(t) == Trip.OUTDATED;
    }

    (:test)
    function whatIsNotATimelineIsBad(logger as Logger) as Boolean {
        var notOne = [null, "timeline", 1, [] as Array<Object>, {} as Dictionary<String, Object?>] as Array<Object?>;
        for (var i = 0; i < notOne.size(); i++) {
            Test.assertEqualMessage(Trip.check(notOne[i]), Trip.BAD, "value " + i);
        }
        return true;
    }

    // Each a field the app reads, missing or of the wrong type.
    (:test)
    function aBrokenFieldIsBad(logger as Logger) as Boolean {
        var t;
        var cases = 0;
        t = sample(); t.put("v", "1"); cases += bad(t, "v a string");
        t = sample(); t.remove("tripId"); cases += bad(t, "no tripId");
        t = sample(); t.put("tripId", ""); cases += bad(t, "empty tripId");
        t = sample(); t.put("rev", -1); cases += bad(t, "negative rev");
        t = sample(); t.put("fetchedAt", 1.5); cases += bad(t, "fetchedAt a float");
        t = sample(); t.put("legs", [] as Array<Object>); cases += bad(t, "no legs");
        t = sample(); t.put("legs", [{"kind" => "walk", "to" => "Seewil", "min" => 6}]); cases += bad(t, "no ride");
        t = sample(); var legs = t.get("legs") as Array<Object?>; legs[0] = "walk"; cases += bad(t, "a leg not an object");
        t = sample(); ride(t, 0).put("kind", "boat"); cases += bad(t, "an unknown kind");
        t = sample(); ride(t, 0).remove("min"); cases += bad(t, "a walk with no min");
        t = sample(); ride(t, 1).remove("line"); cases += bad(t, "a ride with no line");
        t = sample(); ride(t, 1).put("realtime", "yes"); cases += bad(t, "realtime a string");
        t = sample(); ride(t, 1).put("stops", [{"n" => "Seewil", "dep" => [1773295920, 1773296040]}]); cases += bad(t, "one stop");
        t = sample(); stop(t, 1, 0).remove("dep"); cases += bad(t, "a boarding stop with no departure");
        t = sample(); stop(t, 1, 1).remove("arr"); stop(t, 1, 1).put("dep", [1773296820, 1773296940]);
        cases += bad(t, "an alighting stop with no arrival");
        t = sample(); stop(t, 1, 0).put("dep", [1773295920]); cases += bad(t, "a pair of one");
        t = sample(); stop(t, 1, 0).put("dep", [1773295920, "late"]); cases += bad(t, "a pair with a string");
        t = sample(); stop(t, 1, 0).put("pl", 2); cases += bad(t, "a platform a number");
        t = sample(); stop(t, 1, 0).remove("n"); cases += bad(t, "a stop with no name");
        t = sample(); ride(t, 2).remove("marginMin"); cases += bad(t, "a transfer with no margin");
        t = sample(); ride(t, 2).put("toPl", 3); cases += bad(t, "a transfer's platform a number");
        t = sample(); t.put("fetchedAt", -2147483648); cases += bad(t, "fetchedAt negative");
        t = sample(); t.put("fetchedAt", 1577836799); cases += bad(t, "fetchedAt before 2020");
        t = sample(); stop(t, 1, 0).put("dep", [0, 1773296040]); cases += bad(t, "a planned time of 0");
        t = sample(); stop(t, 1, 1).put("arr", [1773296820, -1]); cases += bad(t, "an expected time below 0");
        return cases == 25;
    }

    function bad(t as Dictionary<String, Object?>, what as String) as Number {
        Test.assertEqualMessage(Trip.check(t), Trip.BAD, what);
        return 1;
    }

    function same(s as Dictionary<Symbol, String or Number or Null>, want as Array<String or Number>) as Boolean {
        var keys = [:line, :dir, :from, :fromPl, :dep, :to, :arr, :changes] as Array<Symbol>;
        for (var i = 0; i < keys.size(); i++) {
            var got = s.get(keys[i]);
            var w = want[i];
            var ok = w instanceof String ? (w as String).equals(got) : w == got;
            Test.assertMessage(ok, keys[i].toString() + ": got " + got + ", want " + w);
        }
        return true;
    }
}
