import Toybox.Lang;
import Toybox.WatchUi;

// What each trip page says, from the timeline, where the trip stands (Phase.at) and the clock: the
// pages of the UX mock (#5), Now, Stops and Change, as lines of text and their kinds (Look). Nothing
// here draws, so the unit tests reach it (PagesTest); TripDraw lays the lines out. The Ticket page is
// 0.4.0's.
module Pages {

    // The pages, in the order the buttons go through them.
    enum {
        NOW,
        STOPS,
        CHANGE
    }
    const COUNT = 3;

    // The Stops page's rows: a stop passed, the next one, one further ahead, one no longer served.
    enum {
        PASSED,
        NEXT,
        AHEAD,
        DROPPED
    }

    // StopsPage.next when no stop is passed or next: the ride is not under way.
    const IDLE = -2;

    // A change holds with this many minutes to spare or more; with fewer, but none short, it is tight.
    const HOLDS = 2;

    // The page after page, or before it (step -1), round the loop.
    function turn(page as Number, step as Number) as Number {
        return (page + step + COUNT) % COUNT;
    }

    // ---- Now ----------------------------------------------------------------------------------------

    // The Now page: the phase as its title, the one thing to know now, what goes with it, the ride's
    // progress, "Timetable only" for a ride with no live data, and a last hint.
    function now(t as Dictionary<String, Object?>, a as TripAt, now as Number) as Array<Line> {
        var rides = Trip.rides(t);
        var ride = rides[a.ride];
        var last = rides[rides.size() - 1];
        var end = Trip.lastStop(last);
        var colour = status(t, a);
        var out = [] as Array<Line>;
        var p = a.phase;
        if (p == Phase.DISRUPTED) {
            var transfers = Trip.transfers(t);
            if (a.cause == Phase.MISSED) {
                var x = transfers[a.causeAt];
                out.add(new Line(Look.TITLE, text(Rez.Strings.TitleLost).toUpper(), colour));
                out.add(new Line(Look.MAIN, text(Rez.Strings.Lost), Look.WHITE));
                out.add(new Line(Look.SUB, format(Rez.Strings.Short, [-(x.get("marginMin") as Number), x.get("at") as String]), Look.SOFT));
            } else {
                var r = rides[a.causeAt];
                var line = r.get("line") as String;
                out.add(new Line(Look.TITLE, text(Rez.Strings.TitleDisrupted).toUpper(), colour));
                if (a.cause == Phase.CANCELLED) {
                    var board = Trip.firstStop(r);
                    out.add(new Line(Look.MAIN, format(Rez.Strings.Cancelled, [line]), Look.WHITE));
                    out.add(new Line(Look.SUB, join([board.get("n") as String, Home.clock(Trip.planned(board, "dep"))]), Look.SOFT));
                } else {
                    out.add(new Line(Look.MAIN, format(Rez.Strings.Skips, [line, a.causeStop as String]), Look.WHITE));
                }
            }
            // Stalled, the bar stops where the trip did: empty short of a ride it cannot board, full at a
            // change it cannot make.
            var stuck = stalled(t, a);
            var fill = stuck < 0 ? progress(ride, a, now) : stuck == a.causeAt ? 0 : 1000;
            out.add(new Line(Look.BAR, "", colour).filled(fill));
            addTimetableOnly(out, ride);
            out.add(new Line(Look.HINT, text(Rez.Strings.PlanAgain), Look.MUTED));
            return out;
        }
        if (p == Phase.BEFORE) {
            var board = Trip.firstStop(ride);
            out.add(new Line(Look.TITLE, text(Rez.Strings.TitleBefore).toUpper(), colour));
            out.add(new Line(Look.MAIN, countdown(t, now), Look.WHITE));
            out.add(new Line(Look.SUB, join([ride.get("line") as String, platform(board.get("pl")), timed(ride, board, "dep")]), Look.SOFT));
            out.add(new Line(Look.BAR, "", colour).filled(0));
            addTimetableOnly(out, ride);
            var walk = Trip.walkFirst(t);
            var min = walk != null ? walk.get("min") as Number : 0;
            if (min > 0) {
                out.add(new Line(Look.HINT, format(Rez.Strings.Walk, [min]), Look.MUTED));
            }
        } else if (p == Phase.RIDING) {
            var stop = Trip.lastStop(ride);
            var next = nextStop(ride, now);
            var n = next > 0 ? (ride.get("stops") as Array<Dictionary<String, Object?>>)[next] : stop;
            out.add(new Line(Look.TITLE, format(Rez.Strings.TitleOn, [ride.get("line") as String]).toUpper(), colour));
            out.add(new Line(Look.MAIN, format(Rez.Strings.Next, [n.get("n") as String, Home.clock(Trip.expected(n, "arr"))]), Look.WHITE));
            out.add(new Line(Look.SUB, join([stop.get("n") as String, timed(ride, stop, "arr")]), Look.SOFT));
            out.add(new Line(Look.BAR, "", colour).filled(progress(ride, a, now)));
            addTimetableOnly(out, ride);
            if (a.ride < rides.size() - 1) {
                out.add(new Line(Look.HINT, arrive(end), Look.MUTED));
            } else if (end.get("pl") != null) {
                out.add(new Line(Look.HINT, join([end.get("n") as String, platform(end.get("pl"))]), Look.MUTED));
            }
        } else if (p == Phase.TRANSFER) {
            var x = a.transfer >= 0 ? Trip.transfers(t)[a.transfer] : standIn(rides[a.ride - 1], ride);
            var board = Trip.firstStop(ride);
            var dep = Trip.expected(board, "dep");
            out.add(new Line(Look.TITLE, format(Rez.Strings.TitleChanging, [x.get("at") as String]).toUpper(), colour));
            out.add(new Line(Look.MAIN, platforms(x), Look.WHITE));
            out.add(new Line(Look.SUB, join([ride.get("line") as String, timed(ride, board, "dep"), minutesTo(dep, now)]), Look.SOFT));
            out.add(new Line(Look.BAR, "", colour).filled(1000));
            addTimetableOnly(out, ride);
            out.add(new Line(Look.HINT, arrive(end), Look.MUTED));
        } else {
            var arr = Trip.expected(end, "arr");
            var sub = Home.clock(arr);
            if (Trip.isLive(last)) {
                var late = delay(end, "arr");
                sub = join([sub, late > 0 ? format(Rez.Strings.MinLate, [late]) : text(Rez.Strings.OnTime)]);
            }
            out.add(new Line(Look.TITLE, text(Rez.Strings.TitleArrived).toUpper(), colour));
            out.add(new Line(Look.MAIN, format(Rez.Strings.ArrivedIn, [end.get("n") as String]), Look.WHITE));
            out.add(new Line(Look.SUB, sub, Look.SOFT));
            out.add(new Line(Look.BAR, "", colour).filled(1000));
            addTimetableOnly(out, last);
            var left = Trip.GRACE - (now - arr);
            // At least 1: the trip is ended at Fetcher's next wake, up to 30 s after GRACE.
            var mins = (left + 59) / 60;
            out.add(new Line(Look.HINT, format(Rez.Strings.RemovedIn, [mins > 1 ? mins : 1]), Look.MUTED));
        }
        return out;
    }

