import Toybox.Lang;
import Toybox.Math;

// Screen arithmetic, with no Dc, so the unit tests reach it (LayoutTest).
module Layout {

    // The top of each line of a block of lines stacked with no gap, the block centred on a screen of
    // the given height: half the spare height above it, half below, the odd pixel below. A block
    // taller than the screen overflows it by half at each end, the odd pixel at the top.
    function centredTops(height as Number, heights as Array<Number>) as Array<Number> {
        var total = 0;
        for (var i = 0; i < heights.size(); i++) {
            total += heights[i];
        }
        var y = Layout.floorHalf(height - total);
        var tops = [] as Array<Number>;
        for (var i = 0; i < heights.size(); i++) {
            tops.add(y);
            y += heights[i];
        }
        return tops;
    }

    // The width of a round screen of the given size across a band from top to bottom (exclusive), at
    // the band's edge farther from the centre, in whole pixels rounded down: what a line drawn in the
    // band has, rim to rim. 0 for a band that reaches past the screen.
    function chord(size as Number, top as Number, bottom as Number) as Number {
        var r = size / 2.0;
        var a = (top - r).abs();
        var b = (bottom - r).abs();
        var d = a > b ? a : b;
        if (d >= r) {
            return 0;
        }
        return (2 * Math.sqrt(r * r - d * d)).toNumber();
    }

    // Half, rounded down, also below zero, where Monkey C's division rounds towards zero.
    function floorHalf(n as Number) as Number {
        return n >= 0 ? n / 2 : -((1 - n) / 2);
    }
}
