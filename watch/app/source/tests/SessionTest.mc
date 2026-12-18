import Toybox.Lang;
import Toybox.Test;
import Toybox.WatchUi;

// Session: pairing, the active trip's read and every kind of answer, driven with made-up answers in
// the shapes of docs/api.md and the contract's fixtures. Sample values only.
(:test)
module SessionTest {

    const NOW = 1773296000;
    const TOKEN = "jz1.sample.secret";
    const SECRET = "sample-claim-secret";

    function unpaired() as Session {
        return new Session(null, null, null, null, NOW);
    }

    function paired() as Session {
        return new Session(TOKEN, "sample-device", null, null, NOW);
    }

    function codeAnswer() as Dictionary<String, Object?> {
        return {"code" => "K7M3QX", "claimSecret" => SECRET, "expiresAt" => "2026-03-02T07:35:00.000Z",
            "pollSeconds" => 5} as Dictionary<String, Object?>;
    }

    function tripAnswer(refreshAt as Number?) as Dictionary<String, Object?> {
        var d = {"timeline" => WatchUi.loadResource(Rez.JsonData.direct)} as Dictionary<String, Object?>;
        if (refreshAt != null) {
            d.put("refreshAt", refreshAt);
        }
        return d;
    }

    // Sends the request due at now and answers it.
    function round(s as Session, now as Number, code as Number, data as Object?) as Number {
        var kind = s.request(now, true);
        s.answer(code, data, now);
        return kind;
    }

    // The whole pairing: a code at once, polled until paired, then the trip at once.
    (:test)
    function pairingFromCodeToTrip(logger as Logger) as Boolean {
        var s = unpaired();
        Test.assertEqual(s.status(NOW), Session.GETTING_CODE);
        Test.assertEqual(round(s, NOW, 201, codeAnswer()), Session.CODE);
        Test.assertMessage("K7M3QX".equals(s.code) && SECRET.equals(s.claimSecret) && s.changed, "code kept");
        Test.assertEqual(s.status(NOW), Session.WAITING);
        // Not before pollSeconds.
        Test.assertEqual(s.request(NOW + 4, true), Session.NONE);
        Test.assertEqual(round(s, NOW + 5, 200, {"status" => "pending", "pollSeconds" => 5}), Session.CLAIM);
        Test.assertEqual(s.due, NOW + 10);
        var paired = {"status" => "paired", "token" => TOKEN, "pairedWith" => "Sample laptop",
            "device" => {"id" => "sample-device", "kind" => "watch-app"}};
        Test.assertEqual(round(s, NOW + 10, 200, paired), Session.CLAIM);
        Test.assertMessage(TOKEN.equals(s.token) && "sample-device".equals(s.deviceId)
            && "Sample laptop".equals(s.pairedWith) && s.code == null && s.claimSecret == null, "paired");
        Test.assertEqual(s.status(NOW), Session.LOADING);
        Test.assertEqual(round(s, NOW + 10, 200, tripAnswer(NOW + 60)), Session.TRIP);
        Test.assertMessage(s.trip != null && s.status(NOW) == Session.FINE, "trip held");
        return s.due == NOW + 75;
    }

    // pollSeconds is kept within 5 s and 60 s; without it, 5 s.
    (:test)
    function thePollInterval(logger as Logger) as Boolean {
        var s = unpaired();
        round(s, NOW, 201, codeAnswer());
        round(s, NOW + 5, 200, {"status" => "pending", "pollSeconds" => 1});
        Test.assertEqual(s.due, NOW + 10);
        round(s, NOW + 10, 200, {"status" => "pending", "pollSeconds" => 600});
        Test.assertEqual(s.due, NOW + 70);
        round(s, NOW + 70, 200, {"status" => "pending"});
        return s.due == NOW + 75;
    }

