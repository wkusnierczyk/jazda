import Toybox.Application;
import Toybox.Graphics;
import Toybox.Lang;
import Toybox.System;
import Toybox.WatchUi;

// The trip store's sizes, checked on the watch (docs/architecture.md, On the watch: small values): the
// 400 and 600 bytes a value may be estimated at rest on a 372-byte ByteArray proven, while a stored
// leg is a Dictionary of strings, arrays and floats, whose serialised size and peak memory are not
// measured. So, from the settings menu with Debug info on (an action, not a setting), the app writes a
// run of two stops as the fixtures have it and the largest single stop the contract allows, each as
// the store writes a value, with its free memory brought down to just above the store's margin by
// ballast, then deletes it. Each step is logged before it is taken, so an Out Of Memory end, which no
// catch stops, shows in the device log as the last line; the figures are also on a screen of their
// own, for a photograph.
module Probe {

    const KEY = "probe";
    // The free memory the ballast aims at above the store's margin.
    const ABOVE = 512;

    // The figures, a line each.
    function run() as Array<String> {
        var names = ["2 stops", "Longest stop"] as Array<String>;
        var values = [twoStops(), longestStop()] as Array<Dictionary<String, Object>>;
        var out = [] as Array<String>;
        for (var i = 0; i < values.size(); i++) {
            var est = estimate(values[i]);
            var ballast = fill(TripValues.MARGIN + ABOVE);
            var free = System.getSystemStats().freeMemory;
            System.println("probe " + names[i] + " est " + est + " free " + free + " ballast " + ballast.size());
            var result;
            if (free < TripValues.MARGIN) {
                result = "skipped";
            } else {
                var t = System.getTimer();
                try {
                    Storage.setValue(KEY, values[i] as Storage.ValueType);
                    result = (System.getTimer() - t) + " ms";
                } catch (e instanceof Lang.StorageFullException) {
                    result = "full";
                }
            }
            ballast = null;
            System.println("probe " + names[i] + " " + result);
            out.add(names[i] + ": " + est + " B");
            out.add(free + " free, " + result);
        }
        Storage.deleteValue(KEY);
        return out;
    }

    // ByteArrays held until dropped, leaving free memory a little over target: large ones first, then
    // smaller, so it ends within about 256 bytes and an array's overhead of it.
    function fill(target as Number) as Array<ByteArray> {
        var held = [] as Array<ByteArray>;
        var chunk = 16384;
        while (chunk >= 256) {
            while (System.getSystemStats().freeMemory - chunk - 256 > target) {
                held.add(new [chunk]b);
            }
            chunk /= 4;
        }
        return held;
    }

    // The estimate TripValues.plan makes of a value.
    function estimate(v as Dictionary<String, Object>) as Number {
        var n = TripValues.LEG_BYTES + TripValues.bytes(v.get("line")) + TripValues.bytes(v.get("dir"));
        var stops = v.get("stops") as Array<Dictionary<String, Object?>>;
        for (var i = 0; i < stops.size(); i++) {
            n += TripValues.stopBytes(stops[i]);
        }
        return n;
    }

    // The transfer fixture's first run: its first ride's first two stops.
    function twoStops() as Dictionary<String, Object> {
        return {
            "kind" => "ride", "line" => "IC 41", "dir" => "Seeburg", "realtime" => true,
            "stops" => [
                {"n" => "Lindenau", "pl" => "7", "dep" => [1773297720, 1773297840], "lat" => 47.31205, "lon" => 8.62417},
                {"n" => "Mühlegg", "arr" => [1773299880, 1773300000], "dep" => [1773300000, 1773300120],
                    "lat" => 47.18833, "lon" => 8.02561}
            ],
            "g" => 1, "leg" => 1
        } as Dictionary<String, Object>;
    }

    // A stop between two others of a cancelled ride, every string at its longest in a Latin letter of
    // two bytes in UTF-8 (a line of 16 characters, a direction and a name of 64, a platform of 8),
    // every optional field there: about 510 bytes by the estimate, the largest a Swiss name can make.
    function longestStop() as Dictionary<String, Object> {
        var name = repeat("é", 64);
        return {
            "kind" => "ride", "line" => repeat("é", 16), "dir" => name, "realtime" => true, "cancelled" => true,
            "stops" => [
                {"n" => name, "pl" => repeat("é", 8), "arr" => [1773299880, 1773300000], "dep" => [1773300000, 1773300120],
                    "lat" => -47.18833, "lon" => -108.02561, "cancelled" => true}
            ],
            "g" => 2147483647, "leg" => 31
        } as Dictionary<String, Object>;
    }

    function repeat(c as String, n as Number) as String {
        var s = "";
        for (var i = 0; i < n; i++) {
            s += c;
        }
        return s;
    }
}

// The probe's figures, until BACK.
class ProbeView extends WatchUi.View {

    private var _lines as Array<String>;

    function initialize(lines as Array<String>) {
        View.initialize();
        _lines = lines;
    }

    function onUpdate(dc as Graphics.Dc) as Void {
        dc.setColor(Graphics.COLOR_BLACK, Graphics.COLOR_BLACK);
        dc.clear();
        var h = dc.getFontHeight(Graphics.FONT_XTINY);
        var heights = [] as Array<Number>;
        for (var i = 0; i < _lines.size(); i++) {
            heights.add(h);
        }
        var tops = Layout.centredTops(dc.getHeight(), heights);
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
        for (var i = 0; i < _lines.size(); i++) {
            dc.drawText(dc.getWidth() / 2, tops[i], Graphics.FONT_XTINY, _lines[i], Graphics.TEXT_JUSTIFY_CENTER);
        }
    }
}
