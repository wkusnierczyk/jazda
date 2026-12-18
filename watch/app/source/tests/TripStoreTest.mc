import Toybox.Application;
import Toybox.Lang;
import Toybox.Test;
import Toybox.WatchUi;

// The app's end at a given write, as the uncatchable Out Of Memory or the app's closing would end it:
// what is stored stays, what was in memory is gone.
(:test)
class Crash extends Lang.Exception {

    function initialize() {
        Exception.initialize();
    }
}

// A shelf over the app's own storage, so that what is read back is a copy as on the watch, which fails
// on cue: the free memory it reports, the write it refuses as full, the write or delete at which the app
// ends, and reads of the trip's values that find nothing, as a writer moving on would leave them.
(:test)
class TestShelf extends Shelf {

    // Writes and deletes made before the app ends (Crash) at the next one; -1: it never ends.
    var left as Number = -1;
    // Reads of a trip value (trip.<s>.<i>) that find nothing, from the first.
    var missing as Number = 0;
    // The free memory reported; -1: the real one.
    var reported as Number = -1;
    // The put, counted from 1, that the store refuses as full; 0: none.
    var fullAt as Number = 0;
    var puts as Number = 0;

    function initialize() {
        Shelf.initialize();
    }

    function free() as Number {
        return reported >= 0 ? reported : Shelf.free();
    }

    function put(key as String, value as Object, margin as Number) as Number {
        puts++;
        if (puts == fullAt) {
            return Shelf.FULL;
        }
        return Shelf.put(key, value, margin);
    }

    function store(key as String, value as Object) as Void {
        step();
        Shelf.store(key, value);
    }

    function remove(key as String) as Void {
        step();
        Shelf.remove(key);
    }

    function get(key as String) as Object? {
        if (missing > 0 && key.find("trip.") == 0) {
            missing--;
            return null;
        }
        return Shelf.get(key);
    }

    private function step() as Void {
        if (left == 0) {
            throw new Crash();
        }
        if (left > 0) {
            left--;
        }
    }
}

// TripStore and TripValues: the active trip written to app storage in small values and read back whole,
// a revision switched whole whatever stops it, the trip ended after its arrival; and Session with a
// store, from launch to the trip's end. The contract's fixtures, and sample values only. Each test
// leaves the trip's keys deleted, as a new install has them; the simulator keeps the store between runs.
(:test)
module TripStoreTest {

    const NOW = 1773290000;

    function clear() as Void {
        Storage.deleteValue(TripValues.INDEX);
        Storage.deleteValue(TripValues.FAULT);
        for (var s = 0; s < 2; s++) {
            for (var i = 0; i <= TripValues.MOST; i++) {
                Storage.deleteValue(TripValues.key(s, i));
            }
        }
    }

    function fixture(id as ResourceId) as Dictionary<String, Object?> {
        return WatchUi.loadResource(id) as Dictionary<String, Object?>;
    }

    // The transfer fixture as a later revision: rev 15, its first ride 2 minutes later.
    function later() as Dictionary<String, Object?> {
        var t = fixture(Rez.JsonData.transfer);
        t.put("rev", 15);
        var ride = (t.get("legs") as Array<Dictionary<String, Object?>>)[1];
        var stop = (ride.get("stops") as Array<Dictionary<String, Object?>>)[0];
        stop.put("dep", [1773297720, 1773297960]);
        return t;
    }

    // A fresh store over storage, as the app has at launch, and what it reads back.
    function reopen() as TripStore {
        var st = new TripStore(new Shelf());
        st.load();
        return st;
    }

    function loaded() as Dictionary<String, Object?>? {
        return new TripStore(new Shelf()).load();
    }

    // Deep equality of what JSON and storage hold.
    function same(a as Object?, b as Object?) as Boolean {
        if (a instanceof Dictionary) {
            if (!(b instanceof Dictionary)) {
                return false;
            }
            var da = a as Dictionary<Object, Object?>;
            var db = b as Dictionary<Object, Object?>;
            if (da.size() != db.size()) {
                return false;
            }
            var keys = da.keys();
            for (var i = 0; i < keys.size(); i++) {
                if (!db.hasKey(keys[i]) || !same(da.get(keys[i]), db.get(keys[i]))) {
                    return false;
                }
            }
            return true;
        }
        if (a instanceof Array) {
            if (!(b instanceof Array)) {
                return false;
            }
            var aa = a as Array<Object?>;
            var ab = b as Array<Object?>;
            if (aa.size() != ab.size()) {
                return false;
            }
            for (var i = 0; i < aa.size(); i++) {
                if (!same(aa[i], ab[i])) {
                    return false;
                }
            }
            return true;
        }
        if (a == null || b == null) {
            return a == null && b == null;
        }
        return a.equals(b);
    }

    function rev(t as Dictionary<String, Object?>?) as Number {
        return t != null ? t.get("rev") as Number : -1;
    }

    function code(st as TripStore) as String {
        var f = st.fault;
        return f != null ? f.get("code") as String : "";
    }

    function n(st as TripStore, key as String) as Number {
        return st.index.get(key) as Number;
    }