    // A claim answered 404 (expired, the window passed, revoked) or 400: a new code, at once.
    (:test)
    function anEndedPairingAsksForANewCode(logger as Logger) as Boolean {
        var codes = [404, 400] as Array<Number>;
        for (var i = 0; i < codes.size(); i++) {
            var s = unpaired();
            round(s, NOW, 201, codeAnswer());
            s.changed = false;
            round(s, NOW + 5, codes[i], null);
            Test.assertMessage(s.code == null && s.claimSecret == null && s.changed, "forgotten " + codes[i]);
            Test.assertEqual(s.request(NOW + 5, true), Session.CODE);
        }
        return true;
    }

    // A failed claim keeps the code shown, and backs off.
    (:test)
    function aFailedClaimKeepsTheCode(logger as Logger) as Boolean {
        var s = unpaired();
        round(s, NOW, 201, codeAnswer());
        round(s, NOW + 5, -104, null);
        Test.assertMessage("K7M3QX".equals(s.code) && s.status(NOW) == Session.FAILING && s.failure == -104, "kept");
        Test.assertEqual(s.due, NOW + 35);
        return s.request(NOW + 35, true) == Session.CLAIM;
    }

    // A code answer that is not one is a failure: no code, backed off.
    (:test)
    function aBrokenCodeAnswerIsAFailure(logger as Logger) as Boolean {
        var answers = [[201, null], [201, "K7M3QX"], [201, {"code" => "K7M3QX"}], [200, codeAnswer()],
            [429, null], [503, null], [0, null]] as Array<Array<Object?>>;
        for (var i = 0; i < answers.size(); i++) {
            var s = unpaired();
            round(s, NOW, answers[i][0] as Number, answers[i][1] as Object?);
            Test.assertMessage(s.code == null && s.step > 0, "answer " + i);
        }
        return true;
    }

    // A stored pairing under way resumes with a claim; a stored token fetches the trip at once.
    (:test)
    function whatWasStoredResumes(logger as Logger) as Boolean {
        var s = new Session(null, null, "K7M3QX", SECRET, NOW);
        s.codeAt = NOW - 60;
        Test.assertEqual(s.status(NOW), Session.WAITING);
        Test.assertEqual(s.request(NOW, true), Session.CLAIM);
        // A code without its secret is no pairing.
        Test.assertEqual(new Session(null, null, "K7M3QX", null, NOW).request(NOW, true), Session.CODE);
        // A token wins over a stale pairing.
        return new Session(TOKEN, null, "K7M3QX", SECRET, NOW).request(NOW, true) == Session.TRIP;
    }

    // refreshAt is used whenever present, within 30 s and 5 minutes; without it, 5 minutes.
    (:test)
    function theNextFetchFollowsRefreshAt(logger as Logger) as Boolean {
        var s = paired();
        round(s, NOW, 200, tripAnswer(NOW + 100));
        Test.assertEqual(s.due, NOW + 115);
        round(s, NOW + 115, 200, tripAnswer(NOW + 110));
        Test.assertEqual(s.due, NOW + 145);
        round(s, NOW + 145, 200, tripAnswer(NOW + 9000));
        Test.assertEqual(s.due, NOW + 445);
        round(s, NOW + 445, 200, tripAnswer(null));
        Test.assertEqual(s.due, NOW + 745);
        // refreshAt not a number is no refreshAt.
        var d = tripAnswer(null);
        d.put("refreshAt", "soon");
        round(s, NOW + 745, 200, d);
        return s.due == NOW + 1045;
    }

    // No active trip: a 200 with a null timeline, with or without refreshAt; not a failure.
    (:test)
    function noActiveTrip(logger as Logger) as Boolean {
        var s = paired();
        round(s, NOW, 200, tripAnswer(NOW + 60));
        round(s, NOW + 75, 200, {"timeline" => null});
        Test.assertMessage(s.trip == null && s.index == null && s.status(NOW) == Session.NO_TRIP && s.step == 0, "none");
        Test.assertEqual(s.due, NOW + 375);
        round(s, NOW + 375, 200, {"timeline" => null, "refreshAt" => NOW + 675});
        return s.due == NOW + 675 && s.status(NOW) == Session.NO_TRIP;
    }