    // Before the first departure (docs/architecture.md, The leave-in countdown): from the planned walk,
    // when the trip starts with one of more than 0 minutes, the time to leave (its departure less the
    // walk, rounded down to the minute); then the departure. Each in whole minutes, rounded down, so
    // never "Leave in 0 min"; past 60 minutes, the time instead of a count, with the weekday when it is
    // not today.
    function countdown(t as Dictionary<String, Object?>, now as Number) as String {
        var dep = Trip.expected(Trip.firstStop(Trip.rides(t)[0]), "dep");
        var walk = Trip.walkFirst(t);
        var min = walk != null ? walk.get("min") as Number : 0;
        if (min > 0) {
            var leaveAt = floorTo(dep - min * 60, 60);
            var leaveIn = floorTo(leaveAt - now, 60) / 60;
            if (leaveIn > 60) {
                return format(Rez.Strings.LeaveAt, [Home.when(leaveAt, now)]);
            }
            if (leaveIn >= 1) {
                return format(Rez.Strings.LeaveIn, [leaveIn]);
            }
        }
        var departsIn = floorTo(dep - now, 60) / 60;
        if (departsIn > 60) {
            return format(Rez.Strings.DepartsAt, [Home.when(dep, now)]);
        }
        if (departsIn >= 1) {
            return format(Rez.Strings.DepartsIn, [departsIn]);
        }
        return text(Rez.Strings.DepartsNow);
    }