    // Each fixture is written and read back as it was fetched, its header in the index.
    (:test)
    function everyFixtureRoundTrips(logger as Logger) as Boolean {
        var all = [Rez.JsonData.direct, Rez.JsonData.transfer, Rez.JsonData.no_live_data] as Array<ResourceId>;
        for (var i = 0; i < all.size(); i++) {
            clear();
            var t = fixture(all[i]);
            var st = new TripStore(new Shelf());
            Test.assertEqualMessage(st.write(t, NOW), TripStore.STORED, "stored " + i);
            var back = new TripStore(new Shelf());
            Test.assertMessage(same(back.load(), t), "read back " + i);
            Test.assertMessage(back.index.get("got") == NOW && back.fault == null && Storage.getValue(TripValues.FAULT) == null,
                "header " + i);
        }
        clear();
        return true;
    }

    // The transfer fixture is six values: the walk, the first ride in two runs of two stops and one,
    // the transfer, the second ride in two. A run of the fixtures takes two stops.
    (:test)
    function theTransferFixtureIsSixValues(logger as Logger) as Boolean {
        var parts = TripValues.plan(fixture(Rez.JsonData.transfer)) as Array<[Number, Number, Number]>;
        var want = [[0, 0, 0], [1, 0, 2], [1, 2, 3], [2, 0, 0], [3, 0, 2], [3, 2, 3]] as Array<Array<Number>>;
        Test.assertEqual(parts.size(), want.size());
        for (var i = 0; i < want.size(); i++) {
            Test.assertMessage(same(parts[i], want[i]), "part " + i);
        }
        var v = TripValues.value(fixture(Rez.JsonData.transfer), parts[2], 7);
        Test.assertMessage(v.get("g") == 7 && v.get("leg") == 1 && "IC 41".equals(v.get("line"))
            && (v.get("stops") as Array<Object>).size() == 1, "a run repeats the ride's fields");
        return true;
    }

    // A single stop with every string at its longest in Latin letters of two bytes is stored, alone in
    // its value (514 bytes by the estimate); one in three-byte characters is too large.
    (:test)
    function theLongestStopAndOneTooLarge(logger as Logger) as Boolean {
        var t = longest("é", "é");
        var parts = TripValues.plan(t);
        Test.assertMessage(parts != null && parts.size() == 2 && parts[0][2] == 1, "one stop a value");
        var est = Probe.estimate(TripValues.value(t, (parts as Array<[Number, Number, Number]>)[0], 1));
        Test.assertMessage(est == 514 && est <= TripValues.VALUE_MOST, "514 within, not " + est);
        return TripValues.plan(longest("€", "€")) == null;
    }

    // A two-stop ride whose line, direction, names and platforms are as long as the contract allows,
    // written in the character c (platforms in p).
    function longest(c as String, p as String) as Dictionary<String, Object?> {
        var name = repeat(c, 64);
        return {
            "v" => 1, "tripId" => "t_sample", "rev" => 1, "fetchedAt" => 1773295080,
            "legs" => [
                {"kind" => "ride", "line" => repeat(c, 16), "dir" => name, "realtime" => true, "stops" => [
                    {"n" => name, "pl" => repeat(p, 8), "dep" => [1773295920, 1773296040]},
                    {"n" => name, "pl" => repeat(p, 8), "arr" => [1773296820, 1773296940]}
                ]}
            ]
        } as Dictionary<String, Object?>;
    }

    function repeat(c as String, k as Number) as String {
        var s = "";
        for (var i = 0; i < k; i++) {
            s += c;
        }
        return s;
    }

    // A ride of n stops, the sample's names.
    function long(stops as Number) as Dictionary<String, Object?> {
        var all = [] as Array<Dictionary<String, Object?>>;
        for (var i = 0; i < stops; i++) {
            var at = 1773295920 + 60 * i;
            var stop = {"n" => "Stop " + i} as Dictionary<String, Object?>;
            if (i > 0) {
                stop.put("arr", [at, at]);
            }
            if (i < stops - 1) {
                stop.put("dep", [at + 30, at + 30]);
            }
            all.add(stop);
        }
        return {
            "v" => 1, "tripId" => "t_long", "rev" => 1, "fetchedAt" => 1773295080,
            "legs" => [{"kind" => "ride", "line" => "S 23", "dir" => "Talmatt", "realtime" => true, "stops" => all}]
        } as Dictionary<String, Object?>;
    }

    // The probe's values (Probe, on the watch) are what the store writes: a two-stop run of the
    // fixtures, within RUN_BYTES, and the longest single stop, within VALUE_MOST.
    (:test)
    function theProbesValues(logger as Logger) as Boolean {
        var t = fixture(Rez.JsonData.transfer);
        var parts = TripValues.plan(t) as Array<[Number, Number, Number]>;
        var two = Probe.twoStops();
        Test.assertMessage(same(TripValues.value(t, parts[1], 1), two), "the fixture's first run");
        Test.assertMessage(Probe.estimate(two) <= TripValues.RUN_BYTES, "two stops, " + Probe.estimate(two));
        var longest = Probe.estimate(Probe.longestStop());
        return longest > 500 && longest <= TripValues.VALUE_MOST;
    }

    // The probe runs in the simulator: both values written near the margin, and nothing left stored.
    // Its figures there say nothing of the watch's.
    (:test)
    function theProbeRuns(logger as Logger) as Boolean {
        var lines = Probe.run();
        for (var i = 0; i < lines.size(); i++) {
            logger.debug(lines[i]);
        }
        return lines.size() == 4 && lines[1].find("ms") != null && lines[3].find("ms") != null
            && Storage.getValue(Probe.KEY) == null;
    }