    // A timeline of a later format: no trip shown, the app says to update; read again on the cadence.
    (:test)
    function aLaterFormatSaysUpdate(logger as Logger) as Boolean {
        var s = paired();
        round(s, NOW, 200, {"timeline" => {"v" => 2}, "refreshAt" => NOW + 60});
        return s.trip == null && s.status(NOW) == Session.OUTDATED && s.step == 0 && s.due == NOW + 75;
    }

    // A 401: the token is forgotten, and a new code asked for at once.
    (:test)
    function a401PairsAgain(logger as Logger) as Boolean {
        var s = paired();
        round(s, NOW, 200, tripAnswer(NOW + 60));
        s.changed = false;
        round(s, NOW + 75, 401, null);
        Test.assertMessage(s.token == null && s.deviceId == null && s.trip == null && s.unpaired && s.changed, "unpaired");
        Test.assertEqual(s.status(NOW), Session.GETTING_CODE);
        return s.request(NOW + 75, true) == Session.CODE;
    }

    // Every other status is a failure, the catch-all row: the trip held is kept, and the read backs
    // off. UNKNOWN_ERROR is 0, and is no success.
    (:test)
    function everyOtherStatusIsAFailure(logger as Logger) as Boolean {
        var codes = [0, -1, -2, -104, -300, -400, -402, -403, -1001, 201, 204, 400, 403, 404, 405, 413, 429,
            500, 502, 503] as Array<Number>;
        for (var i = 0; i < codes.size(); i++) {
            var s = paired();
            round(s, NOW, 200, tripAnswer(NOW + 60));
            round(s, NOW + 75, codes[i], codes[i] == 201 || codes[i] == 204 ? tripAnswer(null) : null);
            Test.assertMessage(s.trip != null && s.status(NOW) == Session.FAILING && s.failure == codes[i],
                "code " + codes[i]);
            Test.assertEqualMessage(s.due, NOW + 75 + (codes[i] == 429 ? 60 : 30), "code " + codes[i]);
        }
        return true;
    }

    // A 200 that is not the read's answer is a failure too: no timeline key, a body not an object, a
    // timeline that does not pass the check.
    (:test)
    function aBrokenReadIsAFailure(logger as Logger) as Boolean {
        var bodies = [null, "ok", {} as Dictionary<String, Object?>, {"trip" => null},
            {"timeline" => "t_3c51"}, {"timeline" => {"v" => 1, "tripId" => "t", "rev" => 1}}] as Array<Object?>;
        for (var i = 0; i < bodies.size(); i++) {
            var s = paired();
            round(s, NOW, 200, bodies[i]);
            Test.assertMessage(s.trip == null && s.status(NOW) == Session.FAILING && s.failure == 200, "body " + i);
        }
        return true;
    }

    // Failures in a row back off 30, 60, 120, 240 s, then 5 minutes; an answer resets the count.
    (:test)
    function failuresBackOffAndAnAnswerResets(logger as Logger) as Boolean {
        var s = paired();
        var now = NOW;
        var waits = [30, 60, 120, 240, 300, 300] as Array<Number>;
        for (var i = 0; i < waits.size(); i++) {
            round(s, now, -2, null);
            Test.assertEqualMessage(s.due - now, waits[i], "failure " + (i + 1));
            now = s.due;
        }
        round(s, now, 200, tripAnswer(null));
        Test.assertMessage(s.step == 0 && s.failure == null, "reset");
        round(s, s.due, 503, null);
        return s.due - (now + 300) == 30;
    }

    // Nothing is sent while no connection is up; the request due goes at the first look that finds one.
    (:test)
    function offlineSendsNothing(logger as Logger) as Boolean {
        var s = paired();
        Test.assertEqual(s.request(NOW, false), Session.NONE);
        Test.assertMessage(s.offline && s.status(NOW) == Session.OFFLINE, "offline");
        // Looks every 30 s, not at the request due.
        Test.assertEqual(s.wake(NOW), 30);
        Test.assertEqual(s.request(NOW + 30, true), Session.TRIP);
        return !s.offline;
    }