    // ---- Stops --------------------------------------------------------------------------------------

    // The Stops page: the ride in focus, its line and ends as the title, "Cancelled" or "Timetable
    // only" when so, and its stops, each made a row only when drawn (StopsPage.row), so that a long
    // ride costs only the rows that fit.
    // Once the clock has reached the disruption (Pages.stalled), the page keeps to the ride the trip
    // cannot get onto, marked, with none of its stops passed or next.
    function stops(t as Dictionary<String, Object?>, a as TripAt, now as Number) as StopsPage {
        var stuck = stalled(t, a);
        var ride = Trip.rides(t)[stuck >= 0 ? stuck : a.ride];
        var page = new StopsPage(ride, stuck >= 0 ? Pages.IDLE : nextStop(ride, now));
        page.lines.add(new Line(Look.TITLE, format(Rez.Strings.StopsTitle, [ride.get("line") as String,
            Trip.firstStop(ride).get("n") as String, Trip.lastStop(ride).get("n") as String]), Look.MUTED));
        if (Trip.isCancelled(ride)) {
            page.lines.add(new Line(Look.LIVE, text(Rez.Strings.RideCancelled), Look.RED));
        } else if (stuck >= 0) {
            var why = stuck == a.causeAt ? cancellation(ride, Trip.firstStop(ride)) : text(Rez.Strings.Missed);
            page.lines.add(new Line(Look.LIVE, why != null ? why : text(Rez.Strings.Missed), Look.RED));
        }
        addTimetableOnly(page.lines, ride);
        return page;
    }

    // The ride's next stop at now, an index into its stops: the first still served whose expected
    // arrival (departure, for the boarding stop) is after now, or -1 once the ride has arrived. While
    // the vehicle stands at a stop, the next is the one after it.
    function nextStop(ride as Dictionary<String, Object?>, now as Number) as Number {
        var all = ride.get("stops") as Array<Dictionary<String, Object?>>;
        for (var i = 0; i < all.size(); i++) {
            var s = all[i];
            if (!Trip.isCancelled(s) && Trip.expected(s, i == 0 ? "dep" : "arr") > now) {
                return i;
            }
        }
        return -1;
    }

    // The first of count rows to show when capacity fit: all from the first when they all fit; else
    // from the one before next, so the stop just passed shows above it, as far as the last allows; the
    // last capacity once none is next.
    function window(count as Number, next as Number, capacity as Number) as Number {
        if (count <= capacity || capacity <= 0) {
            return 0;
        }
        var most = count - capacity;
        if (next < 0) {
            return most;
        }
        var first = next - 1;
        return first < 0 ? 0 : first > most ? most : first;
    }

    // ---- Change -------------------------------------------------------------------------------------

