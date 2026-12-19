import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Math;

// Draws a trip page (Pages) on the round screen, in proportions of its size, so that one layout serves
// the three epix 2 Pro sizes (390, 416 and 454 px): the page's lines stacked and centred between the
// top and the foot, each cut to the width the circle leaves it; the foot, the data's age and what goes
// under it, at the same place on every page; and a dot for each page at the right edge. What each kind
// of line looks like is Look's. Nothing is kept between draws.
module TripDraw {

    // The proportions of the screen's size.
    // The content's band: from TOP down to the foot's top less GAP.
    const TOP = 0.13;
    const GAP = 0.02;
    // The foot's last line ends here.
    const FOOT_BOTTOM = 0.87;
    // The space between two lines, and around a bar.
    const SPACE = 0.012;
    const BAR_AROUND = 0.018;
    // The widest a line may be, and its margin from the rim either side.
    const WIDEST = 0.78;
    const RIM = 0.035;
    // The bar: its width and its thickness.
    const BAR_WIDTH = 0.57;
    const BAR_THICK = 0.02;
    // The Stops page: the rows' widest, a stop's dot and the gap after it.
    const ROWS_WIDEST = 0.66;
    const DOT = 0.015;
    const DOT_GAP = 0.03;
    // The page dots: their distance from the right edge, their radius and spacing.
    const PAGE_X = 0.045;
    const PAGE_DOT = 0.009;
    const PAGE_STEP = 0.035;
    // The most font sizes a line too wide steps down before it is cut.
    const SHRINK = 2;

    // Draws page (Pages.NOW, STOPS or CHANGE) of trip t, where it stands at now (a), with the foot's
    // lines.
    function page(dc as Graphics.Dc, page as Number, t as Dictionary<String, Object?>, a as TripAt, now as Number,
            foot as Array<Line>) as Void {
        var size = dc.getWidth() < dc.getHeight() ? dc.getWidth() : dc.getHeight();
        dc.setColor(Graphics.COLOR_BLACK, Graphics.COLOR_BLACK);
        dc.clear();
        var footTop = drawFoot(dc, size, foot);
        var top = (size * TOP).toNumber();
        var bottom = footTop - (size * GAP).toNumber();
        if (page == Pages.STOPS) {
            drawStops(dc, size, Pages.stops(t, a, now), Pages.status(t, a), top, bottom);
        } else {
            var lines = page == Pages.CHANGE ? Pages.change(t, a) : Pages.now(t, a, now);
            drawLines(dc, size, lines, top, bottom);
        }
        drawPageDots(dc, size, page);
    }

    // The foot, from FOOT_BOTTOM up; returns its top.
    function drawFoot(dc as Graphics.Dc, size as Number, foot as Array<Line>) as Number {
        var h = dc.getFontHeight(Look.FOOT_FONT);
        var top = (size * FOOT_BOTTOM).toNumber() - h * foot.size();
        for (var i = 0; i < foot.size(); i++) {
            text(dc, size, foot[i].words, Look.FOOT_FONT, foot[i].colour, top + h * i, h);
        }
        return top;
    }

    // A page of lines, stacked and centred in the band from top to bottom.
    function drawLines(dc as Graphics.Dc, size as Number, lines as Array<Line>, top as Number, bottom as Number) as Void {
        var space = (size * SPACE).toNumber();
        // Too tall for the band (a foot of several lines on the smallest screen): the hints go first,
        // then the notes, the last of each kind first; never a heading or a line about the data's
        // trust (Look.HEAD, Look.LIVE).
        var kinds = [Look.HINT, Look.NOTE] as Array<Number>;
        for (var k = 0; k < kinds.size() && stackHeight(dc, size, lines, space) > bottom - top; k++) {
            for (var i = lines.size() - 1; i >= 0 && stackHeight(dc, size, lines, space) > bottom - top; i--) {
                if (lines[i].kind == kinds[k]) {
                    lines.remove(lines[i]);
                }
            }
        }
        var heights = [] as Array<Number>;
        var total = 0;
        for (var i = 0; i < lines.size(); i++) {
            var h = lineHeight(dc, size, lines[i]);
            heights.add(h);
            total += h + (i > 0 ? space : 0);
        }
        var y = top + Layout.floorHalf(bottom - top - total);
        for (var i = 0; i < lines.size(); i++) {
            var l = lines[i];
            if (l.kind == Look.BAR) {
                drawBar(dc, size, y + (size * BAR_AROUND).toNumber(), l);
            } else {
                text(dc, size, l.words, Look.font(l.kind), l.colour, y, heights[i]);
            }
            y += heights[i] + space;
        }
    }

