import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Time;
import Toybox.Time.Gregorian;
import Toybox.Timer;
import Toybox.WatchUi;

// The app's one view. With a trip to show (paired, and a trip fetched or stored), the trip pages (#25:
// Pages says what each says, TripDraw draws it), with the data's age and what else the status line
// has at the foot of every page. Without one: while unpaired, the pairing code; else the app's name;
// then the status line (Session.status), the version, and with debug information on, the commit it was
// built from and the trip store's last write. Those lines are centred as one block, each cut to fit
// the screen's width.
class HomeView extends WatchUi.View {

    // How often the screen is redrawn while shown, so that the countdowns, the next stop and the age
    // keep up with the clock between the fetches' redraws.
    const TICK = 10000;

    // From the build's stamp (the Makefile's STAMP), or Unknown in a build make did not stamp.
    private var _version as String;
    private var _commit as String;
    // The trip page shown (Pages.NOW, STOPS, CHANGE), kept while the app is open; and whether the last
    // draw showed a trip, so that the buttons turn pages only then.
    private var _page as Number = Pages.NOW;
    private var _trip as Boolean = false;
    private var _timer as Timer.Timer?;

    function initialize() {
        View.initialize();
        _version = WatchUi.loadResource(Rez.Strings.AppVersion) as String;
        _commit = WatchUi.loadResource(Rez.Strings.AppCommit) as String;
    }

    function onShow() as Void {
        var t = new Timer.Timer();
        t.start(method(:onTick), TICK, true);
        _timer = t;
    }

    function onHide() as Void {
        var t = _timer;
        if (t != null) {
            t.stop();
            _timer = null;
        }
    }

    function onTick() as Void {
        WatchUi.requestUpdate();
    }

    // The page after the one shown, or before it (step -1), when a trip is shown; whether it turned.
    function turn(step as Number) as Boolean {
        if (!_trip) {
            return false;
        }
        _page = Pages.turn(_page, step);
        WatchUi.requestUpdate();
        return true;
    }

    function onUpdate(dc as Graphics.Dc) as Void {
        show(dc, Link.session(), Time.now().value());
    }

    // The screen for session s at now: the trip pages when there is a trip to show, else the lines.
    function show(dc as Graphics.Dc, s as Session?, now as Number) as Void {
        var trip = s != null && s.paired() ? s.trip : null;
        var index = s != null ? s.index : null;
        _trip = trip != null && index != null;
        if (s != null && trip != null && index != null) {
            // The notices above, the age last: the lowest line is the narrowest, and the age short.
            var foot = [] as Array<Line>;
            var more = notices(s, now, true);
            for (var i = 0; i < more.size(); i++) {
                foot.add(new Line(Look.HINT, more[i], Look.MUTED));
            }
            foot.addAll(Pages.age(index.get("fetchedAt") as Number, now, s.ageState(now), s.offline));
            TripDraw.page(dc, _page, trip, Phase.at(trip, now), now, foot);
            return;
        }
        dc.setColor(Graphics.COLOR_BLACK, Graphics.COLOR_BLACK);
        dc.clear();
        var lines = [] as Array<String>;
        var fonts = [] as Array<Graphics.FontDefinition>;
        if (s != null && !s.paired()) {
            lines.add(text(s.unpaired ? Rez.Strings.PairAgain : Rez.Strings.Pair));
            fonts.add(Graphics.FONT_SMALL);
            var code = s.shown(now);
            lines.add(code != null ? code : text(Rez.Strings.NoCode));
            fonts.add(Graphics.FONT_LARGE);
        } else {
            lines.add(text(Rez.Strings.AppName));
            fonts.add(Graphics.FONT_MEDIUM);
            var with = s != null ? s.pairedWith : null;
            if (with != null) {
                lines.add(Lang.format(text(Rez.Strings.PairedWith), [with]));
                fonts.add(Graphics.FONT_XTINY);
            }
        }
        var more = s != null ? notices(s, now, false) : [] as Array<String>;
        for (var i = 0; i < more.size(); i++) {
            lines.add(more[i]);
            fonts.add(Graphics.FONT_XTINY);
        }
        var debug = Settings.debug();
        var footer = Home.footer(_version, _commit, debug);
        for (var i = 0; i < footer.size(); i++) {
            lines.add(footer[i]);
            fonts.add(Graphics.FONT_XTINY);
        }
        var figures = s != null ? storeFigures(s) : null;
        if (figures != null) {
            lines.add(figures);
            fonts.add(Graphics.FONT_XTINY);
        }
        draw(dc, lines, fonts);
    }

    // What the status line has to say beside the screen's content: why the trip could not be stored, if
    // it could not; the status, unless all is fine (and, under a trip, unless only offline, which the
    // age beside it says); and under a trip, with debug information on, the trip store's last write,
    // which the screen without one shows after the version.
    private function notices(s as Session, now as Number, underTrip as Boolean) as Array<String> {
        var out = [] as Array<String>;
        var st = s.paired() ? s.store : null;
        var fault = st != null ? st.fault : null;
        if (fault != null) {
            out.add(faultText(fault));
        }
        var status = s.status(now);
        if (!underTrip || status != Session.OFFLINE) {
            var words = statusText(s, now);
            if (words != null) {
                out.add(words);
            }
        }
        if (underTrip) {
            var figures = storeFigures(s);
            if (figures != null) {
                out.add(figures);
            }
        }
        return out;
    }

