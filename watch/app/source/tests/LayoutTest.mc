import Toybox.Lang;
import Toybox.Test;

// Layout.centredTops: the home screen's block of lines, centred; Layout.chord: the width a round
// screen leaves a line.
(:test)
module LayoutTest {

    (:test)
    function oneLineIsCentred(logger as Logger) as Boolean {
        return same(Layout.centredTops(416, [100]), [158]);
    }

    (:test)
    function linesStackWithNoGap(logger as Logger) as Boolean {
        return same(Layout.centredTops(416, [40, 30, 20]), [163, 203, 233]);
    }

    // 390 - 41 = 349 spare: 174 above, 175 below.
    (:test)
    function theOddPixelGoesBelow(logger as Logger) as Boolean {
        return same(Layout.centredTops(390, [41]), [174]);
    }

    // 3 too tall: 2 above the top, 1 below the bottom, as for any block the odd pixel below.
    (:test)
    function aBlockTallerThanTheScreenOverflowsBothEnds(logger as Logger) as Boolean {
        return same(Layout.centredTops(100, [60, 43]), [-2, 58]);
    }

    (:test)
    function noLinesNoTops(logger as Logger) as Boolean {
        return Layout.centredTops(416, [] as Array<Number>).size() == 0;
    }

    (:test)
    function floorHalfRoundsDown(logger as Logger) as Boolean {
        return same([Layout.floorHalf(4), Layout.floorHalf(3), Layout.floorHalf(0),
            Layout.floorHalf(-1), Layout.floorHalf(-2), Layout.floorHalf(-3)], [2, 1, 0, -1, -1, -2]);
    }

    // Across the middle, the whole width; at the rim, none; between, the band's farther edge counts.
    (:test)
    function theChordOfARoundScreen(logger as Logger) as Boolean {
        Test.assertEqual(Layout.chord(416, 200, 216), 415);
        Test.assertEqual(Layout.chord(416, 0, 20), 0);
        Test.assertEqual(Layout.chord(400, 100, 120), 346);
        Test.assertEqual(Layout.chord(400, 280, 300), 346);
        return Layout.chord(400, -10, 30) == 0;
    }

    function same(got as Array<Number>, want as Array<Number>) as Boolean {
        if (got.size() != want.size()) {
            Test.assertMessage(false, "got " + got + ", want " + want);
        }
        for (var i = 0; i < want.size(); i++) {
            if (got[i] != want[i]) {
                Test.assertMessage(false, "got " + got + ", want " + want);
            }
        }
        return true;
    }
}
