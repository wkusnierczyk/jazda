import Toybox.Application;
import Toybox.Lang;
import Toybox.Test;

// Store: the pairing's values round-trip through app storage. Each test leaves the keys deleted, as a
// new install has them; the simulator keeps the store between runs.
(:test)
module StoreTest {

    const NOW = 1773296000;

    function clear() as Void {
        var keys = [Store.TOKEN, Store.DEVICE, Store.CODE, Store.SECRET, Store.CODE_AT] as Array<String>;
        for (var i = 0; i < keys.size(); i++) {
            Storage.deleteValue(keys[i]);
        }
    }

    // Nothing stored: unpaired, asking for a code.
    (:test)
    function nothingStoredIsUnpaired(logger as Logger) as Boolean {
        clear();
        var s = Store.load(NOW, new Shelf());
        return !s.paired() && s.code == null && s.request(NOW, true) == Session.CODE;
    }

    // A pairing under way, then the token in its place, and nothing once a 401 forgets it.
    (:test)
    function thePairingRoundTrips(logger as Logger) as Boolean {
        clear();
        var s = new Session(null, null, null, null, NOW);
        s.code = "K7M3QX";
        s.claimSecret = "sample-claim-secret";
        s.codeAt = NOW - 60;
        s.changed = true;
        Store.save(s);
        Test.assertMessage(!s.changed, "saved");
        var back = Store.load(NOW, new Shelf());
        Test.assertMessage("K7M3QX".equals(back.code) && "sample-claim-secret".equals(back.claimSecret)
            && !back.paired(), "pairing back");
        Test.assertMessage(back.codeAt == NOW - 60, "codeAt back");
        s.code = null;
        s.claimSecret = null;
        s.codeAt = null;
        s.token = "jz1.sample.secret";
        s.deviceId = "sample-device";
        s.changed = true;
        Store.save(s);
        back = Store.load(NOW, new Shelf());
        Test.assertMessage("jz1.sample.secret".equals(back.token) && "sample-device".equals(back.deviceId)
            && back.code == null && Storage.getValue(Store.CODE) == null, "token back");
        s.token = null;
        s.deviceId = null;
        s.changed = true;
        Store.save(s);
        var gone = Storage.getValue(Store.TOKEN) == null && Storage.getValue(Store.DEVICE) == null;
        clear();
        return gone;
    }

    // Nothing is written when nothing changed.
    (:test)
    function anUnchangedSessionWritesNothing(logger as Logger) as Boolean {
        clear();
        var s = new Session("jz1.sample.secret", null, null, null, NOW);
        Store.save(s);
        var none = Storage.getValue(Store.TOKEN) == null;
        clear();
        return none;
    }

    // A value of another type, left by some other build, reads as nothing.
    (:test)
    function aValueOfAnotherTypeIsNothing(logger as Logger) as Boolean {
        clear();
        Storage.setValue(Store.TOKEN, 42);
        var s = Store.load(NOW, new Shelf());
        clear();
        return !s.paired();
    }

    // No value over Store.LONGEST characters is written, whatever reaches it.
    (:test)
    function aLongValueIsNotWritten(logger as Logger) as Boolean {
        clear();
        var s = "";
        for (var i = 0; i <= Store.LONGEST; i++) {
            s += "x";
        }
        var refused = !Store.put(Store.TOKEN, s) && Storage.getValue(Store.TOKEN) == null;
        clear();
        return refused;
    }
}
