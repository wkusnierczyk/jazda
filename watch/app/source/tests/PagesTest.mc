import Toybox.Lang;
import Toybox.Test;
import Toybox.WatchUi;

// What the trip pages say, over the contract's fixtures: the countdown and its edges, each phase's Now
// page, the stops and their window, the change, the status colour, the data's age. Times of day go
// through Home.clock, so the tests hold in any time zone.
(:test)
module PagesTest {

    // transfer.json's expected times (PhaseTest), and its walk of 9 minutes: leave at 06:35 UTC.
    const DEP0 = 1773297840;
    const ARR0 = 1773301800;
    const DEP1 = 1773302280;
    const ARR1 = 1773303660;
    const LEAVE = 1773297300;

    function fixture(id as ResourceId) as Dictionary<String, Object?> {
        return WatchUi.loadResource(id) as Dictionary<String, Object?>;
    }

    function leg(t as Dictionary<String, Object?>, i as Number) as Dictionary<String, Object?> {
        return (t.get("legs") as Array<Dictionary<String, Object?>>)[i];
    }

    function words(lines as Array<Line>) as Array<String> {
        var out = [] as Array<String>;
        for (var i = 0; i < lines.size(); i++) {
            if (lines[i].kind != Look.BAR) {
                out.add(lines[i].words);
            }
        }
        return out;
    }

    function same(got as Array<String>, want as Array<String>, what as String) as Boolean {
        Test.assertEqualMessage(got.size(), want.size(), what + ": got " + got + ", want " + want);
        for (var i = 0; i < want.size(); i++) {
            Test.assertMessage(want[i].equals(got[i]), what + ": got " + got + ", want " + want);
        }
        return true;
    }

    function nowPage(t as Dictionary<String, Object?>, now as Number) as Array<String> {
        return words(Pages.now(t, Phase.at(t, now), now));
    }

    // ---- The countdown -----------------------------------------------------------------------------

    (:test)
    function leaveInFromThePlannedWalk(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        Test.assertEqual(Pages.countdown(t, LEAVE - 11 * 60), "Leave in 11 min");
        Test.assertEqual(Pages.countdown(t, LEAVE - 11 * 60 + 30), "Leave in 10 min");
        Test.assertEqual(Pages.countdown(t, LEAVE - 60), "Leave in 1 min");
        Test.assertEqual(Pages.countdown(t, LEAVE - 3600), "Leave in 60 min");
        return true;
    }

    // Past 60 minutes the time to leave; never "Leave in 0 min": the departure instead.
    (:test)
    function theCountdownsEdges(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        Test.assertEqual(Pages.countdown(t, LEAVE - 3660), "Leave " + Home.when(LEAVE, LEAVE - 3660));
        Test.assertEqual(Pages.countdown(t, LEAVE - 3659), "Leave in 60 min");
        Test.assertEqual(Pages.countdown(t, LEAVE - 59), "Departs in 9 min");
        Test.assertEqual(Pages.countdown(t, LEAVE), "Departs in 9 min");
        Test.assertEqual(Pages.countdown(t, DEP0 - 60), "Departs in 1 min");
        Test.assertEqual(Pages.countdown(t, DEP0 - 59), "Departs now");
        return true;
    }

    // The leave time is rounded down to the minute: a departure at :30 s with a walk of 9 minutes.
    (:test)
    function theLeaveTimeIsRoundedDown(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        ((leg(t, 1).get("stops") as Array<Dictionary<String, Object?>>)[0]).put("dep", [DEP0, DEP0 + 30]);
        // Unrounded, the leave time would be 30 s later, and this "Leave in 2 min".
        return Pages.countdown(t, LEAVE - 90).equals("Leave in 1 min");
    }

