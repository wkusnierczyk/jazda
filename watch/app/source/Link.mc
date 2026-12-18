import Toybox.Lang;

// The phone link: the backend's fetch through Garmin Connect and its timer (Fetcher, #24). Each
// function is here twice: (:phone), the real one, in every build but the unit tests' (phone.jungle),
// and (:nophone), a twin that does nothing, in the unit tests' build (test.jungle). The test runner
// starts the app around every test, and a transmit or a repeating timer started there hangs the
// simulator (playbook, reference/testing.md). Stop every timer in stop, or each test leaves one
// running.
module Link {

    (:phone)
    var _fetcher as Fetcher?;

    (:phone)
    function start() as Void {
        if (_fetcher == null) {
            var f = new Fetcher();
            _fetcher = f;
            f.start();
        }
    }

    (:phone)
    function stop() as Void {
        var f = _fetcher;
        if (f != null) {
            f.stop();
            _fetcher = null;
        }
    }

    // The session the screen shows, or null before start.
    (:phone)
    function session() as Session? {
        var f = _fetcher;
        return f != null ? f.session : null;
    }

    // Whether this build has the phone link: LinkTest checks that the unit tests' build does not.
    (:phone)
    function inBuild() as Boolean {
        return true;
    }

    (:nophone)
    function start() as Void {
    }

    (:nophone)
    function stop() as Void {
    }

    (:nophone)
    function session() as Session? {
        return null;
    }

    (:nophone)
    function inBuild() as Boolean {
        return false;
    }
}
