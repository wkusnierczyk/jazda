import Toybox.Application;
import Toybox.Lang;
import Toybox.System;

// App storage as the trip store (TripStore) uses it: every write checked against a free-memory margin
// first and refused rather than risked, since a write short of memory ends the app with an Out Of
// Memory error that no catch stops, and a full store's exception caught (docs/architecture.md, On the
// watch: small values). The unit tests put a subclass in its place that fails on cue (TripStoreTest),
// over the same storage, so that what they read back is a copy, as on the watch.
//
// It counts the writes and deletes of the sequence under way, their time and the least free memory
// seen before a write, for the device log and the debug line: #26 measures them on the watch.
class Shelf {

    // What put did.
    enum {
        OK,
        // Skipped: less free memory than the margin.
        LOW_MEMORY,
        // Refused: the store is full (StorageFullException).
        FULL
    }

    // Whether each write and delete is logged (the device log of a sideloaded build).
    var log as Boolean = false;
    // Since the last begin: writes, deletes, their milliseconds, and the least free memory before a
    // write (-1 before the first).
    var writes as Number = 0;
    var deletes as Number = 0;
    var ms as Number = 0;
    var leastFree as Number = -1;

    function initialize() {
    }

    function begin() as Void {
        writes = 0;
        deletes = 0;
        ms = 0;
        leastFree = -1;
    }

    function get(key as String) as Object? {
        return Storage.getValue(key);
    }

    // Writes value under key when at least margin bytes are free.
    function put(key as String, value as Object, margin as Number) as Number {
        var free = free();
        if (leastFree < 0 || free < leastFree) {
            leastFree = free;
        }
        if (free < margin) {
            if (log) {
                System.println("store " + key + " skipped, free " + free);
            }
            return LOW_MEMORY;
        }
        var t = System.getTimer();
        try {
            store(key, value);
        } catch (e instanceof Lang.StorageFullException) {
            if (log) {
                System.println("store " + key + " full");
            }
            return FULL;
        }
        t = System.getTimer() - t;
        writes++;
        ms += t;
        if (log) {
            System.println("store " + key + " " + t + " ms, free " + free);
        }
        return OK;
    }

    function remove(key as String) as Void {
        var t = System.getTimer();
        Storage.deleteValue(key);
        t = System.getTimer() - t;
        deletes++;
        ms += t;
        if (log) {
            System.println("store delete " + key + " " + t + " ms");
        }
    }

    function free() as Number {
        return System.getSystemStats().freeMemory;
    }

    // The write itself, which the unit tests' shelf interrupts.
    function store(key as String, value as Object) as Void {
        Storage.setValue(key, value as Storage.ValueType);
    }
}