    // No walk first, or a walk of 0 minutes: the departure, a count or past 60 minutes its time.
    (:test)
    function noWalkCountsToTheDeparture(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.no_live_data);
        var dep = 1773331500;
        Test.assertEqual(Pages.countdown(t, dep - 600), "Departs in 10 min");
        Test.assertEqual(Pages.countdown(t, dep - 3600), "Departs in 60 min");
        Test.assertEqual(Pages.countdown(t, dep - 3660), "Departs " + Home.when(dep, dep - 3660));
        var u = fixture(Rez.JsonData.transfer);
        leg(u, 0).put("min", 0);
        return Pages.countdown(u, LEAVE - 600).equals("Departs in 19 min");
    }

    // ---- Now, phase by phase -----------------------------------------------------------------------

    (:test)
    function nowBefore(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        return same(nowPage(t, LEAVE - 300), ["BEFORE DEPARTURE", "Leave in 5 min",
            "IC 41 · Pl 7 · " + Home.clock(DEP0) + " +2'", "Walk 9 min"], "before");
    }

    // Between Lindenau and Mühlegg: Mühlegg next; Bergdorf, the change, with its delay; the trip's end.
    (:test)
    function nowRiding(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        return same(nowPage(t, DEP0 + 600), ["ON IC 41", "Next Mühlegg " + Home.clock(1773300000),
            "Bergdorf · " + Home.clock(ARR0) + " +2'", "Arrive Oberwil " + Home.clock(ARR1)], "riding");
    }

    // Standing at Mühlegg, the next stop is the one after it.
    (:test)
    function standingAtAStop(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        return nowPage(t, 1773300060)[1].equals("Next Bergdorf " + Home.clock(ARR0));
    }

    (:test)
    function nowAtTheChange(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        return same(nowPage(t, ARR0 + 60), ["CHANGING AT BERGDORF", "Pl 4 → Pl 11",
            "RE 17 · " + Home.clock(DEP1) + " · 7 min", "Arrive Oberwil " + Home.clock(ARR1)], "transfer");
    }

    // On the last ride, its platform at the end.
    (:test)
    function nowOnTheLastRide(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        return same(nowPage(t, DEP1 + 60), ["ON RE 17", "Next Ried " + Home.clock(1773302940),
            "Oberwil · " + Home.clock(ARR1), "Oberwil · Pl 2"], "last ride");
    }

    (:test)
    function nowArrived(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        same(nowPage(t, ARR1 + 300), ["ARRIVED", "Arrived in Oberwil", Home.clock(ARR1) + " · on time",
            "Trip removed in 55 min"], "arrived");
        var d = fixture(Rez.JsonData.direct);
        return nowPage(d, 1773296940 + 1)[2].equals(Home.clock(1773296940) + " · 2 min late");
    }

    // A ride with no live data says so, and claims no punctuality on arrival.
    (:test)
    function timetableOnly(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.no_live_data);
        Test.assertMessage(nowPage(t, 1773331500 + 60).indexOf("Timetable only") < 0, "IR 35 has live data");
        same(nowPage(t, 1773333660 + 60), ["ON BUS 512", "Next Dorfplatz " + Home.clock(1773334200),
            "Alpweid · " + Home.clock(1773334920), "Timetable only"], "on the bus");
        Test.assertMessage(nowPage(t, 1773333180 + 60).indexOf("Timetable only") >= 0, "at the change, the bus ahead");
        return same(nowPage(t, 1773334920 + 60), ["ARRIVED", "Arrived in Alpweid", Home.clock(1773334920),
            "Timetable only", "Trip removed in 59 min"], "arrived by bus");
    }

    // A disruption with the ride in focus a bus with no live data: still "Timetable only".
    (:test)
    function disruptedTimetableOnly(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.no_live_data);
        leg(t, 1).put("marginMin", -1);
        return same(nowPage(t, 1773333180 + 60), ["CONNECTION LOST", "Connection lost", "1 min short at Bergdorf",
            "Timetable only", "Plan again in the web app"], "missed, onto a bus");
    }

    (:test)
    function nowDisrupted(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        leg(t, 2).put("marginMin", -3);
        same(nowPage(t, DEP0 + 60), ["CONNECTION LOST", "Connection lost", "3 min short at Bergdorf",
            "Plan again in the web app"], "missed");
        var c = fixture(Rez.JsonData.transfer);
        leg(c, 3).put("cancelled", true);
        same(nowPage(c, DEP0 + 60), ["DISRUPTED", "RE 17 cancelled", "Bergdorf · " + Home.clock(DEP1),
            "Plan again in the web app"], "cancelled");
        var k = fixture(Rez.JsonData.transfer);
        ((leg(k, 1).get("stops") as Array<Dictionary<String, Object?>>)[2]).put("cancelled", true);
        return same(nowPage(k, DEP0 - 60), ["DISRUPTED", "IC 41 skips Bergdorf", "Plan again in the web app"], "skipped");
    }

    // The bar: none before, half way along the ride, full at the change.
    (:test)
    function theBar(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        Test.assertEqual(bar(t, LEAVE), 0);
        Test.assertEqual(bar(t, DEP0 + (ARR0 - DEP0) / 2), 500);
        return bar(t, ARR0) == 1000;
    }

    function bar(t as Dictionary<String, Object?>, now as Number) as Number {
        var lines = Pages.now(t, Phase.at(t, now), now);
        for (var i = 0; i < lines.size(); i++) {
            if (lines[i].kind == Look.BAR) {
                return lines[i].fill;
            }
        }
        return -1;
    }

    // ---- Stops -------------------------------------------------------------------------------------

    (:test)
    function theStopsOfTheRideUnderWay(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        var p = Pages.stops(t, Phase.at(t, DEP0 + 600), DEP0 + 600);
        same(words(p.lines), ["IC 41 · Lindenau → Bergdorf"], "title");
        Test.assertEqual(p.next, 1);
        Test.assertEqual(states(p).toString(), [Pages.PASSED, Pages.NEXT, Pages.AHEAD].toString());
        Test.assertEqual(p.row(0).time, Home.clock(DEP0));
        return p.row(1).name.equals("Mühlegg") && p.row(1).time.equals(Home.clock(1773300000));
    }

    // At the change, the next ride, nothing passed; once arrived, everything passed.
    (:test)
    function theStopsAtTheChangeAndAfter(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        var p = Pages.stops(t, Phase.at(t, ARR0 + 60), ARR0 + 60);
        Test.assertEqual(words(p.lines)[0], "RE 17 · Bergdorf → Oberwil");
        Test.assertEqual(states(p).toString(), [Pages.NEXT, Pages.AHEAD, Pages.AHEAD].toString());
        var q = Pages.stops(t, Phase.at(t, ARR1 + 60), ARR1 + 60);
        Test.assertEqual(q.next, -1);
        return states(q).toString().equals([Pages.PASSED, Pages.PASSED, Pages.PASSED].toString());
    }

    // A stop no longer served is marked, and skipped for the next; a ride with no live data says so.
    (:test)
    function aDroppedStopAndTimetableOnly(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        ((leg(t, 1).get("stops") as Array<Dictionary<String, Object?>>)[1]).put("cancelled", true);
        var p = Pages.stops(t, Phase.at(t, DEP0 + 60), DEP0 + 60);
        Test.assertEqual(states(p).toString(), [Pages.PASSED, Pages.DROPPED, Pages.NEXT].toString());
        var u = fixture(Rez.JsonData.no_live_data);
        var q = Pages.stops(u, Phase.at(u, 1773333660 + 60), 1773333660 + 60);
        return same(words(q.lines), ["Bus 512 · Bergdorf → Alpweid", "Timetable only"], "bus");
    }

    function states(p as StopsPage) as Array<Number> {
        var out = [] as Array<Number>;
        for (var i = 0; i < p.count; i++) {
            out.add(p.row(i).state);
        }
        return out;
    }

    // All when they fit; else from the stop before the next, as far as the last allows.
    (:test)
    function theStopsWindow(logger as Logger) as Boolean {
        Test.assertEqual(Pages.window(3, 1, 5), 0);
        Test.assertEqual(Pages.window(10, 0, 4), 0);
        Test.assertEqual(Pages.window(10, 1, 4), 0);
        Test.assertEqual(Pages.window(10, 5, 4), 4);
        Test.assertEqual(Pages.window(10, 9, 4), 6);
        Test.assertEqual(Pages.window(10, -1, 4), 6);
        return Pages.window(10, 5, 0) == 0;
    }

    // ---- Change ------------------------------------------------------------------------------------

    (:test)
    function theChangeAhead(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        var lines = Pages.change(t, Phase.at(t, LEAVE));
        same(words(lines), ["Change at Bergdorf", "Pl 4 → Pl 11", "Holds", "6 min to spare", "Held on 94% of recent days"], "holds");
        return lines[2].colour == Look.GREEN;
    }

    (:test)
    function aTightAndAMissedChange(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        leg(t, 2).put("marginMin", 1);
        var tight = Pages.change(t, Phase.at(t, LEAVE));
        Test.assertEqual(tight[2].words, "Tight");
        Test.assertEqual(tight[2].colour, Look.AMBER);
        leg(t, 2).put("marginMin", -2);
        var missed = Pages.change(t, Phase.at(t, LEAVE));
        same(words(missed), ["Change at Bergdorf", "Pl 4 → Pl 11", "Missed", "IC 41 arrives " + Home.clock(ARR0),
            "RE 17 leaves " + Home.clock(DEP1)], "missed");
        return missed[2].colour == Look.RED;
    }

    // No history, a platform not known, the ride after with no live data.
    (:test)
    function aChangeWithLessKnown(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.no_live_data);
        leg(t, 1).remove("toPl");
        return same(words(Pages.change(t, Phase.at(t, 1773331000))), ["Change at Bergdorf", "Pl 6 → Pl ?", "Holds",
            "4 min to spare", "Timetable only"], "less known");
    }

    (:test)
    function noChange(logger as Logger) as Boolean {
        var d = fixture(Rez.JsonData.direct);
        same(words(Pages.change(d, Phase.at(d, 1773296000))), ["No change on this trip"], "direct");
        var t = fixture(Rez.JsonData.transfer);
        return same(words(Pages.change(t, Phase.at(t, DEP1))), ["No more changes"], "after the last");
    }

    // From the arrival at a missed change, Change keeps to it and Stops to the ride after it, none of
    // whose stops is passed: the user is not on it; the bar stays full.
    (:test)
    function aMissedChangeReached(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        leg(t, 2).put("marginMin", -3);
        var moments = [ARR0 + 60, DEP1 + 60] as Array<Number>;
        for (var i = 0; i < moments.size(); i++) {
            var now = moments[i];
            var a = Phase.at(t, now);
            same(words(Pages.change(t, a)), ["Change at Bergdorf", "Pl 4 → Pl 11", "Missed", "IC 41 arrives " + Home.clock(ARR0),
                "RE 17 leaves " + Home.clock(DEP1)], "change " + i);
            var p = Pages.stops(t, a, now);
            same(words(p.lines), ["RE 17 · Bergdorf → Oberwil", "Missed"], "stops " + i);
            Test.assertEqual(states(p).toString(), [Pages.AHEAD, Pages.AHEAD, Pages.AHEAD].toString());
            Test.assertEqual(bar(t, now), 1000);
        }
        // Before the arrival, the ride under way is still the one before.
        return Pages.stops(t, Phase.at(t, DEP0 + 60), DEP0 + 60).next == 1;
    }

    // A cancelled ride reached by the clock: Stops keeps to it, nothing passed; Change to the change
    // onto it; the bar empty.
    (:test)
    function aCancelledRideReached(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        leg(t, 3).put("cancelled", true);
        var a = Phase.at(t, DEP1 + 60);
        var p = Pages.stops(t, a, DEP1 + 60);
        same(words(p.lines), ["RE 17 · Bergdorf → Oberwil", "Cancelled"], "stops");
        Test.assertEqual(states(p).toString(), [Pages.AHEAD, Pages.AHEAD, Pages.AHEAD].toString());
        same(words(Pages.change(t, a)), ["Change at Bergdorf", "Pl 4 → Pl 11", "Cancelled", "RE 17 cancelled"], "change");
        Test.assertEqual(bar(t, DEP1 + 60), 0);
        // The first ride cancelled: from its departure on.
        var u = fixture(Rez.JsonData.transfer);
        leg(u, 1).put("cancelled", true);
        Test.assertEqual(Pages.stops(u, Phase.at(u, DEP0 - 60), DEP0 - 60).next, 0);
        var q = Pages.stops(u, Phase.at(u, DEP1 + 60), DEP1 + 60);
        same(words(q.lines), ["IC 41 · Lindenau → Bergdorf", "Cancelled"], "first ride");
        return q.next == Pages.IDLE;
    }

    // A boarding stop no longer served, reached: Stops says so.
    (:test)
    function aSkippedBoardingStopReached(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        ((leg(t, 3).get("stops") as Array<Dictionary<String, Object?>>)[0]).put("cancelled", true);
        var p = Pages.stops(t, Phase.at(t, ARR0 + 60), ARR0 + 60);
        return same(words(p.lines), ["RE 17 · Bergdorf → Oberwil", "RE 17 skips Bergdorf"], "skipped");
    }

    // A change into a cancelled ride, or at a stop no longer served, is broken whatever its margin.
    (:test)
    function aChangeBrokenByACancellation(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        leg(t, 3).put("cancelled", true);
        var lines = Pages.change(t, Phase.at(t, LEAVE));
        same(words(lines), ["Change at Bergdorf", "Pl 4 → Pl 11", "Cancelled", "RE 17 cancelled"], "ride after");
        Test.assertEqual(lines[2].colour, Look.RED);
        var u = fixture(Rez.JsonData.transfer);
        ((leg(u, 3).get("stops") as Array<Dictionary<String, Object?>>)[0]).put("cancelled", true);
        same(words(Pages.change(u, Phase.at(u, LEAVE))), ["Change at Bergdorf", "Pl 4 → Pl 11", "Cancelled",
            "RE 17 skips Bergdorf"], "boarding stop after");
        var v = fixture(Rez.JsonData.transfer);
        leg(v, 1).put("cancelled", true);
        same(words(Pages.change(v, Phase.at(v, LEAVE))), ["Change at Bergdorf", "Pl 4 → Pl 11", "Cancelled",
            "IC 41 cancelled"], "ride before");
        var w = fixture(Rez.JsonData.transfer);
        ((leg(w, 1).get("stops") as Array<Dictionary<String, Object?>>)[2]).put("cancelled", true);
        return same(words(Pages.change(w, Phase.at(w, LEAVE))), ["Change at Bergdorf", "Pl 4 → Pl 11", "Cancelled",
            "IC 41 skips Bergdorf"], "alighting stop before");
    }

    // A time not on today's date has its weekday; today's does not.
    (:test)
    function anotherDayHasItsWeekday(logger as Logger) as Boolean {
        Test.assertEqual(Home.when(DEP0, DEP0 - 60), Home.clock(DEP0));
        var later = Home.when(DEP0, DEP0 - 2 * 86400);
        Test.assertMessage(later.length() > 6 && Home.clock(DEP0).equals(later.substring(later.length() - 5, null)),
            "two days ahead: " + later);
        var u = fixture(Rez.JsonData.no_live_data);
        var dep = 1773331500;
        return Pages.countdown(u, dep - 2 * 86400).equals("Departs " + Home.when(dep, dep - 2 * 86400));
    }

    // The trip is ended at Fetcher's next wake, up to 30 s after GRACE: never "in 0 min" meanwhile.
    (:test)
    function removedInIsNeverZero(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        var w = nowPage(t, ARR1 + Trip.GRACE + 20);
        return w[w.size() - 1].equals("Trip removed in 1 min");
    }

    // Stop names reach the titles in capitals, beyond ASCII too.
    (:test)
    function capitalsBeyondAscii(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        leg(t, 2).put("at", "Genève");
        return nowPage(t, ARR0 + 60)[0].equals("CHANGING AT GENÈVE");
    }

    // ---- Status, age, pieces -----------------------------------------------------------------------

    // IC 41 leaves 2 minutes late: amber before and riding; RE 17 on time: green; a tight change ahead:
    // amber; arrived on time: green, late: amber; disrupted: red.
    (:test)
    function theStatusColour(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        Test.assertEqual(status(t, LEAVE), Look.AMBER);
        Test.assertEqual(status(t, DEP0 + 60), Look.AMBER);
        Test.assertEqual(status(t, DEP1 + 60), Look.GREEN);
        Test.assertEqual(status(t, ARR1), Look.GREEN);
        var d = fixture(Rez.JsonData.direct);
        Test.assertEqual(status(d, 1773296940), Look.AMBER);
        var u = fixture(Rez.JsonData.no_live_data);
        Test.assertEqual(status(u, 1773331000), Look.GREEN);
        leg(u, 1).put("marginMin", 1);
        Test.assertEqual(status(u, 1773331000), Look.AMBER);
        leg(u, 1).put("marginMin", -1);
        return status(u, 1773331000) == Look.RED;
    }

    function status(t as Dictionary<String, Object?>, now as Number) as Number {
        return Pages.status(t, Phase.at(t, now));
    }

    (:test)
    function theAgeLine(logger as Logger) as Boolean {
        var plain = Pages.age(1000, 1000 + 125, Age.PLAIN, false);
        Test.assertEqual(plain.size(), 1);
        Test.assertEqual(plain[0].words, "Data 2 min old");
        Test.assertEqual(plain[0].colour, Look.MUTED);
        var old = Pages.age(1000, 1000 + 725, Age.AMBER, true);
        Test.assertEqual(old.size(), 2);
        Test.assertEqual(old[0].words, "Offline");
        Test.assertEqual(old[1].words, "Data 12 min old");
        return old[0].colour == Look.AMBER && old[1].colour == Look.AMBER;
    }

    (:test)
    function thePagesGoRound(logger as Logger) as Boolean {
        Test.assertEqual(Pages.turn(Pages.NOW, 1), Pages.STOPS);
        Test.assertEqual(Pages.turn(Pages.CHANGE, 1), Pages.NOW);
        return Pages.turn(Pages.NOW, -1) == Pages.CHANGE;
    }

    (:test)
    function piecesRoundDown(logger as Logger) as Boolean {
        Test.assertEqual(Pages.floorTo(125, 60), 120);
        Test.assertEqual(Pages.floorTo(-1, 60), -60);
        Test.assertEqual(Pages.floorTo(-60, 60), -60);
        Test.assertEqual(Pages.minutesTo(1000 + 59, 1000), "now");
        Test.assertEqual(Pages.minutesTo(1000 + 60, 1000), "1 min");
        return Pages.join(["a", null, "b"] as Array<String?>).equals("a · b");
    }
}