    // The height of a stack of lines, with space between them.
    function stackHeight(dc as Graphics.Dc, size as Number, lines as Array<Line>, space as Number) as Number {
        var total = 0;
        for (var i = 0; i < lines.size(); i++) {
            total += lineHeight(dc, size, lines[i]) + (i > 0 ? space : 0);
        }
        return total;
    }

    function lineHeight(dc as Graphics.Dc, size as Number, l as Line) as Number {
        return l.kind == Look.BAR ? (size * (BAR_THICK + 2 * BAR_AROUND)).toNumber() : dc.getFontHeight(Look.font(l.kind));
    }

    // The ride's progress: a track, and over it the part travelled in the line's colour.
    function drawBar(dc as Graphics.Dc, size as Number, y as Number, l as Line) as Void {
        var w = (size * BAR_WIDTH).toNumber();
        var thick = (size * BAR_THICK).toNumber();
        if (thick < 2) {
            thick = 2;
        }
        var x = (size - w) / 2;
        var r = thick / 2;
        dc.setColor(Look.TRACK, Graphics.COLOR_TRANSPARENT);
        dc.fillRoundedRectangle(x, y, w, thick, r);
        var done = w * l.fill / 1000;
        if (done > 0) {
            dc.setColor(l.colour, Graphics.COLOR_TRANSPARENT);
            dc.fillRoundedRectangle(x, y, done < thick ? thick : done, thick, r);
        }
    }

    // The Stops page: its title lines, then as many stops as fit, from Pages.window, centred together.
    function drawStops(dc as Graphics.Dc, size as Number, p as StopsPage, status as Number, top as Number,
            bottom as Number) as Void {
        var space = (size * SPACE).toNumber();
        var titles = 0;
        for (var i = 0; i < p.lines.size(); i++) {
            titles += dc.getFontHeight(Look.font(p.lines[i].kind)) + space;
        }
        var row = dc.getFontHeight(Look.ROW_FONT) + space;
        var capacity = (bottom - top - titles) / row;
        var first = Pages.window(p.count, p.next == Pages.IDLE ? 0 : p.next, capacity);
        var shown = p.count - first;
        if (shown > capacity) {
            shown = capacity > 0 ? capacity : 0;
        }
        var y = top + Layout.floorHalf(bottom - top - titles - shown * row + space);
        for (var i = 0; i < p.lines.size(); i++) {
            var l = p.lines[i];
            var h = dc.getFontHeight(Look.font(l.kind));
            text(dc, size, l.words, Look.font(l.kind), l.colour, y, h);
            y += h + space;
        }
        for (var i = first; i < first + shown; i++) {
            drawStop(dc, size, p.row(i), status, y, row - space);
            y += row;
        }
    }

    // A stop's row: a dot, the name from the left, the time at the right, the width the circle leaves.
    function drawStop(dc as Graphics.Dc, size as Number, s as StopRow, status as Number, y as Number, h as Number) as Void {
        var widest = (size * ROWS_WIDEST).toNumber();
        var w = Layout.chord(size, y, y + h) - 2 * (size * RIM).toNumber();
        if (w > widest) {
            w = widest;
        }
        if (w <= 0) {
            return;
        }
        var left = (size - w) / 2;
        var right = left + w;
        var dot = (size * DOT).toNumber();
        if (dot < 2) {
            dot = 2;
        }
        var colour = s.state == Pages.PASSED ? Look.PASSED : s.state == Pages.NEXT ? Look.WHITE
            : s.state == Pages.DROPPED ? Look.RED : Look.AHEAD;
        var dotColour = s.state == Pages.PASSED ? Look.DIM : s.state == Pages.NEXT ? status
            : s.state == Pages.DROPPED ? Look.RED : Look.MUTED;
        dc.setColor(dotColour, Graphics.COLOR_TRANSPARENT);
        dc.fillCircle(left + dot, y + h / 2, dot);
        dc.setColor(colour, Graphics.COLOR_TRANSPARENT);
        dc.drawText(right, y, Look.ROW_FONT, s.time, Graphics.TEXT_JUSTIFY_RIGHT);
        var nameX = left + 2 * dot + (size * DOT_GAP).toNumber();
        var nameW = right - nameX - dc.getTextWidthInPixels(s.time, Look.ROW_FONT) - (size * DOT_GAP).toNumber();
        if (nameW > 0) {
            dc.drawText(nameX, y, Look.ROW_FONT, Graphics.fitTextToArea(s.name, Look.ROW_FONT, nameW, h, true),
                Graphics.TEXT_JUSTIFY_LEFT);
        }
    }