    // With debug information on, the trip store's last write: writes, deletes, milliseconds, and the
    // least free memory before a write in KB; null otherwise.
    private function storeFigures(s as Session) as String? {
        var st = s.paired() ? s.store : null;
        if (!Settings.debug() || st == null || st.shelf.leastFree < 0) {
            return null;
        }
        var sh = st.shelf;
        return Lang.format(text(Rez.Strings.StoreFigures), [sh.writes, sh.deletes, sh.ms, sh.leastFree / 1024]);
    }

    private function draw(dc as Graphics.Dc, lines as Array<String>, fonts as Array<Graphics.FontDefinition>) as Void {
        var heights = [] as Array<Number>;
        for (var i = 0; i < lines.size(); i++) {
            heights.add(dc.getFontHeight(fonts[i]));
        }
        var tops = Layout.centredTops(dc.getHeight(), heights);
        var x = dc.getWidth() / 2;
        var width = dc.getWidth() * 4 / 5;
        for (var i = 0; i < lines.size(); i++) {
            var line = Graphics.fitTextToArea(lines[i], fonts[i], width, heights[i], true);
            dc.setColor(i == 0 ? Graphics.COLOR_WHITE : Graphics.COLOR_LT_GRAY, Graphics.COLOR_TRANSPARENT);
            dc.drawText(x, tops[i], fonts[i], line, Graphics.TEXT_JUSTIFY_CENTER);
        }
    }

    // Why the trip is not stored as fetched, and since when (TripStore.fault): a write cut off (found at
    // launch), short of memory, the store full, or the trip too large to store.
    private function faultText(fault as Dictionary<String, Object>) as String {
        var ids = {
            "writing" => Rez.Strings.StoreCutOff,
            "lowMemory" => Rez.Strings.StoreLowMemory,
            "full" => Rez.Strings.StoreFull,
            "tooLarge" => Rez.Strings.StoreTooLarge
        } as Dictionary<String, ResourceId>;
        var id = ids.get(fault.get("code") as String);
        var at = fault.get("at");
        return Lang.format(text(Rez.Strings.StoreFault), [at instanceof Number ? Home.clock(at) : "--:--",
            text(id != null ? id : Rez.Strings.StoreUnknown)]);
    }

    // The status line's text, or null when there is nothing to say.
    private function statusText(s as Session, now as Number) as String? {
        var st = s.status(now);
        if (st == Session.FINE) {
            return null;
        }
        if (st == Session.FAILING) {
            return Lang.format(text(Rez.Strings.StatusFailing), [s.failure]);
        }
        var ids = {
            Session.OFFLINE => Rez.Strings.StatusOffline,
            Session.LOADING => Rez.Strings.StatusLoading,
            Session.GETTING_CODE => Rez.Strings.StatusGettingCode,
            Session.WAITING => Rez.Strings.StatusWaiting,
            Session.NO_TRIP => Rez.Strings.StatusNoTrip,
            Session.OUTDATED => Rez.Strings.StatusOutdated
        } as Dictionary<Number, ResourceId>;
        var id = ids.get(st);
        return id != null ? text(id) : null;
    }

    private function text(id as ResourceId) as String {
        return WatchUi.loadResource(id) as String;
    }
}

// The buttons: UP and DOWN, and a swipe up or down (or left), turn the trip pages, round the loop;
// MENU (a long press of UP on the epix 2 Pro) opens the settings. BACK, and a swipe right, close the app.
class HomeDelegate extends WatchUi.BehaviorDelegate {

    private var _view as HomeView;

    function initialize(view as HomeView) {
        BehaviorDelegate.initialize();
        _view = view;
    }

    function onNextPage() as Boolean {
        return _view.turn(1);
    }

    function onPreviousPage() as Boolean {
        return _view.turn(-1);
    }

    function onMenu() as Boolean {
        WatchUi.pushView(SettingsMenu.build(), new SettingsDelegate(), WatchUi.SLIDE_UP);
        return true;
    }
}

module Home {

    // The screen's last lines: the version, and with debug information on, the commit.
    function footer(version as String, commit as String, debug as Boolean) as Array<String> {
        var out = [version] as Array<String>;
        if (debug) {
            out.add(commit);
        }
        return out;
    }

    // The data's age in whole minutes, rounded down, from fetchedAt; 0 for a fetchedAt ahead of the
    // watch's clock.
    function ageMinutes(now as Number, fetchedAt as Number) as Number {
        var age = now - fetchedAt;
        return age > 0 ? age / 60 : 0;
    }

    // A time of day on the watch's clock, as hh:mm.
    function clock(t as Number) as String {
        var info = Gregorian.info(new Time.Moment(t), Time.FORMAT_SHORT);
        return hhmm(info.hour as Number, info.min as Number);
    }

    // A time of day, with its weekday before it when it is not on now's day, by the watch's clock:
    // "07:35", or "Tue 07:35".
    function when(t as Number, now as Number) as String {
        var at = Gregorian.info(new Time.Moment(t), Time.FORMAT_MEDIUM);
        var today = Gregorian.info(new Time.Moment(now), Time.FORMAT_SHORT);
        var day = Gregorian.info(new Time.Moment(t), Time.FORMAT_SHORT);
        var same = day.year == today.year && day.month == today.month && day.day == today.day;
        var clock = hhmm(at.hour as Number, at.min as Number);
        return same ? clock : (at.day_of_week as String) + " " + clock;
    }

    function hhmm(hour as Number, min as Number) as String {
        return hour.format("%02d") + ":" + min.format("%02d");
    }
}
