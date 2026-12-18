import Toybox.Lang;
import Toybox.Test;
import Toybox.WatchUi;

// The trip timeline's sample fixtures (contract/fixtures/, contract/README.md) reach the unit tests'
// build: make test copies them into resources-fixtures/, one jsonData resource each, named after the
// file with every character but a letter, a digit or _ made _, and test.jungle adds the directory.
// Only that they are there and are timelines at the top: TripTest and SessionTest read them with the
// code that reads a fetched timeline.
(:test)
module FixturesTest {

    (:test)
    function theFixturesAreInTheTestBuild(logger as Logger) as Boolean {
        var all = [Rez.JsonData.direct, Rez.JsonData.transfer, Rez.JsonData.no_live_data] as Array<ResourceId>;
        for (var i = 0; i < all.size(); i++) {
            var t = WatchUi.loadResource(all[i]);
            Test.assertMessage(t instanceof Dictionary, "fixture " + i + " is an object");
            var d = t as Dictionary<String, Object?>;
            Test.assertMessage(d.get("v") != null, "fixture " + i + " has v");
            Test.assertMessage(d.get("legs") instanceof Array, "fixture " + i + " has legs");
        }
        return true;
    }
}