    // The Change page: the change ahead (or under way), its platforms, whether it holds, the minutes to
    // spare, how often it held; or that there is none.
    function change(t as Dictionary<String, Object?>, a as TripAt) as Array<Line> {
        var out = [] as Array<Line>;
        var transfers = Trip.transfers(t);
        // Once the clock has reached the disruption, the page keeps to the change onto the ride the trip
        // cannot get onto (the first change when that is the first ride): the trip goes no further.
        var stuck = stalled(t, a);
        var k = stuck >= 1 ? stuck - 1 : stuck == 0 ? 0 : a.transfer;
        if (transfers.size() == 0 || k < 0) {
            out.add(new Line(Look.SUB, text(transfers.size() == 0 ? Rez.Strings.NoChange : Rez.Strings.NoMoreChanges), Look.MUTED));
            return out;
        }
        var rides = Trip.rides(t);
        var x = transfers[k];
        var m = x.get("marginMin") as Number;
        var before = rides[k];
        var after = k + 1 < rides.size() ? rides[k + 1] : null;
        out.add(new Line(Look.HEAD, format(Rez.Strings.ChangeAt, [x.get("at") as String]), Look.MUTED));
        out.add(new Line(Look.PLATFORMS, platforms(x), Look.WHITE));
        // A ride on either side cancelled, or not serving the change's stop, breaks it whatever the
        // margin.
        var broken = cancellation(before, Trip.lastStop(before));
        if (broken == null && after != null) {
            broken = cancellation(after, Trip.firstStop(after));
        }
        if (broken != null) {
            out.add(new Line(Look.WORD, text(Rez.Strings.RideCancelled), Look.RED));
            out.add(new Line(Look.MARGIN, broken, Look.SOFT));
            return out;
        }
        out.add(new Line(Look.WORD, text(m >= HOLDS ? Rez.Strings.Holds : m >= 0 ? Rez.Strings.Tight : Rez.Strings.Missed),
            m >= HOLDS ? Look.GREEN : m >= 0 ? Look.AMBER : Look.RED));
        if (m >= 0) {
            out.add(new Line(Look.MARGIN, format(Rez.Strings.Spare, [m]), Look.SOFT));
            var held = x.get("heldPct");
            if (held instanceof Number) {
                out.add(new Line(Look.NOTE, format(Rez.Strings.Held, [held]), Look.MUTED));
            }
        } else {
            out.add(new Line(Look.MARGIN, format(Rez.Strings.ArrivesAt, [before.get("line") as String,
                Home.clock(Trip.expected(Trip.lastStop(before), "arr"))]), Look.SOFT));
            if (after != null) {
                out.add(new Line(Look.NOTE, format(Rez.Strings.LeavesAt, [after.get("line") as String,
                    Home.clock(Trip.expected(Trip.firstStop(after), "dep"))]), Look.MUTED));
            }
        }
        if (after != null) {
            addTimetableOnly(out, after);
        }
        return out;
    }

    // What breaks a change at ride's stop: "RE 17 cancelled", "IC 41 skips Bergdorf", or null.
    function cancellation(ride as Dictionary<String, Object?>, stop as Dictionary<String, Object?>) as String? {
        var line = ride.get("line") as String;
        if (Trip.isCancelled(ride)) {
            return format(Rez.Strings.Cancelled, [line]);
        }
        return Trip.isCancelled(stop) ? format(Rez.Strings.Skips, [line, stop.get("n") as String]) : null;
    }

    // The ride a Disrupted trip cannot get onto once the clock has reached the disruption, an index
    // into its rides, or -1: after a missed change, or a ride that no longer serves its alighting stop,
    // the ride after it, from that ride's arrival on; a cancelled ride, or one that no longer serves
    // its boarding stop, that ride, from when it is in focus and the trip is not Before (at the change
    // before it, or past its departure).
    function stalled(t as Dictionary<String, Object?>, a as TripAt) as Number {
        if (a.phase != Phase.DISRUPTED) {
            return -1;
        }
        var rides = Trip.rides(t);
        var c = a.causeAt;
        if (a.cause == Phase.CANCELLED || (a.cause == Phase.SKIPPED && Trip.isCancelled(Trip.firstStop(rides[c])))) {
            return a.ride >= c && a.clock != Phase.BEFORE ? c : -1;
        }
        return a.ride > c && c + 1 < rides.size() ? c + 1 : -1;
    }

    // ---- Every page ---------------------------------------------------------------------------------