    // A dot for each page at the right edge, the one shown lit.
    function drawPageDots(dc as Graphics.Dc, size as Number, page as Number) as Void {
        var x = size - (size * PAGE_X).toNumber();
        var step = (size * PAGE_STEP).toNumber();
        var r = (size * PAGE_DOT).toNumber();
        if (r < 2) {
            r = 2;
        }
        var y = size / 2 - step * (Pages.COUNT - 1) / 2;
        for (var i = 0; i < Pages.COUNT; i++) {
            dc.setColor(i == page ? Look.WHITE : Look.DIM, Graphics.COLOR_TRANSPARENT);
            dc.fillCircle(x, y + step * i, r);
        }
    }

    // One line, centred, cut to the width the circle leaves it between top and top + h.
    function text(dc as Graphics.Dc, size as Number, words as String, font as Graphics.FontDefinition, colour as Number,
            top as Number, h as Number) as Void {
        var w = Layout.chord(size, top, top + h) - 2 * (size * RIM).toNumber();
        var widest = (size * WIDEST).toNumber();
        if (w > widest) {
            w = widest;
        }
        if (w <= 0 || words.length() == 0) {
            return;
        }
        dc.setColor(colour, Graphics.COLOR_TRANSPARENT);
        // The system fonts have no arrow (SDK 9.3.1, the epix 2 Pro's): where the words have one, it is
        // drawn between the words before it and after it, a share of the font's height wide.
        var at = words.find(ARROW);
        var left = at != null ? words.substring(0, at) as String : words;
        var right = at != null ? words.substring(at + ARROW.length(), words.length()) as String : "";
        // Words too wide in their font take a smaller one, up to SHRINK sizes down, before they are cut.
        var f = font;
        for (var i = 0; i < SHRINK && measure(dc, left, right, at != null, f) > w; i++) {
            var smaller = Look.smaller(f);
            if (smaller == null) {
                break;
            }
            f = smaller;
        }
        var fh = dc.getFontHeight(f);
        var y = top + (h - fh) / 2;
        if (at == null) {
            dc.drawText(size / 2, y, f, fit(words, f, w, fh), Graphics.TEXT_JUSTIFY_CENTER);
            return;
        }
        var arrow = fh * 7 / 10;
        var gap = fh / 10;
        var room = w - arrow;
        if (measure(dc, left, right, true, f) > w) {
            // The shorter side whole if it fits in half, the other cut to what is left.
            var wl0 = dc.getTextWidthInPixels(left, f);
            var wr0 = dc.getTextWidthInPixels(right, f);
            if (wl0 <= wr0) {
                left = fit(left, f, wl0 <= room / 2 ? wl0 : room / 2, fh);
                right = fit(right, f, room - dc.getTextWidthInPixels(left, f), fh);
            } else {
                right = fit(right, f, wr0 <= room / 2 ? wr0 : room / 2, fh);
                left = fit(left, f, room - dc.getTextWidthInPixels(right, f), fh);
            }
        }
        var wl = dc.getTextWidthInPixels(left, f);
        var wr = dc.getTextWidthInPixels(right, f);
        var x = (size - wl - wr - arrow) / 2;
        dc.drawText(x, y, f, left, Graphics.TEXT_JUSTIFY_LEFT);
        drawArrow(dc, x + wl + gap, y + fh * 13 / 25, arrow - 2 * gap, fh);
        dc.drawText(x + wl + arrow, y, f, right, Graphics.TEXT_JUSTIFY_LEFT);
    }

    // The width of a line's words in font f, with the drawn arrow between left and right when it has
    // one.
    function measure(dc as Graphics.Dc, left as String, right as String, arrow as Boolean, f as Graphics.FontDefinition)
            as Number {
        var w = dc.getTextWidthInPixels(left, f);
        if (arrow) {
            w += dc.getTextWidthInPixels(right, f) + dc.getFontHeight(f) * 7 / 10;
        }
        return w;
    }

    // words cut to w with an ellipsis, or nothing when not even that fits.
    function fit(words as String, font as Graphics.FontDefinition, w as Number, h as Number) as String {
        var out = Graphics.fitTextToArea(words, font, w, h, true);
        return out != null ? out : "";
    }

    // The arrow a line's words name with ARROW: a shaft and a head, length long, pointing right from x,
    // centred on y, sized for a line h high, in the colour set.
    function drawArrow(dc as Graphics.Dc, x as Number, y as Number, long as Number, h as Number) as Void {
        var thick = h / 12;
        if (thick < 2) {
            thick = 2;
        }
        var head = h / 5;
        dc.fillRectangle(x, y - thick / 2, long - head, thick);
        dc.fillPolygon([[x + long - head - 1, y - head], [x + long, y], [x + long - head - 1, y + head]]
            as Array<[Numeric, Numeric]>);
    }

    // Where a line's words have it, TripDraw draws an arrow (resources/strings: Platforms, StopsTitle).
    const ARROW = "→";
}