    // One request at a time: none while one is in flight, and the wake is the 30 s look meanwhile.
    (:test)
    function oneRequestAtATime(logger as Logger) as Boolean {
        var s = paired();
        Test.assertEqual(s.request(NOW, true), Session.TRIP);
        Test.assertEqual(s.request(NOW + 1, true), Session.NONE);
        Test.assertEqual(s.wake(NOW + 1), 30);
        s.answer(200, tripAnswer(NOW + 60), NOW + 2);
        return s.wake(NOW + 2) == 30 && s.wake(NOW + 60) == 15;
    }

    // An answer with nothing in flight (a cancelled request's) changes nothing.
    (:test)
    function anAnswerWithNothingInFlightIsDropped(logger as Logger) as Boolean {
        var s = paired();
        s.answer(401, null, NOW);
        return TOKEN.equals(s.token) && s.due == NOW;
    }

    // A string of n characters, for the bounds below.
    function long(n as Number) as String {
        var s = "";
        for (var i = 0; i < n; i++) {
            s += "x";
        }
        return s;
    }

    // A pairing value longer than its bound is a failure, so nothing large is stored; an optional
    // one (the device id, the companion's label) is dropped instead.
    (:test)
    function anOversizedPairingValueIsRefused(logger as Logger) as Boolean {
        var s = unpaired();
        var d = codeAnswer();
        d.put("claimSecret", long(65));
        round(s, NOW, 201, d);
        Test.assertMessage(s.code == null && s.step == 1, "a long claim secret");
        s = unpaired();
        d = codeAnswer();
        d.put("code", "");
        round(s, NOW, 201, d);
        Test.assertMessage(s.code == null && s.step == 1, "an empty code");
        s = unpaired();
        round(s, NOW, 201, codeAnswer());
        round(s, NOW + 5, 200, {"status" => "paired", "token" => long(129)});
        Test.assertMessage(s.token == null && s.step == 1 && "K7M3QX".equals(s.code), "a long token");
        s = unpaired();
        round(s, NOW, 201, codeAnswer());
        round(s, NOW + 5, 200, {"status" => "paired", "token" => TOKEN, "pairedWith" => long(41),
            "device" => {"id" => long(33)}});
        Test.assertMessage(TOKEN.equals(s.token) && s.deviceId == null && s.pairedWith == null, "optional dropped");
        // What was stored is bounded too.
        return !(new Session(long(129), null, null, null, NOW)).paired();
    }

    // A refreshAt outside the contract's times is no refreshAt; one at the largest Number does not
    // overflow into the 30 s floor.
    (:test)
    function anOutOfRangeRefreshAtIsIgnored(logger as Logger) as Boolean {
        var s = paired();
        round(s, NOW, 200, tripAnswer(5));
        Test.assertEqual(s.due, NOW + 300);
        round(s, NOW + 300, 200, tripAnswer(2147483647));
        return s.due == NOW + 600;
    }

    // Stopped as the app closes, with a request in flight: its answer, if one still comes, changes
    // nothing, and nothing more is sent, whenever asked.
    (:test)
    function aStoppedSessionSendsAndTakesNothing(logger as Logger) as Boolean {
        var s = paired();
        Test.assertEqual(s.request(NOW, true), Session.TRIP);
        s.stop();
        s.answer(401, null, NOW + 1);
        Test.assertMessage(TOKEN.equals(s.token) && s.step == 0 && !s.changed && s.status(NOW) == Session.LOADING, "dropped");
        Test.assertEqual(s.request(NOW + 1, true), Session.NONE);
        var u = unpaired();
        u.stop();
        return u.request(NOW + 3600, true) == Session.NONE;
    }

    // A request with no answer after 120 s is given up as a failure, NO_ANSWER, and backed off; the
    // watchdog marks it abandoned for Fetcher to cancel.
    (:test)
    function aRequestThatNeverAnswersIsGivenUp(logger as Logger) as Boolean {
        var s = paired();
        Test.assertEqual(s.request(NOW, true), Session.TRIP);
        Test.assertEqual(s.request(NOW + 119, true), Session.NONE);
        Test.assertMessage(!s.abandoned && s.inFlight == Session.TRIP, "still waiting");
        Test.assertEqual(s.request(NOW + 120, true), Session.NONE);
        Test.assertMessage(s.abandoned && s.inFlight == Session.NONE && s.failure == Cadence.NO_ANSWER
            && s.status(NOW) == Session.FAILING, "given up");
        Test.assertEqual(s.due, NOW + 150);
        return s.request(NOW + 150, true) == Session.TRIP;
    }

