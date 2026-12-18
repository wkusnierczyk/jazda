import Toybox.Lang;
import Toybox.Test;
import Toybox.WatchUi;

// Age: when the data counts as old, against the direct fixture's times (docs/architecture.md, When the
// data counts as old). Its first departure is expected at 1773296040, its arrival at 1773296940: the
// monitored span from 1773292440, the near phase from 1773295140.
(:test)
module AgeTest {

    const DEP = 1773296040;
    const ARR = 1773296940;
    const FROM = 1773292440;
    const NEAR = 1773295140;

    // The direct fixture's header, as got at got, its fetchedAt at fetchedAt.
    function header(got as Number, fetchedAt as Number) as Dictionary<String, Number or String> {
        var t = WatchUi.loadResource(Rez.JsonData.direct) as Dictionary<String, Object?>;
        t.put("fetchedAt", fetchedAt);
        return Trip.index(t, null, got);
    }

    (:test)
    function theSpanAndItsPhases(logger as Logger) as Boolean {
        var i = header(FROM - 7200, FROM - 7200);
        Test.assertMessage(i.get("spanFrom") == FROM && i.get("spanTo") == ARR && FROM + Trip.SPAN_LEAD - Age.NEAR == NEAR,
            "span");
        Test.assertMessage(Age.phaseStart(FROM - 1, FROM, ARR) == null, "before");
        Test.assertMessage(Age.phaseStart(FROM, FROM, ARR) == FROM, "FROM");
        Test.assertMessage(Age.phaseStart(NEAR - 1, FROM, ARR) == FROM, "NEAR - 1");
        Test.assertMessage(Age.phaseStart(NEAR, FROM, ARR) == NEAR, "NEAR");
        Test.assertMessage(Age.phaseStart(ARR, FROM, ARR) == NEAR, "ARR");
        return Age.phaseStart(ARR + 1, FROM, ARR) == null;
    }

    // Before the span the age is never amber, however old; nor after the arrival.
    (:test)
    function neverAmberOutsideTheSpan(logger as Logger) as Boolean {
        var i = header(FROM - 86400, FROM - 86400);
        Test.assertEqual(Age.state(FROM - 1, i, FROM - 86400), Age.PLAIN);
        return Age.state(ARR + 1, i, FROM - 86400) == Age.PLAIN;
    }

    // From the span's start: amber past 12 minutes, counted from the span's start for data older than it.
    (:test)
    function amberPast12MinutesEarly(logger as Logger) as Boolean {
        var i = header(FROM - 3600, FROM - 3600);
        var launched = FROM - 3600;
        Test.assertEqual(Age.state(FROM, i, launched), Age.PLAIN);
        Test.assertEqual(Age.state(FROM + 720, i, launched), Age.PLAIN);
        Test.assertEqual(Age.state(FROM + 721, i, launched), Age.AMBER);
        // Fresh data in the span: 12 minutes from its fetchedAt.
        var fresh = header(FROM - 3600, FROM + 600);
        Test.assertEqual(Age.state(FROM + 1320, fresh, launched), Age.PLAIN);
        return Age.state(FROM + 1321, fresh, launched) == Age.AMBER;
    }

    // From 15 minutes before the first departure to the arrival: amber past 5 minutes, counted from
    // the phase's start for data older than it.
    (:test)
    function amberPast5MinutesNear(logger as Logger) as Boolean {
        var i = header(FROM, NEAR - 600);
        // Amber in the early phase already at NEAR - 1? 599 s from its fetchedAt: not past 12 minutes.
        Test.assertEqual(Age.state(NEAR - 1, i, FROM), Age.PLAIN);
        Test.assertEqual(Age.state(NEAR, i, FROM), Age.PLAIN);
        Test.assertEqual(Age.state(NEAR + 300, i, FROM), Age.PLAIN);
        Test.assertEqual(Age.state(NEAR + 301, i, FROM), Age.AMBER);
        Test.assertEqual(Age.state(ARR, i, FROM), Age.AMBER);
        return Age.state(DEP, header(FROM, DEP - 299), FROM) == Age.PLAIN;
    }

    // An app opened on an old stored trip, or a trip first got late, is not amber before it has had its
    // chance to fetch.
    (:test)
    function theLaunchAndGotDelayAmber(logger as Logger) as Boolean {
        var i = header(FROM - 3600, FROM - 3600);
        Test.assertEqual(Age.state(DEP, i, DEP - 300), Age.PLAIN);
        Test.assertEqual(Age.state(DEP, i, DEP - 301), Age.AMBER);
        var got = header(DEP - 300, FROM - 3600);
        Test.assertEqual(Age.state(DEP, got, FROM), Age.PLAIN);
        return Age.state(DEP + 1, got, FROM) == Age.AMBER;
    }

    // The fixture's own fetchedAt, 1773295080, a minute before the near phase: plain until 5 minutes
    // into it, as the session sees it.
    (:test)
    function theSessionColoursTheAge(logger as Logger) as Boolean {
        var s = new Session("jz1.sample.secret", null, null, null, FROM);
        Test.assertEqual(s.ageState(NEAR), Age.PLAIN);
        s.request(FROM, true);
        s.answer(200, {"timeline" => WatchUi.loadResource(Rez.JsonData.direct), "refreshAt" => FROM + 60}, FROM);
        Test.assertEqual(s.ageState(NEAR + 300), Age.PLAIN);
        return s.ageState(NEAR + 301) == Age.AMBER;
    }
}