    // At most 32 values: 64 stops are, 65 are not.
    (:test)
    function atMost32Values(logger as Logger) as Boolean {
        Test.assertMessage(Trip.check(long(65)) == Trip.OK, "a timeline");
        var p = TripValues.plan(long(64));
        Test.assertMessage(p != null && p.size() == 32, "64 stops in 32 values");
        return TripValues.plan(long(65)) == null;
    }

    // The same trip and revision refresh fetchedAt alone: one write, the generation unchanged.
    (:test)
    function theSameRevisionRefreshesFetchedAt(logger as Logger) as Boolean {
        clear();
        var st = new TripStore(new Shelf());
        st.write(fixture(Rez.JsonData.transfer), NOW);
        var g = n(st, "g");
        var t = fixture(Rez.JsonData.transfer);
        t.put("fetchedAt", 1773297180);
        Test.assertEqual(st.write(t, NOW + 120), TripStore.STORED);
        Test.assertMessage(st.shelf.writes == 1 && st.shelf.deletes == 0 && n(st, "g") == g, "one write");
        var back = loaded();
        clear();
        return same(back, t);
    }

    // Each new revision goes to the other set; the index switches to it, and the tail of a set that
    // held more values is trimmed.
    (:test)
    function aNewRevisionSwitchesTheSet(logger as Logger) as Boolean {
        clear();
        var st = new TripStore(new Shelf());
        st.write(fixture(Rez.JsonData.transfer), NOW);
        Test.assertMessage(n(st, "g") == 1 && n(st, "n") == 6 && n(st, "m") == 0, "first: g 1, set 1");
        Test.assertEqual(st.write(later(), NOW + 60), TripStore.STORED);
        Test.assertMessage(n(st, "g") == 2 && n(st, "n") == 6 && n(st, "m") == 6, "then g 2, set 0");
        Test.assertMessage(same(loaded(), later()), "the later revision");
        Test.assertMessage(st.index.get("got") == NOW, "got kept for the same trip");
        // A shorter revision of the same trip, then another: set 1's tail beyond it goes.
        var short = fixture(Rez.JsonData.transfer);
        var legs = short.get("legs") as Array<Object>;
        short.put("legs", legs.slice(0, 2));
        short.put("rev", 16);
        st.write(short, NOW + 120);
        Test.assertMessage(n(st, "g") == 3 && n(st, "n") == 3 && n(st, "m") == 6, "g 3 in set 1");
        Test.assertMessage(Storage.getValue(TripValues.key(1, 3)) == null && Storage.getValue(TripValues.key(1, 5)) == null,
            "set 1 trimmed");
        Test.assertMessage(Storage.getValue(TripValues.key(0, 5)) != null, "set 0 kept within m");
        short.put("rev", 17);
        st.write(short, NOW + 180);
        Test.assertMessage(n(st, "m") == 3 && Storage.getValue(TripValues.key(0, 3)) == null, "set 0 trimmed");
        var back = loaded();
        clear();
        return same(back, short);
    }

    // A revision switch the app's end cuts off at any write or delete leaves the previous revision
    // readable or the new one whole, never a mix; a cut before the switch shown at the next start; and
    // the next write completes it. A new revision of the same size, a shorter one whose tail is
    // trimmed, and the end of the trip.
    (:test)
    function anInterruptedSwitchKeepsAWholeRevision(logger as Logger) as Boolean {
        var transfer = fixture(Rez.JsonData.transfer);
        var short = fixture(Rez.JsonData.transfer);
        short.put("legs", (short.get("legs") as Array<Object>).slice(0, 2));
        short.put("rev", 16);
        // writing, the bound, six values, the index, and tripWrite deleted.
        Test.assertEqual(cuts([transfer], later()), 10);
        // writing, three values, three deletes, the index, and tripWrite deleted.
        Test.assertEqual(cuts([transfer, later()], short), 9);
        // writing, the index, and tripWrite deleted.
        Test.assertEqual(cuts([transfer], null), 3);
        // writing, the six values of the set left deleted, the index, and tripWrite deleted.
        Test.assertEqual(cuts([transfer, later()], null), 9);
        clear();
        return true;
    }

    // Writes each of before whole, then change (null: ends the trip) cut at each write or delete in
    // turn, checking what is read back after each cut. The number of cuts.
    function cuts(before as Array<Dictionary<String, Object?>>, change as Dictionary<String, Object?>?) as Number {
        var old = before[before.size() - 1];
        var crashes = 0;
        for (var at = 0; at < 40; at++) {
            clear();
            var setup = new TripStore(new Shelf());
            for (var i = 0; i < before.size(); i++) {
                setup.write(before[i], NOW + i);
            }
            var shelf = new TestShelf();
            shelf.left = at;
            var st = new TripStore(shelf);
            st.load();
            var crashed = false;
            try {
                if (change != null) {
                    st.write(change, NOW + 60);
                } else {
                    st.end(NOW + 60, null, true);
                }
            } catch (e instanceof Crash) {
                crashed = true;
            }
            var back = reopen();
            var t = loaded();
            bounded(back, "cut at " + at);
            if (!crashed) {
                Test.assertMessage(same(t, change) && back.fault == null, "complete at " + at);
                break;
            }
            crashes++;
            if (same(t, old)) {
                Test.assertMessage(at == 0 ? back.fault == null : "writing".equals(code(back)), "the cut shown, at " + at);
            } else {
                Test.assertMessage(same(t, change) && back.fault == null, "old or new whole, cut at " + at);
            }
            var r = change != null ? back.write(change, NOW + 120) : back.end(NOW + 120, null, true);
            Test.assertEqual(r, TripStore.STORED);
            Test.assertMessage(same(loaded(), change) && reopen().fault == null, "completed after the cut at " + at);
        }
        return crashes;
    }

