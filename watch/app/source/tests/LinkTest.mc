import Toybox.Lang;
import Toybox.Test;

// The unit tests' build leaves the phone link out (test.jungle): the runner starts the app around
// every test, and a transmit or a repeating timer there hangs the simulator.
(:test)
module LinkTest {

    (:test)
    function theTestBuildHasNoPhoneLink(logger as Logger) as Boolean {
        return !Link.inBuild();
    }
}
