import Toybox.Graphics;
import Toybox.Lang;

// The trip pages' look, in one place: the colours and the font of each kind of line, after the UX mock
// (#5; the owner's comments there will revise it). Pages says what each line says and which kind it
// is; TripDraw lays the lines out; only this module says how each kind looks. Black background, for the
// AMOLED screen: a lit pixel is the only one that costs.
module Look {

    // The kinds of line, from the top of a page down.
    enum {
        // The page's heading: the phase, or what the page lists. Small capitals in the status colour.
        TITLE,
        // The one thing to read: the countdown, the next stop, the platforms to go between.
        MAIN,
        // What goes with it: the ride, its time and delay.
        SUB,
        // The progress along the ride in focus, as a bar (Line.fill).
        BAR,
        // A short remark: "Timetable only", how often a change held.
        NOTE,
        // The last word: where and when the trip ends, the walk, what to do.
        HINT,
        // The Change page's platforms, large.
        PLATFORMS,
        // The Change page's verdict, Holds, Tight or Missed, in its colour.
        WORD,
        // The Change page's minutes to spare.
        MARGIN,
        // As a NOTE, but kept when a page has no room for all its lines: the Change page's heading.
        HEAD,
        // As a NOTE, and kept too: what says how far to trust the times, "Timetable only", "Cancelled".
        LIVE
    }

    // The colours, as the UX mock's dark palette. The screen is 16-bit: each is shown at its nearest.
    const WHITE = 0xF5F5F5;
    const SOFT = 0xD1D5DB;
    const MUTED = 0x9CA3AF;
    const GREEN = 0x4ADE80;
    const AMBER = 0xFBBF24;
    const RED = 0xF87171;
    // The bar's track, and the page dots that are not the page shown.
    const TRACK = 0x26282D;
    const DIM = 0x4B5563;
    // The Stops page: a stop passed, one ahead, the next one's name.
    const PASSED = 0x6B7280;
    const AHEAD = 0xC4C8CF;

    // The font of each kind of line; the system's, which each product sizes for its screen.
    function font(kind as Number) as Graphics.FontDefinition {
        if (kind == MAIN) {
            return Graphics.FONT_MEDIUM;
        }
        if (kind == PLATFORMS) {
            return Graphics.FONT_LARGE;
        }
        if (kind == WORD) {
            return Graphics.FONT_SMALL;
        }
        if (kind == SUB || kind == MARGIN) {
            return Graphics.FONT_TINY;
        }
        return Graphics.FONT_XTINY;
    }

    // The system font one size smaller than font, or null below the smallest.
    function smaller(font as Graphics.FontDefinition) as Graphics.FontDefinition? {
        var sizes = [Graphics.FONT_XTINY, Graphics.FONT_TINY, Graphics.FONT_SMALL, Graphics.FONT_MEDIUM,
            Graphics.FONT_LARGE] as Array<Graphics.FontDefinition>;
        var i = sizes.indexOf(font);
        return i > 0 ? sizes[i - 1] : null;
    }

    // The Stops page's rows, and the data's age and the lines under it at the foot of every page.
    const ROW_FONT = Graphics.FONT_TINY;
    const FOOT_FONT = Graphics.FONT_XTINY;
}