    // The bounds hold: no value in the set in use from n on, none in the other from m on.
    function bounded(st as TripStore, what as String) as Void {
        var g = n(st, "g");
        for (var i = 0; i <= TripValues.MOST; i++) {
            Test.assertMessage(i < n(st, "n") || Storage.getValue(TripValues.key(g % 2, i)) == null, what + ": set in use, " + i);
            Test.assertMessage(i < n(st, "m") || Storage.getValue(TripValues.key((g + 1) % 2, i)) == null, what + ": other set, " + i);
        }
    }

    // A full store at any write of a switch: the revision before stays whole, the reason held (and
    // stored, unless the record itself was refused), the bounds hold, and a shorter revision written
    // after it, then the end, keep them.
    (:test)
    function aFullStoreAtAnyWrite(logger as Logger) as Boolean {
        var short = fixture(Rez.JsonData.transfer);
        short.put("legs", (short.get("legs") as Array<Object>).slice(0, 2));
        short.put("rev", 16);
        for (var at = 1; at <= 9; at++) {
            clear();
            new TripStore(new Shelf()).write(fixture(Rez.JsonData.transfer), NOW);
            var shelf = new TestShelf();
            shelf.fullAt = at;
            var st = new TripStore(shelf);
            st.load();
            var r = st.write(later(), NOW + 60);
            var back = reopen();
            bounded(back, "full at " + at);
            if (r == TripStore.STORED) {
                Test.assertMessage(same(loaded(), later()), "stored, full at " + at);
            } else {
                Test.assertMessage(same(loaded(), fixture(Rez.JsonData.transfer)) && "full".equals(code(st))
                    && (at == 1 || "full".equals(code(back))), "14 kept, full at " + at);
            }
            Test.assertEqual(back.write(short, NOW + 120), TripStore.STORED);
            bounded(back, "short after full at " + at);
            Test.assertMessage(same(loaded(), short), "short after full at " + at);
            back.end(NOW + 180, null, true);
            bounded(reopen(), "ended after full at " + at);
        }
        clear();
        return true;
    }

    // At the largest generation, the next is 2: the sets still alternate, and what is written reads back.
    (:test)
    function theGenerationWrapsWithoutOverflow(logger as Logger) as Boolean {
        clear();
        var st = new TripStore(new Shelf());
        st.write(fixture(Rez.JsonData.transfer), NOW);
        var i = Storage.getValue(TripValues.INDEX) as Dictionary<String, Object>;
        // Move the stored set 1 to generation G_MOST, which is odd: set 1 still.
        Test.assertEqual(TripValues.G_MOST % 2, 1);
        for (var k = 0; k < 6; k++) {
            var v = Storage.getValue(TripValues.key(1, k)) as Dictionary<String, Object>;
            v.put("g", TripValues.G_MOST);
            Storage.setValue(TripValues.key(1, k), v as Storage.ValueType);
        }
        i.put("g", TripValues.G_MOST);
        Storage.setValue(TripValues.INDEX, i as Storage.ValueType);
        st = reopen();
        Test.assertMessage(n(st, "g") == TripValues.G_MOST && same(loaded(), fixture(Rez.JsonData.transfer)), "at the largest");
        st.write(later(), NOW + 60);
        var ok = n(st, "g") == 2 && n(reopen(), "g") == 2 && same(loaded(), later());
        clear();
        return ok;
    }

    // A mark of ended on a header this app does not write is not trusted; on one it does, it is.
    (:test)
    function aForeignTombstoneIsNotTrusted(logger as Logger) as Boolean {
        clear();
        Storage.setValue(TripValues.INDEX, {"g" => 7, "n" => 0, "m" => 0, "tripId" => "t_3c51", "ended" => true});
        Test.assertMessage(!reopen().isEnded("t_3c51"), "no header");
        Storage.setValue(TripValues.INDEX, {"g" => 7, "n" => 0, "m" => 0, "v" => 2, "tripId" => "t_3c51", "rev" => 2,
            "fetchedAt" => 1773295080, "ended" => true});
        Test.assertMessage(!reopen().isEnded("t_3c51"), "another version");
        Storage.setValue(TripValues.INDEX, {"g" => 7, "n" => 0, "m" => 0, "v" => 1, "tripId" => "t_3c51", "rev" => 2,
            "fetchedAt" => 1773295080, "ended" => true});
        var ok = reopen().isEnded("t_3c51");
        clear();
        return ok;
    }

    // A trip too large to store, short of memory to end the one stored: nothing changes, the reason
    // kept, and the next answer does it all.
    (:test)
    function aTooLargeTripWithAFailedEnd(logger as Logger) as Boolean {
        clear();
        new TripStore(new Shelf()).write(fixture(Rez.JsonData.transfer), NOW);
        var shelf = new TestShelf();
        shelf.reported = TripValues.MARGIN - 1;
        var st = new TripStore(shelf);
        st.load();
        Test.assertEqual(st.write(long(65), NOW + 60), TripStore.NOT_STORED);
        Test.assertMessage("lowMemory".equals(code(st)) && rev(loaded()) == 14, "kept, low memory");
        shelf.reported = -1;
        Test.assertEqual(st.write(long(65), NOW + 120), TripStore.NOT_STORED);
        var ok = "tooLarge".equals(code(st)) && loaded() == null && !reopen().isEnded("t_8f2c");
        clear();
        return ok;
    }