    // The colour of the trip's state, for the Now page's title and bar and the next stop's dot: red when
    // Disrupted; on arrival amber if late, else green; else amber when the ride in focus is late or a
    // change ahead is tight, green otherwise.
    function status(t as Dictionary<String, Object?>, a as TripAt) as Number {
        if (a.phase == Phase.DISRUPTED) {
            return Look.RED;
        }
        var rides = Trip.rides(t);
        if (a.phase == Phase.ARRIVED) {
            return delay(Trip.lastStop(rides[rides.size() - 1]), "arr") > 0 ? Look.AMBER : Look.GREEN;
        }
        var ride = rides[a.ride];
        var late = a.phase == Phase.RIDING ? delay(Trip.lastStop(ride), "arr") : delay(Trip.firstStop(ride), "dep");
        if (late > 0) {
            return Look.AMBER;
        }
        if (a.transfer >= 0) {
            var transfers = Trip.transfers(t);
            for (var i = a.transfer; i < transfers.size(); i++) {
                if ((transfers[i].get("marginMin") as Number) < HOLDS) {
                    return Look.AMBER;
                }
            }
        }
        return Look.GREEN;
    }

    // The foot's last lines: "Offline" while no connection is up, then the data's age, the clock less
    // fetchedAt in whole minutes, both in the age's colour from Age (amber once it counts as old). On
    // lines of their own, since the foot's last line is the narrowest and the font the smallest.
    function age(fetchedAt as Number, now as Number, ageState as Number, offline as Boolean) as Array<Line> {
        var colour = ageState == Age.AMBER ? Look.AMBER : Look.MUTED;
        var out = [] as Array<Line>;
        if (offline) {
            out.add(new Line(Look.HINT, text(Rez.Strings.StatusOffline), colour));
        }
        out.add(new Line(Look.HINT, format(Rez.Strings.Age, [Home.ageMinutes(now, fetchedAt)]), colour));
        return out;
    }

    // ---- Pieces -------------------------------------------------------------------------------------

    // The ride's progress at now, 0 to 1000: none before it leaves, all once it has arrived.
    function progress(ride as Dictionary<String, Object?>, a as TripAt, now as Number) as Number {
        if (a.clock == Phase.BEFORE) {
            return 0;
        }
        if (a.clock != Phase.RIDING) {
            return 1000;
        }
        var dep = Trip.expected(Trip.firstStop(ride), "dep");
        var arr = Trip.expected(Trip.lastStop(ride), "arr");
        if (arr <= dep) {
            return 1000;
        }
        // In 64 bits: a ride of more than about 24 days would overflow 1000 times its length in 32.
        return ((now - dep).toLong() * 1000 / (arr - dep)).toNumber();
    }

    // A stop's delay at its arrival or departure, in whole minutes rounded down; 0 when on time or
    // early. 0 on a ride with no live data, whose expected times are its planned ones.
    function delay(stop as Dictionary<String, Object?>, which as String) as Number {
        var d = Trip.expected(stop, which) - Trip.planned(stop, which);
        return d > 0 ? d / 60 : 0;
    }

    // The expected time of a stop's arrival or departure, with its delay when it has one: 06:44 +2'.
    function timed(ride as Dictionary<String, Object?>, stop as Dictionary<String, Object?>, which as String) as String {
        var clock = Home.clock(Trip.expected(stop, which));
        var late = delay(stop, which);
        return late > 0 ? clock + " " + format(Rez.Strings.Delay, [late]) : clock;
    }

    // A transfer made from the rides around it, for two rides with no transfer between them, which the
    // contract does not allow but Trip.check does not test.
    function standIn(before as Dictionary<String, Object?>, after as Dictionary<String, Object?>) as Dictionary<String, Object?> {
        var end = Trip.lastStop(before);
        return {"at" => end.get("n"), "fromPl" => end.get("pl"), "toPl" => Trip.firstStop(after).get("pl")}
            as Dictionary<String, Object?>;
    }

