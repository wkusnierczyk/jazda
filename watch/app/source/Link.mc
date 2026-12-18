import Toybox.Lang;

// The phone link: the backend's fetch through Garmin Connect and its refresh timer, which #24 puts
// in start and stop. Each function is here twice: (:phone), the real one, in every build but the
// unit tests' (phone.jungle), and (:nophone), a twin that does nothing, in the unit tests' build
// (test.jungle). The test runner starts the app around every test, and a transmit or a repeating
// timer started there hangs the simulator (playbook, reference/testing.md). Stop every timer in
// stop, or each test leaves one running.
module Link {

    (:phone)
    function start() as Void {
    }

    (:phone)
    function stop() as Void {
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
    function inBuild() as Boolean {
        return false;
    }
}