    // A value missing on the first read, as a writer moving on would leave it, is read again: the trip
    // comes back whole, and no repair is asked for.
    (:test)
    function aSecondReadRecovers(logger as Logger) as Boolean {
        clear();
        new TripStore(new Shelf()).write(fixture(Rez.JsonData.transfer), NOW);
        var shelf = new TestShelf();
        shelf.missing = 1;
        var st = new TripStore(shelf);
        var ok = same(st.load(), fixture(Rez.JsonData.transfer)) && !st.repair;
        clear();
        return ok;
    }

    // Short of memory: the write stops, is recorded, and the previous revision stays; below the
    // record's own margin, it is not even recorded, but held in memory.
    (:test)
    function lowMemorySkipsTheWrite(logger as Logger) as Boolean {
        clear();
        new TripStore(new Shelf()).write(fixture(Rez.JsonData.transfer), NOW);
        var shelf = new TestShelf();
        shelf.reported = TripValues.MARGIN - 1;
        var st = new TripStore(shelf);
        st.load();
        Test.assertEqual(st.write(later(), NOW + 60), TripStore.NOT_STORED);
        Test.assertMessage("lowMemory".equals(code(st)), "recorded");
        var back = reopen();
        Test.assertMessage(rev(new TripStore(new Shelf()).load()) == 14 && "lowMemory".equals(code(back)), "14 stays");
        Test.assertMessage((back.fault as Dictionary<String, Object>).get("free") == TripValues.MARGIN - 1, "free kept");
        clear();
        new TripStore(new Shelf()).write(fixture(Rez.JsonData.transfer), NOW);
        shelf = new TestShelf();
        shelf.reported = TripValues.FAULT_MARGIN - 1;
        st = new TripStore(shelf);
        st.load();
        Test.assertEqual(st.write(later(), NOW + 60), TripStore.NOT_STORED);
        Test.assertMessage("lowMemory".equals(code(st)) && Storage.getValue(TripValues.FAULT) == null, "held only");
        var t = loaded();
        clear();
        return rev(t) == 14;
    }

    // A full store: recorded, the previous revision stays, the next write completes it.
    (:test)
    function aFullStoreStopsTheWrite(logger as Logger) as Boolean {
        clear();
        new TripStore(new Shelf()).write(fixture(Rez.JsonData.transfer), NOW);
        var shelf = new TestShelf();
        shelf.fullAt = 4;
        var st = new TripStore(shelf);
        st.load();
        Test.assertEqual(st.write(later(), NOW + 60), TripStore.NOT_STORED);
        Test.assertMessage("full".equals(code(reopen())) && rev(loaded()) == 14, "recorded, 14 stays");
        Test.assertEqual(st.write(later(), NOW + 120), TripStore.STORED);
        var ok = rev(loaded()) == 15 && st.fault == null && Storage.getValue(TripValues.FAULT) == null;
        clear();
        return ok;
    }

    // A trip too large is not stored: recorded, and another trip stored before it ended, so that the
    // watch shows no trip rather than the wrong one; unmarked, so that trip is written again when it
    // is made active again.
    (:test)
    function aTripTooLargeIsNotStored(logger as Logger) as Boolean {
        clear();
        var st = new TripStore(new Shelf());
        st.write(fixture(Rez.JsonData.transfer), NOW);
        Test.assertEqual(st.write(long(65), NOW + 60), TripStore.NOT_STORED);
        Test.assertMessage("tooLarge".equals(code(st)) && "tooLarge".equals(code(reopen())), "recorded");
        Test.assertMessage(loaded() == null && !st.isEnded("t_8f2c"), "ended, unmarked");
        Test.assertEqual(st.write(fixture(Rez.JsonData.transfer), NOW + 120), TripStore.STORED);
        var ok = same(loaded(), fixture(Rez.JsonData.transfer));
        clear();
        return ok;
    }

    // An ended trip: no values in the index, which keeps its header marked ended; the trip is not
    // written again, and another one is.
    (:test)
    function anEndedTripIsNotWrittenAgain(logger as Logger) as Boolean {
        clear();
        var st = new TripStore(new Shelf());
        st.write(fixture(Rez.JsonData.transfer), NOW);
        Test.assertEqual(st.end(NOW + 60, null, true), TripStore.STORED);
        Test.assertMessage(n(st, "n") == 0 && n(st, "m") == 6 && n(st, "g") == 2 && st.isEnded("t_8f2c"), "ended");
        var back = new TripStore(new Shelf());
        Test.assertMessage(back.load() == null && back.isEnded("t_8f2c") && "t_8f2c".equals(back.index.get("tripId")),
            "ended when read back");
        Test.assertEqual(back.write(later(), NOW + 120), TripStore.ENDED);
        Test.assertEqual(back.shelf.writes, 0);
        Test.assertEqual(back.end(NOW + 120, null, true), TripStore.STORED);
        Test.assertEqual(back.write(fixture(Rez.JsonData.direct), NOW + 180), TripStore.STORED);
        var ok = same(loaded(), fixture(Rez.JsonData.direct)) && !back.isEnded("t_3c51");
        clear();
        return ok;
    }