    // An answer carries its request's number: a late answer to a request given up is dropped, the
    // latest request's taken.
    (:test)
    function aLateAnswerToAnEarlierRequestIsDropped(logger as Logger) as Boolean {
        var s = paired();
        s.request(NOW, true);
        var first = s.seq;
        s.request(NOW + 120, true);
        s.request(NOW + 150, true);
        Test.assertMessage(s.seq == first + 1, "a second request");
        s.answerTo(first, 401, null, NOW + 151);
        Test.assertMessage(TOKEN.equals(s.token) && s.inFlight == Session.TRIP, "the late answer dropped");
        s.answerTo(s.seq, 200, tripAnswer(NOW + 200), NOW + 152);
        return s.trip != null && s.step == 0;
    }

    // No wait is longer than 5 minutes: a request due further ahead, as after the clock was set back,
    // is brought in to 5 minutes from now.
    (:test)
    function aClockSetBackWaitsNoMoreThan5Minutes(logger as Logger) as Boolean {
        var s = paired();
        round(s, NOW, 200, tripAnswer(NOW + 60));
        Test.assertEqual(s.request(NOW - 3600, true), Session.NONE);
        Test.assertEqual(s.due, NOW - 3300);
        return s.request(NOW - 3300, true) == Session.TRIP;
    }

    // A body with refreshAt and no timeline key is no trip, should Garmin Connect drop a key whose
    // value is null; without a usable refreshAt it stays a failure.
    (:test)
    function refreshAtWithoutATimelineKeyIsNoTrip(logger as Logger) as Boolean {
        var s = paired();
        round(s, NOW, 200, {"refreshAt" => NOW + 300});
        Test.assertMessage(s.status(NOW) == Session.NO_TRIP && s.step == 0 && s.due == NOW + 300, "no trip");
        s = paired();
        round(s, NOW, 200, {"refreshAt" => 5});
        return s.status(NOW) == Session.FAILING;
    }

    // A code is shown for its 5 minutes from when it came, and no longer: one typed after it expired
    // gets a 404, the owner's sign of an interception. The claims go on until the backend ends the
    // pairing, since a code redeemed in time has a claim window of its own.
    (:test)
    function anExpiredCodeIsNotShown(logger as Logger) as Boolean {
        var s = unpaired();
        round(s, NOW, 201, codeAnswer());
        Test.assertMessage("K7M3QX".equals(s.shown(NOW + 299)) && s.status(NOW + 299) == Session.WAITING, "live");
        Test.assertMessage(s.shown(NOW + 300) == null && s.status(NOW + 300) == Session.GETTING_CODE, "expired");
        // A failed claim keeps the code, not past its life.
        round(s, NOW + 5, -104, null);
        Test.assertMessage(s.shown(NOW + 301) == null, "not past its life");
        Test.assertEqual(s.request(NOW + 301, true), Session.CLAIM);
        // A clock behind the code's time shows nothing either.
        Test.assertMessage(s.shown(NOW - 1) == null, "a clock behind");
        // A stored pairing without its time is not shown, and is still claimed.
        var stored = new Session(null, null, "K7M3QX", SECRET, NOW);
        return stored.shown(NOW) == null && stored.request(NOW, true) == Session.CLAIM;
    }

    // answerTo says whether it took the answer, so a dropped one is logged as dropped.
    (:test)
    function answerToSaysWhetherItTookTheAnswer(logger as Logger) as Boolean {
        var s = paired();
        Test.assertMessage(!s.answerTo(s.seq, 200, null, NOW), "nothing in flight");
        s.request(NOW, true);
        Test.assertMessage(!s.answerTo(s.seq - 1, 401, null, NOW), "an earlier request");
        return s.answerTo(s.seq, 200, tripAnswer(null), NOW) && s.trip != null;
    }
}