    // "Pl 4 → Pl 11", a platform not known as "Pl ?".
    function platforms(x as Dictionary<String, Object?>) as String {
        var unknown = text(Rez.Strings.PlatformUnknown);
        var from = x.get("fromPl");
        var to = x.get("toPl");
        return format(Rez.Strings.Platforms, [from != null ? from as String : unknown, to != null ? to as String : unknown]);
    }

    // "Pl 7", or null when the platform is not known.
    function platform(pl as Object?) as String? {
        return pl != null ? format(Rez.Strings.Platform, [pl as String]) : null;
    }

    // "Arrive Oberwil 07:41", at the last ride's expected arrival.
    function arrive(end as Dictionary<String, Object?>) as String {
        return format(Rez.Strings.Arrive, [end.get("n") as String, Home.clock(Trip.expected(end, "arr"))]);
    }

    // "6 min" to a time ahead, in whole minutes rounded down, or "now" in its last minute.
    function minutesTo(at as Number, now as Number) as String {
        var m = floorTo(at - now, 60) / 60;
        return m >= 1 ? format(Rez.Strings.Minutes, [m]) : text(Rez.Strings.Now);
    }

    function addTimetableOnly(out as Array<Line>, ride as Dictionary<String, Object?>) as Void {
        if (!Trip.isLive(ride)) {
            out.add(new Line(Look.LIVE, text(Rez.Strings.TimetableOnly), Look.MUTED));
        }
    }

    // The parts that are there, joined with a middle dot.
    function join(parts as Array<String?>) as String {
        var out = "";
        for (var i = 0; i < parts.size(); i++) {
            var p = parts[i];
            if (p != null) {
                out = out.length() == 0 ? p : out + " · " + p;
            }
        }
        return out;
    }

    // n rounded down to a multiple of step, also below zero, where Monkey C's division rounds towards
    // zero.
    function floorTo(n as Number, step as Number) as Number {
        var r = n % step;
        return r < 0 ? n - r - step : n - r;
    }

    function text(id as ResourceId) as String {
        return WatchUi.loadResource(id) as String;
    }

    function format(id as ResourceId, args as Array) as String {
        return Lang.format(text(id), args);
    }
}

// One line of a page: its kind (Look), its words and its colour; a bar's fill, 0 to 1000.
class Line {

    var kind as Number;
    var words as String;
    var colour as Number;
    var fill as Number = 0;

    function initialize(kind as Number, words as String, colour as Number) {
        self.kind = kind;
        self.words = words;
        self.colour = colour;
    }

    function filled(fill as Number) as Line {
        self.fill = fill < 0 ? 0 : fill > 1000 ? 1000 : fill;
        return self;
    }
}

// A stop on the Stops page: its name, its expected time, and Pages.PASSED, NEXT, AHEAD or DROPPED.
class StopRow {

    var name as String;
    var time as String;
    var state as Number;

    function initialize(name as String, time as String, state as Number) {
        self.name = name;
        self.time = time;
        self.state = state;
    }
}

// The Stops page: its title and notes, the ride whose stops it lists, how many, and the next one's
// index (-1 once all are passed, Pages.IDLE when the ride is not under way).
class StopsPage {

    var lines as Array<Line> = [] as Array<Line>;
    var ride as Dictionary<String, Object?>;
    var count as Number;
    var next as Number;

    function initialize(ride as Dictionary<String, Object?>, next as Number) {
        self.ride = ride;
        self.count = (ride.get("stops") as Array<Object?>).size();
        self.next = next;
    }

    // Stop i's row: its name, its expected time (the departure at the boarding stop, the arrival at
    // the others), and passed, next, ahead or no longer served.
    function row(i as Number) as StopRow {
        var s = (ride.get("stops") as Array<Dictionary<String, Object?>>)[i];
        var state = Trip.isCancelled(s) ? Pages.DROPPED : next == Pages.IDLE ? Pages.AHEAD : i == next ? Pages.NEXT
            : i < next || next < 0 ? Pages.PASSED : Pages.AHEAD;
        return new StopRow(s.get("n") as String, Home.clock(Trip.expected(s, i == 0 ? "dep" : "arr")), state);
    }
}