    // A value missing or of another generation, read twice: the store is torn, no trip is shown, and
    // the next write is whole even for the same revision.
    (:test)
    function aTornStoreIsRepaired(logger as Logger) as Boolean {
        clear();
        new TripStore(new Shelf()).write(fixture(Rez.JsonData.transfer), NOW);
        Storage.setValue(TripValues.key(1, 2), {"g" => 99, "leg" => 1});
        var st = new TripStore(new Shelf());
        Test.assertMessage(st.load() == null && st.repair, "torn");
        Test.assertEqual(st.write(fixture(Rez.JsonData.transfer), NOW + 60), TripStore.STORED);
        Test.assertMessage(st.shelf.writes > 1 && !st.repair, "whole");
        var ok = same(loaded(), fixture(Rez.JsonData.transfer));
        clear();
        return ok;
    }

    // A writing record of the generation the index names is stale: the switch happened. One of the
    // next generation is a write cut off, shown.
    (:test)
    function aStaleWritingIsIgnored(logger as Logger) as Boolean {
        clear();
        var st = new TripStore(new Shelf());
        st.write(fixture(Rez.JsonData.direct), NOW);
        Storage.setValue(TripValues.FAULT, {"code" => "writing", "g" => 1, "rev" => 2, "at" => NOW, "free" => 9000});
        Test.assertMessage(reopen().fault == null, "stale");
        Storage.setValue(TripValues.FAULT, {"code" => "writing", "g" => 2, "rev" => 3, "at" => NOW, "free" => 9000});
        var back = reopen();
        Test.assertMessage("writing".equals(code(back)), "shown");
        // The next refresh deletes it.
        back.write(fixture(Rez.JsonData.direct), NOW + 60);
        var ok = Storage.getValue(TripValues.FAULT) == null && back.fault == null;
        clear();
        return ok;
    }

    // A stored trip of a format this app does not know: no trip, and the app says to update.
    (:test)
    function aLaterStoredFormatIsOutdated(logger as Logger) as Boolean {
        clear();
        new TripStore(new Shelf()).write(fixture(Rez.JsonData.direct), NOW);
        var i = Storage.getValue(TripValues.INDEX) as Dictionary<String, Object>;
        i.put("v", 2);
        Storage.setValue(TripValues.INDEX, i as Storage.ValueType);
        var st = new TripStore(new Shelf());
        var ok = st.load() == null && st.outdated;
        var s = new Session("jz1.sample.secret", null, null, null, NOW);
        s.attach(new TripStore(new Shelf()), NOW);
        clear();
        return ok && s.status(NOW) == Session.OUTDATED;
    }

    // A stored trip of an earlier format, left by an older build: no trip, no word of updating, and
    // the next write is whole even for the same revision.
    (:test)
    function anEarlierStoredFormatIsRewritten(logger as Logger) as Boolean {
        clear();
        new TripStore(new Shelf()).write(fixture(Rez.JsonData.direct), NOW);
        var i = Storage.getValue(TripValues.INDEX) as Dictionary<String, Object>;
        i.put("v", 0);
        Storage.setValue(TripValues.INDEX, i as Storage.ValueType);
        var st = new TripStore(new Shelf());
        Test.assertMessage(st.load() == null && !st.outdated && st.repair, "no trip, repair");
        Test.assertEqual(st.write(fixture(Rez.JsonData.direct), NOW + 60), TripStore.STORED);
        var ok = st.shelf.writes > 1 && same(loaded(), fixture(Rez.JsonData.direct));
        clear();
        return ok;
    }

    // An index that is not one counts as none, its generation kept when it has one, and both sets
    // taken as full: the first switch trims the one it writes and bounds the other at the most.
    (:test)
    function aBrokenIndexIsNone(logger as Logger) as Boolean {
        clear();
        Storage.setValue(TripValues.INDEX, "trip");
        var st = new TripStore(new Shelf());
        Test.assertMessage(st.load() == null && n(st, "g") == 0 && n(st, "n") == 0 && n(st, "m") == TripValues.MOST, "a string");
        Storage.setValue(TripValues.INDEX, {"g" => 7, "n" => 40, "m" => 0});
        st = new TripStore(new Shelf());
        Test.assertMessage(st.load() == null && n(st, "g") == 7 && n(st, "m") == TripValues.MOST, "n out of bounds");
        Storage.setValue(TripValues.key(0, 20), {"g" => 1, "leg" => 0});
        st.write(fixture(Rez.JsonData.direct), NOW);
        Test.assertMessage(n(st, "g") == 8 && n(st, "m") == TripValues.MOST && Storage.getValue(TripValues.key(0, 20)) == null,
            "set 0 trimmed, set 1 bounded at the most");
        // A generation too large to raise safely is not one.
        Storage.setValue(TripValues.INDEX, {"g" => 0x7fffffff, "n" => 0, "m" => 0});
        st = new TripStore(new Shelf());
        var ok = st.load() == null && n(st, "g") == 0 && n(st, "m") == TripValues.MOST;
        clear();
        return ok;
    }

