import Toybox.Lang;
import Toybox.Test;

// Cadence: docs/architecture.md, The watch's fetches and the data's age, The watch app.
(:test)
module CadenceTest {

    const NOW = 1773296000;

    // refreshAt plus 15 s, when that falls between 30 s and 5 minutes after the answer.
    (:test)
    function atRefreshAtPlusTheLanding(logger as Logger) as Boolean {
        Test.assertEqual(Cadence.afterAnswer(NOW, NOW + 60), NOW + 75);
        Test.assertEqual(Cadence.afterAnswer(NOW, NOW + 15), NOW + 30);
        return Cadence.afterAnswer(NOW, NOW + 285) == NOW + 300;
    }

    // A refreshAt already past, or just ahead: a fetch that came before the refresh landed. The floor
    // times the next one, so the app never fetches more than twice a minute.
    (:test)
    function noSoonerThan30s(logger as Logger) as Boolean {
        Test.assertEqual(Cadence.afterAnswer(NOW, NOW - 5), NOW + 30);
        Test.assertEqual(Cadence.afterAnswer(NOW, NOW), NOW + 30);
        return Cadence.afterAnswer(NOW, NOW - 100000) == NOW + 30;
    }

    // A refreshAt far ahead: before the monitored span, or the backend's idle interval with no trip
    // (#76). The app still looks every 5 minutes.
    (:test)
    function noLaterThan5Minutes(logger as Logger) as Boolean {
        Test.assertEqual(Cadence.afterAnswer(NOW, NOW + 286), NOW + 300);
        Test.assertEqual(Cadence.afterAnswer(NOW, NOW + 300), NOW + 300);
        // The largest Number: clamped before the landing is added, so no overflow into the floor.
        Test.assertEqual(Cadence.afterAnswer(NOW, 2147483647), NOW + 300);
        return Cadence.afterAnswer(NOW, NOW + 3600) == NOW + 300;
    }

    // No refreshAt: no active trip, or the trip has arrived.
    (:test)
    function withoutRefreshAtEvery5Minutes(logger as Logger) as Boolean {
        return Cadence.afterAnswer(NOW, null) == NOW + 300;
    }

    // 30, 60, 120, 240 s, then every 5 minutes until an answer comes.
    (:test)
    function theBackoff(logger as Logger) as Boolean {
        var step = 0;
        var waits = [] as Array<Number>;
        for (var i = 0; i < 7; i++) {
            step = Cadence.nextStep(step, -104);
            waits.add(Cadence.backoff(step));
        }
        return same(waits, [30, 60, 120, 240, 300, 300, 300]);
    }

    // A 429 starts at 60 s, and the doubling goes on from there.
    (:test)
    function a429StartsAt60s(logger as Logger) as Boolean {
        var step = Cadence.nextStep(0, 429);
        Test.assertEqual(Cadence.backoff(step), 60);
        step = Cadence.nextStep(step, -104);
        Test.assertEqual(Cadence.backoff(step), 120);
        // A 429 after a first failure is the second step, 60 s, as any failure there.
        return Cadence.backoff(Cadence.nextStep(Cadence.nextStep(0, -2), 429)) == 60;
    }

    // Every other code is a failure like any other, UNKNOWN_ERROR (0) and a 5xx included.
    (:test)
    function otherCodesStartAt30s(logger as Logger) as Boolean {
        var codes = [0, -1, -2, -104, -300, -402, 400, 403, 404, 413, 500, 502, 503] as Array<Number>;
        for (var i = 0; i < codes.size(); i++) {
            Test.assertEqualMessage(Cadence.backoff(Cadence.nextStep(0, codes[i])), 30, "code " + codes[i]);
        }
        return true;
    }

    // The next wake: at the request due, within 30 s, at least 1 s ahead; 30 s with none due.
    (:test)
    function theWake(logger as Logger) as Boolean {
        Test.assertEqual(Cadence.wake(NOW, NOW + 10), 10);
        Test.assertEqual(Cadence.wake(NOW, NOW + 300), 30);
        Test.assertEqual(Cadence.wake(NOW, NOW), 1);
        Test.assertEqual(Cadence.wake(NOW, NOW - 50), 1);
        return Cadence.wake(NOW, null) == 30;
    }

    function same(got as Array<Number>, want as Array<Number>) as Boolean {
        Test.assertEqualMessage(got.size(), want.size(), "got " + got + ", want " + want);
        for (var i = 0; i < want.size(); i++) {
            Test.assertEqualMessage(got[i], want[i], "got " + got + ", want " + want);
        }
        return true;
    }
}
