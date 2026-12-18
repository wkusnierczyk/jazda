import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Time;
import Toybox.Time.Gregorian;
import Toybox.WatchUi;

// The placeholder screen (#16, #24), until the trip pages from the UX mock replace it (#25): while
// unpaired, the pairing code; once paired, the active trip's essentials and its data's age, amber when
// it counts as old (Age), and why the trip could not be stored, if it could not; or the app's name;
// then the status line (Session.status), the version, and with debug information on, the commit it
// was built from and the trip store's last write. Lines are centred as one block, each cut to fit the
// screen's width.
class HomeView extends WatchUi.View {

    // From the build's stamp (the Makefile's STAMP), or Unknown in a build make did not stamp.
    private var _version as String;
    private var _commit as String;

    function initialize() {
        View.initialize();
        _version = WatchUi.loadResource(Rez.Strings.AppVersion) as String;
        _commit = WatchUi.loadResource(Rez.Strings.AppCommit) as String;
    }

    function onUpdate(dc as Graphics.Dc) as Void {
        dc.setColor(Graphics.COLOR_BLACK, Graphics.COLOR_BLACK);
        dc.clear();
        var lines = [] as Array<String>;
        var fonts = [] as Array<Graphics.FontDefinition>;
        // The colour of each line that is not the first's or the rest's default (draw).
        var colours = {} as Dictionary<Number, Number>;
        var s = Link.session();
        var now = Time.now().value();
        var trip = s != null ? s.trip : null;
        if (s != null && !s.paired()) {
            lines.add(text(s.unpaired ? Rez.Strings.PairAgain : Rez.Strings.Pair));
            fonts.add(Graphics.FONT_SMALL);
            var code = s.shown(now);
            lines.add(code != null ? code : text(Rez.Strings.NoCode));
            fonts.add(Graphics.FONT_LARGE);
        } else if (s != null && trip != null) {
            var t = Trip.summary(trip);
            lines.add(Lang.format(text(Rez.Strings.TripLine), [t[:line], t[:dir]]));
            lines.add(Home.clock(t[:dep] as Number) + " " + stop(t[:from] as String, t[:fromPl] as String?));
            lines.add(Home.clock(t[:arr] as Number) + " " + (t[:to] as String));
            fonts.addAll([Graphics.FONT_SMALL, Graphics.FONT_SMALL, Graphics.FONT_SMALL]);
            var changes = t[:changes] as Number;
            if (changes > 0) {
                lines.add(changes == 1 ? text(Rez.Strings.TripChange)
                    : Lang.format(text(Rez.Strings.TripChanges), [changes]));
                fonts.add(Graphics.FONT_XTINY);
            }
            if (s.ageState(now) == Age.AMBER) {
                colours.put(lines.size(), Home.AMBER);
            }
            lines.add(Lang.format(text(Rez.Strings.Age), [Home.ageMinutes(now, trip.get("fetchedAt") as Number)]));
            fonts.add(Graphics.FONT_XTINY);
        } else {
            lines.add(text(Rez.Strings.AppName));
            fonts.add(Graphics.FONT_MEDIUM);
            var with = s != null ? s.pairedWith : null;
            if (with != null) {
                lines.add(Lang.format(text(Rez.Strings.PairedWith), [with]));
                fonts.add(Graphics.FONT_XTINY);
            }
        }
        var st = s != null && s.paired() ? s.store : null;
        var fault = st != null ? st.fault : null;
        if (fault != null) {
            lines.add(faultText(fault));
            fonts.add(Graphics.FONT_XTINY);
        }
        if (s != null) {
            var status = statusText(s, now);
            if (status != null) {
                lines.add(status);
                fonts.add(Graphics.FONT_XTINY);
            }
        }
        var debug = Settings.debug();
        var footer = Home.footer(_version, _commit, debug);
        for (var i = 0; i < footer.size(); i++) {
            lines.add(footer[i]);
            fonts.add(Graphics.FONT_XTINY);
        }
        if (debug && st != null && st.shelf.leastFree >= 0) {
            var sh = st.shelf;
            lines.add(Lang.format(text(Rez.Strings.StoreFigures), [sh.writes, sh.deletes, sh.ms, sh.leastFree / 1024]));
            fonts.add(Graphics.FONT_XTINY);
        }
        draw(dc, lines, fonts, colours);
    }

    private function draw(dc as Graphics.Dc, lines as Array<String>, fonts as Array<Graphics.FontDefinition>,
            colours as Dictionary<Number, Number>) as Void {
        var heights = [] as Array<Number>;
        for (var i = 0; i < lines.size(); i++) {
            heights.add(dc.getFontHeight(fonts[i]));
        }
        var tops = Layout.centredTops(dc.getHeight(), heights);
        var x = dc.getWidth() / 2;
        var width = dc.getWidth() * 4 / 5;
        for (var i = 0; i < lines.size(); i++) {
            var line = Graphics.fitTextToArea(lines[i], fonts[i], width, heights[i], true);
            var colour = colours.get(i);
            if (colour == null) {
                colour = i == 0 ? Graphics.COLOR_WHITE : Graphics.COLOR_LT_GRAY;
            }
            dc.setColor(colour, Graphics.COLOR_TRANSPARENT);
            dc.drawText(x, tops[i], fonts[i], line, Graphics.TEXT_JUSTIFY_CENTER);
        }
    }

    private function stop(name as String, platform as String?) as String {
        return platform != null ? Lang.format(text(Rez.Strings.TripPlatform), [name, platform]) : name;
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

// MENU (a long press of UP on the epix 2 Pro) opens the settings.
class HomeDelegate extends WatchUi.BehaviorDelegate {

    function initialize() {
        BehaviorDelegate.initialize();
    }

    function onMenu() as Boolean {
        WatchUi.pushView(SettingsMenu.build(), new SettingsDelegate(), WatchUi.SLIDE_UP);
        return true;
    }
}

module Home {

    // The data age's colour once it counts as old (Age.AMBER).
    const AMBER = 0xFFAA00;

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

    function hhmm(hour as Number, min as Number) as String {
        return hour.format("%02d") + ":" + min.format("%02d");
    }
}