    // A tripWrite of another build, without a code, is not shown, and the next write deletes it.
    (:test)
    function aForeignTripWriteIsNotShown(logger as Logger) as Boolean {
        clear();
        new TripStore(new Shelf()).write(fixture(Rez.JsonData.direct), NOW);
        Storage.setValue(TripValues.FAULT, {"code" => 5});
        var st = reopen();
        Test.assertMessage(st.fault == null, "a number");
        Storage.setValue(TripValues.FAULT, {} as Storage.ValueType);
        st = reopen();
        Test.assertMessage(st.fault == null, "empty");
        st.write(fixture(Rez.JsonData.direct), NOW + 60);
        var ok = Storage.getValue(TripValues.FAULT) == null;
        clear();
        return ok;
    }

    // Session: the stored trip shows at launch with no answer yet, and nothing loads while unpaired.
    (:test)
    function theStoredTripShowsAtLaunch(logger as Logger) as Boolean {
        clear();
        new TripStore(new Shelf()).write(fixture(Rez.JsonData.direct), NOW);
        var s = new Session("jz1.sample.secret", null, null, null, NOW + 600);
        s.attach(new TripStore(new Shelf()), NOW + 600);
        Test.assertMessage(same(s.trip, fixture(Rez.JsonData.direct)), "the trip");
        Test.assertMessage(s.status(NOW + 600) == Session.FINE && (s.index as Dictionary<String, Number or String>).get("got") == NOW, "fine, got kept");
        var u = new Session(null, null, null, null, NOW + 600);
        u.attach(new TripStore(new Shelf()), NOW + 600);
        // Unpaired, the index is read all the same: the next write continues its generations.
        var g = n(u.store as TripStore, "g");
        clear();
        return u.trip == null && g == 1;
    }

    function paired(now as Number) as Session {
        var s = new Session("jz1.sample.secret", null, null, null, now);
        s.attach(new TripStore(new Shelf()), now);
        return s;
    }

    function answer(s as Session, now as Number, data as Dictionary<String, Object?>) as Void {
        s.request(now, true);
        s.answer(200, data, now);
    }

    // Session: each new revision is stored as it is fetched; read back at the next launch.
    (:test)
    function theFetchedTripIsStored(logger as Logger) as Boolean {
        clear();
        var s = paired(NOW);
        answer(s, NOW, {"timeline" => fixture(Rez.JsonData.transfer), "refreshAt" => NOW + 60});
        answer(s, NOW + 75, {"timeline" => later(), "refreshAt" => NOW + 120});
        var again = paired(NOW + 200);
        clear();
        return same(again.trip, later());
    }

    // Session: the trip ends an hour after its last expected arrival, at launch or while open, and is
    // not shown or stored again when the backend still serves it.
    (:test)
    function theTripEndsAnHourAfterItsArrival(logger as Logger) as Boolean {
        clear();
        var arrival = 1773296940;
        var s = paired(NOW);
        answer(s, NOW, {"timeline" => fixture(Rez.JsonData.direct), "refreshAt" => NOW + 60});
        s.expire(arrival + Trip.GRACE - 1);
        Test.assertMessage(s.trip != null, "kept until then");
        s.expire(arrival + Trip.GRACE);
        Test.assertMessage(s.trip == null && s.index == null && (s.store as TripStore).isEnded("t_3c51"), "ended");
        Test.assertMessage(loaded() == null && paired(arrival + Trip.GRACE).trip == null, "removed");
        var at = arrival + Trip.GRACE + 60;
        answer(s, at, {"timeline" => fixture(Rez.JsonData.direct), "refreshAt" => at + 300});
        Test.assertMessage(s.trip == null && s.status(at) == Session.NO_TRIP && loaded() == null, "not again");
        // A launch after the end ends it too.
        clear();
        new TripStore(new Shelf()).write(fixture(Rez.JsonData.direct), NOW);
        var late = paired(arrival + Trip.GRACE);
        var ok = late.trip == null && loaded() == null && (late.store as TripStore).isEnded("t_3c51");
        clear();
        return ok;
    }

    // Session: an end the store cannot write (short of memory) is tried again at each wake until it is;
    // the trip is not shown meanwhile.
    (:test)
    function aFailedEndIsTriedAgain(logger as Logger) as Boolean {
        clear();
        var shelf = new TestShelf();
        var s = new Session("jz1.sample.secret", null, null, null, NOW);
        s.attach(new TripStore(shelf), NOW);
        answer(s, NOW, {"timeline" => fixture(Rez.JsonData.direct), "refreshAt" => NOW + 60});
        var end = 1773296940 + Trip.GRACE;
        shelf.reported = TripValues.FAULT_MARGIN - 1;
        s.expire(end);
        Test.assertMessage(s.trip == null && rev(loaded()) == 2, "not shown, not yet ended");
        s.expire(end + 30);
        Test.assertMessage(rev(loaded()) == 2, "still short of memory");
        shelf.reported = -1;
        s.expire(end + 60);
        var ok = loaded() == null && reopen().isEnded("t_3c51");
        clear();
        return ok;
    }

    // Session: a trip ended by the clock that the store never held (its write failed) is the one ended,
    // not the trip stored before it.
    (:test)
    function theTripEndedIsTheOneShown(logger as Logger) as Boolean {
        clear();
        var shelf = new TestShelf();
        var s = new Session("jz1.sample.secret", null, null, null, NOW);
        s.attach(new TripStore(shelf), NOW);
        answer(s, NOW, {"timeline" => fixture(Rez.JsonData.transfer), "refreshAt" => NOW + 60});
        shelf.reported = TripValues.MARGIN - 1;
        answer(s, NOW + 75, {"timeline" => fixture(Rez.JsonData.direct), "refreshAt" => NOW + 120});
        Test.assertMessage("t_3c51".equals((s.trip as Dictionary<String, Object?>).get("tripId")) && rev(loaded()) == 14,
            "direct shown, transfer stored");
        shelf.reported = -1;
        s.expire(1773296940 + Trip.GRACE);
        var st = reopen();
        Test.assertMessage(st.isEnded("t_3c51") && !st.isEnded("t_8f2c") && loaded() == null, "direct ended");
        // A first answer already past its end, with nothing stored, is ended too.
        clear();
        var late = paired(1773296940 + Trip.GRACE);
        answer(late, 1773296940 + Trip.GRACE, {"timeline" => fixture(Rez.JsonData.direct), "refreshAt" => NOW});
        var ok = late.trip == null && reopen().isEnded("t_3c51");
        clear();
        return ok;
    }

    // Session: no active trip ends the stored trip unmarked, tried again while it cannot be written;
    // the same trip made active again is shown and stored again.
    (:test)
    function noTripEndsUnmarked(logger as Logger) as Boolean {
        clear();
        var shelf = new TestShelf();
        var s = new Session("jz1.sample.secret", null, null, null, NOW);
        s.attach(new TripStore(shelf), NOW);
        answer(s, NOW, {"timeline" => fixture(Rez.JsonData.transfer), "refreshAt" => NOW + 60});
        shelf.reported = TripValues.MARGIN - 1;
        answer(s, NOW + 75, {"timeline" => null, "refreshAt" => NOW + 120});
        Test.assertMessage(s.trip == null && rev(loaded()) == 14, "not shown, not yet ended");
        shelf.reported = -1;
        s.expire(NOW + 100);
        Test.assertMessage(loaded() == null && !reopen().isEnded("t_8f2c"), "ended, unmarked");
        answer(s, NOW + 135, {"timeline" => fixture(Rez.JsonData.transfer), "refreshAt" => NOW + 180});
        var ok = s.trip != null && same(loaded(), fixture(Rez.JsonData.transfer));
        clear();
        return ok;
    }

    // Session: an end with nothing left to end clears the record of the failure before it: a trip too
    // large, then no active trip.
    (:test)
    function anEndWithNothingToEndClearsTheFault(logger as Logger) as Boolean {
        clear();
        var s = paired(NOW);
        answer(s, NOW, {"timeline" => fixture(Rez.JsonData.transfer), "refreshAt" => NOW + 60});
        answer(s, NOW + 75, {"timeline" => long(65), "refreshAt" => NOW + 120});
        Test.assertMessage("tooLarge".equals(code(s.store as TripStore)), "too large");
        answer(s, NOW + 135, {"timeline" => null, "refreshAt" => NOW + 180});
        var ok = (s.store as TripStore).fault == null && Storage.getValue(TripValues.FAULT) == null && reopen().fault == null;
        clear();
        return ok;
    }

    // Session: the stored trip made active again cancels its unmarked end still waiting, even when its
    // own refresh cannot be written either.
    (:test)
    function theSameTripAgainCancelsItsEnd(logger as Logger) as Boolean {
        clear();
        var shelf = new TestShelf();
        var s = new Session("jz1.sample.secret", null, null, null, NOW);
        s.attach(new TripStore(shelf), NOW);
        answer(s, NOW, {"timeline" => fixture(Rez.JsonData.transfer), "refreshAt" => NOW + 60});
        shelf.reported = TripValues.MARGIN - 1;
        answer(s, NOW + 75, {"timeline" => null, "refreshAt" => NOW + 120});
        answer(s, NOW + 135, {"timeline" => fixture(Rez.JsonData.transfer), "refreshAt" => NOW + 180});
        shelf.reported = -1;
        s.expire(NOW + 160);
        var ok = s.trip != null && rev(loaded()) == 14;
        clear();
        return ok;
    }

    // Session: no active trip, or a token no longer valid, ends the stored trip.
    (:test)
    function noTripOrA401EndsTheStoredTrip(logger as Logger) as Boolean {
        clear();
        var s = paired(NOW);
        answer(s, NOW, {"timeline" => fixture(Rez.JsonData.direct), "refreshAt" => NOW + 60});
        answer(s, NOW + 75, {"timeline" => null, "refreshAt" => NOW + 375});
        Test.assertMessage(loaded() == null && paired(NOW + 100).trip == null, "no trip");
        answer(s, NOW + 375, {"timeline" => fixture(Rez.JsonData.transfer), "refreshAt" => NOW + 435});
        Test.assertMessage(loaded() != null, "a trip again");
        s.request(NOW + 450, true);
        s.answer(401, null, NOW + 450);
        Test.assertMessage(loaded() == null && s.trip == null, "ended on 401");
        // Unmarked: once paired again, the same trip and revision are written whole.
        var st = reopen();
        Test.assertMessage(!st.isEnded("t_8f2c"), "not marked");
        Test.assertEqual(st.write(fixture(Rez.JsonData.transfer), NOW + 500), TripStore.STORED);
        var ok = same(loaded(), fixture(Rez.JsonData.transfer));
        clear();
        return ok;
    }
}
